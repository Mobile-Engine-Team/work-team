# 验证三处修复：壳层门禁 / title 重复 style 去重 / outline.md 派生
import io
import re
import sys
import tempfile
from pathlib import Path

SCRIPTS = Path(r"d:\project\client\apps\desktop\resources\presets\skills\ai-ppt-generation\scripts")
sys.path.insert(0, str(SCRIPTS))

import assemble_html_deck as A

fails = []

# ── 修 1：slide_shell_errors ─────────────────────────────
good = ('<!DOCTYPE html><html><head><link rel="stylesheet" href="../chrome/content.css"></head>'
        '<body><div class="slide" data-template="biz"><div class="slide-header">'
        '<p class="title" data-baseline="66" style="left:48px;top:48px">T</p></div>'
        '<div id="slot" style="top:132px;height:548px"><div>x</div></div>'
        '<div class="page-no">01</div></div></body></html>')
bare = '<div style="position:relative;width:1184px;height:548px"><div class="card-white">x</div></div>'
no_css = good.replace('<link rel="stylesheet" href="../chrome/content.css">', '')
no_slot = re.sub(r'<div id="slot"[^>]*>', '', good)

if A.slide_shell_errors(good) != []:
    fails.append("good page should pass, got %r" % A.slide_shell_errors(good))
if not A.slide_shell_errors(bare):
    fails.append("bare fragment should fail (no .slide)")
# css 缺失不再是 Hard：组装器会把色阶内联进 .slide，降为 QA_OPEN 提示
if A.slide_shell_errors(no_css) != []:
    fails.append("no-css page should not hard-fail (inlined ladder covers it): %r" % A.slide_shell_errors(no_css))
hard, qa = A.slide_css_usage_errors(no_css)
if hard or qa:
    fails.append("no-css page using only structural classes should be silent, got hard=%r qa=%r" % (hard, qa))
hard, qa = A.slide_css_usage_errors(good)
if hard or qa:
    fails.append("css-linked page should pass clean, got hard=%r qa=%r" % (hard, qa))
# 用了令牌但既未链 css 也未内联定义 → Hard（真实样式丢失）
token_orphan = good.replace(
    '<link rel="stylesheet" href="../chrome/content.css">', ''
).replace('<div id="slot" style="top:132px;height:548px"><div>x</div></div>',
          '<div id="slot" style="top:132px;height:548px"><div class="card-white">x</div></div>')
hard, qa = A.slide_css_usage_errors(token_orphan)
if not hard:
    fails.append("orphan token usage (card-white, no css, no inline def) should hard-fail, got hard=%r qa=%r" % (hard, qa))
# 用了令牌且已内联定义 → 仅 QA 提示（模板特化可能缺）
token_inlined = token_orphan.replace(
    '</head>', '<style>.card-white{background:#fff}</style></head>')
hard, qa = A.slide_css_usage_errors(token_inlined)
if hard or not qa:
    fails.append("inlined token should be QA-only, got hard=%r qa=%r" % (hard, qa))
print("fix1 slide_shell_errors:", "PASS" if not any("slide_shell" in f for f in fails) else fails)

# ── 修 2：title 重复 style 处理（正则级验证，与脚本同式）──
dup = ('<p class="title" data-baseline="66" style="left:48px;top:48px;font-size:37.33px;'
       'text-align:left;color:var(--main)" data-baseline="66" '
       'style="left:48px;top:48px;font-size:37.33px;text-align:left;color:var(--main)">T</p>')
dedup = re.sub(r'(<p class="title"[^>]*?style="[^"]*")[^>]*?\sstyle="[^"]*"', r"\1", dup, count=1, flags=re.I)
if dedup.count('style=') != 1:
    fails.append("dup-style dedup failed: %r" % dedup)
m = re.search(r'(<p class="title"[^>]*?)\s+style="([^"]*)"', dedup, re.I)
if not m:
    fails.append("rewrite regex missed data-baseline title")
else:
    out = m.group(1) + ' style="' + m.group(2) + '"'
    if out.count("style=") != 1 or "left:48px" not in out:
        fails.append("rewrite lost style content: %r" % out)
no_style = '<p class="title" data-baseline="66">T</p>'
if not re.search(r'(class="title")(?!(?:[^>]*\s)style=)', no_style, re.I):
    fails.append("backfill regex missed style-less title")
