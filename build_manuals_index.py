#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
build_manuals_index.py — Tao JSON Search Index cho 39 file PDF quy trinh
(VietJet Engineering / SSQA / SOP) phuc vu tim kiem tren Trang chu BoQCATHK.

Nguyen tac:
  - KHONG chuyen PDF thanh text de hien thi doc (bang bieu se lech cot).
  - Chi tao index chay ngam: moi trang 1 ban ghi text da chuan hoa,
    tim kiem tra ve dung so trang PDF goc, mo bang  <duong-dan-pdf>#page=N
  - Bo qua hoan toan thu muc "AIB Documents" va "Reference Document".

Yeu cau: Python 3.10+, PyMuPDF (pip install PyMuPDF). Tren may Tran da cai san.

Cach chay (tren may Windows cua Tran, tu thu muc du an BoQCATHK):
    python build_manuals_index.py
Mac dinh:
    --onedrive-root  "C:\\Users\\trand\\OneDrive - VietJet Aviation Joint Stock Company"
    --project-root   thu muc chua script nay (noi se tao Manuals\\ + 2 file JSON)
Tuy chon:
    --no-copy        khong copy PDF vao Manuals\\, chi tao JSON (duong dan van
                     tro ./Manuals/... nen phai tu copy PDF dung cau truc)
    --split-by-group tach index thanh 3 file theo nhom (nhe hon khi tai trang)
    --self-test      kiem tra logic chuan hoa/TOC, khong can PyMuPDF/PDF

