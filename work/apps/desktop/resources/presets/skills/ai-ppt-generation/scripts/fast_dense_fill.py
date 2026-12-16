"""OPT-TE-11：快速档槽填充——保留导语与全部要点，卡内多行，禁半句截断。"""

from __future__ import annotations

import re
from html import escape


def _clean(text: str) -> str:
    t = re.sub(r"\s+", "", str(text or "").strip())
    t = t.replace("…", "").replace("...", "")
    # 大纲里常见「要点：xxx」——若不剥掉，占位替换会把「要点」写回正文导致死循环
    t = re.sub(r"^要点[：:]", "", t)
    return t


def clip_phrase(text: str, limit: int = 25) -> str:
    """压到 ≤limit：只在靠后断句处切开；切不开则整句留给 split_long，此处取前 limit 且不加点。"""
    t = _clean(text)
    if not t:
        return "说明"
    if len(t) <= limit:
        return t
    chunk = t[:limit]
    min_keep = max(14, (limit * 3) // 5)
    for sep in ("。", "；", "，", "、", ";", ","):
        idx = chunk.rfind(sep)
        if idx >= min_keep:
            return chunk[:idx]
    return chunk


def split_long(text: str, limit: int = 25) -> list[str]:
    """超长句拆成多条 ≤limit 的完整短句，禁止省略号。"""
    t = _clean(text)
    if not t:
        return []
    if len(t) <= limit:
        return [t]
    parts = [p for p in re.split(r"(?<=[，。；、])", t) if p]
    out: list[str] = []
    buf = ""
    for part in parts:
        cand = buf + part
        if len(cand) <= limit:
            buf = cand
            continue
        if buf:
            out.append(clip_phrase(buf, limit))
            buf = ""
        if len(part) <= limit:
            buf = part
        else:
            # 无标点长串：按 limit 硬切多段（仍无 …）
            while len(part) > limit:
                out.append(part[:limit])
                part = part[limit:]
            buf = part
    if buf:
        out.append(clip_phrase(buf, limit))
    return [x for x in out if x]


def pack_points(raw: list[str], want: int, limit: int = 25) -> list[str]:
    """把源要点铺成 want 条；先保留短句，超长拆开，不够再循环补最后几条的拆分。"""
    pool: list[str] = []
    for item in raw:
        for piece in split_long(str(item), limit):
            if piece and piece not in pool:
                pool.append(piece)
    if not pool:
        pool = ["按源材料可见能力归纳结论"]
    if len(pool) >= want:
        return pool[:want]
    # 仍不够：用靠后断句再拆已有条
    i = 0
    while len(pool) < want and i < len(pool):
        extra = split_long(pool[i], max(12, limit - 4))
        for e in extra:
            if e not in pool:
                pool.append(e)
            if len(pool) >= want:
                break
        i += 1
    while len(pool) < want:
        pool.append(pool[len(pool) % max(1, len(pool))] if pool else "材料要点")
    return pool[:want]


def extract_section_points(sec: dict) -> list[str]:
    """points → cells → desc（按 | 或 。 拆）。"""
    pts = [str(p).strip() for p in (sec.get("points") or []) if str(p).strip()]
    if pts:
        return pts
    cells = sec.get("cells")
    if isinstance(cells, list):
        pts = [str(c).strip() for c in cells if str(c).strip()]
        if pts:
            return pts
    desc = str(sec.get("desc") or "").strip()
    if not desc:
        return []
    if "|" in desc:
        return [p.strip() for p in desc.split("|") if p.strip()]
    return [p.strip() for p in re.split(r"[。；]", desc) if p.strip()]


def normalize_sections(sections: list[dict]) -> list[dict]:
    out: list[dict] = []
    for sec in sections:
        if not isinstance(sec, dict):
            continue
        title = str(sec.get("section_title") or sec.get("title") or "栏目").strip() or "栏目"
        points = extract_section_points(sec)
        out.append({"section_title": title, "points": points or ["说明"]})
    return out


def _synth_lead(lead: str, sections: list[dict], limit: int = 48) -> str:
    raw = _clean(lead)
    if raw:
        if len(raw) <= limit:
            return raw
        return clip_phrase(raw, limit)
    bits: list[str] = []
    for sec in sections:
        title = str(sec.get("section_title") or "").strip()
        if title:
            bits.append(title)
        pts = sec.get("points") or []
        if pts:
            bits.append(str(pts[0]))
        if sum(len(b) for b in bits) >= 24:
            break
    joined = "；".join(bits[:3]) if bits else "本页要点如下"
    return clip_phrase(joined, limit)


def _is_solid_ink(open_tag: str) -> bool:
    """只看 article 开标签上的底色，避免编号圆上的 background:var(--main) 误判。"""
    return bool(re.search(r"background\s*:\s*var\(--main\)", open_tag, re.I))


def _render_ul(points: list[str], solid: bool) -> str:
    color = "#F7FBFF" if solid else "var(--ink)"
    items: list[str] = []
    for i, point in enumerate(points):
        margin = "0" if i == len(points) - 1 else "0 0 4px"
        items.append(
            f'<li style="margin:{margin};font-size:12px;line-height:1.35;color:{color}">'
            f"{escape(point)}</li>"
        )
    return (
        '<ul style="margin:6px 0 0;padding:0;list-style:none;overflow:hidden">'
        + "".join(items)
        + "</ul>"
    )


def _render_ps(points: list[str], solid: bool) -> str:
    color = "#F7FBFF" if solid else "var(--ink)"
    chunks: list[str] = []
    for i, point in enumerate(points):
        margin = "6px 0 0" if i == 0 else "4px 0 0"
        chunks.append(
            f'<p style="margin:{margin};font-size:12px;line-height:1.35;color:{color}">'
            f"{escape(point)}</p>"
        )
    return "".join(chunks)


_ARTICLE_RE = re.compile(r"(<article\b[^>]*>)(.*?)(</article>)", re.I | re.S)
_UL_RE = re.compile(r"<ul\b[^>]*>.*?</ul>", re.I | re.S)
_TITLE_RE = re.compile(
    r"(<(?:h3|span)[^>]*>)(\s*)(标题|步骤|阶段)(\s*)(</(?:h3|span)>)",
    re.I,
)


def fill_slot(slot: str, sections: list[dict], lead: str = "") -> str:
    """按 article 顺序灌入栏目；重写 ul/p 以吃掉该栏全部要点（上限 4 条可见行）。"""
    secs = normalize_sections(sections)
    if "导语" in slot:
        slot = slot.replace("导语", escape(_synth_lead(lead, secs, 48)), 1)

    articles = list(_ARTICLE_RE.finditer(slot))
    if not articles:
        # 无 article：退回占位替换
        return _legacy_placeholder_fill(slot, secs, lead)

    n_art = len(articles)
    # 按格子数摊平要点：栏目标题优先对齐前几格，多出的格用「续」承接拆开的短句
    per_wants: list[int] = []
    for match in articles:
        body = match.group(2)
        li_slots = len(re.findall(r"<li\b", body, re.I)) or 4
        p_slots = len(re.findall(r">\s*要点\s*<", body))
        per_wants.append(max(li_slots, p_slots, 4))
    total_want = sum(per_wants)
    flat_raw: list[str] = []
    for sec in secs:
        flat_raw.extend(sec.get("points") or [])
    flat = pack_points(flat_raw, want=total_want, limit=25)
    assigned: list[dict] = []
    cursor = 0
    for i in range(n_art):
        want = per_wants[i]
        chunk = flat[cursor : cursor + want]
        cursor += want
        if i < len(secs):
            title = str(secs[i].get("section_title") or "栏目")
        elif secs:
            title = f"{secs[min(i, len(secs) - 1)].get('section_title', '栏目')}续"
        else:
            title = "续"
        assigned.append({"section_title": title, "points": chunk})

    pieces: list[str] = []
    last = 0
    for i, match in enumerate(articles):
        pieces.append(slot[last : match.start()])
        open_tag, body, close_tag = match.group(1), match.group(2), match.group(3)
        sec = assigned[i]
        title = clip_phrase(str(sec.get("section_title") or "栏目"), 16)
        points = list(sec.get("points") or [])
        if len(points) < per_wants[i]:
            points = pack_points(points, want=per_wants[i], limit=25)
        solid = _is_solid_ink(open_tag)
        body2 = body
        if _TITLE_RE.search(body2):
            body2 = _TITLE_RE.sub(
                lambda m: f"{m.group(1)}{m.group(2)}{escape(title)}{m.group(4)}{m.group(5)}",
                body2,
                count=1,
            )
        elif "标题" in body2:
            body2 = body2.replace("标题", escape(title), 1)
        elif "步骤" in body2:
            body2 = body2.replace("步骤", escape(title), 1)
        elif "阶段" in body2:
            body2 = body2.replace("阶段", escape(title), 1)
        if _UL_RE.search(body2):
            body2 = _UL_RE.sub(_render_ul(points, solid), body2, count=1)
        elif re.search(r">\s*要点\s*<", body2):
            # icon-rows 等用连续 <p>要点
            body2 = re.sub(
                r"(?:<p\b[^>]*>\s*要点\s*</p>\s*)+",
                _render_ps(points, solid),
                body2,
                count=1,
                flags=re.I,
            )
        else:
            body2 += _render_ul(points, solid)
        # 底条/残留占位：只替换「>要点<」整段，避免正文含「要点」时死循环
        foot = points[-1] if points else "按源材料可见能力归纳结论"
        body2 = re.sub(r">\s*要点\s*<", f">{escape(foot)}<", body2)
        pieces.append(open_tag + body2 + close_tag)
        last = match.end()
    pieces.append(slot[last:])
    slot = "".join(pieces)
    slot = re.sub(r">\s*导语\s*<", ">本页要点如下<", slot)
    slot = re.sub(r">\s*图注\s*<", ">说明<", slot)
    return slot


def _legacy_placeholder_fill(slot: str, sections: list[dict], lead: str) -> str:
    placeholders = len(re.findall(r"要点", slot))
    per = max(2, (placeholders // max(len(sections), 1)) if sections else 2)
    if "导语" in slot:
        slot = slot.replace("导语", escape(_synth_lead(lead, sections, 48)), 1)
    for sec in sections:
        title = clip_phrase(str(sec.get("section_title") or "栏目"), 16)
        points = pack_points(list(sec.get("points") or []), per)
        if "标题" in slot:
            slot = slot.replace("标题", escape(title), 1)
        elif "步骤" in slot:
            slot = slot.replace("步骤", escape(title), 1)
        elif "阶段" in slot:
            slot = slot.replace("阶段", escape(title), 1)
        for point in points:
            if not re.search(r">\s*要点\s*<", slot):
                break
            slot = re.sub(r">\s*要点\s*<", f">{escape(point)}<", slot, count=1)
    slot = re.sub(r">\s*要点\s*<", ">按源材料可见能力归纳结论<", slot)
    return slot


def outline_point_count(page: dict) -> int:
    n = 0
    for sec in normalize_sections(list(page.get("sections") or [])):
        n += len(sec.get("points") or [])
    return n


def filled_point_lines(inner: str) -> int:
    return len(re.findall(r"<(?:p|li)\b", inner, re.I))
