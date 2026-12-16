#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
translate_manuals_vi.py — muse-4, req-muse4-translate-manuals-vi-20261214

Sinh manuals_vi_overlay.json cho 39 quy trinh BoQCATHK: tieu de muc tieng
Viet + tu khoa tieng Viet song song theo docId/sectionId/page, de Tro ly
khong-API (assistant_engine.js) tim dung cau hoi tieng Viet ma khong lam
phinh manuals_search_index.json goc va khong sua trich doan goc.

Chay tren may co du lieu that (VM muse-4 khong co manuals_data/):
    python translate_manuals_vi.py --project-root <thu muc BoQCATHK>
Doc: manuals_manifest.json (neu co), manuals_data/*.json (sections[].title),
     manuals_search_index.json (pages: d/p/c/s/t).
Ghi: manuals_vi_overlay.json + manuals_vi_untranslated.json (tieu de con
     nhieu tu Anh chua dich duoc, de nguoi ra soat — khong bia ban dich).
Kiem tra logic khong can du lieu that:
    python translate_manuals_vi.py --self-test

Nguyen tac dich:
- Thuat ngu chuan VAR moi (TT 51/2026/TT-BXD) / MME / ICAO trong GLOSSARY;
  viet tat pho bien (ADD, MEL, CRS, Techlog, EDTO, RII...) giu nguyen kem
  ban Viet de tim bang ca hai cach deu trung.
- Tieu de: thay cum dai nhat truoc (longest-match), giu so muc X.Y va
  viet tat; tu Anh chua co trong tu dien thi giu nguyen va danh dau
  needs_review, tuyet doi khong doan dich.
- Tu khoa trang/muc: chi sinh khi thuat ngu Anh that su xuat hien trong
  tieu de/noi dung trang do; gioi han so tu khoa de overlay gon cho
  dien thoai/GitHub Pages (thong ke dung luong + gzip in ra khi chay).
"""
from __future__ import annotations

import argparse
import gzip
import json
import re
import sys
import unicodedata
from pathlib import Path

# ---------------------------------------------------------------- tu dien
# EN (lowercase) -> VI chuan nganh. Viet tat giu nguyen trong ngoac o ban
# dich tieu de; tu khoa sinh ra gom ca ban Viet lan viet tat.
GLOSSARY: dict[str, str] = {
    # Thuat ngu request neu ro (VAR moi / MME / ICAO)
    "major modification": "thay đổi thiết kế lớn",
    "major repair": "sửa chữa lớn",
    "minor modification": "thay đổi thiết kế nhỏ",
    "minor repair": "sửa chữa nhỏ",
    "acceptable deferred defect": "hỏng hóc được phép trì hoãn (ADD)",
    "deferred defect": "hỏng hóc trì hoãn (ADD)",
    "technical log": "nhật ký kỹ thuật (Techlog)",
    "technical logbook": "sổ nhật ký kỹ thuật (Techlog)",
    "electronic technical logbook": "sổ nhật ký kỹ thuật điện tử (ETLB)",
    "certifying staff": "nhân viên xác nhận hoàn thành bảo dưỡng",
    "certificate of release to service":
        "giấy chứng nhận cho phép đưa tàu bay vào khai thác sau bảo dưỡng (CRS)",
    "release to service": "cho phép đưa vào khai thác sau bảo dưỡng (CRS)",
    "required inspection item": "hạng mục phải kiểm tra tăng cường (RII)",
    "life limited part": "thiết bị có thọ mệnh (LLP)",
    "life-limited part": "thiết bị có thọ mệnh (LLP)",
    "suspected unapproved part": "phụ tùng nghi ngờ nguồn gốc (SUP)",
    "line maintenance": "bảo dưỡng ngoại trường",
    "base maintenance": "bảo dưỡng nội trường",
    "minimum equipment list": "danh mục thiết bị tối thiểu (MEL)",
    "configuration deviation list": "danh mục sai lệch cấu hình (CDL)",
    "extended diversion time operations": "khai thác tầm bay xa (EDTO)",
    # To chuc / he thong
    "maintenance organisation": "tổ chức bảo dưỡng",
    "maintenance organization": "tổ chức bảo dưỡng",
    "maintenance organisation procedures manual":
        "sổ tay quy trình tổ chức bảo dưỡng (MOPM)",
    "maintenance organization procedures manual":
        "sổ tay quy trình tổ chức bảo dưỡng (MOPM)",
    "maintenance management exposition": "tài liệu giải trình quản lý bảo dưỡng (MME)",
    "line maintenance manual": "sổ tay bảo dưỡng ngoại trường (LMM)",
    "quality manual": "sổ tay chất lượng (QM)",
    "safety management system manual": "sổ tay hệ thống quản lý an toàn (SMSM)",
    "safety management system": "hệ thống quản lý an toàn (SMS)",
    "quality management system": "hệ thống quản lý chất lượng (QMS)",
    "aircraft maintenance programme": "chương trình bảo dưỡng tàu bay (AMP)",
    "aircraft maintenance program": "chương trình bảo dưỡng tàu bay (AMP)",
    "seasonal aircraft maintenance program": "chương trình bảo dưỡng tàu bay theo mùa",
    "emergency medical kit": "bộ dụng cụ y tế khẩn cấp (EMK)",
    "first aid kit": "bộ sơ cứu (FAK)",
    "prevention and control of floods and storms procedure":
        "quy trình phòng chống bão lụt",
    "floods and storms": "bão lụt",
    "supplier evaluation": "đánh giá nhà cung cấp",
    "duplicate inspection": "kiểm tra kép",
    "training record": "hồ sơ đào tạo",
    "training records": "hồ sơ đào tạo",
    "training effectiveness": "hiệu quả đào tạo",
    "electrostatic": "tĩnh điện",
    "wet lease": "cho thuê ướt",
    "repair control": "kiểm soát sửa chữa",
    "aircraft on ground": "tàu bay nằm đất (AOG)",
    # Cong viec bao duong
    "scheduled maintenance": "bảo dưỡng định kỳ",
    "unscheduled maintenance": "bảo dưỡng không định kỳ",
    "preventive maintenance": "bảo dưỡng phòng ngừa",
    "corrective action": "hành động khắc phục",
    "root cause": "nguyên nhân gốc",
    "troubleshooting": "xử lý sự cố kỹ thuật",
    "fault isolation": "cô lập hỏng hóc",
    "airworthiness directive": "chỉ lệnh đủ điều kiện bay (AD)",
    "service bulletin": "thông báo kỹ thuật (SB)",
    "engineering order": "lệnh kỹ thuật (EO)",
    "work order": "phiếu công việc (WO)",
    "task card": "thẻ công việc",
    "job card": "thẻ công việc",
    "component": "thiết bị/thành phần",
    "spare part": "phụ tùng",
    "tooling": "dụng cụ",
    "calibration": "hiệu chuẩn",
    "shelf life": "thời hạn lưu kho",
    "storage": "lưu kho/bảo quản",
    "receiving inspection": "kiểm tra tiếp nhận",
    "incoming inspection": "kiểm tra đầu vào",
    "supplier": "nhà cung cấp",
    "subcontractor": "nhà thầu phụ",
    "vendor": "nhà cung cấp",
    "audit": "đánh giá/kiểm toán",
    "finding": "phát hiện sai lệch",
    "occurrence reporting": "báo cáo sự cố/sự việc",
    "incident": "sự cố",
    "accident": "tai nạn",
    "hazard": "mối nguy",
    "risk assessment": "đánh giá rủi ro",
    "human factors": "yếu tố con người",
    "training": "đào tạo",
    "competence": "năng lực",
    "authorization": "phê chuẩn/ủy quyền",
    "authorisation": "phê chuẩn/ủy quyền",
    "approval": "phê duyệt",
    "extension": "gia hạn",
    "deferral": "trì hoãn",
    "rectification": "khắc phục",
    "defect": "hỏng hóc/khuyết tật",
    "damage": "hư hỏng",
    "corrosion": "ăn mòn",
    "crack": "vết nứt",
    "leak": "rò rỉ",
    "inspection": "kiểm tra",
    "check": "kiểm tra",
    "test": "kiểm định/thử nghiệm",
    "repair": "sửa chữa",
    "overhaul": "đại tu",
    "replacement": "thay thế",
    "removal": "tháo",
    "installation": "lắp đặt",
    "servicing": "phục vụ bảo dưỡng",
    "fuel": "nhiên liệu",
    "engine": "động cơ",
    "landing gear": "càng đáp",
    "wheel": "bánh xe",
    "brake": "phanh",
    "tyre": "lốp",
    "tire": "lốp",
    "hydraulic": "thủy lực",
    "pneumatic": "khí nén",
    "electrical": "điện",
    "avionics": "điện tử hàng không",
    "structure": "kết cấu",
    "fuselage": "thân tàu bay",
    "wing": "cánh",
    "cabin": "khoang hành khách",
    "cargo": "hàng hóa",
    "dispatch": "điều phái/phóng tàu",
    "turnaround": "quay vòng tàu bay",
    "transit check": "kiểm tra transit",
    "daily check": "kiểm tra hàng ngày",
    "weekly check": "kiểm tra hàng tuần",
    "pre-flight check": "kiểm tra trước chuyến bay",
    "record": "hồ sơ",
    "retention": "lưu trữ",
    "archive": "lưu trữ",
    "document control": "kiểm soát tài liệu",
    "revision": "sửa đổi/phiên bản",
    "effective pages": "trang hiệu lực",
    "distribution list": "danh sách phân phối",
    "table of contents": "mục lục",
    "definitions": "định nghĩa",
    "abbreviations": "viết tắt",
    "responsibility": "trách nhiệm",
    "procedure": "quy trình",
    "policy": "chính sách",
    "organisation": "tổ chức",
    "organization": "tổ chức",
    "management": "quản lý",
    "personnel": "nhân viên",
    "staff": "nhân viên",
    "safety": "an toàn",
    "quality": "chất lượng",
    "maintenance": "bảo dưỡng",
    "aircraft": "tàu bay",
    "manual": "sổ tay",
    "exposition": "tài liệu giải trình",
    "programme": "chương trình",
    "program": "chương trình",
    "planning": "kế hoạch",
    "control": "kiểm soát",
    "report": "báo cáo",
    "reporting": "báo cáo",
    "general": "quy định chung",
    "introduction": "giới thiệu",
    "scope": "phạm vi",
    "purpose": "mục đích",
    "reference": "tài liệu tham chiếu",
    "appendix": "phụ lục",
    "form": "mẫu biểu",
    "certificate": "giấy chứng nhận",
    "licence": "giấy phép",
    "license": "giấy phép",
    "rating": "năng định",
    "type rating": "năng định loại tàu bay",
    "continuing airworthiness": "duy trì đủ điều kiện bay",
    "airworthiness": "đủ điều kiện bay",
    "operator": "người khai thác",
    "owner": "chủ sở hữu",
    "lessor": "bên cho thuê",
    "contract": "hợp đồng",
    "facility": "cơ sở vật chất",
    "hangar": "nhà chứa tàu bay (hangar)",
    "workshop": "xưởng",
    "environment": "môi trường",
    "health": "sức khỏe",
    "security": "an ninh",
    "emergency": "khẩn cấp",
    "fire": "cháy",
    "flood": "lũ lụt",
    "storm": "bão",
    "corporate commitment": "cam kết của lãnh đạo",
    "safety and quality policy": "chính sách an toàn và chất lượng",
    "accountable manager": "người chịu trách nhiệm cao nhất",
    "nominated person": "người được chỉ định",
    "post holder": "người giữ chức vụ được phê chuẩn",
    "commitment": "cam kết",
    "corporate": "doanh nghiệp",
    "entries": "nội dung ghi",
    "entry": "nội dung ghi",
}

ABBREV_KEEP = {"ADD", "MEL", "CDL", "CRS", "RII", "LLP", "SUP", "EDTO",
               "ETLB", "Techlog", "AMP", "MME", "MOPM", "LMM", "QM", "SMSM",
               "SMS", "QMS", "AD", "SB", "EO", "WO", "EMK", "FAK", "TPM",
               "DAP", "RCPM", "AMCP", "COC", "LSW", "SPO", "EHMS", "SOP",
               "AMO", "CAAT", "CAAV", "ICAO", "VAR", "IOSA", "ISM"}

# 39 quy trinh: docId lay tu DOC_ALIASES cua assistant_engine.js (muse-2).
SEED_DOCS: dict[str, tuple[str, list[str]]] = {
    "engineering-lmm-iss02rev16-03jun2026":
        ("Sổ tay bảo dưỡng ngoại trường (LMM)",
         ["bảo dưỡng ngoại trường", "nhật ký kỹ thuật (Techlog)", "ADD", "MEL"]),
    "engineering-mme-iss05rev13-tr02-01dec2026":
        ("Tài liệu giải trình quản lý bảo dưỡng (MME)",
         ["quản lý bảo dưỡng", "thay đổi thiết kế lớn", "CRS", "RII"]),
    "engineering-mopm-iss04rev08-tr03-08jun2026":
        ("Sổ tay quy trình tổ chức bảo dưỡng (MOPM)",
         ["tổ chức bảo dưỡng", "nhân viên xác nhận hoàn thành bảo dưỡng",
          "hỏng hóc được phép trì hoãn (ADD)", "nhà cung cấp"]),
    "engineering-caat-mopm-supplement-iss04rev00-19may2026":
        ("Phụ lục MOPM theo CAAT (CAAT MOPM Supplement)", ["MOPM", "CAAT"]),
    "engineering-dap-iss02rev02-29apr2026": ("DAP", ["DAP"]),
    "engineering-tpm-iss04rev05-26sep2025":
        ("Sổ tay đào tạo (TPM)", ["đào tạo", "năng lực", "TPM"]),
    "engineering-etlb-manual-iss01rev02-07may2026":
        ("Sổ tay sổ nhật ký kỹ thuật điện tử (ETLB)",
         ["nhật ký kỹ thuật điện tử (ETLB)", "Techlog"]),
    "engineering-rcpm-iss02rev05-15nov2025": ("RCPM", ["RCPM"]),
    "engineering-amo-sms-iss01rev02-10aug2026":
        ("Hệ thống quản lý an toàn tổ chức bảo dưỡng (AMO SMS)",
         ["quản lý an toàn", "SMS", "báo cáo sự cố"]),
    "engineering-amcp-iss01rev01-29may2023": ("AMCP", ["AMCP"]),
    "engineering-coc-iss01rev00-15oct2026": ("COC", ["COC"]),
    "engineering-lsw-iss01rev07-28oct2026": ("LSW", ["LSW"]),
    "engineering-spo-iss01rev00-01jan2027": ("SPO", ["SPO"]),
    "engineering-emk-fak-storage-usage-iss04rev01-15nov2025":
        ("Lưu kho và sử dụng bộ dụng cụ y tế khẩn cấp / bộ sơ cứu (EMK/FAK)",
         ["dụng cụ y tế khẩn cấp (EMK)", "bộ sơ cứu (FAK)", "lưu kho"]),
    "engineering-a320f-amp-iss04rev43-18nov2026":
        ("Chương trình bảo dưỡng tàu bay A320F (AMP)", ["chương trình bảo dưỡng", "A320F", "AMP"]),
    "engineering-a330f-amp-iss01rev12-04may2026":
        ("Chương trình bảo dưỡng tàu bay A330F (AMP)", ["chương trình bảo dưỡng", "A330F", "AMP"]),
    "engineering-a320f-mel-16-oct-2026-temp-08dec26":
        ("Danh mục thiết bị tối thiểu A320F (MEL)",
         ["danh mục thiết bị tối thiểu (MEL)", "hỏng hóc được phép trì hoãn (ADD)", "A320F"]),
    "engineering-a330-mel-15sep2026":
        ("Danh mục thiết bị tối thiểu A330 (MEL)",
         ["danh mục thiết bị tối thiểu (MEL)", "hỏng hóc được phép trì hoãn (ADD)", "A330"]),
    "engineering-a320f-seasonal-aircraft-maintenance-program-iss01rev00-01oct2024":
        ("Chương trình bảo dưỡng tàu bay A320F theo mùa",
         ["bảo dưỡng theo mùa", "A320F"]),
    "engineering-preventionandcontroloffloodsandstormsprocedure-iss01rev00-jul2015":
        ("Quy trình phòng chống bão lụt", ["phòng chống bão lụt", "phòng chống bão lũ", "bão", "lũ lụt"]),
    "ssqa-qm-iss06rev05-22sep2026":
        ("Sổ tay chất lượng (QM)", ["chất lượng", "đánh giá/kiểm toán", "QM"]),
    "ssqa-smsm-iss04rev07-29apr2026":
        ("Sổ tay hệ thống quản lý an toàn (SMSM)",
         ["quản lý an toàn", "đánh giá rủi ro", "SMSM"]),
    "ssqa-ehms-iss01rev02-01aug2026": ("EHMS", ["EHMS", "môi trường", "sức khỏe"]),
}
for _sop_id, _sop_code in [
    ("sop-vjc-amo-sop-001-line-maintenance-sop-iss01rev05-28jul2026", "VJC-AMO-SOP-001"),
    ("sop-vjc-amo-sop-002-workshop-sop-iss01rev03-20jul2026", "VJC-AMO-SOP-002"),
    ("sop-vjc-amo-sop-005-store-sop-iss03rev00-20nov2026", "VJC-AMO-SOP-005"),
    ("sop-vjc-amo-sop-006-ndt-sop-iss03rev03-11may2026", "VJC-AMO-SOP-006"),
    ("sop-vjc-amo-sop-008-trainingworkorderissuanceprocedure-iss01rev02-20oct2025", "VJC-AMO-SOP-008"),
    ("sop-vjc-amo-sop-009-base-maintenance-sop-iss02rev02-30apr2026", "VJC-AMO-SOP-009"),
    ("sop-vjc-amo-sop-010-disciplinary-action-procedure-iss01rev00-20may2025", "VJC-AMO-SOP-010"),
    ("sop-vjc-eng-sop-006-interface-procedure-iss02rev01-31jan2023", "VJC-ENG-SOP-006"),
    ("sop-vjc-eng-sop-007-engineeringsop-iss05rev13-18nov2026", "VJC-ENG-SOP-007"),
    ("sop-vjc-eng-sop-014-technicalprojectprocedure-iss02rev04-10oct2026", "VJC-ENG-SOP-014"),
    ("sop-vjc-eng-sop-015-parking-storage-maintenance-procedure-iss02rev00-06feb2024", "VJC-ENG-SOP-015"),
    ("sop-vjc-eng-sop-016-supply-procedure-iss03rev00-18nov2026", "VJC-ENG-SOP-016"),
    ("sop-vjc-eng-sop-018-moc-procedure-iss01rev04-tr02-20may2026", "VJC-ENG-SOP-018"),
    ("sop-vjc-eng-sop-019-maintenancewatchsop-iss01rev00-11oct2022", "VJC-ENG-SOP-019"),
    ("sop-vjc-eng-sop-020-amos-procedure-iss02rev01-01jul2026", "VJC-ENG-SOP-020"),
    ("sop-vjc-eng-sop-022-miss-airbus-sop-iss01rev00-24oct2025", "VJC-ENG-SOP-022"),
]:
    SEED_DOCS[_sop_id] = (f"Quy trình {_sop_code}", [_sop_code, "quy trình"])


def fold(s: str) -> str:
    s = unicodedata.normalize("NFD", s or "")
    s = "".join(c for c in s if unicodedata.category(c) != "Mn")
    return s.replace("đ", "d").replace("Đ", "D").lower()


_TERMS_SORTED = sorted(GLOSSARY, key=len, reverse=True)
_TERM_RES = [(t, re.compile(r"(?<!\w)" + re.escape(t) + r"(?!\w)", re.I))
             for t in _TERMS_SORTED]


def translate_title(title: str) -> tuple[str, bool]:
    """Dich tieu de muc; tra (ban_dich, needs_review).
    Giu so muc dau dong va viet tat; tu Anh con lai >2 tu thuong thi danh
    dau can nguoi ra soat thay vi doan dich."""
    t = re.sub(r"\s+", " ", (title or "")).strip()
    if not t:
        return t, False
    out = t
    for term, rx in _TERM_RES:
        out = rx.sub(GLOSSARY[term], out)
    out = re.sub(r"\((\w+)\)\s*\(\1\)", r"(\1)", out)  # bo (ADD) (ADD)
    out = re.sub(r"(?<!\w)(?:AND|and)(?!\w)", "và", out)
    out = re.sub(r"(?<!\w)(?:OF|of)(?!\w)", "của", out)
    # Viet hoa chu cai dau sau so muc / dau dong, giu nguyen viet tat
    out = re.sub(r"^(\d+(?:\.\d+)*\.?\s+)([a-zà-ỹ])",
                 lambda m: m.group(1) + m.group(2).upper(), out)
    if out[:1].islower():
        out = out[:1].upper() + out[1:]
    vi_words = {fold(w) for v in GLOSSARY.values()
                for w in re.findall(r"[A-Za-zÀ-ỹ]+", v)}
    leftover = [w for w in re.findall(r"[A-Za-z]{3,}", out)
                if w not in ABBREV_KEEP and fold(w) not in vi_words
                and fold(w) == w.lower()
                and w.lower() not in ("vietjet", "airbus", "and", "of", "the", "for", "to", "in", "on")]
    return out, len(leftover) > 2


def keywords_for(text: str, cap: int = 12) -> list[str]:
    """Tu khoa Viet tu thuat ngu Anh that su xuat hien trong text."""
    if not text:
        return []
    found: list[str] = []
    for term, rx in _TERM_RES:
        if rx.search(text):
            vi = GLOSSARY[term]
            if vi not in found:
                found.append(vi)
            if len(found) >= cap:
                break
    return found


def build_overlay(root: Path) -> tuple[dict, list[dict]]:
    docs: dict[str, dict] = {}
    untranslated: list[dict] = []

    def doc_entry(doc_id: str) -> dict:
        if doc_id not in docs:
            seed = SEED_DOCS.get(doc_id)
            docs[doc_id] = {
                "title_vi": seed[0] if seed else "",
                "keywords_vi": list(seed[1]) if seed else [],
                "sections": {}, "sectionsByTitle": {}, "pages": {},
            }
        return docs[doc_id]

    for doc_id in SEED_DOCS:
        doc_entry(doc_id)

    # 1) manuals_data/*.json: tieu de muc + tu khoa theo muc
    data_dir = root / "manuals_data"
    if data_dir.is_dir():
        for path in sorted(data_dir.glob("*.json")):
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
            except Exception:
                continue
            doc_id = data.get("doc_id") or path.stem
            entry = doc_entry(doc_id)
            if data.get("title") and not entry["title_vi"]:
                entry["title_vi"], _ = translate_title(data["title"])
            for sec in data.get("sections", []):
                title_vi, review = translate_title(sec.get("title", ""))
                text = sec.get("searchText") or " ".join(
                    b.get("text", "") for b in sec.get("blocks", [])
                    if isinstance(b, dict))
                kws = keywords_for((sec.get("title", "") + " " + text)[:20000])
                sec_id = sec.get("id", "")
                sec_title = sec.get("title", "")
                entry["sections"][sec_id] = {
                    "title_vi": title_vi, "keywords_vi": kws}
                t_key = re.sub(r"\s+", " ", fold(sec_title)).strip()
                if t_key and t_key not in entry["sectionsByTitle"]:
                    entry["sectionsByTitle"][t_key] = sec_id
                if review:
                    untranslated.append({"docId": doc_id,
                                         "sectionId": sec.get("id", ""),
                                         "title_en": sec.get("title", ""),
                                         "title_vi_partial": title_vi})

    # 2) manuals_search_index.json: tu khoa theo trang (chi trang co
    #    >=2 thuat ngu, cap 8, de overlay gon)
    index_path = root / "manuals_search_index.json"
    if index_path.is_file():
        index = json.loads(index_path.read_text(encoding="utf-8"))
        for pg in index.get("pages", []):
            kws = keywords_for(pg.get("t", ""), cap=8)
            if len(kws) >= 2:
                doc_entry(pg.get("d", ""))["pages"][str(pg.get("p"))] = kws

    overlay = {"version": 1, "lang": "vi",
               "note": "Overlay dich Anh-Viet: title_vi/keywords_vi theo "
                       "docId/sectionId/page; trich doan goc giu nguyen.",
               "docs": docs}
    return overlay, untranslated


def self_test() -> int:
    cases = [
        ("2.1 CORPORATE COMMITMENT OF VIETJET AIR", False),
        ("Major Modification and Major Repair", False),
        ("Acceptable Deferred Defect (ADD) Extension", False),
        ("Technical Log Entries", False),
        ("Certifying Staff Authorization", False),
        ("Line Maintenance and Base Maintenance", False),
        ("Quantum Flux Capacitor Alignment", True),  # chua co tu dien -> review
    ]
    for title, review in cases:
        vi, needs = translate_title(title)
        print(f"  {title!r} -> {vi!r} review={needs}")
        assert needs == review, (title, vi, needs)
    assert "thay đổi thiết kế lớn" in translate_title("Major Modification")[0].lower()
    assert "hỏng hóc được phép trì hoãn (ADD)" in \
        translate_title("Acceptable Deferred Defect")[0].lower().replace("(add)", "(ADD)")
    kws = keywords_for("The technical log entry for a deferred defect "
                       "requires certifying staff release to service.")
    assert any("nhật ký kỹ thuật" in k for k in kws), kws
    assert len(SEED_DOCS) == 39, len(SEED_DOCS)
    overlay, untr = build_overlay(Path("/nonexistent"))
    assert len(overlay["docs"]) == 39 and not untr
    raw = json.dumps(overlay, ensure_ascii=False).encode()
    print(f"self-test OK (glossary {len(GLOSSARY)} thuat ngu, seed 39 doc, "
          f"overlay seed {len(raw)} byte, gzip {len(gzip.compress(raw))} byte)")
    return 0


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--project-root", default=".")
    ap.add_argument("--out", default="manuals_vi_overlay.json")
    ap.add_argument("--self-test", action="store_true")
    ap.add_argument("--dump-glossary", action="store_true",
                    help="ghi vi_glossary.json canh script")
    args = ap.parse_args(argv)
    if args.self_test:
        return self_test()
    if args.dump_glossary:
        Path(__file__).with_name("vi_glossary.json").write_text(
            json.dumps(GLOSSARY, ensure_ascii=False, indent=1), encoding="utf-8")
    root = Path(args.project_root)
    overlay, untranslated = build_overlay(root)
    out = root / args.out
    raw = json.dumps(overlay, ensure_ascii=False,
                     separators=(",", ":")).encode()
    out.write_bytes(raw)
    (root / "manuals_vi_untranslated.json").write_text(
        json.dumps(untranslated, ensure_ascii=False, indent=1),
        encoding="utf-8")
    n_sec = sum(len(d["sections"]) for d in overlay["docs"].values())
    n_page = sum(len(d["pages"]) for d in overlay["docs"].values())
    print(f"docs={len(overlay['docs'])} sections={n_sec} pages_with_kw={n_page} "
          f"untranslated_titles={len(untranslated)}")
    print(f"{out}: {len(raw)/1024:.0f} KB, gzip {len(gzip.compress(raw))/1024:.0f} KB")
    if n_sec == 0:
        print("CANH BAO: khong thay manuals_data/*.json o project-root; "
              "overlay moi co seed 39 doc. Chay lai dung thu muc BoQCATHK.",
              file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
