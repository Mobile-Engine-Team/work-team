#!/usr/bin/env python3
"""写页期单页闭环：audit → 定点补丁 → 机械自愈 → 复检 → 一行判词。

为什么需要它：质量档改页原来是「读整份 audit JSON → 重写整个 HTML 文件」。
实测单页 HTML 约 2.2k token（≈100s 生成），而一次修复往往只改一条 ``font-size``
或一个 ``height``。把这次重写换成一条命令，是省耗时的主要手段（见 SKILL 写页期）。

三种用法：
1. 只看本页还有没有硬伤（读完就退，不改文件）：
       python patch_page.py html_output/c04.html
2. 让机械自愈先跑一轮（默认开启：缩字号 + 缩图片），再看剩下的硬伤：
       python patch_page.py html_output/c04.html
3. Agent 决定动手时，只改一个 style 属性（禁止重写整页）：
       python patch_page.py html_output/c04.html --path "<audit 里的 path>" --set height=140px

判词约定：``VERDICT=PASS`` / ``VERDICT=STILL n``；硬伤口径与
``assemble_html_deck.audit_issue_rewrites`` 完全一致（单一权威来源）。
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPTS))

import overflow_autofix as ox  # noqa: E402
from assemble_html_deck import audit_issue_rewrites  # noqa: E402

RULE_ORDER = ("OUT_OF_CANVAS", "TEXT_CLIPPED", "TEXT_TRUNCATED", "OCCLUDED", "OVERLAP", "TEXT_OVERFLOW")


def _resolve_page(args: argparse.Namespace) -> Path | None:
    """``--project`` + ``--page cNN`` 与位置参数两种写法收敛到同一个 HTML 路径。

    ACT 文案一直写的是 ``patch_page.py --project . --page <本页>``，但脚本原先
    只收位置参数——弱模型照抄 ACT 会直接 argparse 报错（exit 2），把「命令不存
    在」误读成「这页有硬伤改不动」。两种签名都收。
    """
    if args.page_name:
        root = Path(args.project) if args.project else Path(".")
        name = str(args.page_name)
        if not name.lower().endswith(".html"):
            name = f"{name}.html"
        candidate = Path(name)
        if candidate.is_absolute() or candidate.parent != Path("."):
            return candidate
        return root / "html_output" / name
    if args.page:
        candidate = Path(args.page)
        if candidate.is_absolute() or candidate.parent != Path("."):
            return candidate
        root = Path(args.project) if args.project else Path(".")
        for guess in (candidate, root / candidate, root / "html_output" / candidate):
            if guess.is_file():
                return guess
        return root / "html_output" / candidate
    return None


def _report_path(page: Path, explicit: str | None) -> Path:
    if explicit:
        return Path(explicit)
    return page.parent.parent / ".temp" / f"{page.stem}.audit.json"


def _load_report(path: Path) -> dict | None:
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    return payload if isinstance(payload, dict) else None


def _find_issue(payload: dict, path_key: str) -> dict | None:
    issues = payload.get("issues")
    if not isinstance(issues, list):
        return None
    for issue in issues:
        if isinstance(issue, dict) and str(issue.get("path") or "") == path_key:
            return issue
    return None


def _apply_set(page: Path, payload: dict, path_key: str, assignments: list[str]) -> str | None:
    """把 ``prop=value`` 写到该 path 这条 issue 的 inline style 上（按 style 指纹替换）。"""
    issue = _find_issue(payload, path_key)
    if issue is None:
        return f"skip-no-issue {path_key[:60]}"
    style = str(issue.get("style") or "")
    if not style.strip():
        return f"skip-no-style {path_key[:60]}（元素没有 inline style，请直接改 HTML）"
    style_map = ox.parse_style_map(style)
    for item in assignments:
        if "=" not in item:
            return f"skip-bad-set {item!r}（要 prop=value）"
        prop, value = item.split("=", 1)
        prop = prop.strip().lower()
        if not prop:
            return f"skip-bad-set {item!r}"
        style_map[prop] = value.strip()
    new_style = ox.serialize_style(style_map, style)
    if new_style.strip() == style.strip():
        return f"skip-no-op {path_key[:60]}"
    try:
        html = page.read_text(encoding="utf-8")
    except OSError as exc:
        return f"skip-read-fail {exc}"
    replaced = ox._replace_style_body(html, style, new_style)
    if not replaced:
        return f"skip-not-found {path_key[:60]}（style 指纹没命中，可能已改过）"
    patched, count = replaced
    try:
        page.write_text(patched, encoding="utf-8")
    except OSError as exc:
        return f"skip-write-fail {exc}"
    return f"PATCH={count} {path_key[:70]} → {','.join(assignments)}"


def _hard(issue: dict) -> bool:
    return audit_issue_rewrites(issue)


def _describe(issue: dict) -> str:
    rule = str(issue.get("rule") or "")
    message = str(issue.get("message") or "")
    pixels = re.search(r"约\s*(\d+)\s*px", message)
    amount = f"{pixels.group(1)}px" if pixels else "-"
    style = str(issue.get("style") or "")
    text = str(issue.get("text") or "")[:14]
    return f"{rule} {amount} {message[:44]} | {text} | style={style[:70]}"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="写页期单页闭环（不重写整页）")
    parser.add_argument(
        "page",
        type=str,
        nargs="?",
        default="",
        help="html_output/cNN.html（也可用 --project + --page cNN）",
    )
    parser.add_argument(
        "--project",
        type=str,
        default="",
        help="工程根；与 --page 搭配（ACT 里给的签名就是这条）",
    )
    parser.add_argument(
        "--page",
        dest="page_name",
        type=str,
        default="",
        help="页名 cNN / cNN.html（相对 --project/html_output）",
    )
    parser.add_argument("--report", type=str, default="", help="复用已有 audit JSON")
    parser.add_argument("--path", type=str, default="", help="要打补丁的 audit path")
    parser.add_argument("--set", action="append", default=[], metavar="prop=value",
                        help="改该 path 的 inline style；可重复")
    parser.add_argument("--no-autofix", action="store_true", help="只体检，不跑机械自愈")
    args = parser.parse_args(argv)

    page = _resolve_page(args)
    if page is None:
        print(
            "VERDICT=ERROR 用法：patch_page.py html_output/c04.html "
            "或 patch_page.py --project . --page c04",
            file=sys.stderr,
        )
        return 2
    if not page.is_file():
        # 写页时间盒之外还想开新页 → 明确非 0，不给「自愈一下就好」的错觉
        print(f"VERDICT=ERROR 找不到 {page}（未写的页不能 patch）", file=sys.stderr)
        try:
            from pipeline_state import timebox_phase, timebox_write_allowed

            if not timebox_write_allowed(page.parent.parent):
                print(
                    f"TIMEBOX={timebox_phase(page.parent.parent)} "
                    "WRITE_NEW_PAGE=FORBIDDEN — 过 T_review 后不再写新页；"
                    "下一动作=全量 assemble（缺页写进交付说明）",
                    file=sys.stderr,
                )
        except Exception:  # noqa: BLE001 — 判据缺失不挡报错
            pass
        return 2
    report = _report_path(page, args.report or None)

    if args.path and args.set:
        payload = _load_report(report) or ox.run_audit_json(page, report)
        if payload is None:
            print("VERDICT=ERROR audit 失败（无报告）", file=sys.stderr)
            return 2
        print(_apply_set(page, payload, args.path, args.set))

    if not args.no_autofix:
        did, notes = ox.autofix_html_file(page, report_path=report)
        quiet = 0
        for line in notes:
            # skip-no-op 是「这条缩不动」的常态（字号已到下限），逐条打印只会淹掉判词
            if "skip-no-op" in line:
                quiet += 1
                continue
            print(f"AUTOFIX {line}")
        if quiet:
            print(f"AUTOFIX 跳过 {quiet} 条（已到字号下限/无需缩）")
        if not did and not notes:
            print("AUTOFIX=none（无可机械修复项）")

    payload = ox.run_audit_json(page, report)
    if payload is None:
        print("VERDICT=ERROR audit 失败（无报告）", file=sys.stderr)
        return 2
    issues = [i for i in (payload.get("issues") or []) if isinstance(i, dict)]
    hard = sorted(
        (i for i in issues if _hard(i)),
        key=lambda i: (RULE_ORDER.index(i["rule"]) if i.get("rule") in RULE_ORDER else 99, -_px(i)),
    )
    print(f"PAGE={page.name} ERROR={payload.get('stats', {}).get('error', 0)}")
    if not hard:
        print("VERDICT=PASS")
        return 0
    print(f"VERDICT=STILL {len(hard)}")
    for issue in hard[:6]:
        print(f"  HARD {_describe(issue)}")
        if issue.get("data") and issue["data"].get("suggestions"):
            sug = issue["data"]["suggestions"][0]
            if isinstance(sug, dict) and sug.get("to"):
                print(f"       SUGGEST {sug.get('to')}")
    print(
        "ACT=能改样式就 --path/--set 改这一条；改不动才重写该元素片段（禁整页重写）"
    )
    return 1


def _px(issue: dict) -> int:
    match = re.search(r"约\s*(\d+)\s*px", str(issue.get("message") or ""))
    return int(match.group(1)) if match else 0


if __name__ == "__main__":
    raise SystemExit(main())
