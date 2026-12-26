#!/usr/bin/env python3
"""
独立脱离进程启动器：用于在不依赖 Antigravity / 终端窗口的情况下长时间运行 LongCat-2.5 验核队列。
自动维护:
  - scripts/.ai_cache/longcat_audit_2026.log  (UTF-8 追加)
  - scripts/.ai_cache/longcat_audit_2026.err  (UTF-8 追加异常栈)
  - scripts/.ai_cache/longcat_audit_state.json (状态文件，供 http://127.0.0.1:8787/ 精确告警)
"""
from __future__ import annotations

import json
import os
import sys
import time
import traceback
from datetime import datetime
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = SCRIPT_DIR.parent
CACHE_DIR = SCRIPT_DIR / ".ai_cache"
LOG_FILE = CACHE_DIR / "longcat_audit_2026.log"
ERR_FILE = CACHE_DIR / "longcat_audit_2026.err"
STATE_FILE = CACHE_DIR / "longcat_audit_state.json"

DEFAULT_MONTHS = (
    "2025-11,2025-10,2025-09,2025-08,2025-07,2025-06,2025-05,2025-04,2025-03,2025-02,2025-01,"
    "2024-12,2024-11,2024-10,2024-09,2024-08,2024-07,2024-06,2024-05,2024-04,2024-03,2024-02,2024-01"
)


def write_state(data: dict) -> None:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    tmp = STATE_FILE.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(STATE_FILE)


def main() -> None:
    months = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_MONTHS
    workers = sys.argv[2] if len(sys.argv) > 2 else "3"
    full_years = sys.argv[3] if len(sys.argv) > 3 else ""
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    os.environ["PYTHONIOENCODING"] = "utf-8"

    started = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    # 每次重新启动时清空旧 err（保留上次 err 备份到 .err.bak 如果非空）
    if ERR_FILE.exists() and ERR_FILE.stat().st_size > 0:
        bak = ERR_FILE.with_suffix(".err.bak")
        try:
            bak.write_bytes(ERR_FILE.read_bytes())
        except Exception:
            pass
    ERR_FILE.write_text("", encoding="utf-8")

    state = {
        "status": "running",
        "pid": os.getpid(),
        "months": months.split(","),
        "fullYears": [y.strip() for y in full_years.split(",") if y.strip()],
        "workers": int(workers),
        "startedAt": started,
        "finishedAt": "",
        "lastError": "",
    }
    write_state(state)

    log_f = LOG_FILE.open("a", encoding="utf-8", buffering=1)
    err_f = ERR_FILE.open("a", encoding="utf-8", buffering=1)
    sys.stdout = log_f
    sys.stderr = err_f
    sys.path.insert(0, str(SCRIPT_DIR))

    print(
        f"\n--- DETACHED RUN STARTED {started} (PID {os.getpid()}, months={len(state['months'])}, workers={workers}, fullYears={state['fullYears']}) ---",
        flush=True,
    )
    try:
        import longcat_audit as la

        argv = [
            "longcat_audit.py",
            "--months",
            months,
            "--priority-only",
            "--apply",
            "--workers",
            str(workers),
        ]
        if state["fullYears"]:
            argv.extend(["--full-years", ",".join(state["fullYears"])])
        sys.argv = argv
        la.main()
        state["status"] = "done"
        state["finishedAt"] = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        write_state(state)
    except SystemExit as e:
        code = int(e.code) if isinstance(e.code, int) else 1
        state["status"] = "done" if code == 0 else "error"
        state["finishedAt"] = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        if code != 0:
            state["lastError"] = f"SystemExit({code})"
            print(f"[FATAL] SystemExit({code})", file=sys.stderr, flush=True)
        write_state(state)
    except Exception as e:
        tb = traceback.format_exc()
        print(tb, file=sys.stderr, flush=True)
        state["status"] = "error"
        state["finishedAt"] = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        state["lastError"] = f"{type(e).__name__}: {e}"
        write_state(state)
        time.sleep(0.2)
    finally:
        try:
            log_f.flush()
            err_f.flush()
            log_f.close()
            err_f.close()
        except Exception:
            pass


if __name__ == "__main__":
    main()
