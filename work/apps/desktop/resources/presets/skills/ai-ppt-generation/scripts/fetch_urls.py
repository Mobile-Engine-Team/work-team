#!/usr/bin/env python3
"""Parallel-fetch a small set of URLs into search_results.txt (wall-clock ≈ slowest).

Use when the Agent already has 2–4 real domestic URLs after mobilework_search.
This fetches source pages only; it is not a search or date-filter fallback.
Do NOT invent extra URLs just to parallelize — that increases work.
Effect first: never skip needed sources to save time.

  python scripts/fetch_urls.py --project <project> --urls "https://a.cn/x,https://b.cn/y"
  python scripts/fetch_urls.py --project <project> --url-file urls.txt

Defaults: timeout 10s/url, max 4 urls, 4 workers. Failures are recorded; no retry loop.
"""
from __future__ import annotations

import argparse
import re
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlparse

UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
)

# Soft prefer-domestic hint (warn only; still fetch if Agent passed it)
_DOMESTIC_HINT = re.compile(
    r"(\.cn(?:/|$)|baidu\.com|baike\.sogou\.com|36kr\.com|huxiu\.com|tmtpost\.com|"
    r"jiqizhixin\.com|news\.cn|people\.com\.cn|chinanews\.com|"
    r"gov\.cn|miit\.gov\.cn|eastmoney\.com|sina\.com\.cn|stcn\.com|"
    r"juejin\.cn|csdn\.net|cnblogs\.com|sohu\.com|qq\.com|zhihu\.com|"
    r"cnki\.net|wanfangdata\.com\.cn)",
    re.I,
)


def _parse_urls(raw: str) -> list[str]:
    parts = re.split(r"[\s,;]+", raw.strip())
    out: list[str] = []
    seen: set[str] = set()
    for p in parts:
        u = p.strip().strip("<>\"'")
        if not u.startswith(("http://", "https://")):
            continue
        if u in seen:
            continue
        seen.add(u)
        out.append(u)
    return out


def _decode_body(content: bytes, content_type: str, httpx_text: str) -> str:
    """Prefer httpx decoded text; fall back to GBK for common domestic pages."""
    ct = (content_type or "").lower()
    if "charset=gb" in ct or "charset=gbk" in ct or "charset=gb2312" in ct:
        for enc in ("gb18030", "gbk", "gb2312"):
            try:
                return content.decode(enc)
            except UnicodeDecodeError:
                continue
    # Replacement-char heavy → try GBK (many .cn pages omit charset)
    if httpx_text.count("\ufffd") >= 8 and content:
        for enc in ("gb18030", "gbk"):
            try:
                return content.decode(enc)
            except UnicodeDecodeError:
                continue
    return httpx_text


def _html_to_text(html: str) -> tuple[str, str]:
    try:
        import bs4
    except ImportError:
        plain = re.sub(r"<[^>]+>", " ", html)
        plain = re.sub(r"\s+", " ", plain).strip()
        return "", plain

    soup = bs4.BeautifulSoup(html, "html.parser")
    title = ""
    if soup.title and soup.title.string:
        title = soup.title.string.strip()
    for tag in soup(["script", "style", "nav", "footer", "aside", "form", "noscript", "svg"]):
        tag.decompose()
    text = "\n".join(line for line in soup.get_text("\n", strip=True).splitlines() if line)
    return title, text


def _looks_like_html(content_type: str, sample: bytes) -> bool:
    ct = (content_type or "").lower()
    if "html" in ct or "text/plain" in ct or ct.startswith("text/"):
        return True
    if not ct or "octet-stream" in ct:
        head = sample[:200].lstrip().lower()
        return head.startswith(b"<!doctype") or head.startswith(b"<html") or b"<html" in head
    return False


