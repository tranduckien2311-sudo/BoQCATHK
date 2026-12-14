#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
build_semantic_embeddings.py — Sinh chỉ mục vector ngữ nghĩa đa ngôn ngữ (int8)
cho BoQCATHK (7 Pháp quy + 39 Quy trình/MEL/AMP), tương thích 100% với
Xenova/paraphrase-multilingual-MiniLM-L12-v2 chạy trên trình duyệt (Transformers.js).

Đầu ra (chia shard < 2 MB/file để GitHub Pages & 4G tải mượt):
  - semantic_meta.json      : thông tin model, dim, danh sách shards & metadata chunk
  - semantic_scales.bin     : Float32Array (N) hệ số scale per-vector
  - semantic_vec_1..K.bin   : Int8Array shards (< 1.8 MB/shard)

Cách chạy:
  python build_semantic_embeddings.py --self-test
  python build_semantic_embeddings.py --project-root .
"""
from __future__ import annotations

import argparse
import json
import math
import re
import time
from pathlib import Path

import numpy as np

MODEL_ID = "Xenova/paraphrase-multilingual-MiniLM-L12-v2"
DIM = 384
MAX_TOKENS = 192
SHARD_MAX_BYTES = 1_800_000  # < 1.8 MB mỗi shard .bin


def get_manual_bucket(doc_id: str) -> str:
    s = (doc_id or "").lower()
    if re.search(r"(?:^|[-_])mel(?:$|[-_])", s):
        return "mel"
    if re.search(r"(?:^|[-_])amp(?:$|[-_])|seasonal-aircraft-maintenance-program", s):
        return "amp"
    return "procedures"


def load_chunks(project_root: Path) -> list[dict]:
    """Đọc toàn bộ chunks từ 7 văn bản Pháp quy + 39 Quy trình/MEL/AMP."""
    chunks: list[dict] = []

    # 1. Pháp quy (data_part_1..3.json)
    part_files = sorted(project_root.glob("data_part_*.json"))
    if part_files:
        parts_map = {}
        for pf in part_files:
            obj = json.loads(pf.read_text(encoding="utf-8"))
            parts_map[obj["index"]] = obj["chunk"]
        store = json.loads("".join(parts_map[i] for i in sorted(parts_map)))
        for doc_id, doc in store.items():
            for kind, map_key in (("article", "articles"), ("appendix", "appendices")):
                for item_id, item in (doc.get(map_key) or {}).items():
                    title = (item.get("title") or "").strip()
                    code = (item.get("code") or "").strip()
                    body = (item.get("plainText") or "").strip()
                    if not title and not body:
                        continue
                    text = f"{code} {title}. {body[:900]}".strip()
                    chunks.append({
                        "g": "legal",
                        "b": "legal",
                        "d": doc_id,
                        "k": kind,
                        "i": str(item.get("id") or item_id),
                        "c": code,
                        "t": title,
                        "p": None,
                        "s": str(item.get("id") or item_id),
                        "text": text,
                    })

    # 2. Quy trình / MEL / AMP (manuals_search_index.json + manuals_vi_overlay.json)
    idx_path = project_root / "manuals_search_index.json"
    vi_path = project_root / "manuals_vi_overlay.json"
    vi_docs = {}
    if vi_path.is_file():
        vi_docs = (json.loads(vi_path.read_text(encoding="utf-8")).get("docs") or {})
    if idx_path.is_file():
        pages = json.loads(idx_path.read_text(encoding="utf-8")).get("pages") or []
        for pg in pages:
            doc_id = pg.get("d") or ""
            sec_id = pg.get("s") or ""
            sec_title = (pg.get("c") or "").strip()
            body = (pg.get("t") or "").strip()
            if not body and not sec_title:
                continue
            vi_doc = vi_docs.get(doc_id) or {}
            vi_sec = (vi_doc.get("sections") or {}).get(sec_id) or {}
            vi_title = (vi_sec.get("title_vi") or "").strip()
            vi_kw = " ".join(vi_sec.get("keywords_vi") or [])
            pg_kw = " ".join((vi_doc.get("pages") or {}).get(str(pg.get("p")), []) or [])
            prefix = " ".join(x for x in (sec_title, vi_title, vi_kw, pg_kw) if x)
            text = f"{prefix}. {body[:850]}".strip()
            chunks.append({
                "g": "manual",
                "b": get_manual_bucket(doc_id),
                "d": doc_id,
                "k": "page",
                "i": sec_id or None,
                "c": sec_id,
                "t": sec_title,
                "p": pg.get("p"),
                "s": sec_id or None,
                "text": text,
            })

    return chunks


def quantize_int8(vectors: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """L2-normalize rồi lượng tử hóa đối xứng int8 [-127, 127] kèm scale per-vector."""
    norms = np.linalg.norm(vectors, axis=1, keepdims=True)
    norms = np.maximum(norms, 1e-12)
    normed = vectors / norms
    scales = np.max(np.abs(normed), axis=1).astype(np.float32)
    scales = np.maximum(scales, 1e-6)
    q = np.clip(np.round((normed / scales[:, None]) * 127.0), -127, 127).astype(np.int8)
    return q, scales


def embed_texts_onnx(texts: list[str], batch_size: int = 64) -> np.ndarray:
    """Chạy ONNX quantized model giống hệt Transformers.js trên trình duyệt."""
    import onnxruntime as ort
    from huggingface_hub import hf_hub_download
    from tokenizers import Tokenizer

    tok_path = hf_hub_download(MODEL_ID, "tokenizer.json")
    model_path = hf_hub_download(MODEL_ID, "onnx/model_quantized.onnx")

    tokenizer = Tokenizer.from_file(tok_path)
    tokenizer.enable_truncation(max_length=MAX_TOKENS)
    tokenizer.enable_padding(pad_id=0, pad_token="[PAD]")

    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 4
    sess = ort.InferenceSession(model_path, sess_options=opts, providers=["CPUExecutionProvider"])
    input_names = {inp.name for inp in sess.get_inputs()}

    out_vecs = np.empty((len(texts), DIM), dtype=np.float32)
    t0 = time.time()
    for start in range(0, len(texts), batch_size):
        batch = texts[start:start + batch_size]
        encs = tokenizer.encode_batch(batch)
        input_ids = np.array([e.ids for e in encs], dtype=np.int64)
        attention_mask = np.array([e.attention_mask for e in encs], dtype=np.int64)
        feeds = {"input_ids": input_ids, "attention_mask": attention_mask}
        if "token_type_ids" in input_names:
            feeds["token_type_ids"] = np.zeros_like(input_ids, dtype=np.int64)
        hidden = sess.run(None, feeds)[0]  # (B, L, 384)
        mask = attention_mask[:, :, None].astype(np.float32)
        pooled = (hidden * mask).sum(axis=1) / np.maximum(mask.sum(axis=1), 1e-9)
        out_vecs[start:start + len(batch)] = pooled
        done = start + len(batch)
        if done % 1024 == 0 or done == len(texts):
            dt = time.time() - t0
            print(f"  Embedded {done}/{len(texts)} chunks ({dt:.1f}s)", flush=True)
    return out_vecs


def write_shards(project_root: Path, chunks: list[dict], q_vecs: np.ndarray, scales: np.ndarray) -> dict:
    """Ghi semantic_scales.bin, semantic_vec_1..K.bin và semantic_meta.json."""
    for old in project_root.glob("semantic_vec_*.bin"):
        old.unlink()

    scales_path = project_root / "semantic_scales.bin"
    scales.astype("<f4").tofile(scales_path)

    rows_per_shard = max(1, SHARD_MAX_BYTES // DIM)
    shards = []
    n = len(chunks)
    for idx, start in enumerate(range(0, n, rows_per_shard), start=1):
        end = min(n, start + rows_per_shard)
        fname = f"semantic_vec_{idx}.bin"
        q_vecs[start:end].tofile(project_root / fname)
        shards.append({"file": fname, "start": start, "count": end - start})

    meta = {
        "version": 1,
        "model": MODEL_ID,
        "dim": DIM,
        "max_tokens": MAX_TOKENS,
        "count": n,
        "scales_file": "semantic_scales.bin",
        "shards": shards,
        "items": [
            [c["g"], c["b"], c["d"], c["k"], c["i"] or "", c["p"] if c["p"] is not None else 0, c["s"] or ""]
            for c in chunks
        ],
    }
    meta_path = project_root / "semantic_meta.json"
    meta_path.write_text(json.dumps(meta, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    return meta


def self_test() -> None:
    rng = np.random.default_rng(42)
    vecs = rng.normal(size=(50, DIM)).astype(np.float32)
    q, scales = quantize_int8(vecs)
    assert q.shape == (50, DIM) and q.dtype == np.int8
    assert scales.shape == (50,) and scales.dtype == np.float32
    recon = (q.astype(np.float32) / 127.0) * scales[:, None]
    orig_norm = vecs / np.linalg.norm(vecs, axis=1, keepdims=True)
    cos = np.sum(orig_norm * (recon / np.linalg.norm(recon, axis=1, keepdims=True)), axis=1)
    assert float(cos.min()) >= 0.998, f"Cosine too low: {cos.min()}"
    assert get_manual_bucket("engineering-a320f-mel-16-oct-2026-temp-08dec26") == "mel"
    assert get_manual_bucket("engineering-a320f-amp-iss04rev42-01-oct-2026") == "amp"
    assert get_manual_bucket("engineering-lmm-iss02rev16-03jun2026") == "procedures"
    print(f"self-test OK (min cosine int8 vs fp32 = {cos.min():.5f})")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--project-root", default=".")
    ap.add_argument("--batch-size", type=int, default=64)
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args()

    if args.self_test:
        self_test()
        return

    root = Path(args.project_root).resolve()
    chunks = load_chunks(root)
    print(f"Loaded {len(chunks)} chunks (legal + manuals). Embedding with {MODEL_ID}...")
    texts = [c["text"] for c in chunks]
    vecs = embed_texts_onnx(texts, batch_size=args.batch_size)
    q_vecs, scales = quantize_int8(vecs)
    meta = write_shards(root, chunks, q_vecs, scales)
    total_bin = sum((root / s["file"]).stat().st_size for s in meta["shards"])
    meta_kb = (root / "semantic_meta.json").stat().st_size / 1024
    print(f"DONE: {meta['count']} vectors -> {len(meta['shards'])} shards ({total_bin/1024/1024:.2f} MB), meta={meta_kb:.1f} KB")


if __name__ == "__main__":
    main()
