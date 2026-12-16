#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
verify_sources.py · source 行号全量校验器（v1.7 · B/C 档自查强制）

校验留档 md 中所有 [source: 文件名:N] 引用：
  1. 行号边界：N 落在原稿范围内；区间引用（N-M）自动展开逐段校验
  2. 发言人一致性：md 条目提及的参会人姓名，至少一人须出现在所引原稿段落中
     —— 专抓 0/1 基行号错位：错一格通常指向相邻段落（另一位发言人），即刻暴露

名册构建（零硬编码，全部从数据自身结构取证）：
  a. 首选：留档 md「出席人员」表（章节式模板必含）→ 提取姓名列
  b. 兜底：原稿说话人模式自提取——剥离时间戳前缀后匹配「^姓名：」，
     仅保留出现 ≥2 次的说话人（一次性表头标签如"记录人：/到场："自然被过滤）
  c. 两处都取不到 → 跳过发言人一致性检查，仅做行号边界检查

行号口径（与 references/minutes-general-template.md §5 一致）：
  - docx 原稿：非空段落序（1 基，跳过空段）
  - md / txt 原稿：物理行号（1 基）

用法：
    python verify_sources.py <留档.md> <原稿.docx|.txt|.md>
    退出码 0 = 通过；非 0 = 有错（错误清单打印到 stdout，逐条修正引用或改写条目后重跑）
"""
import re
import sys

SOURCE_RE = re.compile(r"\[source:\s*([^:\]]+?):([0-9,，\-]+)\]")
SPEAKER_RE = re.compile(r"^(?:\[[0-9:]+\]\s*)?([\u4e00-\u9fa5]{2,4})(?=[：:])")


def _load_docx_paragraphs(path):
    from docx import Document
    return [p.text.strip() for p in Document(path).paragraphs if p.text.strip()]


def _load_text_lines(path):
    with open(path, encoding="utf-8") as f:
        return [ln.strip() for ln in f if ln.strip()]


def load_source(path):
    return _load_docx_paragraphs(path) if path.lower().endswith(".docx") else _load_text_lines(path)


def roster_from_md(md_text):
    """从 md「出席人员」表提取姓名列；找不到返回空集。"""
    m = re.search(r"^#{1,4}\s*[一二三四五六七八九十\d\.、\s]*出席人员\s*$([\s\S]*?)(?=^#{1,4}\s|\Z)",
                  md_text, re.M)
    names = set()
    if not m:
        return names
    rows = [ln for ln in m.group(1).splitlines() if ln.strip().startswith("|")]
    parsed = [[c.strip() for c in r.strip("|").split("|")] for r in rows]
    table = [r for r in parsed if len(r) >= 2]
    if not table:
        return names
    try:
        name_idx = next(i for i, h in enumerate(table[0]) if "姓名" in h)
    except StopIteration:
        return names
    for r in table[2:] if len(table) > 2 else []:
        if len(r) > name_idx and r[name_idx]:
            names.add(r[name_idx])
    return names


def roster_from_source(paras):
    """原稿说话人自提取：段落首「姓名：」模式，保留出现 ≥2 次者（滤除一次性表头标签）。"""
    counts = {}
    for p in paras:
        m = SPEAKER_RE.match(p)
        if m:
            counts[m.group(1)] = counts.get(m.group(1), 0) + 1
    return {n for n, c in counts.items() if c >= 2}


def expand_nums(spec):
    """'14-15' / '13,33' / '14-15，20' → 逐个行号（区间展开）。"""
    out = []
    for part in re.split(r"[,，]", spec):
        part = part.strip()
        if not part:
            continue
        if "-" in part:
            a, b = part.split("-", 1)
            if a.strip().isdigit() and b.strip().isdigit():
                lo, hi = sorted((int(a), int(b)))
                out.extend(range(lo, hi + 1))
        elif part.isdigit():
            out.append(int(part))
    return out


def main():
    if sys.stdout.encoding and sys.stdout.encoding.lower() not in ("utf-8", "utf8"):
        sys.stdout.reconfigure(encoding="utf-8")
    if len(sys.argv) != 3:
        print(__doc__)
        return 2
    md_path, src_path = sys.argv[1], sys.argv[2]
    with open(md_path, encoding="utf-8") as f:
        md_text = f.read()
    md_lines = md_text.splitlines()
    paras = load_source(src_path)
    total = len(paras)

    roster = roster_from_md(md_text) | roster_from_source(paras)
    errors, checked = [], 0

    for i, line in enumerate(md_lines, 1):
        for m in SOURCE_RE.finditer(line):
            nums = expand_nums(m.group(2))
            if not nums:
                continue
            checked += 1
            mentioned = {n for n in roster if n in line}
            for num in nums:
                if not (1 <= num <= total):
                    errors.append(f"[md行{i}] {m.group(0)} → 行号 {num} 越界（原稿共 {total} 段/行）")
                    continue
                target = paras[num - 1]
                if mentioned and not any(n in target for n in mentioned):
                    errors.append(
                        f"[md行{i}] {m.group(0)} → 第 {num} 段不含条目提及的参会人 {sorted(mentioned)}，"
                        f"疑似行号错位；该段开头：{target[:30]}"
                    )

    mode = f"名册 {len(roster)} 人（{'md出席表+原稿说话人' if roster else '未取到，仅边界检查'}）"
    print(f"校验 {checked} 处 source 引用（原稿 {total} 段/行，{mode}）")
    if errors:
        print(f"✗ {len(errors)} 处失败：")
        for e in errors:
            print("  " + e)
        return 1
    print("✓ 全部通过")
    return 0


if __name__ == "__main__":
    sys.exit(main())