Ket qua sinh ra trong --project-root:
    Manuals/Engineering/*.pdf   (20 file, tu "01 Manuals - 04 Engineering")
    Manuals/SSQA/*.pdf          ( 3 file, tu "01 SSQA")
    Manuals/SOP/*.pdf           (16 file, tu "02 Standard Operating Procedures - 04 Engineering")
    manuals_manifest.json       metadata 39 tai lieu (+ TOC nhung neu co)
    manuals_search_index.json   text tung trang da chuan hoa de tim kiem
    (neu --split-by-group: manuals_search_index_{engineering,ssqa,sop}.json
     + manuals_search_index.json chi chua meta danh sach cac file con)
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
import sys
import unicodedata
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote

# ---------------------------------------------------------------- cau hinh
DEFAULT_ONEDRIVE = r"C:\Users\trand\OneDrive - VietJet Aviation Joint Stock Company"

# group_key -> (thu muc nguon trong OneDrive, thu muc dich trong du an, nhan, so file ky vong)
GROUPS: dict[str, tuple[str, str, str, int]] = {
    "engineering": ("01 Manuals - 04 Engineering", "Manuals/Engineering",
                    "Manuals - Engineering", 20),
    "ssqa":        ("01 SSQA", "Manuals/SSQA", "SSQA", 3),
    "sop":         ("02 Standard Operating Procedures - 04 Engineering", "Manuals/SOP",
                    "Standard Operating Procedures - Engineering", 16),
}
EXCLUDE_DIR_NAMES = {"aib documents", "reference document", "reference documents"}
EXPECTED_TOTAL = 39
GITHUB_FILE_WARN_MB = 50    # GitHub canh bao file > 50 MB
GITHUB_FILE_LIMIT_MB = 100  # GitHub chan push file > 100 MB


# ------------------------------------------------------------- chuan hoa text
def normalize_text(raw: str) -> str:
    """Chuan hoa text 1 trang de tim kiem duoc ca cum tu trong o bang /
    bi ngat dong: NFC, bo soft-hyphen, noi tu bi gach noi cuoi dong,
    gop moi khoang trang/xuong dong thanh 1 dau cach."""
    t = unicodedata.normalize("NFC", raw or "")
    t = t.replace("\u00ad", "")                 # soft hyphen
    t = t.replace("\u00a0", " ")                # non-breaking space
    t = re.sub(r"(\w)-\s*\n\s*(\w)", r"\1\2", t)  # tu bi ngat dong bang '-'
    t = re.sub(r"\s+", " ", t)                  # gom whitespace (ke ca trong bang)
    return t.strip()


def fold(s: str) -> str:
    """Ha dau tieng Viet + lowercase, dung cho id/slug/so khop ten thu muc."""
    s = unicodedata.normalize("NFD", s or "")
    s = "".join(c for c in s if unicodedata.category(c) != "Mn")
    return s.replace("đ", "d").replace("Đ", "D").lower()


def slugify(stem: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", fold(stem)).strip("-")
    return s or "document"


_CODE_RE = re.compile(r"\b([A-Z]{2,}(?:[-/][A-Z0-9]+)+|\d{2,}(?:\.\d+)+)\b")


def extract_code(filename_stem: str) -> str:
    """Lay ma tai lieu tu ten file (vd VJC-ENG-001, 04.01.02); khong co -> ''."""
    m = _CODE_RE.search(filename_stem.upper())
    return m.group(1) if m else ""


def chapter_for_page(toc: list[list], page_no: int) -> str:
    """Ten chuong/muc ung voi trang: muc TOC cuoi cung co trang <= page_no.
    Uu tien muc cap <=2 gan nhat de ten chuong khong qua chi tiet."""
    best, best_shallow = "", ""
    for level, title, toc_page in toc:
        if toc_page <= page_no:
            best = title.strip()
            if level <= 2:
                best_shallow = title.strip()
        else:
            break
    return best_shallow or best


# ------------------------------------------------------------------- quet PDF
def scan_group(source_dir: Path) -> list[Path]:
    """Quet de quy *.pdf, bo qua AIB Documents / Reference Document."""
    found = []
    for p in sorted(source_dir.rglob("*")):
        if not p.is_file() or p.suffix.lower() != ".pdf":
            continue
        if any(part.lower() in EXCLUDE_DIR_NAMES for part in p.parts):
            continue
        found.append(p)
    return found


def copy_pdf(src: Path, dest_dir: Path, used_names: set[str]) -> Path:
    """Copy PDF giu nguyen ten file; trung ten -> them hau to hash ngan.
    Bo qua copy neu file dich da co cung dung luong + mtime."""
    dest_dir.mkdir(parents=True, exist_ok=True)
    name = src.name
    if name.lower() in used_names:
        digest = hashlib.sha1(str(src).encode("utf-8")).hexdigest()[:8]
        name = f"{src.stem}__{digest}{src.suffix}"
    used_names.add(name.lower())
    dest = dest_dir / name
    if dest.exists():
        s, d = src.stat(), dest.stat()
        if s.st_size == d.st_size and int(s.st_mtime) == int(d.st_mtime):
            return dest
    shutil.copy2(src, dest)
    return dest


def write_json(path: Path, data, *, compact: bool = False) -> int:
    """Ghi JSON atomically (file tam roi rename), tra ve dung luong byte."""
    tmp = path.with_suffix(path.suffix + ".tmp")
    with tmp.open("w", encoding="utf-8") as f:
        if compact:  # index lon: bo indent de giam dung luong
            json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
        else:
            json.dump(data, f, ensure_ascii=False, indent=2)
    tmp.replace(path)
    return path.stat().st_size


# --------------------------------------------------------------------- chinh
def build(onedrive_root: Path, project_root: Path, do_copy: bool,
          split_by_group: bool, allow_count_change: bool = False,
          prune_stale: bool = False) -> int:
    try:
        import fitz  # PyMuPDF
    except ImportError:
        print("LOI: chua co PyMuPDF. Chay:  pip install PyMuPDF", file=sys.stderr)
        return 2

    manifest_docs: list[dict] = []
    pages_by_group: dict[str, list[dict]] = {g: [] for g in GROUPS}
    warnings: list[str] = []
    total_pages = total_indexed = total_empty = 0
    total_pdf_bytes = 0

    for group, (src_name, dest_rel, label, expected) in GROUPS.items():
        source_dir = onedrive_root / src_name
        if not source_dir.is_dir():
            warnings.append(f"[{group}] Khong thay thu muc nguon: {source_dir}")
            pdfs: list[Path] = []
        else:
            pdfs = scan_group(source_dir)
        if not allow_count_change and len(pdfs) != expected:
            warnings.append(
                f"[{group}] Ky vong {expected} file PDF, quet duoc {len(pdfs)} "
                f"trong '{src_name}' (kiem tra lai OneDrive da sync du chua).")

        used_names: set[str] = set()
        expected_dest_names: set[str] = set()
        for src in pdfs:
            dest = (copy_pdf(src, project_root / dest_rel, used_names)
                    if do_copy else project_root / dest_rel / src.name)
            expected_dest_names.add(dest.name.lower())
            rel_path = f"./{dest_rel}/{dest.name}"
            size_bytes = src.stat().st_size
            size_mb = round(size_bytes / (1024 * 1024), 2)
            total_pdf_bytes += size_bytes
            if size_mb > GITHUB_FILE_LIMIT_MB:
                warnings.append(f"VUOT GIOI HAN GitHub 100MB: {src.name} = {size_mb} MB "
                                f"-> can Git LFS hoac nen PDF truoc khi push.")
            elif size_mb > GITHUB_FILE_WARN_MB:
                warnings.append(f"GitHub canh bao >50MB: {src.name} = {size_mb} MB.")

            doc_id = f"{group}-{slugify(src.stem)}"
            try:
                with fitz.open(src) as doc:
                    toc = [[int(lvl), str(title).strip(), int(pg)]
                           for lvl, title, pg in doc.get_toc(simple=True)]
                    page_count = doc.page_count
                    empty_pages = []
                    for i in range(page_count):
                        # sort=True: thu tu doc chuan, noi dung trong bang
                        # duoc lay theo hang/cot thay vi thu tu ve cua PDF.
                        text = normalize_text(doc.load_page(i).get_text("text", sort=True))
                        if not text:
                            empty_pages.append(i + 1)  # trang scan/anh: can OCR neu muon tim
                        pages_by_group[group].append({
                            "d": doc_id,                      # document id
                            "p": i + 1,                       # so trang PDF (1-based)
                            "c": chapter_for_page(toc, i + 1),  # chuong/muc (TOC)
                            "t": text,                        # text da chuan hoa
                        })
            except Exception as exc:  # PDF hong/ma hoa: ghi nhan, khong dung ca qua trinh
                warnings.append(f"Khong doc duoc PDF {src.name}: {exc}")
                continue

            total_pages += page_count
            total_indexed += page_count - len(empty_pages)
            total_empty += len(empty_pages)
            manifest_docs.append({
                "id": doc_id,
                "code": extract_code(src.stem),
                "title": src.stem,
                "group": group,
                "group_label": label,
                "filename": dest.name,
                "path": rel_path,                       # duong dan tuong doi mo PDF
                "path_url": "./" + quote(f"{dest_rel}/{dest.name}"),  # ban URL-encode
                "pages": page_count,
                "size_bytes": size_bytes,
                "size_mb": size_mb,
                "toc": [{"level": lvl, "title": title, "page": pg}
                        for lvl, title, pg in toc],
                "empty_text_pages": empty_pages,        # trang khong co text (scan)
            })
            print(f"  [{group}] {src.name}: {page_count} trang, {size_mb} MB"
                  + (f", {len(empty_pages)} trang trong text" if empty_pages else ""))

        if do_copy and prune_stale and pdfs:
            dest_dir = project_root / dest_rel
            if dest_dir.is_dir():
                for old_f in dest_dir.glob("*.pdf"):
                    if old_f.name.lower() not in expected_dest_names:
                        old_f.unlink()
                        print(f"  [{group}] Da xoa ban cu: {old_f.name}")

    generated_at = datetime.now(timezone.utc).isoformat(timespec="seconds")
    manifest = {
        "version": 1,
        "generated_at": generated_at,
        "total_documents": len(manifest_docs),
        "total_pages": total_pages,
        "total_pdf_size_mb": round(total_pdf_bytes / (1024 * 1024), 2),
        "groups": {g: {"label": GROUPS[g][2], "folder": f"./{GROUPS[g][1]}/",
                       "documents": sum(1 for d in manifest_docs if d["group"] == g)}
                   for g in GROUPS},
        "documents": manifest_docs,
    }
    project_root.mkdir(parents=True, exist_ok=True)
    manifest_bytes = write_json(project_root / "manuals_manifest.json", manifest)

    # Index: khoa ngan d/p/c/t de giam dung luong; JS o Trang chu giai ma.
    index_meta = {"version": 1, "generated_at": generated_at,
                  "fields": {"d": "document id (xem manuals_manifest.json)",
                             "p": "page number, 1-based (mo PDF bang #page=p)",
                             "c": "chapter/section from PDF TOC", "t": "normalized page text"}}
    index_files: list[tuple[str, int, int]] = []  # (ten file, so trang, byte)
    if split_by_group:
        shards = []
        for group, pages in pages_by_group.items():
            name = f"manuals_search_index_{group}.json"
            n = write_json(project_root / name, {**index_meta, "group": group,
                                                 "pages": pages}, compact=True)
            index_files.append((name, len(pages), n))
            shards.append({"group": group, "file": f"./{name}", "pages": len(pages)})
        n = write_json(project_root / "manuals_search_index.json",
                       {**index_meta, "shards": shards})
        index_files.append(("manuals_search_index.json (meta)", 0, n))
    else:
        all_pages = [p for pages in pages_by_group.values() for p in pages]
        n = write_json(project_root / "manuals_search_index.json",
                       {**index_meta, "pages": all_pages}, compact=True)
        index_files.append(("manuals_search_index.json", len(all_pages), n))

    # ------------------------------------------------------------- bao cao
    print("\n=== TONG KET ===")
    print(f"Tai lieu: {len(manifest_docs)}/{EXPECTED_TOTAL} | Tong trang: {total_pages} "
          f"| Trang co text da index: {total_indexed} | Trang trong text (scan?): {total_empty}")
    print(f"Tong dung luong PDF: {manifest['total_pdf_size_mb']} MB "
          f"(GitHub: chan file >100 MB, canh bao >50 MB, repo nen <1 GB)")
    print(f"manuals_manifest.json: {manifest_bytes / 1024:.1f} KB")
    for name, n_pages, n_bytes in index_files:
        print(f"{name}: {n_pages} trang, {n_bytes / (1024 * 1024):.2f} MB")
    if warnings:
        print("\nCANH BAO:")
        for w in warnings:
            print(f"  - {w}")
    if allow_count_change:
        return 0 if len(manifest_docs) > 0 else 1
    return 0 if len(manifest_docs) == EXPECTED_TOTAL else 1


def self_test() -> int:
    assert normalize_text("  Quy  trinh\nkiem\t tra  ") == "Quy trinh kiem tra"
    assert normalize_text("mainte-\nnance manual") == "maintenance manual"
    assert normalize_text("A\u00a0B\u00adC") == "A BC"
    assert fold("Quy trình ĐÀO TẠO") == "quy trinh dao tao"
    assert slugify("04 Engineering Manual (Rev.2)") == "04-engineering-manual-rev-2"
    assert extract_code("VJC-ENG-001 Maintenance") == "VJC-ENG-001"
    toc = [[1, "Chuong 1", 1], [2, "1.1 Pham vi", 3], [1, "Chuong 2", 10]]
    assert chapter_for_page(toc, 2) == "Chuong 1"
    assert chapter_for_page(toc, 5) == "1.1 Pham vi"  # muc cap <=2 gan nhat
    assert chapter_for_page(toc, 12) == "Chuong 2"
    assert chapter_for_page([], 1) == ""
    print("self-test OK")
    return 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[1])
    ap.add_argument("--onedrive-root", default=DEFAULT_ONEDRIVE,
                    help="Thu muc goc OneDrive chua 3 thu muc nguon")
    ap.add_argument("--project-root", default=str(Path(__file__).resolve().parent),
                    help="Thu muc du an BoQCATHK (noi tao Manuals/ + JSON)")
    ap.add_argument("--no-copy", action="store_true",
                    help="Khong copy PDF, chi tao JSON")
    ap.add_argument("--split-by-group", action="store_true",
                    help="Tach search index thanh 3 file theo nhom")
    ap.add_argument("--allow-count-change", action="store_true",
                    help="Khong bao loi khi so luong file khac 39 (dung cho auto-sync)")
    ap.add_argument("--prune-stale", action="store_true",
                    help="Xoa file PDF cu trong Manuals/ khong con tren OneDrive")
    ap.add_argument("--self-test", action="store_true",
                    help="Kiem tra logic, khong can PyMuPDF")
    args = ap.parse_args(argv)
    if args.self_test:
        return self_test()
    return build(Path(args.onedrive_root), Path(args.project_root),
                 do_copy=not args.no_copy, split_by_group=args.split_by_group,
                 allow_count_change=args.allow_count_change, prune_stale=args.prune_stale)


if __name__ == "__main__":
    raise SystemExit(main())
