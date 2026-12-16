"""Write UTF-8 text without PowerShell pipeline / argument parsing corruption.

On Chinese Windows, PowerShell often breaks content writes:

* Piping / Out-File / echo > → GBK turns Chinese into ``?``
* Inline ``python -c "…Q1…"`` or unquoted tokens → PowerShell may treat
  ``Q1`` / ``-Foo`` / ``$x`` as cmdlets or parameters (``--%`` is a band-aid)

Prefer one of (command line stays ASCII-only when possible):

  # A) Base64 on CLI (short payloads)
  python scripts/write_utf8.py --path project/foo.json --b64 <base64>

  # B) Base64 from a file (long outline/SVG — avoids CLI length + parsing)
  python scripts/write_utf8.py --path project/foo.json --b64-file payload.b64.txt

  # B2) Chunked base64 (host Write hangs on huge single file — split ≤8KB parts)
  python scripts/write_utf8.py --path project/foo.txt --b64-files payload.part01.b64.txt …

  # B3) Chunked UTF-8 text — **not** for outline.json（用 save_outline --from）
  python scripts/write_utf8.py --path project/foo.txt --text-files a.part01.txt a.part02.txt

  # C) Copy from an already-UTF-8 file
  python scripts/write_utf8.py --path dest.json --from src.json

**outline.json**: Write 完整 JSON 后 ``save_outline.py --from outline.json --replace-ok``。
禁止 write_utf8 → outline.json；禁止 ``--auto-parts`` / outline.part*。
Prefer ``pipeline_boot.py`` / ``assemble_html_deck.py``。**Never invent a helper .py**。

Never:  "中文" | Out-File …   /   echo 中文 > file.svg
Never:  python -c "…huge Chinese / Q1…" under PowerShell
Never:  claim curly quotes cause SyntaxError and \\u-escape the whole file
"""
from __future__ import annotations

import argparse
import base64
import sys
from pathlib import Path


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--path", type=Path, required=True, help="Destination file")
    src = ap.add_mutually_exclusive_group(required=True)
    src.add_argument("--b64", help="Base64 of UTF-8 bytes (short payloads)")
    src.add_argument(
        "--b64-file",
        type=Path,
        help="Read base64 from a file (ASCII-only; safe for long content)",
    )
    src.add_argument(
        "--b64-files",
        nargs="+",
        type=Path,
        help="Concat base64 from multiple ASCII part files (order preserved)",
    )
    src.add_argument(
        "--text-files",
        nargs="+",
        type=Path,
        help="Concat UTF-8 text part files (order preserved; preferred for outline chunks)",
    )
    src.add_argument("--from", dest="src", type=Path, help="Copy from existing UTF-8 file")
    src.add_argument("--stdin", action="store_true", help="Read UTF-8 text from stdin")
    ap.add_argument("--newline", action="store_true", help="Ensure trailing newline")
    args = ap.parse_args()

    dest = args.path.resolve()
    if dest.name.lower() == "outline.json":
        print(
            "ERROR: refuse write_utf8 → outline.json. "
            "Host Write outline.json → save_outline.py --project <dir> "
            "--from <dir>/outline.json --replace-ok（禁 --auto-parts）。",
            file=sys.stderr,
        )
        return 2
    if args.stdin:
        print(
            "ERROR: refuse write_utf8 --stdin for Chinese/JSON (GBK / pending). "
            "Host Write outline.json → save_outline --from --replace-ok。",
            file=sys.stderr,
        )
        return 2

    if args.b64 is not None:
        data = base64.b64decode(args.b64)
        text = data.decode("utf-8")
    elif args.b64_file is not None:
        raw_b64 = args.b64_file.read_text(encoding="ascii").strip()
        data = base64.b64decode(raw_b64)
        text = data.decode("utf-8")
    elif args.b64_files is not None:
        raw_b64 = "".join(p.read_text(encoding="ascii").strip() for p in args.b64_files)
        data = base64.b64decode(raw_b64)
        text = data.decode("utf-8")
    elif args.text_files is not None:
        text = "".join(p.read_text(encoding="utf-8-sig") for p in args.text_files)
    elif args.src is not None:
        text = args.src.read_text(encoding="utf-8")
    else:
        raw = sys.stdin.buffer.read()
        text = raw.decode("utf-8")

    if args.newline and text and not text.endswith("\n"):
        text += "\n"

    args.path.parent.mkdir(parents=True, exist_ok=True)
    args.path.write_text(text, encoding="utf-8")
    print(f"OK: wrote {args.path} ({len(text.encode('utf-8'))} bytes utf-8)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