def _fetch_one(url: str, timeout: float) -> dict:
    try:
        import httpx
    except ImportError:
        return {
            "url": url,
            "ok": False,
            "error": "httpx missing — python -m pip install httpx",
            "title": "",
            "text": "",
            "chars": 0,
        }

    from url_safety import read_response_capped, validate_fetch_url

    bad = validate_fetch_url(url)
    if bad:
        return {
            "url": url,
            "ok": False,
            "error": f"SSRF blocked: {bad}",
            "title": "",
            "text": "",
            "chars": 0,
        }

    try:
        with httpx.stream(
            "GET",
            url,
            headers={"User-Agent": UA},
            timeout=timeout,
            follow_redirects=True,
        ) as resp:
            resp.raise_for_status()
            final = str(resp.url)
            bad2 = validate_fetch_url(final)
            if bad2:
                return {
                    "url": url,
                    "ok": False,
                    "error": f"SSRF blocked redirect: {bad2}",
                    "title": "",
                    "text": "",
                    "chars": 0,
                }
            raw = read_response_capped(resp)
            ctype = resp.headers.get("content-type", "")
            status = resp.status_code
        if not _looks_like_html(ctype, raw[:400]):
            return {
                "url": url,
                "ok": False,
                "error": f"non-HTML content-type={ctype!r}",
                "title": "",
                "text": "",
                "chars": 0,
            }
        httpx_text = raw.decode("utf-8", errors="replace")
        html = _decode_body(raw, ctype, httpx_text)
        title, text = _html_to_text(html)
        if len(text.strip()) < 40:
            return {
                "url": url,
                "ok": False,
                "error": f"body too short ({len(text)} chars; maybe JS-only page)",
                "title": title,
                "text": text,
                "chars": len(text),
                "status": status,
            }
        return {
            "url": url,
            "ok": True,
            "error": "",
            "title": title,
            "text": text,
            "chars": len(text),
            "status": status,
        }
    except Exception as e:  # noqa: BLE001 — record and continue
        return {
            "url": url,
            "ok": False,
            "error": f"{type(e).__name__}: {e}",
            "title": "",
            "text": "",
            "chars": 0,
        }


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--project", type=Path, required=True)
    ap.add_argument("--urls", default="", help="Comma/space-separated URL list")
    ap.add_argument("--url-file", type=Path, help="One URL per line")
    ap.add_argument("--timeout", type=float, default=10.0, help="Per-URL timeout seconds")
    ap.add_argument("--max", type=int, default=4, help="Max URLs to fetch (cap work)")
    ap.add_argument("--workers", type=int, default=4, help="Parallel workers")
    ap.add_argument(
        "--max-chars",
        type=int,
        default=6000,
        help="Truncate each page body to this many chars",
    )
    ap.add_argument(
        "--out",
        type=Path,
        default=None,
        help="Append target (default: <project>/search_results.txt)",
    )
    args = ap.parse_args()

    if args.max < 1:
        print("ERROR: --max must be >= 1", file=sys.stderr)
        return 2
    if args.url_file is not None and not args.url_file.is_file():
        print(f"ERROR: --url-file not found: {args.url_file}", file=sys.stderr)
        return 2

    urls: list[str] = []
    if args.urls:
        urls.extend(_parse_urls(args.urls))
    if args.url_file is not None:
        urls.extend(_parse_urls(args.url_file.read_text(encoding="utf-8", errors="replace")))

    # de-dupe preserve order
    seen: set[str] = set()
    uniq: list[str] = []
    for u in urls:
        if u not in seen:
            seen.add(u)
            uniq.append(u)
    if len(uniq) > args.max:
        print(
            f"WARN: {len(uniq)} URLs given; fetching first {args.max} only "
            f"(raise --max or trim list — do not invent extras)",
            file=sys.stderr,
        )
    urls = uniq[: args.max]

    if not urls:
        print("ERROR: no URLs (use --urls or --url-file)", file=sys.stderr)
        return 2

    for u in urls:
        host = urlparse(u).netloc
        if not _DOMESTIC_HINT.search(u) and not host.endswith(".cn"):
            print(f"WARN: non-domestic URL (still fetching): {u}", file=sys.stderr)

    project: Path = args.project
    project.mkdir(parents=True, exist_ok=True)
    out = args.out or (project / "search_results.txt")

    workers = max(1, min(args.workers, len(urls)))
    results: list[dict] = []
    with ThreadPoolExecutor(max_workers=workers) as ex:
        futs = {ex.submit(_fetch_one, u, args.timeout): u for u in urls}
        for fut in as_completed(futs):
            results.append(fut.result())

    # stable order by input list
    by_url = {r["url"]: r for r in results}
    ordered = [by_url[u] for u in urls if u in by_url]

    ts = datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")
    blocks: list[str] = [f"\n===== FETCH_URLS {ts} parallel={workers} timeout={args.timeout}s =====\n"]
    ok_n = 0
    fail_urls: list[str] = []
    for r in ordered:
        if r["ok"]:
            ok_n += 1
            body = r["text"]
            if len(body) > args.max_chars:
                body = body[: args.max_chars] + "\n…[truncated]\n"
            title = r["title"] or "(no title)"
            blocks.append(
                f"### {title}\nURL: {r['url']}\nstatus: {r.get('status', '')} chars: {r['chars']}\n\n{body}\n"
            )
        else:
            fail_urls.append(r["url"])
            blocks.append(f"### FAIL\nURL: {r['url']}\nerror: {r['error']}\n")

    out.write_text(
        (out.read_text(encoding="utf-8") if out.is_file() else "") + "".join(blocks),
        encoding="utf-8",
    )
    print(f"OK: {ok_n}/{len(ordered)} fetched → {out} (parallel workers={workers})")
    if fail_urls:
        print(f"WARN: failed {len(fail_urls)}: " + "; ".join(fail_urls), file=sys.stderr)
    # Partial success is OK for Agent continue; all-fail = 1
    return 0 if ok_n else 1


if __name__ == "__main__":
    raise SystemExit(main())
