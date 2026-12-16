#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
auto_sync_manuals.py — Theo doi thu muc quy trinh tren OneDrive.
Khi co quy trinh moi / cap nhat / xoa:
  1. Chay build_manuals_index.py (--allow-count-change --prune-stale)
  2. Git add / commit / push len GitHub
  3. Hien thong bao Windows Toast + ghi log vao sync_manuals.log
"""
import json
import os
import subprocess
import sys
from datetime import datetime
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
CONFIG_PATH = BASE_DIR / "sync_config.json"
STATE_PATH = BASE_DIR / ".sync_manuals_state.json"
LOG_PATH = BASE_DIR / "sync_manuals.log"


def log(msg: str) -> None:
    ts = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    line = f"[{ts}] {msg}"
    print(line)
    try:
        with open(LOG_PATH, "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except Exception:
        pass


def send_windows_notification(title: str, message: str, is_error: bool = False) -> None:
    icon = "Error" if is_error else "Info"
    safe_title = title.replace("'", "''")
    safe_msg = message.replace("'", "''")[:240]
    ps_script = (
        "Add-Type -AssemblyName System.Windows.Forms; "
        "$n = New-Object System.Windows.Forms.NotifyIcon; "
        "$n.Icon = [System.Drawing.SystemIcons]::" + ("Error" if is_error else "Information") + "; "
        "$n.Visible = $true; "
        f"$n.ShowBalloonTip(10000, '{safe_title}', '{safe_msg}', [System.Windows.Forms.ToolTipIcon]::{icon}); "
        "Start-Sleep -Seconds 6; "
        "$n.Dispose()"
    )
    try:
        subprocess.Popen(
            ["powershell", "-NoProfile", "-WindowStyle", "Hidden", "-Command", ps_script],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
    except Exception as e:
        log(f"Khong hien duoc thong bao Windows: {e}")


def scan_onedrive_snapshot(cfg: dict) -> dict[str, dict]:
    onedrive_root = Path(cfg["onedrive_root"])
    excluded = {d.lower() for d in cfg.get("excluded_dirs", [])}
    excluded_files = [f.lower() for f in cfg.get("excluded_files", [])]
    snapshot: dict[str, dict] = {}
    for folder in cfg.get("source_folders", []):
        src_dir = onedrive_root / folder
        if not src_dir.is_dir():
            continue
        for p in sorted(src_dir.rglob("*.pdf")):
            if not p.is_file():
                continue
            if any(part.lower() in excluded for part in p.parts):
                continue
            if any(pat in p.name.lower() for pat in excluded_files):
                continue
            try:
                st = p.stat()
            except OSError:
                continue
            rel = f"{folder}/{p.relative_to(src_dir).as_posix()}"
            snapshot[rel] = {"size": st.st_size, "mtime": int(st.st_mtime), "name": p.name}
    return snapshot


def main() -> int:
    if not CONFIG_PATH.is_file():
        log("Khong tim thay sync_config.json")
        return 1

    cfg = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    project_root = Path(cfg.get("project_root") or BASE_DIR)
    onedrive_root = Path(cfg["onedrive_root"])

    if not onedrive_root.is_dir():
        log(f"Khong truy cap duoc OneDrive: {onedrive_root}")
        return 1

    current = scan_onedrive_snapshot(cfg)
    force = "--force" in sys.argv

    if not STATE_PATH.is_file() and not force:
        STATE_PATH.write_text(json.dumps(current, ensure_ascii=False, indent=2), encoding="utf-8")
        log(f"Khoi tao snapshot ban dau: {len(current)} quy trinh PDF.")
        return 0

    prev = json.loads(STATE_PATH.read_text(encoding="utf-8")) if STATE_PATH.is_file() else {}
    added = [k for k in current if k not in prev]
    removed = [k for k in prev if k not in current]
    updated = [
        k for k in current
        if k in prev and (current[k]["size"] != prev[k]["size"] or current[k]["mtime"] != prev[k]["mtime"])
    ]

    if not force and not added and not removed and not updated:
        return 0

    summary_parts = []
    if added:
        summary_parts.append(f"+{len(added)} moi ({', '.join(current[k]['name'] for k in added[:3])})")
    if updated:
        summary_parts.append(f"~{len(updated)} cap nhat ({', '.join(current[k]['name'] for k in updated[:3])})")
    if removed:
        summary_parts.append(f"-{len(removed)} xoa")
    summary = "; ".join(summary_parts) or "Dong bo thu cong"
    log(f"Phat hien thay doi tren OneDrive: {summary}")

    # 1. Chay build_manuals_index.py
    cmd = [
        sys.executable,
        str(project_root / "build_manuals_index.py"),
        "--onedrive-root", str(onedrive_root),
        "--project-root", str(project_root),
        "--allow-count-change",
        "--prune-stale",
    ]
    res = subprocess.run(cmd, cwd=str(project_root), capture_output=True, text=True)
    if res.returncode != 0:
        err_msg = (res.stderr or res.stdout or "Loi build index").strip()[-200:]
        log(f"LOI build_manuals_index.py: {err_msg}")
        if cfg.get("notify_on_change", True):
            send_windows_notification("BoQCATHK Sync Loi", err_msg, is_error=True)
        return 1

    rich_cmd = [
        sys.executable,
        str(project_root / "build_manuals_rich.py"),
        "--project-root", str(project_root),
        "--update-search-index",
    ]
    r_res = subprocess.run(rich_cmd, cwd=str(project_root), capture_output=True, text=True)
    if r_res.returncode != 0:
        log(f"CANH BAO build_manuals_rich.py: {(r_res.stderr or r_res.stdout)[-200:]}")

    STATE_PATH.write_text(json.dumps(current, ensure_ascii=False, indent=2), encoding="utf-8")

    # 2. Git add / commit / push
    if cfg.get("auto_git_push", True):
        subprocess.run(
            ["git", "add", "Manuals/", "manuals_data/", "manuals_manifest.json", "manuals_search_index.json",
             "manuals_index_part_1.json", "manuals_index_part_2.json", "manuals_index_part_3.json", "manuals_index_part_4.json"],
            cwd=str(project_root),
            check=False,
        )
        st_res = subprocess.run(
            ["git", "status", "--porcelain", "Manuals/", "manuals_data/", "manuals_manifest.json", "manuals_search_index.json",
             "manuals_index_part_1.json", "manuals_index_part_2.json", "manuals_index_part_3.json", "manuals_index_part_4.json"],
            cwd=str(project_root),
            capture_output=True,
            text=True,
        )
        if st_res.stdout.strip():
            commit_msg = f"Auto-sync manuals: {summary}"[:120]
            c_res = subprocess.run(
                ["git", "commit", "-m", commit_msg],
                cwd=str(project_root),
                capture_output=True,
                text=True,
            )
            p_res = subprocess.run(
                ["git", "push"],
                cwd=str(project_root),
                capture_output=True,
                text=True,
            )
            if p_res.returncode == 0:
                log(f"Da push thanh cong len GitHub: {commit_msg}")
                if cfg.get("notify_on_change", True):
                    send_windows_notification("BoQCATHK da cap nhat & Push", summary)
            else:
                err_msg = (p_res.stderr or c_res.stderr or "Loi git push").strip()[-200:]
                log(f"LOI git push: {err_msg}")
                if cfg.get("notify_on_change", True):
                    send_windows_notification("BoQCATHK Loi Git Push", err_msg, is_error=True)
                return 1
        else:
            log("Khong co thay doi Git sau khi build index.")
            if cfg.get("notify_on_change", True):
                send_windows_notification("BoQCATHK da dong bo", summary)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