if re.search(r'(class="title")(?!(?:[^>]*\s)style=)', dedup, re.I):
    fails.append("backfill regex should not match title that already has style")
print("fix2 title style dedup:", "PASS" if not any("title" in f for f in fails) else fails)

# ── 修 3：outline.md 派生（13 页质量大纲，通过计页门禁）──
import outline_revision as R

pages = [{"title": "封面", "page_type": "cover"}, {"title": "目录", "page_type": "toc"}]
for i in range(1, 10):
    pages.append({
        "title": "P%d" % i, "type": "content", "chapter": 1,
        "variant": "三栏页-1" if i % 2 else "二栏页-1",
        "sections": [{"section_title": "s%d" % i, "points": ["a", "b"]}],
    })
pages.append({"title": "谢谢", "page_type": "ending"})

with tempfile.TemporaryDirectory() as td:
    proj = Path(td)
    (proj / "template.txt").write_text("biz", encoding="utf-8")
    (proj / "user_constraints.json").write_text(
        '{"delivery":"html","mode":"quality","template":"biz"}', encoding="utf-8")
    data = {"title": "t", "chapters": [{"title": "一"}], "style_recipe": "Soft", "pages": pages}
    try:
        R.publish_legacy_outline(proj, proj / "outline.json", data)
        md = (proj / ".temp" / "outline.md").is_file()
        if not md:
            fails.append("fix3: .temp/outline.md not derived")
        print("fix3 outline.md derived:", "PASS" if md else "FAIL")
    except Exception as exc:
        fails.append("fix3 raised: %r" % exc)
        print("fix3 outline.md derived: FAIL (%r)" % exc)

# ── 修 4：写页期 chrome/content.css 前置落盘 ──────────────
import tempfile, shutil as _shutil

with tempfile.TemporaryDirectory() as td:
    proj = Path(td)
    # 分支 1：缺失 → 拷贝技能自带 css
    A.ensure_chrome_css_for_check(proj)
    copied = (proj / "chrome" / "content.css").is_file()
    if not copied:
        fails.append("fix4: missing content.css not provisioned")
    # 分支 2：已有工程内 css → 不覆盖（全量 assemble 才强制刷新）
    (proj / "chrome" / "content.css").write_text("/* project-local */", encoding="utf-8")
    A.ensure_chrome_css_for_check(proj)
    if (proj / "chrome" / "content.css").read_text(encoding="utf-8") != "/* project-local */":
        fails.append("fix4: existing project css was overwritten")
    print("fix4 chrome css provisioning:", "PASS" if copied else "FAIL")

# ── 修 5：var(--gradient-*) 渐变误报 + 字号建议值 ─────────
band_var = '<div data-band="bottom" style="background: var(--gradient-light)"></div>'
band_lit = '<div data-band="bottom" style="background: linear-gradient(135deg,#EEF4FF,#D6E6FF)"></div>'
band_solid = '<div data-band="bottom" style="background:#EEF4FF"></div>'
if A.bottom_band_errors(band_var, ""):
    fails.append("fix5: var(--gradient-light) bottom band misjudged as non-gradient")
if A.bottom_band_errors(band_lit, ""):
    fails.append("fix5: literal gradient band should pass")
if not A.bottom_band_errors(band_solid, ""):
    fails.append("fix5: solid band should still fail")
# 主卡白底：var 渐变卡不计白卡
card_var = '<div style="position:absolute;width:300px;height:80px;background:var(--gradient-card)"></div>'
card_white = '<div style="position:absolute;width:300px;height:80px;background:#FFFFFF"></div>'
if A.solid_white_card_errors(card_var + card_var):
    fails.append("fix5: var-gradient cards counted as white")
if not A.solid_white_card_errors(card_white + card_white):
    fails.append("fix5: two white cards should still fail")
# 字号建议值
fe = A.font_errors("quality", '<p style="font-size:19px">x</p>')
if not fe or "19px" not in fe[0] or "18 或 20" not in fe[0]:
    fails.append("fix5: font hint missing nearest ladder value: %r" % fe)
print("fix5 gradient-var + font hint:", "PASS" if not any("fix5" in f for f in fails) else "FAIL")

print("=" * 40)
if fails:
    print("FAILURES:")
    for f in fails:
        print(" -", f)
    sys.exit(1)
print("ALL PASS")
