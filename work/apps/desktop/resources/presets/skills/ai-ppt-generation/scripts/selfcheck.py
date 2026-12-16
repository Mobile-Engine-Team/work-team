#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""S6 环境自检：依赖导入 + 平台信息 + 最小解析链路（responsibility-split 2026-09-22）。

  python scripts/selfcheck.py            # 依赖 + 平台 + 最小解析链路
  python scripts/selfcheck.py --deps-only

退出码：0=全绿；1=缺依赖；2=最小链路失败。
禁止临场 pip install——先把缺依赖回报给集成方（客户端 C2 受管环境）。
"""
from __future__ import annotations

import argparse
import importlib
import io
import json
import platform
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

# requirements.txt 运行依赖（模块名, 包名）
DEPS = [
    ("pptx", "python-pptx"),
    ("PIL", "Pillow"),
    ("xlsxwriter", "XlsxWriter"),
    ("bs4", "beautifulsoup4"),
    ("pdfplumber", "pdfplumber"),  # 客户端 bundled（markitdown[pdf] 依赖）
    # docx 走标准库 OOXML（docx_ooxml），不检查 python-docx
    ("openpyxl", "openpyxl"),
    ("httpx", "httpx"),
]


def check_deps() -> list[dict]:
    rows = []
    for mod, pkg in DEPS:
        try:
            m = importlib.import_module(mod)
            ver = getattr(m, "__version__", None) or getattr(getattr(m, "__version__", None), "version", "?")
            rows.append({"module": mod, "package": pkg, "status": "ok", "version": str(ver or "?")})
        except Exception as exc:  # noqa: BLE001
            rows.append({"module": mod, "package": pkg, "status": "MISSING", "error": str(exc)})
    return rows


def check_env() -> dict:
    enc_test = "中文冒烟"
    stdout_utf8 = enc_test.encode("utf-8").decode("utf-8") == enc_test
    return {
        "python": platform.python_version(),
        "implementation": platform.python_implementation(),
        "os": f"{platform.system()} {platform.release()}",
        "machine": platform.machine(),
        "stdout_utf8_roundtrip": stdout_utf8,
    }


def check_chain() -> dict:
    """最小业务链路：examples/minimal/input.md（缺则内置短文）→ parse_all → source.txt/img_desc。"""
    sample = ROOT / "examples" / "minimal" / "input.md"
    tmp = Path(tempfile.mkdtemp(prefix="aippt_selfcheck_"))
    inp = tmp / "input.md"
    text = sample.read_text(encoding="utf-8") if sample.is_file() else "自检样例正文。" * 40
    inp.write_text(text, encoding="utf-8")
    p = subprocess.run(
        [sys.executable, str(ROOT / "scripts" / "parse_all.py"), "--input", str(inp), "--output", str(tmp / "proj")],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    ok = p.returncode == 0 and (tmp / "proj" / "source.txt").is_file()
    detail = ""
    if not ok:
        detail = (p.stderr or p.stdout or "")[-400:]
    return {"status": "ok" if ok else "FAIL", "rc": p.returncode, "detail": detail}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--deps-only", action="store_true", help="跳过最小链路（只查依赖+环境）")
    args = ap.parse_args()

    deps = check_deps()
    missing = [d["package"] for d in deps if d["status"] == "MISSING"]
    env = check_env()
    report = {"deps": deps, "env": env}
    rc = 0
    if missing:
        rc = 1
        print(f"ERROR: 缺依赖 {missing} —— 回报集成方装进受管解释器，禁止临场 pip install", file=sys.stderr)
    if not args.deps_only and rc == 0:
        chain = check_chain()
        report["chain"] = chain
        if chain["status"] != "ok":
            rc = 2
            print(f"ERROR: 最小解析链路失败：{chain['detail']}", file=sys.stderr)
    print(json.dumps(report, ensure_ascii=False, indent=2))
    print("SELFCHECK:", "PASS" if rc == 0 else ("DEPS_MISSING" if rc == 1 else "CHAIN_FAIL"))
    return rc


if __name__ == "__main__":
    sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8")
    raise SystemExit(main())
