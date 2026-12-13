#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
build_manuals_rich.py — Trich xuat Text + Bang + Anh so do tu 39 PDF quy trinh
(req-muse4-text-table-diagram-20261211), dong bo schema voi muse-3.

Nguyen tac:
  - Doc nhanh dang text gon nhe: moi quy trinh 1 file manuals_data/<doc_id>.json
    (nap luoi theo nhu cau), chia muc theo TOC nhung cua PDF.
  - Bang bieu: find_tables() -> cau truc hang/cot (rows), frontend render
    <table> co vien + cuon ngang; khong nhet HTML tho (tranh XSS/lech cot).
  - So do/luu do: xuat PNG vung so do vao Manuals/Diagrams/<doc_id>_p<trang>.png
    de hien thi sac net + lightbox.
  - QUAN TRONG: text that nam trong so do (nhan hop luu do vector) van duoc
    trich vao searchText cua muc + manuals_rich_search_index.json, nen tim
    tu khoa trong so do van ra dung trang/muc; khi doc thi xem anh so do.
  - Moi muc co pageStart/pageEnd de mo "Xem PDF goc (Trang X)".

Cach chay (tren may Tran, trong thu muc BoQCATHK, sau khi da chay
build_manuals_index.py cua muse-3 de co manuals_manifest.json + Manuals/):
    python build_manuals_rich.py
Tuy chon:
    --project-root DIR     thu muc du an (mac dinh: thu muc chua script)
    --sync-config FILE     sync_config.json neu cau truc thu muc khac mac dinh
                           ({"groups": {"engineering": "Manuals/Engineering",
                                         "ssqa": "Manuals/SSQA", "sop": "Manuals/SOP"}})
    --update-search-index  ghi de manuals_search_index.json bang ban rich
                           (cung schema d/p/c/t cua muse-3 + s=section id;
                            ban cu duoc sao luu manuals_search_index.backup.json)
    --only TEXT            chi xu ly tai lieu co id/ten chua TEXT
    --force                xu ly lai ca file chua doi (mac dinh bo qua theo
                           fingerprint dung luong+mtime)
    --self-test            kiem tra logic, khong can PDF/PyMuPDF

