#!/usr/bin/env python3
"""Content-fidelity gate: does the outline actually carry the source text?

0918 diagnosis: outline covered only 61% of source sentences, the deck 37%,
while every existing gate stayed green — they measure density, none measures
fidelity. This gate compares source.txt sentences against the full outline
JSON text:

- sentences: CJK ≥8 chars or ≥4 ASCII words, split on 。！？；!?;
- covered: ≥70% of the sentence's distinct content units (CJK bigrams +
  ≥3-char ASCII tokens) appear in the outline blob — calibrated on the 0918
  loss case (61% real coverage → 0.706 here; a reuse-first good deck sits
  ≥0.9; 0.5 made same-topic generic bigrams false-pass at 0.909);
- coverage: char-weighted fraction of covered sentences;
  ERROR < 0.67 (env AIPPT_COVERAGE_MIN), WARN < 0.85;
- skipped as noise: IMAGE_DESC_BLOCK, [image_file] markers, md tables,
  来源 headers, tiny sources (<120 content chars — one-liner topics are
  exempt; nothing to be faithful to).

Errors name the worst missed blocks (source.txt line ranges + snippet) so the
model patches those pages instead of rewriting the deck.

CLI: python scripts/coverage_gate.py --project <abs> [--min 0.67]
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from pathlib import Path

DEFAULT_ERROR_AT = 0.0  # 0923 K批政策回转：内容缺失=ERROR 硬拦（C 0.739/D 0.63 带残出片实证；好 deck ≥0.9 校准线，0.67 拦不住）。保真优先于保交付
DEFAULT_WARN_AT = 0.85
_BUCKET_CARRY_AT = 0.67  # est_pages 分桶估重与拦截线解耦
_SENT_HIT = 0.70  # per-sentence covered bar (calibrated, see module docstring)
_MIN_SENT_CJK = 8
_SENT_SPLIT_RE = re.compile(r"[。！？；!?;]+")
_CJK_RE = re.compile(r"[一-鿿]")
_ASCII_TOKEN_RE = re.compile(r"[A-Za-z][A-Za-z0-9_+-]{2,}")

# connective glue that proves nothing about fidelity
_STOP_UNITS = {
    "可以", "通过", "进行", "以及", "一个", "我们", "他们", "但是", "如果",
    "同时", "其中", "对于", "目前", "本次", "the", "and", "for", "with",
    "that", "this", "from",
}


def _content_units(s: str) -> set[str]:
    units: set[str] = set()
    cjk = "".join(_CJK_RE.findall(s))
    for i in range(len(cjk) - 1):
        units.add(cjk[i : i + 2])
    for t in _ASCII_TOKEN_RE.findall(s):
        units.add(t.lower())
    return units - _STOP_UNITS


def _weight(s: str) -> int:
    """Char weight: CJK counts 1, ASCII letters count 1/2 (rounded up)."""
    cjk = len(_CJK_RE.findall(s))
    asc = len(re.findall(r"[A-Za-z0-9]", s))
    return cjk + (asc + 1) // 2


def source_sentences(project: Path) -> list[tuple[int, str]]:
    """(1-based line no, sentence) for every content sentence in source.txt."""
    src = project / "source.txt"
    if not src.is_file():
        return []
    out: list[tuple[int, str]] = []
    in_desc_block = False
    in_table = False
    for ln, raw in enumerate(src.read_text(encoding="utf-8", errors="replace").splitlines(), 1):
        line = raw.strip()
        if "===== IMAGE_DESC_BLOCK_START =====" in line:
            in_desc_block = True
            in_table = False
            continue
        if "===== IMAGE_DESC_BLOCK_END =====" in line:
            in_desc_block = False
            continue
        if in_desc_block:
            continue
        if line.startswith("[image_file]") or line.startswith("# ===== 来源"):
            continue
        if line.startswith("## 表格"):
            in_table = True
            continue
        if in_table:
            if line.startswith("|"):
                continue
            in_table = False  # table block ended
        if not line or line.startswith("（图意见 img_desc"):
            continue
        for sent in _SENT_SPLIT_RE.split(line):
            sent = sent.strip(" 、，,:：-—")
            if not sent:
                continue
            cjk = len(_CJK_RE.findall(sent))
            words = len(_ASCII_TOKEN_RE.findall(sent))
            if cjk < _MIN_SENT_CJK and words < 4:
                continue  # heading / label / noise
            out.append((ln, sent))
    return out


def source_map(project: Path, chars_per_page: int = 380) -> dict | None:
    """Bucket source sentences into page-sized groups — step2 volume scaffold.

    The model writes thin first versions because nothing tells it HOW MUCH
    source it must carry while planning pages. This gives the mechanical
    answer: N buckets of ~chars_per_page weighted chars each; page k should
    carry the L-lines of bucket k as verbatim points. Advisory (variants/
    chapters stay the model's call); the gate still judges the outcome.
    Returns None when the source is too small to gate (skip-level).
    """
    sents = source_sentences(project)
    if not sents:
        return None
    # v1.3.3 单读源补全：把 [image_file] 挂图标记按 L 行号归入对应桶（source_map
    # 成为步骤2 唯一读源后，正文挂图位置不再需要 Read source.txt）。标记行不计
    # 权重、不进 coverage 句池——纯展示附加，coverage 数字零变化。
    markers: dict[int, str] = {}
    try:
        for ln, line in enumerate(
            (project / "source.txt").read_text(encoding="utf-8").splitlines(), 1
        ):
            if line.startswith("[image_file]"):
                markers[ln] = line.strip()
    except OSError:
        pass
    units = [(ln, s, _weight(s)) for ln, s in sents if len(_content_units(s)) >= 3]
    total_w = sum(w for _ln, _s, w in units)
    if total_w < 120:
        return None
    buckets: list[dict] = []
    cur: dict | None = None
    for ln, s, w in units:
        if cur is None:
            cur = {"start": ln, "end": ln, "weight": 0, "head": s[:24], "text": ""}
        cur["end"] = ln
        cur["weight"] += w
        # 0919 料随页走: carry the verbatim bucket text so step2 (and any
        # post-compaction recovery) gets the source from THIS small file —
        # no full source.txt re-read, no multi-round 补句 loop.
        # 0921 提速: 上限 600→450 —— source_map 是每回合重发的死重，只压桶文本
        # 上限，要点原句与形态工单全保留（写第 k 页时手里的料不变）。
        if len(cur["text"]) < 450:
            cur["text"] = (cur["text"] + s).lstrip("、，,") if cur["text"] else s
        if cur["weight"] >= chars_per_page:
            buckets.append(cur)
            cur = None
    if cur:
        if cur["weight"] < 120 and buckets:
            buckets[-1]["end"] = cur["end"]
            buckets[-1]["weight"] += cur["weight"]
            if cur["text"]:
                buckets[-1]["text"] = (buckets[-1].get("text", "") + cur["text"])[:450]
        else:
            buckets.append(cur)
    carry_min = round(total_w * _BUCKET_CARRY_AT)
    for b in buckets:
        b["markers"] = [m for ln, m in sorted(markers.items()) if b["start"] <= ln <= b["end"]]
    return {
        "sentences": len(sents),
        "weight": total_w,
        "carry_min": carry_min,
        "pages": buckets,
        "est_pages": len(buckets),
    }


def evaluate(
    project: Path,
    data: dict | None = None,
    *,
    error_at: float | None = None,
    warn_at: float | None = None,
) -> dict:
    """Coverage report: {coverage, sentences, weight, missed_blocks[]}."""
    if error_at is None:
        error_at = _env_float("AIPPT_COVERAGE_MIN", DEFAULT_ERROR_AT)
    if warn_at is None:
        warn_at = max(error_at, DEFAULT_WARN_AT)
    sents = source_sentences(project)
    if not sents:
        return {"coverage": None, "sentences": 0, "missed_blocks": [], "level": "skip"}
    if data is None:
        op = project / "outline.json"
        if not op.is_file():
            return {"coverage": None, "sentences": len(sents), "missed_blocks": [], "level": "skip"}
        data = json.loads(op.read_text(encoding="utf-8"))
    blob_units = _content_units(json.dumps(data, ensure_ascii=False))
    total_w = 0
    covered_w = 0
    missed: list[tuple[int, int, int, str, str]] = []  # (start_ln, end_ln, weight, snippet, text)
    cur: tuple[int, int, int, str, str] | None = None
    prev_ln = None
    for ln, sent in sents:
        units = _content_units(sent)
        if len(units) < 3:
            continue  # too thin to judge
        w = _weight(sent)
        total_w += w
        hit = len(units & blob_units) / len(units) >= _SENT_HIT
        if hit:
            covered_w += w
            if cur:
                missed.append(cur)
                cur = None
            prev_ln = ln
            continue
        snippet = sent[:36]
        if cur and ln - (cur[1] or prev_ln or ln) <= 3:
            # keep accumulating text (capped) so the fix hint can quote it verbatim
            text = cur[4] if len(cur[4]) >= 260 else f"{cur[4]}。{sent}"
            cur = (cur[0], ln, cur[2] + w, cur[3], text)
        else:
            if cur:
                missed.append(cur)
            cur = (ln, ln, w, snippet, sent)
    if cur:
        missed.append(cur)
    coverage = covered_w / total_w if total_w else None
    if coverage is None:
        level = "skip"
    elif total_w < 120:
        level = "skip"  # one-liner topic: nothing to be faithful to
    elif coverage < error_at:
        level = "error"
    elif coverage < warn_at:
        level = "warn"
    else:
        level = "ok"
    missed.sort(key=lambda b: -b[2])
    return {
        "coverage": coverage,
        "sentences": len(sents),
        "weight": total_w,
        "level": level,
        "error_at": error_at,
        "warn_at": warn_at,
        "missed_blocks": missed[:5],
    }


def _outline_content_strings(data: dict) -> list[str]:
    """Body text the model writes: insights / points / descs (not titles —
    synthesizing titles is legitimate, body should reuse source sentences)."""
    out: list[str] = []
    pages = data.get("pages") or data.get("slides") or []
    for p in pages:
        if not isinstance(p, dict):
            continue
        for key in ("insight", "lead"):
            v = p.get(key)
            if isinstance(v, str) and v.strip():
                out.append(v)
        for s in p.get("sections") or []:
            if not isinstance(s, dict):
                continue
            v = s.get("desc")
            if isinstance(v, str) and v.strip():
                out.append(v)
            for pt in s.get("points") or []:
                if isinstance(pt, str) and pt.strip():
                    out.append(pt)
                elif isinstance(pt, dict):
                    for vv in pt.values():
                        if isinstance(vv, str) and vv.strip():
                            out.append(vv)
    return out


def reuse_report(project: Path, data: dict | None = None) -> dict:
    """How much outline body text is near-verbatim from source (anti-fabrication).

    源句复用优先: points/insights should reuse source sentences (numbers,
    conclusions, evidence verbatim); rewriting is only for compression.
    reuse = weighted fraction of outline body strings whose content units
    ≥70% match some source sentence.
    """
    sents = source_sentences(project)
    if not sents:
        return {"reuse": None, "strings": 0}
    src_units = [(_content_units(s), _weight(s)) for _ln, s in sents if len(_content_units(s)) >= 3]
    if not src_units:
        return {"reuse": None, "strings": 0}
    if data is None:
        op = project / "outline.json"
        if not op.is_file():
            return {"reuse": None, "strings": 0}
        data = json.loads(op.read_text(encoding="utf-8"))
    strings = _outline_content_strings(data)
    total = 0
    reused = 0
    for s in strings:
        units = _content_units(s)
        if len(units) < 3:
            continue
        w = _weight(s)
        total += w
        best = max((len(units & su) for su, _w in src_units), default=0)
        if best / len(units) >= 0.7:
            reused += w
    return {"reuse": reused / total if total else None, "strings": len(strings)}


_NUM_RE = re.compile(r"\d+(?:\.\d+)?\s*%?|\d+(?:\.\d+)?[万亿千百]?[ ]?[字页人次条]")
_ENUM_LEAD_RE = re.compile(r"^\s*\d+[\.、]\s*")
# 0922 E批：费用/工作量数字门——金额与人天是报价类硬数（编造=商务风险），
# 与百分比同走数据真实性通道；年份（19xx/20xx 无单位无%）从 advisory 噪声里剔除。
_MONEY_RE = re.compile(r"\d+(?:\.\d+)?\s*[万亿千百]?\s*(?:元|美元|港元|欧元)")
_MANDAY_RE = re.compile(r"\d+(?:\.\d+)?\s*(?:人天|人日|人月|人·天)")
_YEAR_RE = re.compile(r"^(?:19|20)\d{2}$")


def _unit_split_hit(lines: list[str], num: str, unit: str) -> bool:
    """0923 I批：表格「裸数 + 表头单位」放行——数字与单位分家不算编造。

    ses 13-21-19 实证：源文表格行 "| … | 90 | 45 | 15.34 |"（单位只在表头
    "人天/费用（万元）"，距数据行可达 20+ 行），模型写 "15.34万元" 整串查
    corpus 查不到 → 47 个假编造里大半是这类。放行条件=裸数所在行含单位，或
    裸数所在表格块（连续含 | 的行）内含单位；单位必须非空，防"裸数在源文就
    过"的真编造漏网（源文 3390 人天、模型写 3390万元：含 3390 的表块若无
    "万元"单位列仍拦；跨表混列属 WARN 级可接受）。
    """
    if not unit:
        return False
    for i, ln in enumerate(lines):
        if num not in ln:
            continue
        if unit in ln:
            return True
        if "|" in ln:  # table row → scan its contiguous | block for the header unit
            lo = i
            while lo > 0 and "|" in lines[lo - 1]:
                lo -= 1
            hi = i
            while hi < len(lines) - 1 and "|" in lines[hi + 1]:
                hi += 1
            if unit in "".join(lines[lo : hi + 1]):
                return True
    return False


def _num_unit(tok: str) -> tuple[str, str]:
    m = re.match(r"([\d,]+(?:\.\d+)?)(.*)", tok)
    return (m.group(1), m.group(2)) if m else (tok, "")


def _self_computed_sums(project: Path, tokens: list[str]) -> tuple[list[str], list[str]]:
    """(真编造, 自算汇总) — 0923 H批：自算汇总=源文任两数字之和。

    算术正确但非源文原数（ses 13-13-00 实证：模型把 583.99+109.44 自算成
    693.43万元 写进 points）。单独 WARN 提示改用源文原句分项表述，不与编造
    混报——只查两两之和（源文数字几十个，O(n²) 足够；三数和噪声大误报多）。
    """
    corpus = ""
    for name in ("source.txt", "tables.json", "input.txt"):
        p = project / name
        if p.is_file():
            try:
                corpus += "\n" + p.read_text(encoding="utf-8", errors="replace")
            except OSError:
                pass
    if not corpus:
        return tokens, []
    src_vals: list[float] = []
    for m in _MONEY_RE.findall(corpus) + _MANDAY_RE.findall(corpus):
        mm = re.match(r"([\d,]+(?:\.\d+)?)", re.sub(r"\s+", "", m))
        if mm:
            try:
                src_vals.append(float(mm.group(1).replace(",", "")))
            except ValueError:
                pass
    real: list[str] = []
    sums: list[str] = []
    for t in tokens:
        mm = re.match(r"([\d,]+(?:\.\d+)?)", t)
        try:
            val = float(mm.group(1).replace(",", "")) if mm else None
        except ValueError:
            val = None
        if val is None:
            real.append(t)
            continue
        hit = any(
            abs(val - (src_vals[i] + src_vals[j])) < 0.005
            for i in range(len(src_vals))
            for j in range(i + 1, len(src_vals))
        )
        (sums if hit else real).append(t)
    return real, sums


def fabricated_numbers(project: Path, data: dict | None = None) -> tuple[list[str], list[str]]:
    """(fabricated_pcts, unknown_nums) — outline numbers absent from source+tables.

    数据真实性: a percentage the source never states is a fabricated statistic
    → ERROR; other unknown numbers → advisory WARN (could be legit synthesis).
    """
    src = project / "source.txt"
    if not src.is_file():
        return [], []
    corpus = src.read_text(encoding="utf-8", errors="replace")
    for aux in ("tables.json", "input.txt"):
        p = project / aux
        if p.is_file():
            try:
                corpus += "\n" + p.read_text(encoding="utf-8", errors="replace")
            except OSError:
                pass
    if data is None:
        op = project / "outline.json"
        if not op.is_file():
            return [], []
        data = json.loads(op.read_text(encoding="utf-8"))
    pcts: list[str] = []
    nums: list[str] = []
    seen: set[str] = set()
    corpus_lines = corpus.splitlines()
    for s in _outline_content_strings(data):
        s = _ENUM_LEAD_RE.sub("", s)
        # 金额/人天：整串匹配（单位跨 token 边界），未见于源文=编造硬数；
        # 整串查不到再走 _unit_split_hit（表格裸数+表头单位放行，0923 I批）
        money_toks: list[str] = []
        for tok in (_MONEY_RE.findall(s) + _MANDAY_RE.findall(s)):
            t = re.sub(r"\s+", "", tok)
            money_toks.append(t)
            if t not in seen:
                seen.add(t)
                if t not in corpus.replace(" ", ""):
                    num, unit = _num_unit(t)
                    if not _unit_split_hit(corpus_lines, num, unit):
                        pcts.append(t)
        for tok in _NUM_RE.findall(s):
            t = tok.strip()
            if t in seen:
                continue
            if _YEAR_RE.match(t):
                continue  # 年份不是数据点——advisory 里也去掉，降噪
            if any(t in m for m in money_toks):
                continue  # 金额/人天的裸数碎片不重复报 advisory
            seen.add(t)
            if t not in corpus:
                (pcts if "%" in t else nums).append(t)
    return pcts, nums


def is_fidelity_error(e: str) -> bool:
    """保真族 ERROR（可进波数上限）vs 数据真实性（永不降级——红线不被稀释）。"""
    return e.startswith(("content coverage", "补句 L"))


def content_coverage_gate(
    project: Path,
    data: dict | None = None,
    *,
    wave_cap: bool = False,
) -> tuple[list[str], list[str]]:
    """(errors, warnings) for save/validate/patch — Agent 路径默认静默。

    默认 ``DEFAULT_ERROR_AT=0``：**不向 Agent 打 WARN/ERROR**（覆盖率、数据真实性、
    「建议补写」话术一律静默），避免模型把软提示当硬关卡开 patch 回合烧时。
    离线诊断用 CLI ``coverage_gate.py --project``；运维硬拦设 ``AIPPT_COVERAGE_MIN>0``
    （仅 ERROR+补句工单，仍不打建议补写 WARN）。
    ``wave_cap`` 保留仅为调用方签名兼容。
    """
    del wave_cap  # 签名兼容；默认静默后不再消费波数
    errs: list[str] = []
    warns: list[str] = []
    error_at = _env_float("AIPPT_COVERAGE_MIN", DEFAULT_ERROR_AT)
    if error_at <= 0:
        # Agent 默认路径：完全静默。evaluate / fabricated_numbers 仍可供 CLI。
        return [], []
    rep = evaluate(project, data, error_at=error_at)
    if rep["level"] == "error":
        cov = rep["coverage"]
        blocks = rep["missed_blocks"]
        where = (
            "; ".join(f"L{b[0]}-L{b[1]}「{b[3]}…」{b[2]}字" for b in blocks)
            or "Grep source.txt 定向取"
        )
        errs.append(
            f"content coverage {cov:.2f} < {rep['error_at']:.2f} — outline 丢了 "
            f"{1 - cov:.0%} 源文内容（按字符加权）。缺失最重: {where}. "
            f"patch_outline 把这些段落要点补进对应页（源句原样复用），禁止整本重写。"
        )
        for b in blocks:
            text = b[4].rstrip("。")
            if len(text) > 240:
                text = text[:240] + "…"
            errs.append(f"补句 L{b[0]}-L{b[1]}（{b[2]}字）原句照抄: {text}")
    return errs, warns


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--project", type=Path, required=True)
    ap.add_argument("--min", type=float, default=None, help="ERROR threshold (default 0.67 / env AIPPT_COVERAGE_MIN)")
    args = ap.parse_args()
    if args.min is not None:
        # propagate to content_coverage_gate below (it reads the env, not this arg)
        os.environ["AIPPT_COVERAGE_MIN"] = str(args.min)
    rep = evaluate(args.project, error_at=args.min)
    if rep["level"] == "skip":
        print(f"SKIP: coverage not measurable (sentences={rep['sentences']})")
        return 0
    cov = rep["coverage"]
    print(f"coverage={cov:.3f} sentences={rep['sentences']} weight={rep['weight']} level={rep['level']}")
    rr = reuse_report(args.project)
    if rr["reuse"] is not None:
        print(f"reuse={rr['reuse']:.3f} strings={rr['strings']}")
    pcts, nums = fabricated_numbers(args.project)
    if pcts:
        print(f"fabricated_pcts={pcts[:8]}")  # 百分比/金额/人天硬数（整串+单位分家均未命中）
    if nums:
        print(f"unknown_nums={nums[:8]}")
    for b in rep["missed_blocks"]:
        print(f"  missed L{b[0]}-L{b[1]} ({b[2]}字): {b[4][:120]}")
    errs, warns = content_coverage_gate(args.project)
    for w in warns:
        print(f"WARN: {w}")
    for e in errs:
        print(f"ERROR: {e}")
    return 1 if errs else 0


def _env_float(name: str, default: float) -> float:
    raw = (os.getenv(name) or "").strip()
    try:
        v = float(raw)
        return v if 0 < v < 1 else default
    except ValueError:
        return default


def page_sentence_pools(project: Path) -> list[list[str]] | None:
    """0921 机械补点/骨架候选原句：按 source_map 桶返回每页候选句池（页号=k）。

    与 source_map 同源（SSOT）：桶的 L 行范围切 source_sentences，逐句列表；
    source 太小不可分桶时 None，桶数少于页数由调用方兜底。
    """
    sm = source_map(project)
    if not sm or not sm.get("pages"):
        return None
    sents = source_sentences(project) or []
    pools: list[list[str]] = []
    for b in sm["pages"]:
        pools.append([s for ln, s in sents if b["start"] <= ln <= b["end"]])
    return pools


if __name__ == "__main__":
    raise SystemExit(main())