Yeu cau: Python 3.10+, PyMuPDF >= 1.23 (find_tables). pip install -U PyMuPDF
"""
from __future__ import annotations

import argparse
import hashlib
import html
import json
import re
import statistics
import sys
import unicodedata
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote, unquote

DEFAULT_GROUPS = {
    "engineering": ("Manuals/Engineering", "Engineering Manuals"),
    "ssqa": ("Manuals/SSQA", "SSQA"),
    "sop": ("Manuals/SOP", "SOPs (ENG/AMO)"),
}
HEADER_BAND = 0.14        # 14% tren/duoi trang: vung header/footer lap lai (chi loai dong lap >=30% trang)
DIAGRAM_MIN_IMAGE_RATIO = 0.08    # anh chiem >=8% dien tich trang
DIAGRAM_MIN_DRAWINGS = 40         # >=40 net ve vector ngoai bang...
DIAGRAM_MIN_DRAWING_RATIO = 0.12  # ...phu >=12% trang -> coi la so do
MAX_DIAGRAM_PX = 1800


# ------------------------------------------------------------------ text utils
def normalize_text(raw: str) -> str:
    """Giong muse-3: NFC, bo soft-hyphen, noi tu gach noi cuoi dong, gop space."""
    t = unicodedata.normalize("NFC", raw or "")
    t = t.replace("\u00ad", "").replace("\u00a0", " ")
    t = re.sub(r"(\w)-\s*\n\s*(\w)", r"\1\2", t)
    return re.sub(r"\s+", " ", t).strip()


def fold(s: str) -> str:
    s = unicodedata.normalize("NFD", s or "")
    s = "".join(c for c in s if unicodedata.category(c) != "Mn")
    return s.replace("đ", "d").replace("Đ", "D").lower()


def slugify(stem: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", fold(stem)).strip("-") or "document"


def clean_cell(raw) -> str:
    """O bang: None -> '', giu xuong dong trong o, gon khoang trang tung dong."""
    if raw is None:
        return ""
    lines = [re.sub(r"[ \t]+", " ", ln).strip() for ln in str(raw).splitlines()]
    return "\n".join(ln for ln in lines if ln)


def rows_to_html(rows: list[list[str]]) -> str:
    """HTML table sach (escape day du) cho noi nao can chuoi HTML thay vi rows."""
    if not rows:
        return ""
    head = "".join(f"<th>{html.escape(c)}</th>" for c in rows[0])
    body = "".join(
        "<tr>" + "".join(f"<td>{html.escape(c)}</td>" for c in r) + "</tr>"
        for r in rows[1:])
    return f"<table><thead><tr>{head}</tr></thead><tbody>{body}</tbody></table>"


def fingerprint(path: Path) -> str:
    st = path.stat()
    return hashlib.sha1(f"{st.st_size}:{st.st_mtime_ns}".encode()).hexdigest()[:16]


# ------------------------------------------------------------------ hinh hoc
def rect_area(r) -> float:
    return max(0.0, r[2] - r[0]) * max(0.0, r[3] - r[1])


def overlap_ratio(inner, outer) -> float:
    """Ty le dien tich `inner` nam trong `outer`."""
    ix0, iy0 = max(inner[0], outer[0]), max(inner[1], outer[1])
    ix1, iy1 = min(inner[2], outer[2]), min(inner[3], outer[3])
    inter = rect_area((ix0, iy0, ix1, iy1))
    return inter / rect_area(inner) if rect_area(inner) else 0.0


def union_rect(rects):
    rects = [r for r in rects if rect_area(r) > 0]
    if not rects:
        return None
    return (min(r[0] for r in rects), min(r[1] for r in rects),
            max(r[2] for r in rects), max(r[3] for r in rects))


def expand_rect(r, pad, page_rect):
    return (max(page_rect[0], r[0] - pad), max(page_rect[1], r[1] - pad),
            min(page_rect[2], r[2] + pad), min(page_rect[3], r[3] + pad))


def is_diagram_page(image_ratio: float, drawing_count: int,
                    drawing_ratio: float) -> bool:
    """Trang co so do/hinh minh hoa dang ke (loai logo/stamp nho)."""
    if image_ratio >= DIAGRAM_MIN_IMAGE_RATIO:
        return True
    if drawing_count >= DIAGRAM_MIN_DRAWINGS and drawing_ratio >= DIAGRAM_MIN_DRAWING_RATIO:
        return True
    return image_ratio >= 0.03 and drawing_count >= 25


# ------------------------------------------------------- header/footer lap lai
def header_footer_key(text: str) -> str:
    """Chuan hoa dong header/footer: so trang/ngay thay doi -> '#'."""
    return re.sub(r"\d+", "#", normalize_text(text)).lower()


def repeated_edge_lines(pages_edge_lines: list[list[str]]) -> set[str]:
    """Dong o mep trang lap lai o nhieu trang -> header/footer can loai.
    Nguong: >=30% so trang (toi thieu 3; tai lieu ngan <10 trang: >=2 va >=50%)."""
    n = len(pages_edge_lines)
    if n == 0:
        return set()
    counts = Counter()
    for lines in pages_edge_lines:
        counts.update({header_footer_key(ln) for ln in lines if ln.strip()})
    if n < 10:
        threshold = max(2, (n + 1) // 2)
    else:
        threshold = max(3, round(n * 0.3))
    return {k for k, c in counts.items() if c >= threshold and len(k) >= 2}


_SKIP_FRONT_MATTER_RE = re.compile(
    r"^(?:"
    r"(?:caav\s+|manual\s+)?approval(?:\s+page)?|"
    r"check\s*(?:&|and)\s*approval(?:\s+page)?|"
    r"authori[sz]ation(?:\s+page)?|"
    r"company\s+certification|"
    r"record\s+of\s+(?:revisions|temporary\s+revisions|changes|amendments)|"
    r"revision\s+history|amendment\s+record|"
    r"list\s+of\s+(?:effective\s+(?:pages|sections(?:/subsections)?|documentary\s+units)|changes|revisions|highlights|distribution|amendments)|"
    r"distribution\s+list|"
    r"(?:general\s+)?summary\s+of\s+(?:change|changes|highlights)|"
    r"(?:authoring\s+major|other\s+authoring|effectivity|automatic|revision|temporary\s+revision)\s+highlights|"
    r"transmittal\s+letter|filing\s+instructions|table\s+of\s+contents|"
    r"front\s+matter|front\s+page|preliminary\s+pages|preamble|preface|"
    r"intentionally\s+left\s+blank"
    r")\b",
    re.IGNORECASE,
)


def is_skippable_front_matter(title: str) -> bool:
    t = normalize_text(title or "")
    t = re.sub(r"^(?:\d+(?:\.\d+)*|[ivxlcdm]+)\s*[\.\:\-\–]?\s*", "", t, flags=re.IGNORECASE)
    return bool(_SKIP_FRONT_MATTER_RE.match(t))


# ------------------------------------------------- heading that / gia (MOPM)
_NUMBERED_HEADING_RE = re.compile(
    r"^(\d+(?:\.\d+){1,3})\.?\s+([A-ZÀ-Ỹ0-9][^.!?]{2,100})$")
_CHAPTER_RE = re.compile(
    r"^(CHAPTER|PART|APPENDIX|SECTION|CHƯƠNG|PHẦN|PHỤ LỤC)\s+"
    r"([0-9IVXLCDM]+)\b[^.!?]{0,90}$", re.IGNORECASE)
_DEFINITION_RE = re.compile(
    r"^[^:]{2,70}:\s+(means|is|are|the|a|an|refers to)\b", re.IGNORECASE)
_SENTENCE_END_WORDS = {"a", "an", "the", "by", "to", "of", "for", "with",
                       "and", "or", "in", "on", "at", "from", "as"}


def is_heading_text(text: str, size: float = 0, bold: bool = False,
                    body_font: float = 0) -> bool:
    t = normalize_text(text)
    if not t or len(t) > 120:
        return False
    words = t.split()
    first_alpha = next((c for c in t if c.isalpha()), "")
    if first_alpha and first_alpha.islower():
        return False
    if ". " in t.rstrip("."):
        return False
    if _DEFINITION_RE.match(t):
        return False
    last_word = re.sub(r"[^A-Za-zÀ-ỹ]", "", words[-1]).lower()
    if t.endswith((",", ";")) or last_word in _SENTENCE_END_WORDS:
        return False
    numbered = _NUMBERED_HEADING_RE.match(t)
    chapter = _CHAPTER_RE.match(t)
    if t.endswith(".") and not (numbered or chapter):
        return False
    if ":" in t and not (numbered or chapter) and len(words) > 5:
        return False
    if chapter:
        return True
    if numbered:
        title = numbered.group(2)
        return len(title.split()) <= 14 and not title.endswith(".")
    letters = [c for c in t if c.isalpha()]
    upper_ratio = (sum(c.isupper() for c in letters) / len(letters)
                   if letters else 0)
    if upper_ratio >= 0.7 and 2 <= len(words) <= 12 and len(t) <= 90:
        return True
    if body_font and size >= body_font * 1.4 and len(words) <= 10 \
            and len(t) <= 70 and upper_ratio >= 0.3:
        return True
    return False


_ADMIN_FRONT_RE = re.compile(
    r"^(CAAV\s+APPROVAL|APPROVAL(\s+PAGE)?|AUTHORIZATION|"
    r"LIST\s+OF\s+(DISTRIBUTION|EFFECTIVE\s+(PAGES|CHANGES)|CHANGES)|"
    r"DISTRIBUTION\s+LIST|RECORD\s+OF\s+(REVISIONS|CHANGES)|"
    r"REVISION\s+(RECORD|HISTORY)|TABLE\s+OF\s+CONTENTS|CONTENTS|"
    r"LIST\s+OF\s+(ABBREVIATIONS|DEFINITIONS)|COVER(\s+PAGE)?|"
    r"MỞ ĐẦU|MO DAU)\b", re.IGNORECASE)


def filter_admin_sections(ranges: list[dict]) -> tuple[list[dict], list[dict]]:
    def is_admin(r):
        return bool(_ADMIN_FRONT_RE.match(r["title"])) and \
            not _NUMBERED_HEADING_RE.match(r["title"])
    first_content = next(
        (i for i, r in enumerate(ranges)
         if _CHAPTER_RE.match(r["title"]) or _NUMBERED_HEADING_RE.match(r["title"])
         or not is_admin(r)),
        len(ranges))
    kept = [r for i, r in enumerate(ranges)
            if not (i < first_content and is_admin(r))]
    dropped = [r for i, r in enumerate(ranges)
               if i < first_content and is_admin(r)]
    return (kept, dropped) if kept else (ranges, [])


def _split_long_sections(ranges, toc, content_headings, max_pages):
    out = []
    for r in ranges:
        if r["pageEnd"] - r["pageStart"] + 1 <= max_pages:
            out.append(r)
            continue
        points = []
        for lvl, title, page in toc or []:
            title = normalize_text(str(title))
            if lvl >= 2 and r["pageStart"] < int(page) <= r["pageEnd"] and title:
                points.append((int(page), title, int(lvl)))
        if len(points) < 2:
            chapter_no = None
            m = _CHAPTER_RE.match(r["title"])
            if m and m.group(2).isdigit():
                chapter_no = m.group(2)
            for title, page in content_headings or []:
                nm = _NUMBERED_HEADING_RE.match(normalize_text(title))
                if not nm or not (r["pageStart"] < int(page) <= r["pageEnd"]):
                    continue
                if chapter_no and nm.group(1).split(".")[0] != chapter_no:
                    continue
                points.append((int(page), normalize_text(title), 2))
        seen, uniq = set(), []
        for page, title, lvl in sorted(points):
            if page not in seen:
                seen.add(page)
                uniq.append((page, title, lvl))
        if len(uniq) < 2:
            out.append(r)
            continue
        starts = [(r["pageStart"], r["title"], r["level"])] + uniq
        for i, (page, title, lvl) in enumerate(starts):
            end = starts[i + 1][0] - 1 if i + 1 < len(starts) else r["pageEnd"]
            if end >= page:
                out.append({"title": title, "level": lvl,
                            "pageStart": page, "pageEnd": end})
    return out


# ------------------------------------------------------------------ chia muc
def section_ranges(toc: list, total_pages: int, toc_level: int = 2,
                   chunk_pages: int = 10, content_headings: list | None = None,
                   max_section_pages: int = 40) -> list[dict]:
    """TOC (level,title,page 1-based) -> [{title,level,pageStart,pageEnd}].
    Khong co TOC dung duoc -> chia cum chunk_pages trang. Bao phu moi trang."""
    entries, seen = [], set()
    for lvl, title, page in toc or []:
        page = min(max(1, int(page)), total_pages)
        title = normalize_text(str(title))
        if lvl > toc_level or not title or (title, page) in seen:
            continue
        seen.add((title, page))
        entries.append({"title": title, "level": int(lvl), "pageStart": page})
    entries.sort(key=lambda e: e["pageStart"])
    # Nhieu muc cung trang bat dau: giu muc dau (tranh muc rong 0 trang)
    deduped = []
    for e in entries:
        if deduped and deduped[-1]["pageStart"] == e["pageStart"]:
            continue
        deduped.append(e)
    entries = deduped
    if len(entries) < 2:  # khong co TOC / TOC qua ngheo -> chia cum trang
        return [{"title": f"Trang {s}–{min(s + chunk_pages - 1, total_pages)}",
                 "level": 1, "pageStart": s,
                 "pageEnd": min(s + chunk_pages - 1, total_pages)}
                for s in range(1, total_pages + 1, chunk_pages)]
    if entries[0]["pageStart"] > 1:
        entries.insert(0, {"title": "Mở đầu", "level": 1, "pageStart": 1})
    for i, e in enumerate(entries):
        e["pageEnd"] = (entries[i + 1]["pageStart"] - 1
                        if i + 1 < len(entries) else total_pages)
    ranges = [e for e in entries if e["pageEnd"] >= e["pageStart"]]
    return _split_long_sections(ranges, toc, content_headings, max_section_pages)


# ------------------------------------------------------------------ tim tai lieu
def discover_documents(project_root: Path, sync_config: Path | None) -> list[dict]:
    """Uu tien manuals_manifest.json cua muse-3 (giu nguyen doc_id/group/path_url
    de 2 he thong khop nhau); khong co thi quet Manuals/{Engineering,SSQA,SOP}."""
    manifest_path = project_root / "manuals_manifest.json"
    if manifest_path.is_file():
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        docs = []
        for d in manifest.get("documents", []):
            rel = unquote((d.get("path_url") or d.get("path") or "").lstrip("./"))
            docs.append({**d, "_abs": project_root / rel})
        return docs
    groups = dict(DEFAULT_GROUPS)
    if sync_config and sync_config.is_file():
        cfg = json.loads(sync_config.read_text(encoding="utf-8"))
        for key, folder in (cfg.get("groups") or {}).items():
            label = groups.get(key, (folder, key))[1]
            groups[key] = (folder, label)
    docs = []
    for group, (folder, label) in groups.items():
        for pdf in sorted((project_root / folder).glob("*.pdf")):
            docs.append({
                "id": f"{group}-{slugify(pdf.stem)}", "code": "", "title": pdf.stem,
                "group": group, "group_label": label, "filename": pdf.name,
                "path": f"./{folder}/{pdf.name}",
                "path_url": "./" + quote(f"{folder}/{pdf.name}"),
                "_abs": pdf})
    return docs


# ------------------------------------------------------------------ trich 1 trang
_CAPTION_RE = re.compile(r"^(figure|fig\.|table|hình|bảng|sơ đồ|luu do|lưu đồ)\b",
                         re.IGNORECASE)
_LIST_RE = re.compile(r"^([•·▪\-*]|\d+[.)]|[a-z][.)])\s+")


def _page_lines(page):
    """[(bbox, text, max_font_size, bold)] tu get_text('dict')."""
    out = []
    for block in page.get_text("dict").get("blocks", []):
        if block.get("type") != 0:
            continue
        for line in block.get("lines", []):
            spans = line.get("spans", [])
            text = "".join(s.get("text", "") for s in spans).strip()
            if not text:
                continue
            out.append((tuple(line["bbox"]), text,
                        max((s.get("size", 0) for s in spans), default=0),
                        any("bold" in (s.get("font", "").lower()) for s in spans)))
    return sorted(out, key=lambda x: (round(x[0][1] / 4), x[0][0]))


def extract_page(page, page_no: int, doc_id: str, diagrams_dir: Path,
                 diagrams_rel: str, edge_keys: set[str], body_font: float,
                 no_tables: bool = False) -> dict:
    """Tra {blocks, search_text, kinds, is_empty}. Block sap theo y tren trang."""
    page_rect = tuple(page.rect)
    page_area = rect_area(page_rect) or 1.0
    height = page_rect[3] - page_rect[1]

    # --- bang bieu (chi goi find_tables khi vung than bai co net ve >= 4)
    raw_drawings = []
    try:
        raw_drawings = page.get_drawings()
    except Exception:
        raw_drawings = []

    body_drawing_count = sum(
        1 for d in raw_drawings
        if d["rect"][3] >= page_rect[1] + 0.12 * height
        and d["rect"][1] <= page_rect[3] - 0.10 * height
    )

    def _is_header_banner_row(row: list[str]) -> bool:
        joined = normalize_text(" ".join(row))
        if not joined:
            return True
        if re.search(r"\bPage\s*\d+\s*-\s*\d+\b", joined, re.I) or re.search(r"\bIss\s*\d+\s*/\s*Rev\s*\d+", joined, re.I):
            return True
        if re.match(r"^\d{1,2}\s+[A-Za-z]{3}\s+\d{4}$", joined):
            return True
        return False

    def _is_toc_table(rows_in: list[list[str]]) -> bool:
        if len(rows_in) < 4:
            return False
        hits = 0
        for r in rows_in:
            cells = [c.strip() for c in r if c and c.strip()]
            if len(cells) < 2:
                continue
            last = cells[-1]
            body_txt = " ".join(cells[:-1])
            if re.match(r"^\d{1,4}(?:-\d{1,4})?$", last) and (
                re.match(r"^\d+\.\d+", body_txt)
                or re.match(r"^(?:chapter|section|part|appendix|mục|chương|phụ lục)\b", body_txt, re.I)
                or "..." in body_txt
            ):
                hits += 1
        return hits / len(rows_in) >= 0.65

    skipped_header_rects = []
    tables = []
    if not no_tables and body_drawing_count >= 4:
        try:
            for tab in page.find_tables().tables:
                tb = tuple(tab.bbox)
                if tb[3] < page_rect[1] + 0.16 * height or tb[1] > page_rect[3] - 0.12 * height:
                    skipped_header_rects.append(tb)
                    continue  # bo hop header/footer lap lai tren moi trang
                rows = [[clean_cell(c) for c in row] for row in tab.extract()]
                rows = [r for r in rows if any(r)]
                while rows and _is_header_banner_row(rows[0]):
                    rows.pop(0)
                if len(rows) >= 2 and max(len(r) for r in rows) >= 2 and not _is_toc_table(rows):
                    tables.append((tb, rows))
        except Exception:
            tables = []  # PDF loi / PyMuPDF cu: van lay text thuong
    table_rects = [t[0] for t in tables]

    # --- anh nhung + net ve vector ngoai bang -> phat hien so do
    width = page_rect[2] - page_rect[0]
    image_rects = []
    try:
        for info in page.get_image_info():
            r = tuple(info["bbox"])
            if r[3] < page_rect[1] + 0.12 * height and rect_area(r) / page_area < 0.05:
                continue  # bo logo o header
            if rect_area(r) / page_area >= 0.015:  # bo icon nho
                image_rects.append(r)
    except Exception:
        pass
    drawing_rects = []
    try:
        for d in raw_drawings:
            r = tuple(d["rect"])
            rw, rh = r[2] - r[0], r[3] - r[1]
            if rw < 12 or rh < 10:
                continue  # bo duong ke ngang/doc mong va cham nho
            if r[3] < page_rect[1] + 0.12 * height or r[1] > page_rect[3] - 0.10 * height:
                continue  # bo khung header/footer lap lai
            if rw > 0.85 * width and rh > 0.70 * height:
                continue  # bo khung vien ngoai ca trang
            if d.get("color") is None and d.get("fill") in ((1.0, 1.0, 1.0), None):
                continue  # bo khung nen trang boc dong chu Word
            if rh <= 22 and rw > 120 and d.get("color") is None:
                continue  # bo vung to nen 1 dong chu
            if any(overlap_ratio(r, tr) > 0.6 for tr in table_rects):
                continue  # duong ke bang, khong phai so do
            drawing_rects.append(r)
    except Exception:
        pass
    image_ratio = sum(rect_area(r) for r in image_rects) / page_area
    drawing_union = union_rect(drawing_rects)
    drawing_ratio = rect_area(drawing_union) / page_area if drawing_union else 0.0
    long_prose_count = sum(1 for _, txt, _, _ in _page_lines(page) if len(txt) >= 55)
    has_diagram = (
        image_ratio >= DIAGRAM_MIN_IMAGE_RATIO
        or (len(drawing_rects) >= 8 and drawing_ratio >= 0.10 and long_prose_count < 8)
        or (image_ratio >= 0.03 and len(drawing_rects) >= 6)
    )
    diagram_rect = None
    if has_diagram:
        parts = list(image_rects)
        if len(drawing_rects) >= 6 and drawing_union:
            parts.append(drawing_union)
        diagram_rect = expand_rect(union_rect(parts), 12, page_rect)

    # --- dong text: loai header/footer, text trong bang, text trong so do
    visible, diagram_texts, search_parts = [], [], []
    for bbox, text, size, bold in _page_lines(page):
        y0, y1 = bbox[1] - page_rect[1], bbox[3] - page_rect[1]
        at_edge = y0 < HEADER_BAND * height or y1 > (1 - HEADER_BAND) * height
        if at_edge and header_footer_key(text) in edge_keys:
            continue
        if any(overlap_ratio(bbox, sr) > 0.4 for sr in skipped_header_rects):
            continue  # bo text nam trong hop header/footer da loai
        search_parts.append(text)  # moi text that deu vao chi muc tim kiem
        if any(overlap_ratio(bbox, tr) > 0.6 for tr in table_rects):
            continue  # da nam trong rows cua bang
        if (diagram_rect and overlap_ratio(bbox, diagram_rect) > 0.6
                and not _CAPTION_RE.match(text)):
            diagram_texts.append(text)  # nhan trong so do: an khoi doan van,
            continue                    # nhung da co trong search_parts
        is_heading = is_heading_text(text, size, bold, body_font)
        kind = "heading" if is_heading else ("list" if _LIST_RE.match(text) else "paragraph")
        visible.append((bbox[1], {"type": kind, "text": text, "page": page_no}))

    blocks = list(visible)
    for bbox, rows in tables:
        blocks.append((bbox[1], {"type": "table", "page": page_no, "rows": rows}))
        search_parts.extend(c for row in rows for c in row if c)

    if has_diagram and diagram_rect:
        diagrams_dir.mkdir(parents=True, exist_ok=True)
        name = f"{doc_id}_p{page_no:04d}.png"
        w_pt = diagram_rect[2] - diagram_rect[0]
        zoom = min(2.5, MAX_DIAGRAM_PX / w_pt) if w_pt else 2.0
        import fitz  # chi can khi render anh
        pix = page.get_pixmap(matrix=fitz.Matrix(zoom, zoom),
                              clip=fitz.Rect(*diagram_rect), alpha=False)
        pix.save(diagrams_dir / name)
        blocks.append((diagram_rect[1], {
            "type": "diagram", "page": page_no,
            "src": f"./{diagrams_rel}/{name}",
            "alt": f"Sơ đồ trang {page_no}",
            "width": pix.width, "height": pix.height,
            # Text that trong so do: frontend dung de highlight/giai thich,
            # va da nam trong searchText cua muc + chi muc tim kiem.
            "searchText": normalize_text(" ".join(diagram_texts)),
        }))

    blocks.sort(key=lambda x: x[0])
    kinds = sorted({b["type"] for _, b in blocks if b["type"] in ("table", "diagram")})
    return {"blocks": [b for _, b in blocks],
            "search_text": normalize_text(" ".join(search_parts)),
            "kinds": kinds, "is_empty": not search_parts}


# ------------------------------------------------------------------ trich 1 tai lieu
def extract_document(fitz, doc: dict, project_root: Path, data_dir: Path,
                     diagrams_dir: Path, diagrams_rel: str,
                     toc_level: int, chunk_pages: int, force: bool,
                     no_tables: bool = False) -> dict | None:
    src: Path = doc["_abs"]
    if not src.is_file():
        print(f"  ! Khong thay file: {src}")
        return None
    out_path = data_dir / f"{doc['id']}.json"
    fp = fingerprint(src)
    if not force and out_path.is_file():
        try:
            old = json.loads(out_path.read_text(encoding="utf-8"))
            if old.get("source_fingerprint") == fp:
                print(f"  = Bo qua (chua doi): {doc['id']}")
                return old
        except Exception:
            pass

    with fitz.open(src) as pdf:
        toc = [[int(l), str(t), int(p)] for l, t, p in pdf.get_toc(simple=True)]
        total = pdf.page_count
        # Pass 1: dong mep trang (header/footer) + co chu than bai
        edge_lines, font_sizes = [], []
        for i in range(total):
            page = pdf.load_page(i)
            h = page.rect.height
            lines = _page_lines(page)
            edge_lines.append([t for bbox, t, _, _ in lines
                               if bbox[1] - page.rect.y0 < HEADER_BAND * h
                               or bbox[3] - page.rect.y0 > (1 - HEADER_BAND) * h])
            font_sizes.extend(s for _, t, s, _ in lines if len(t) > 40 and s)
        edge_keys = repeated_edge_lines(edge_lines)
        body_font = statistics.median(font_sizes) if font_sizes else 0

        # Pass 1b: de muc X.Y trong noi dung de tach chuong dai khi TOC chi co cap 1 (MOPM).
        content_headings = []
        for i in range(total):
            for _bbox, text, size, bold in _page_lines(pdf.load_page(i)):
                nt = normalize_text(text)
                if _NUMBERED_HEADING_RE.match(nt) and is_heading_text(text, size, bold, body_font):
                    content_headings.append((nt, i + 1))
                    break

        ranges = section_ranges(toc, total, toc_level, chunk_pages, content_headings=content_headings)
        ranges, admin_ranges = filter_admin_sections(ranges)
        admin_pages = [p for r in admin_ranges for p in range(r["pageStart"], r["pageEnd"] + 1)]
        sections = []
        for idx, r in enumerate(ranges):
            sections.append({
                **r,
                "id": f"s{idx + 1}",
                "blocks": [],
                "_search": [],
                "_skip": is_skippable_front_matter(r["title"]),
            })
        page_index, empty_pages = [], []
        n_tables = n_diagrams = 0
        for i in range(total):
            page_no = i + 1
            if page_no in admin_pages:
                continue
            section = next((s for s in sections
                            if s["pageStart"] <= page_no <= s["pageEnd"]), None)
            if section is None or section["_skip"]:
                continue
            result = extract_page(pdf.load_page(i), page_no, doc["id"],
                                  diagrams_dir, diagrams_rel, edge_keys, body_font,
                                  no_tables=no_tables)
            section["blocks"].extend(result["blocks"])
            section["_search"].append(result["search_text"])
            n_tables += sum(1 for b in result["blocks"] if b["type"] == "table")
            n_diagrams += sum(1 for b in result["blocks"] if b["type"] == "diagram")
            if result["is_empty"]:
                empty_pages.append(page_no)
            page_index.append({"d": doc["id"], "p": page_no, "c": section["title"],
                               "s": section["id"], "t": result["search_text"],
                               **({"kinds": result["kinds"]} if result["kinds"] else {})})

    kept_sections = []
    for s in sections:
        if s.pop("_skip", False):
            continue
        s["searchText"] = normalize_text(" ".join(s.pop("_search")))
        if s["blocks"] or s["searchText"]:
            kept_sections.append(s)
    sections = kept_sections
    data = {
        "version": 1, "doc_id": doc["id"], "code": doc.get("code", ""),
        "title": doc.get("title", src.stem), "group": doc.get("group", ""),
        "group_label": doc.get("group_label", ""), "path_url": doc.get("path_url", ""),
        "pages": total, "source_fingerprint": fp,
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "sections": sections,
        "stats": {"tables": n_tables, "diagrams": n_diagrams,
                  "empty_text_pages": empty_pages,
                  "admin_pages": admin_pages,
                  "headings": sum(1 for sec in sections for b in sec["blocks"]
                                  if b["type"] == "heading")},
        "_page_index": page_index,  # tach ra chi muc, khong ghi vao file muc
    }
    data_dir.mkdir(parents=True, exist_ok=True)
    to_write = {k: v for k, v in data.items() if k != "_page_index"}
    tmp = out_path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(to_write, ensure_ascii=False, separators=(",", ":")),
                   encoding="utf-8")
    tmp.replace(out_path)
    print(f"  [{doc.get('group','')}] {doc['id']}: {total} trang, "
          f"{len(sections)} muc, {n_tables} bang, {n_diagrams} so do"
          + (f", {len(empty_pages)} trang trong text (scan? can OCR)" if empty_pages else ""))
    return data


def page_index_from_data(data: dict) -> list[dict]:
    """Dung lai chi muc tung trang tu manuals_data/<id>.json da co (khi bo qua
    file chua doi), giu dung so trang + text bang/so do nhu lan trich dau."""
    pages: dict[int, dict] = {}
    for section in data.get("sections", []):
        for block in section.get("blocks", []):
            entry = pages.setdefault(block["page"], {
                "d": data["doc_id"], "p": block["page"], "c": section["title"],
                "s": section["id"], "_parts": [], "_kinds": set()})
            if block["type"] == "table":
                entry["_parts"].extend(c for row in block["rows"] for c in row if c)
                entry["_kinds"].add("table")
            elif block["type"] == "diagram":
                entry["_parts"].append(block.get("searchText", ""))
                entry["_kinds"].add("diagram")
            else:
                entry["_parts"].append(block.get("text", ""))
    out = []
    for page_no in sorted(pages):
        e = pages[page_no]
        kinds = sorted(e.pop("_kinds"))
        e["t"] = normalize_text(" ".join(e.pop("_parts")))
        if kinds:
            e["kinds"] = kinds
        out.append(e)
    return out


def _worker_extract(task: tuple) -> tuple[str, dict | None, str | None]:
    doc, project_root_str, data_dir_str, diagrams_dir_str, diagrams_rel, toc_level, chunk_pages, force, no_tables = task
    try:
        import fitz
        data = extract_document(
            fitz, doc, Path(project_root_str), Path(data_dir_str),
            Path(diagrams_dir_str), diagrams_rel, toc_level, chunk_pages, force,
            no_tables=no_tables,
        )
        return doc["id"], data, None
    except Exception as exc:
        return doc["id"], None, str(exc)


def build(project_root: Path, sync_config: Path | None, only: str, force: bool,
          toc_level: int, chunk_pages: int, update_search_index: bool,
          no_tables: bool = False) -> int:
    try:
        import fitz
    except ImportError:
        print("LOI: chua co PyMuPDF. Chay:  pip install -U PyMuPDF", file=sys.stderr)
        return 2
    if not hasattr(fitz.Page, "find_tables"):
        print("CANH BAO: PyMuPDF qua cu, khong co find_tables() -> bang se thanh "
              "text thuong. Nen: pip install -U PyMuPDF", file=sys.stderr)
    docs = discover_documents(project_root, sync_config)
    if only:
        docs = [d for d in docs if only.lower() in d["id"].lower()
                or only.lower() in d.get("title", "").lower()]
    if not docs:
        print("Khong tim thay tai lieu nao (kiem tra manuals_manifest.json / Manuals/).",
              file=sys.stderr)
        return 1
    data_dir = project_root / "manuals_data"
    diagrams_rel = "Manuals/Diagrams"
    all_pages, done, failed = [], 0, []
    if len(docs) > 1:
        from concurrent.futures import ProcessPoolExecutor
        import os
        workers = min(3, os.cpu_count() or 2, len(docs))
        # Chay cac file nho/vua truoc de tranh 3 file MEL/AMP lon chiem het RAM cung luc
        sorted_docs = sorted(docs, key=lambda d: d.get("pages", 0))
        tasks = [
            (doc, str(project_root), str(data_dir), str(project_root / diagrams_rel),
             diagrams_rel, toc_level, chunk_pages, force, no_tables)
            for doc in sorted_docs
        ]
        try:
            with ProcessPoolExecutor(max_workers=workers) as pool:
                for doc_id, data, err in pool.map(_worker_extract, tasks):
                    if err:
                        print(f"  ! Loi {doc_id}: {err}")
                    if data is None:
                        failed.append(doc_id)
                        continue
                    done += 1
                    if "_page_index" in data:
                        all_pages.extend(data["_page_index"])
                    else:
                        all_pages.extend(page_index_from_data(data))
        except Exception as pool_exc:
            print(f"  ! Pool bi gian doan ({pool_exc}), chuyen sang chay tuan tu cac file con lai...")
            done_ids = {p.stem for p in data_dir.glob("*.json")}
            all_pages, done, failed = [], 0, []
            for doc in sorted_docs:
                try:
                    data = extract_document(fitz, doc, project_root, data_dir,
                                            project_root / diagrams_rel, diagrams_rel,
                                            toc_level, chunk_pages, False if doc["id"] in done_ids else force)
                except Exception as exc:
                    print(f"  ! Loi {doc['id']}: {exc}")
                    data = None
                if data is None:
                    failed.append(doc["id"])
                    continue
                done += 1
                if "_page_index" in data:
                    all_pages.extend(data["_page_index"])
                else:
                    all_pages.extend(page_index_from_data(data))
    else:
        for doc in docs:
            try:
                data = extract_document(fitz, doc, project_root, data_dir,
                                        project_root / diagrams_rel, diagrams_rel,
                                        toc_level, chunk_pages, force, no_tables=no_tables)
            except Exception as exc:
                print(f"  ! Loi {doc['id']}: {exc}")
                data = None
            if data is None:
                failed.append(doc["id"])
                continue
            done += 1
            if "_page_index" in data:
                all_pages.extend(data["_page_index"])
            else:
                all_pages.extend(page_index_from_data(data))

    generated_at = datetime.now(timezone.utc).isoformat(timespec="seconds")
    rich_index = {
        "version": 1, "generated_at": generated_at,
        "fields": {"d": "document id", "p": "page number, 1-based",
                   "c": "section title", "s": "section id in manuals_data/<d>.json",
                   "t": "normalized text incl. table cells + diagram labels",
                   "kinds": "['table'|'diagram'] when present on page"},
        "pages": all_pages,
    }
    rich_path = project_root / "manuals_rich_search_index.json"
    rich_path.write_text(json.dumps(rich_index, ensure_ascii=False,
                                    separators=(",", ":")), encoding="utf-8")
    print(f"\n=== TONG KET ===\nTai lieu: {done}/{len(docs)} | Trang da index: "
          f"{len(all_pages)} | manuals_data/: {done} file JSON | "
          f"manuals_rich_search_index.json: {rich_path.stat().st_size / 1048576:.2f} MB")
    if update_search_index:
        target = project_root / "manuals_search_index.json"
        backup = project_root / "manuals_search_index.backup.json"
        if target.is_file() and not backup.is_file():
            backup.write_bytes(target.read_bytes())
        target.write_text(json.dumps(rich_index, ensure_ascii=False,
                                     separators=(",", ":")), encoding="utf-8")
        print("Da cap nhat manuals_search_index.json (ban cu: "
              "manuals_search_index.backup.json). Schema d/p/c/t giu nguyen "
              "nen manuals_search.js / Trang chu van chay.")
    if failed:
        print("Loi/khong thay file: " + ", ".join(failed))
    return 0 if done == len(docs) else 1


# ------------------------------------------------------------------ self-test
def self_test() -> int:
    assert normalize_text("mainte-\nnance  manual") == "maintenance manual"
    assert clean_cell(None) == "" and clean_cell(" A  B \n C ") == "A B\nC"
    assert rows_to_html([["<b>", "x&y"], ["1", "2"]]) == (
        "<table><thead><tr><th>&lt;b&gt;</th><th>x&amp;y</th></tr></thead>"
        "<tbody><tr><td>1</td><td>2</td></tr></tbody></table>")
    assert overlap_ratio((0, 0, 10, 10), (0, 0, 20, 20)) == 1.0
    assert overlap_ratio((0, 0, 10, 10), (20, 20, 30, 30)) == 0.0
    # Header/footer lap lai (so trang thay doi van nhan ra), dong noi dung khong bi loai
    edge = [["VietJet Engineering", f"Page {i}"] for i in range(1, 21)]
    keys = repeated_edge_lines(edge)
    assert header_footer_key("Page 12") in keys
    assert header_footer_key("VietJet Engineering") in keys
    assert header_footer_key("Noi dung rieng trang 5") not in keys
    # Chia muc theo TOC + mo dau; khong TOC -> cum 10 trang, bao phu du
    toc = [[1, "Chuong 1", 3], [2, "1.1 Pham vi", 5], [1, "Chuong 2", 20], [3, "sau", 21]]
    secs = section_ranges(toc, 30, toc_level=2)
    assert [(s["title"], s["pageStart"], s["pageEnd"]) for s in secs] == [
        ("Mở đầu", 1, 2), ("Chuong 1", 3, 4), ("1.1 Pham vi", 5, 19),
        ("Chuong 2", 20, 30)]
    chunks = section_ranges([], 25, chunk_pages=10)
    assert [(c["pageStart"], c["pageEnd"]) for c in chunks] == [(1, 10), (11, 20), (21, 25)]
    # Nhan dien so do: anh lon / luu do vector / logo nho thi khong
    assert is_diagram_page(0.30, 0, 0.0)
    assert is_diagram_page(0.0, 120, 0.45)
    assert not is_diagram_page(0.01, 3, 0.02)   # logo + vai duong ke
    assert not is_diagram_page(0.0, 200, 0.05)  # nhieu net nhung phu hep (bang?)
    assert slugify("04 Engineering Manual (Rev.2)") == "04-engineering-manual-rev-2"
    print("self-test OK (normalize, escape bang, header/footer, chia muc TOC/cum, "
          "nhan dien so do)")
    return 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Trich xuat text+bang+so do tu 39 PDF quy trinh")
    ap.add_argument("--project-root", default=str(Path(__file__).resolve().parent))
    ap.add_argument("--sync-config", default="")
    ap.add_argument("--only", default="")
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--toc-level", type=int, default=2)
    ap.add_argument("--chunk-pages", type=int, default=10)
    ap.add_argument("--update-search-index", action="store_true")
    ap.add_argument("--no-tables", action="store_true")
    ap.add_argument("--self-test", action="store_true")
    args = ap.parse_args(argv)
    if args.self_test:
        return self_test()
    root = Path(args.project_root)
    sync = Path(args.sync_config) if args.sync_config else root / "sync_config.json"
    return build(root, sync, args.only, args.force, args.toc_level,
                 args.chunk_pages, args.update_search_index, no_tables=args.no_tables)


if __name__ == "__main__":
    raise SystemExit(main())
