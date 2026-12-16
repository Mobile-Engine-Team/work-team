---
name: ai-ppt-generation
author: 黄彩云
description: 用 3 个预设模板从 PDF/Word/PPTX/Excel/HTML/图片/一句话生成可编辑 PPTX。公众版模型自带文生图与读图：配图用宿主 ImageGen，图意用宿主 Read（对标 teleagent_pptx）；禁止 mobilework_auth / 聚智 VL / scripts/image_gen.py 网关。信息不足可联网搜索。用户通常只选模板。触发词：SVG PPT、生成PPT、svg to pptx、Mobile Work PPT、ai-ppt-generation
compatibility: Mobile Work (mobile-coder); 使用客户端预置 Python 3.10+（Windows、macOS、Linux、统信上 `python` 与 `python3` 是同一份）；装包用 `python -m pip`
---

# ai-ppt-generation

> 三模板（中文全称见 Step 0）。内容页与壳层均写 HTML；成稿由 `assemble_html_deck.py` 导出。
> **作者**：黄彩云 · 斜杠命令 `/ai-ppt-generation`
> **依赖（Hard）**：默认已就绪——开场禁止装包 / 自检 / 探包。仅当脚本已报缺包错误时，才允许**一次**按 `requirements.txt` 安装。**禁止** `pip install python-docx`（正文用引擎 `read_document`；挂图/题注/表用 `scripts/docx_ooxml.py`）。
> **效果优先（Hard）**：有可用材料图时禁止全部弃用换速度；空配图不是优化。

画布 1280×720 · 字体默认微软雅黑（跨 OS 按宿主回退）· 脚本相对本技能根 · `PYTHONIOENCODING=utf-8` · 路径用 `/`。

完整规格见 `docs/html-delivery-spec.md`；本节为执行入口。细则维护见文末索引——**执行期默认不读**未开放的 `references/*`。

---

## 执行总览

1. **Step 0 澄清** → 立刻写 `user_constraints.json`（静默字段）并开工
2. **读材料** → `pipeline_boot` / `read_document` / 必要时搜索
3. **大纲** → `outline.md` + `outline.json` → `save_outline.py --from --replace-ok`
4. **配图** → `.temp/image-plan` + 填槽（快速 / 质量分流）
5. **成稿** → 质量：逐页 HTML；快速：大纲+配图后直接组装
6. **导出** → `assemble_html_deck.py` → 回报交付路径后停止

**Hard**：本技能自足，禁止用 `skill` 工具加载其他技能。工程目录必须在会话工作区，禁止建在技能安装目录下。

---

## Step 0：澄清（必做 · 极简）

**一次 `question` 弹框、内含三题依次问**（Hard）：① 交付形态；② 三模板（必选）；③ 制作方式（快速/质量）。**禁止**拆成多次弹框、禁止一题一弹；已给出的项跳过（见下）。选项须带解释，禁止只列光秃选项名。

**「快速/质量」是排版专属字段**：交付形态已明确（或可推断）为网页 / HTML / 网页演示时，第三题不弹、选项与说明中不出现任何「快速模式 / 质量模式 / 制作方式」字样（Hard）。

**只允许问**：① 交付形态；② 三模板（必选）；③ **仅排版 PPT** 的制作方式（快速/质量）。  
**禁止**问场景、页数、呈现偏好、配图；**禁止**发「将按以下配置执行」摘要。

### 按交付分流（Hard · 互斥题单）

| 交付 | 交付形态已明确时弹框内容 | 禁止出现 | 落盘 |
|------|--------------------------|----------|------|
| **排版 PPT** | 三模板 + 制作方式（快/质，不设默认；原文已写也再确认一次） | — | `step0_commit --delivery pptx --mode …` |
| **网页演示** | **只问**三模板 | **任何**「快速模式 / 质量模式 / 制作方式」选项或说明 | `step0_commit --delivery html`（脚本强制 `mode=quality`） |

**Hard NEXT（必问题齐后）**：下一工具必须是  
`python scripts/step0_commit.py --project <工程> --delivery html|pptx --template <id> [--mode fast|quality]`  
→ 立刻开工。禁止手写残缺 `user_constraints.json` 代替本脚本；禁止 commit 后再弹快/质。  
`delivery=html` + `mode=fast` 会被 `user_constraint_errors` / `step0_commit` **硬拒**。

**禁止**上传 PPTX 套版；用户带来的 `.ppt`/`.pptx` 只作源材料。

### `question` 弹框

- **一次弹框按序含全部仍缺题**（交付形态 → 模板 → 制作方式）；**禁止**一题一弹、禁止把制作方式另开一轮追问
- 每题 `options` 必须是下方标准全称；模板题 `multiple: true`
- **禁止**占位项；**禁止**同轮塞入场景/页数/呈现/配图题
- **禁止**在网页路线的弹框里混入「制作方式」题

### 静默默认（用户无感知；由 `step0_commit` 写入）

| 路线 | 写入字段 |
|------|----------|
| 排版 · 快速 | `mode=fast`，`template=<所选>`，`page_preset=custom`，`target_content_pages=10`（约 10 页=封面+目录+内容+尾；**开场强调，计页 Soft 不挡发布**），`presentation_preference=agent`（合适页配图、有表/数则图表；**Soft**），`image_option=multi`（适合放图的内容页各 1 张；**开场强调挂图，零挂 Soft 不挡发布**） |
| 排版 · 质量 | `mode=quality`，`template=<所选>`，`page_preset=13-15`，`presentation_preference=balanced`，`image_option=lite` |
| 网页演示 | `delivery=html`，`mode=quality`（仅内部标识），`template=<所选>`，其余与排版·质量相同 |

用户原文已写明页数/配图/呈现时，以原文覆盖（`step0_commit` 之后可用补丁字段，但网页不得改成 `mode=fast`）。口吻默认对内务实（不写入约束、不问）。

### 题序 ①：交付形态

弹框第一题（交付形态已在原文或上下文明确时不弹）。

| label（完整写入 options） | description |
|---|---|
| 排版 PPT（.pptx）：内容可自由修改，适合汇报、协作和后续完善 | 内容可自由修改，适合汇报、协作和后续完善 |
| 网页演示（.html，有图片时包含 images/ 目录）：视觉效果丰富，支持交互，适合演示、展示和发布 | 视觉效果丰富，支持交互，适合演示、展示和发布 |

只说「做个 PPT」不算已指定格式，仍须问。

### 题序 ②：模板（可多选）

```markdown
- **云感亮蓝（biz）**：商务汇报壳，亮蓝主色，稳重清晰。
- **产品亮蓝（report）**：留白更多、装饰更少，聚焦内容。
- **空灵感（tech）**：雾感科技风，适合方案与数字化材料。
`

对用户话术**禁止**出现「套用 cmint/simple/tech 内容几何」等内部壳层映射说明（下表仅供 Agent 内部对照）。

| 中文全称 | id | 内部壳 |
|----------|-----|--------|
| 云感亮蓝 | biz | cmint |
| 产品亮蓝 | report | simple |
| 空灵感 | tech | tech |

模板齐 → 网页路线即全部必问题齐 → `step0_commit.py --delivery html --template <id>` → 开工。

### 题序 ③：制作方式（仅排版 PPT；网页路线不弹本题）

仅当交付为排版 PPT（`.pptx`）时，与模板同框按序作为下一题（不设默认）。模板话术用题序 ② 的表。

**给用户看的选项说明（`label` / `description` 必须带冒号后全文，禁止只写「快速」「质量」）：**

| label（完整写入 options） | description |
|---|---|
| 快速模式：生成速度更快，适合内容较简单、希望快速完成 PPT 的场景 | 生成速度更快，适合内容较简单、希望快速完成 PPT 的场景 |
| 质量模式：页面设计更精细，内容和版式经过更充分的检查，适合汇报、方案等对 PPT 质量要求较高的场景 | 页面设计更精细，内容和版式经过更充分的检查，适合汇报、方案等对 PPT 质量要求较高的场景 |

**两种制作方式怎么跑（脚本静默写入；模型按 `mode` 跟 NEXT=）：**

| | 快速模式 `mode=fast` | 质量模式 `mode=quality` |
|--|----------------------|-------------------------|
| 适合 | 内容简单、要快出稿 | 汇报/方案、版式与检查更细 |
| 静默配置 | 约 10 页（含壳）、`agent`、`multi` | 13–15 页、`balanced`、`lite` |
| 大纲 | 薄清单：`page_motif` + 短要点 | 完整分页大纲（封面/目录/内容/尾 + 够写画面的要点） |
| 成稿 | save 后配图 → 一次 `assemble`（PptxGen 为主） | save 后脚本自动开写 → 逐页 `design_note`→填图→HTML→`--check-only` |
| 大纲门 | Hard：motif 可映射 + chapters；栏数/缺表 Soft heal | Soft：挂图槽/表形态不挡发布；缺真表结构仍 Hard |

模板 + 制作方式齐 → `step0_commit.py --delivery pptx --template <id> --mode fast|quality` → 开工。

---

## Step 0 后默认推进（Hard · 脚本落盘，不靠自觉）

弱模型：**不写「请确认 / 是否开始」**。必问题齐 → `step0_commit.py` **已写入** `user_constraints.json`（含静默默认）→ stdout / `_next_step` 的 `NEXT=` 就是下一工具。原样执行即可。

Step 0 → 首份 `outline.md` 之间，合法工具只有：`pipeline_boot` / Read cheat·map·image_names / Write `outline.md`→`outline.json` / `save_outline --from`。读完 map 的下一工具必须是 Write。

### 大纲发布后怎么开写（脚本自动）

| 模式 | 脚本行为（模型只跟 NEXT=） |
|------|---------------------------|
| **快速** | `save_outline` 成功 → NEXT= 配图 → `assemble` |
| **质量 / 网页** | `save_outline` / `pipeline_run` / `patch` 成功 → **自动**落盘 `_quality_pages_confirmed.txt` + 写页锚 → NEXT= Write `layout/page_N.json` → HTML → `--check-only` |

---

## 质量防空转（Hard · 跟 NEXT=）

**收敛策略（质量 / 网页 · 对标 teleagent 交付门）**：先写满内容页 HTML → Soft 只记不改 → 页够由脚本钉 `ACT=FULL_ASSEMBLE_NOW` → **下一工具必须全量 assemble**；禁止为 Soft 返工、禁止写页期倒退改大纲。非 P0（Soft/`DECK_SCOPE`）不挡阶段性草稿。

1. **开写 NEXT=**：只指向 Write `layout/page_N.json`（N=内容页序号，如 `page_1.json`；**禁止** `page_c01.json`）或本页 image-plan 并填图；HTML 为 `html_output/cNN.html`。大纲发布后脚本已自动钉锚。
2. **单页返工只打 Hard**：`--check-only` 看 `CHECK=`：仅 `FAIL_HARD` / `THIS_PAGE_HARD` / `LAYOUT_NAME` / 本页 `ERROR:` 才改本页；`MISSING_LATER_PAGE` / `DECK_SCOPE` / `PASS` / `PASS_SOFT` / `WARN` / `QA_OPEN` **只记不改页**。见到 `ACT=CONTINUE_NEXT_PAGE` → **立刻写下一页**；见到 `ACT=FULL_ASSEMBLE_NOW` → **立刻全量 assemble**（禁再 Edit 任意页）。Hard ≤3 轮；用尽 → 留最佳页进下一页。
3. **配图失败 fail-open**：生图失败再试 1 次 → 降级色块/形状，继续写本页 HTML。
4. **写页材料范围**：本页大纲字段 + **一次** `content-design-prompt.md` + image-plan 本行（不整读 map/source/outline.json）。**Hard：写页期禁止 Read / rg / Get-Content 任何 `skills/**/ai-ppt-generation/scripts/*.py`**（只跟 `_next_step.txt` 的 NEXT=/ACT=；翻源码=空转）。
5. **页够即装（脚本钉锚）**：`html` 数 ≥ outline 页、或缺 ≤1、或覆盖率 ≥80%、或卡住且过半 → 末页 `--check-only` **与** `pipeline_run` 均钉 `_next_step` 为全量 assemble，并打印 `ACT=FULL_ASSEMBLE_NOW`（须带 `--template`/`--delivery`）；缺页与铺满/同骨架等记 QA_OPEN，**仍导出可打开成稿**；仅真裁切再装 1 次。
6. **禁止倒退大纲**：写页已确认且已有 `html_output/c*.html` 时，`save_outline --replace-ok` **硬拒**（确需整本改大纲才加 `--unlock-outline-rewrite`）。写页期 `DECK_SCOPE` 只记 QA，**禁止**为此 save_outline。
7. **卡住自检 / timebox**：>2 分钟无新产物 → `pipeline_run.py --project <工程>`，**原样执行** `NEXT=` / `STALL=`（页够时 `FULL_ASSEMBLE_NOW`）。盘上 `.temp/timebox.md`（`T0`/`T_build+30m`/`T_review+40m`/`T_rescue+50m`，压缩不重置）：过 `T_build` 且覆盖过半、或过 `T_review` 仍无成稿 → 救援只允许 assemble / 真 Hard；过 `T_rescue` 仍无 → 停扩展并汇报。
8. **串行 Hard（一会话一份工程）**：同一 `MobileWork` 工作区同时只跑一份 AIPPT。`step0_commit` / `pipeline_boot` 见兄弟工程 `_aippt_active.lock` 或质量开写锚 → exit 2。**未出现 `DELIVERABLE:` / `.temp/deliverables.json` 前，禁止 step0/boot 第二份工程**；质量已开写 → **禁止**再开同主题快速档插队。
9. **制作方式钉死**：`assemble --mode` **必须**等于盘上 `user_constraints.mode`（`step0_commit` 写入）。缺 mode / CLI 与盘不一致 → exit 2。**禁止**无 step0、未选快速时手填 `--mode fast` 发明快速档。
10. **LLM API 错**：同回合对当前写页/工具 **重试 1 次** → 立刻继续写下一页（或跟 NEXT=）；**禁止**借机开「调研源码」回合（禁 rg / Get-Content / Read `assemble_html_deck.py` 等 scripts）；禁止新开第二份工程「换档重来」。

`pipeline_run` 遇旧 validate/patch 锚会清 `_trash` 并覆盖写页链；质量/网页上 `pipeline_tail` **REFUSE**（exit 2）并回指 `pipeline_run`。

**仍必须做**：铺满/重叠/缺 `px`/同指纹等 ERROR 改页（≤3 轮）、先图后 HTML、空 `design_note` Hard、真裁切再装 1 次。

---

## 读材料 → 大纲 → 配图 → 导出

### 1. 读材料 / 短主题先调研

- Office / PDF / Markdown 正文：引擎 `read_document` → 写入 `source.txt`
- 需要自备图、图注或 `tables.json`：`python scripts/parse_all.py --images-only --input "<源>" --output <project>`（禁止覆盖 `source.txt`）
- HTML / URL / csv / xmind / 纯图片，或 `read_document` 失败/截断：全量 `parse_all.py` / `ingest_source.py`
- **仅一句话/短主题**：禁止凭空写大纲。先内容规划 + `mobilework_search`（`scope=web`/`news`）；筛新闻发布时间时直接传 `freshness`，搜索内部取时。真实 URL 用 `webfetch` 取正文追加 `search_results.txt`；一次抓多条且 webfetch 未落盘才用 `fetch_urls.py`。搜索失败不换工具
- 覆盖率 / 源句 / 保真对 Agent **静默**（不为覆盖率开强制重写回合）；字数为软限；禁止脚本静默换句改写

### 2. 大纲（Hard · 快/质分叉）

短主题须调研落盘后再写。**无** `outline.part*`。一律一份 `outline.md` + 一份 `outline.json`。页题用信息架构短题；禁止杜撰 KPI/对外事实；写页时自觉换版式。

排版 / 网页约束一律经 `step0_commit.py` 写入（见 Step 0 Hard NEXT）。  
排版：须含 `"mode"` + `"template"` + 静默字段。  
网页：`"delivery":"html"` + `"mode":"quality"` + 模板 id + 质量静默字段；组装 `--delivery html --mode quality --template <id>`。

#### 快速（导出契约 · 一次过 `save_outline`）

- 按成片字段写；禁止 SVG 厚大纲注水、纯数字标签贴纸
- 每页必有 `page_motif`（可写中文变体名，脚本归一）：`statement` / `compare` / `table` / `table_wide` / `kpi` / `emphasize` / `matrix` / `process` / `icon_grid` / `v_steps` / `photo` / `system`（系统图：上调用方→中枢纽→下资产层）
- **Hard 仅此**：motif 可映射、内容页≥4 须 `chapters`≥2（栏数多出机械裁切；栏数不足 / 缺真表 → Soft heal 降级，不挡发布）
- **双层短句**：`section_title` ≤10 字 + `points` **≥2 句**（主句+补充，源句拆分不注水）；禁止裸指标、禁止「标题+空说明」
- 内容页宜 **3–5 栏** `sections`（对比页 2 栏）；每页一句 `lead`/`insight`（底条/侧栏吃）；表格单元格用自然短语
- **写作指引（非门禁）**：内容页可绘正文合计宜约 **180–220 字**（短句堆叠）；整本 `page_motif` 至少 **5 种**
- motif→版式自觉：`compare`→2 栏；`process`/`icon_grid`→3–5 栏；`kpi`→2–4 带数字点；`matrix`→≥4 点；`v_steps`→≥3 阶段；`table*`→≥3 行；`system`→≥3 栏（调用方+底座+资产层）；无图勿占 `photo`
- **校验策略（快速 Soft）**  
  - **不校验（无 Soft/无 Hard）**：页字数、单条字数、每页条数区间——只作文案目标，脚本不 WARN、不挡发布  
  - **仍 Soft（不挡发布 · 禁 rewrite 整本）**：约 10 页口径（计页含壳，精确目标 ±3 不提示）；呈现偏好 chart≥60%/禁连续纯文；无挂图照片槽变体；连续≥3 同 motif；纯字单栏 statement
- `save_outline` **跳过**机械补句与覆盖率/选句/SVG 密度门
- 过 `save_outline` 后直接配图（失败降级）+ `assemble` **一次**

#### 质量 / 网页

- 先落盘完整分页大纲（封面/目录/内容/尾；每页含章节、布局提示、够写画面的源句要点、配图说明）+ `outline.json`
- `save_outline` 成功后脚本**自动落盘开写锚**；下一工具执行其 `NEXT=`
- 质量大纲保持完整分页字段（不压成快速薄条）；质量仍走机械补句
- 内容页 ≥4 须写 `chapters` + 每页 `chapter:1..N`
- **大纲发布 Soft**：挂图槽 / 表格形态（论点·薄单元格·总览）→ Soft WARN，不挡发布；仅缺 `table_data`/`table_headers` 硬拦。Soft → 继续写页（不 rewrite 整本）

### 3. 质量档写页（一页闭环）

禁止先写完多页再统一检。

1. 写带坐标 `design_note`（进入写页 **Read 一次** `content-design-prompt.md`，之后各页不重读）
2. 定逻辑/布局与图槽（对照 `html/modes/` **改写几何**；禁工厂卡墙；禁同脚本只换 layout 名）
3. 有图槽 → 先更新 image-plan 并填图（语义名 `slide-{页}-{主题}`）→ 再写 HTML
4. HTML 须落地视觉层之一：`.card-blue` / `data-card` / `[data-band=kpi|focus]` / 浅底 / 左白右蓝；壳题 ≥40；KPI 条高 ≥100、数字 ≥48
5. **内嵌视觉 Hard**：并列/流程/对比栏的 `.icon-seat`+词表内联 SVG、流程箭头/连线、机制色带须写进本页 HTML；禁止事后 inject 脚本补图标
6. **单位 Hard**：槽内主块 `left`/`top`/`width`/`height` 一律带 `px`；坐标相对 `#slot`
6b. **画布壳 Hard（对标 teleagent）**：完整页须含 `body` 固定 1280×720（`margin:0;overflow:hidden`）+ `#slot`；禁止只交 `<head>+绝对定位碎片`。组装脚本会对碎片自动包壳并挂底图/页题，但仍应一次写对。
7. 落盘后自检 → `assemble_html_deck.py --mode quality --check-only`（无 `ERROR:` 才过）→ `slide-audit` 只消费改页类 ERROR（出画布/真裁切/遮挡/重叠，以及 >6px 文字溢出）；≤6px、低对比、warning **只记不改页**
8. 过了才下一页；每页开写前刷新 `_next_step.txt`；压缩恢复只读锚并执行 `NEXT=`
9. **ContextOverflow / 上下文近顶**：新开会话，只读 `_next_step.txt` 执行 `NEXT=`；禁止在已爆窗会话硬续
10. 视觉改稿最多 3 轮（缺 `px`/底带定位算机械修复，不占 3 轮）；字号 <18 不改页
11. `balanced`/`visual` 且配图非 none：挂图内容页宜 ≥40%（组装 Soft WARN）。精简最多 2 页有图；有材料图时宜挂 1–2（Soft）
12. 连续 2 页同 layout_mode / 同骨架指纹：Hard 须换槽几何。仍失败：保留最佳 HTML、继续下一页、文末汇总；禁止降级成快速骨架
13. 交付前封面/内容/尾抽样截图：须先用宿主 Read 读这三张（或刚改的那一张）
14. **计页钳制**：质量 `page_preset` 超档时 `save_outline` **拒发布**（合并内容页后再 save）；禁止带着超档大纲进写页

### 4. 快速档（导出契约 Hard + 成片 P0 + Soft 不 rewrite）

1. 按导出契约写完整 `outline.json`（含 `style_recipe`：**只能取 `Sharp|Soft|Rounded|Pill` 之一**；`biz/report/tech` 等是模板 id，**禁止**写进本字段。开场强调约 10 页，计页 Soft）
2. 按静默 `agent`+`multi` **开场强调**写 image-plan 并批量填槽；生图失败再试 1 次 → 色块降级继续（Soft）
3. `assemble_html_deck.py --mode fast --delivery pptx|html` **一次**导出
4. 默认 **PptxGenJS**；显式 `--engine html2pptx` 才退回手写槽
5. Soft 提示禁改大纲页型；相邻同版仅 WARN
6. pptx 后跑 `fast_deliverable_check.py --pptx <path>`（P0：空壳/伪 PNG/占位文案）；布局检测清单**建议查、不硬拦**（无报错页不必截图）

**快速 Hard**：大纲只拦 motif 可映射 + chapters（栏数/缺表 Soft heal）；成片只拦 P0（打不开、空壳、伪 PNG/SVG 伪装、占位字）。  
**快速 Soft（禁 rewrite）**：计页约口径（精确目标 ±3 **不提示**）、呈现偏好、挂图未满、版式单调、无图照片槽、配图失败降级。字数/条数**不设 Soft**。覆盖率/选句/SVG 密度不跑。  
**耗时**：Soft/WARN **禁止**整本重写；仅 ERROR 点名页 `patch`；组装默认一次。超时仍有可打开稿 → 标阶段性草稿交付（非 P0 不挡交付）。  
**出片后 Hard**：`.temp/deliverables.json` 已有可打开成稿 → Todo 全 completed + 回报路径；**禁止**再为 Soft/计页/`QA_OPEN` 做 `patch_outline` / 二次 `assemble`。

### 5. 配图

`image-plan.md` 一张表，来源列写材料图或生图。

| 档位 | 策略 |
|------|------|
| `none` | 不挂、不生 |
| `lite` / `lite_candidates` | 最多 2 个内容页各 1 张；有材料图时宜挂 1–2（**Soft 强调，不挡发布**）；超过 2 记清单 |
| `multi` / `multi_candidates` | 适合放图的内容页各 1 张；整本零挂 Soft WARN，不挡发布 |

**快速挂图（Hard · 防读图空转）**

1. 图意优先题注/文件名；需要语义时用宿主 **Read** 看材料图（禁 `mobilework_auth` / 禁聚智 VL）。
2. `ensure_img_desc` 仅写尺寸 stub（公众版不烧 VL）；**禁止**为挂图纠结反复 Read `img_desc.json` / 反复 `patch`。
3. image-plan **可空/弱匹配**；快速档不要求「构图对页题」。
4. 缺源图需要生图 → 宿主 **ImageGen**（禁 `scripts/image_gen.py`）；失败再试 1 次 → 色块降级。
5. 下一工具必须是 `assemble`；脚本会 **fail-open** 把未用材料图挂到尚无图的内容页。
6. 挂图 Soft（零挂/未满/照片槽无图）**只记不改、不挡发布、禁 rewrite**。

流程（质量仍可精选；快速跟上面 Hard）：先按图注/邻近正文匹配源图（一张源图优先只挂一页）→ 对不上才 **ImageGen** → 失败再试 1 次 → 仍不行降级形状。连续失败只放弃剩余生图槽；单槽失败不得停整本。

### 6. 导出

- 交付形态 / 制作方式 / 模板与用户已选一致；禁止再弹配置确认
- 质量：单页视觉未过、相邻同版、配图不符、先图后 HTML 未就绪、页数超预算、缺页 → 写入 `.temp/qa-issues.json`，用已有页继续导出
- 空 `design_note`、空高卡、材料图未挂、视觉家族超过 2 次 → 组装 Hard，须改页后重跑
- 质量 PPTX 默认一次 html2pptx；仅全量崩或 `--batched` 时分批。禁止为 Soft 反复全量组装
- 快速：布局检测清单
- 内容图编进页 HTML（data URI）；单张 >500KB 或整本内容图 >5MB 先压缩
- **pptx 登记**：`{任务名称}_output/{任务名称}{MMDD}.pptx`（任务名取大纲标题去「大纲」；非法字符按 OS 剔除）
- **html 登记**：`index.html` + 同级一张壳层底图
- 交付后勾完 Todo → 回报绝对路径 → **停止**。禁止再跑 scaffold/convert 冒充交付

---

## 图片图意与生图（Hard · 公众版宿主多模态）

对标 teleagent_pptx：公众版模型**自带**读图与文生图，**禁止**独立网关。

| 能力 | 正确工具 | 禁止 |
|------|----------|------|
| 材料图图意 | 宿主 **Read** 打开 `images/*`（可写回 `img_desc.json`） | `mobilework_auth` / 聚智 VL / 问用户描述图 |
| 缺源图配图 | 宿主 **ImageGen** → 落盘 `images/slide-{页}-{主题}.png` | `scripts/image_gen.py` / `aippt_image_gen_*` |
| 生图核对 | 宿主 **Read** 读刚生成的 PNG | 引擎 `read-image` 当唯一通道（Read 可用时优先 Read） |

**三层来源（越前越省）**：

1. 解析时正文顺序抽图 + 就近题注 → `img_desc.json`（`desc_source:"doc"`）
2. 强描述文件名（`desc_source:"filename"`）
3. 缺口图：宿主 **Read** 看图后补 `desc`（`desc_source:"host"`）——**不走聚智 VL**

写大纲：看 `source_map.txt` 桶内 `[image_file]` + `_img_cheat.txt`。先 Write `outline.md`，再落 `outline.json`。快速：发布后**禁止**为挂图反复改挂纠结。质量：可用 Read 校对材料图后立刻改挂，禁止空转。

读完 map 后 **下一工具必须是 Write**（禁止纯推理空转）。

```bash
# 可选：只写文件名+尺寸 stub（公众版不调 VL）
python scripts/postprocess.py --action ensure_img_desc --project <project>
```

**先大纲后补图意**：`outline.md` + `outline.json` 落盘前，禁止为盘图空转；需要图意时同回合宿主 Read，禁止 `mobilework_auth`。

---

## 三铁律（Hard）

1. **料不二读**：`source_map.txt` 是大纲阶段唯一读源，开头 Read 一次。禁止 Read `source.txt` 全文（缺句从 validate 补句行照抄；行内缺席才 `Grep source.txt`）。任何理由（含压缩）禁止重读全文。
2. **改不整本**：单页 `_patch_pN.json` → `patch_outline --page N --merge-file`；多页 `_patch_all.json` → `--patch-file`。禁止 `outline.part*` / 整本重写 / 为修错重 parse·联网·重跑全盘 Read。例外：save 尚未发布时草稿失败可覆盖 `--from --replace-ok`。
3. **贵操作只一次**：宿主 Read/ImageGen 按槽补齐即可，禁止空转重试；组装默认一次。

**压缩恢复**：只读 `_next_step.txt` → **立刻原样执行 NEXT=**。禁止重读 map/source/outline.json 全文、禁止重新规划。  
**ContextOverflow**：新开会话只读锚续跑，禁止在爆窗会话硬续。

---

## 命令流水线

```bash
# 工程目录：会话工作区，禁止建在技能安装目录下
# 技能根：skill 安装路径 / skill_root.py / 一次 Glob；禁止 USERPROFILE 后再叠 electron-dev 段

# 1) boot（模板确认后首条业务命令）
python "<技能根>/scripts/pipeline_boot.py" --src "<源文件>" --project $proj --template <template>

# 2) 大纲
# Write outline.md → outline.json →
python scripts/save_outline.py --project $proj --from $proj/outline.json --replace-ok

# 3–5) 配图 →（质量写 HTML / 快速直接组版）→ 导出
# 配图：材料图 → 宿主 Read 看图；缺源图 → 宿主 ImageGen（见 references/image-gen.md）
# 禁止 mobilework_auth / 聚智 VL / scripts/image_gen.py
# 质量 layout：page_1.json（禁止 page_c01.json）+ html_output/c01.html
python scripts/assemble_html_deck.py --project $proj --mode <fast|quality> --delivery <pptx|html> --template <id>

# 不确定下一步
python scripts/pipeline_run.py --project $proj

# 交付拷贝（可选）
python scripts/handoff_pack.py --project <project> --dest <交付目录>
```

找源：`python <技能根>/scripts/find_source.py`（印出 `SKILL_ROOT=` + `SOURCE=` + boot `NEXT=`）。禁止连环 Test-Path / 全盘 Recurse。

有 ERROR：多页一次 `_patch_all.json` → `patch_outline.py --patch-file`；单页才 `--page N`。用户已选配图张数时，不要用 `pipeline_tail.py --fix-hangs` 按抽出图张数补挂。

---

## Todo（Hard · 六条原文）

模板确认后 **一次** TodoWrite（快速/质量均须），只能用下列六条（与 `pipeline_state.PIPELINE_TODOS` 一致）：

1. `解析源材料` — `pipeline_boot` 后 `source.txt` 存在
2. `编写大纲并预挂图` — `outline.md` + `outline.json`；质量完整大纲后脚本自动开写
3. `配图计划与填槽` — `.temp/image-plan.md`（或不配图已标明）+ 路径已挂；无关键词也可弱匹配挂材料图
4. `内容页成稿（质量写 HTML / 快速组版）` — 质量：内容页 HTML 闭环；快速：大纲+配图就绪可直接 assemble
5. `组装导出成稿` — `{任务}_output/*.pptx` 或 `index.html`；脚本写 `.temp/deliverables.json`
6. `验收并回报交付路径` — 已回报绝对路径（看 `OK:` / `DELIVERABLE:`）

禁止第 N 条仍 `in_progress` 时做第 N+1 步；**快速档任意时刻最多一条 `in_progress`**（快速档第 4 条=assemble 快速组版本身，assemble 完成即 4、5 一并 completed，以脚本 `TODO_HINT=` 为准；质量档写页期 3、4 可并行推进，见脚本 `todos=` 提示）。TodoWrite 是**整板重写**：模板确认后只写上述六条原文，技能加载前的外部任务（检索/写报告/发邮件等）**不进板**，在最终回复里另行交代。成稿一旦存在，步骤 1–5 必须全部 `completed`。中断续跑时 Todo 按盘上产物对齐回填（`source.txt` / `outline.json` / `.temp/image-plan.md` / `.temp/deliverables.json` 的存在与 mtime），禁止凭对话记忆补勾、禁止冷启动重 parse。查白名单：`python scripts/pipeline_state.py todos`。快速档 `save_outline` / `assemble` 的 `TODO_HINT=` 须同步 TodoWrite，不得只写在 `_next_step.txt`。

---

## 渐进披露（Hard）

本文件是入口清单。运行期 Hard 已内联本文件 + 脚本输出（boot / NEXT= / `_next_step.txt`）。

| 必须 | 禁止 |
|------|------|
| 按本节写内容页，再跑 `assemble_html_deck.py` | 执行期 Read 未开放的 `references/*` / `examples/` |
| 细则留在盘上，改门禁由维护者读 | 把整份 skill dump 进对话 |
| 运行时只改**交付目录** | 运行时改技能安装目录 |

**执行期可开**：`quality-outline.md`、`content-design-prompt.md`、快速档说明（含 `fast-layout-strategy.md`）、配图细则（`image-plan.md` 等）。其余不读。

**维护索引（执行期不读）**：

| 主题 | 出处 |
|------|------|
| 端到端 / 联网 / 一句话补料 | `references/from-source.md` |
| 分层卡 / 密度 / 配图 cover | `references/visual-quality.md` |
| 槽位 == 挂图 | `references/image-slots.md` |
| outline 字段 / 栏数 / 表图 | `references/layout-data-contract.md` |
| 数字白名单 | `references/grounding.md` |
| 变体名 | `recipes/index.json` |
| 网页演示入口 | `references/html/gen-workflow.md` |

---

## 路径解析（Hard）

1. **优先**：`skill` 工具返回的安装目录；或 `python …/scripts/skill_root.py`（stdout `SKILL_ROOT=`）
2. **允许一次 Glob**：`**/skills/ai-ppt-generation/scripts/pipeline_boot.py` → 取其父之父为技能根 → 立刻 boot
3. **若必须自己拼路径**：优先 `Join-Path $env:MOBILEWORK_SKILLS_DIR 'ai-ppt-generation'`（POSIX：`$MOBILEWORK_SKILLS_DIR/ai-ppt-generation`）；环境变量缺失时才回退 `Join-Path $env:USERPROFILE 'cmcc\.mobilework\skills\ai-ppt-generation'`（POSIX：`$HOME/cmcc/.mobilework/skills/ai-ppt-generation`）。**禁止**中间再插 `electron-dev` / `openwork-dev-data` / `home`
4. boot / find_source 成功后的 `SKILL_ROOT=` **原样复用**

源文件：用户附件路径，或 `.mobilework/inbox/<session>/`（`find_source` 已覆盖）。对该 inbox 最多列一次；禁止全盘 Recurse。

---

## 写 / 改 outline（Hard）

| 做法 | 何时 |
|------|------|
| Write `outline.md` → Write 一份 `outline.json` → `save_outline --from --replace-ok` | 主路径 |
| 宿主 Write `_patch_pN.json` → `patch_outline.py --page N --merge-file` | validate 报 ERROR 后只改对应页 |
| `outline.part*` / `--auto-parts` / `--append-pages` | **禁止** |
| `write_utf8.py --stdin` 喂中文拼大纲 | **禁止** |

合法 `outline.json` 带 `_saved_by` + `_saved_digest`。已发布后改页走 `patch_outline`。诊断用 `Grep` 定向查字段，禁止自建 `_diag_*` 再 Read 回上下文；临时文件 `_tmp_` 前缀且同回合删。

### 宿主工具失败：一次绕行

失败后禁止同一工具空转重试。顺序：① 下表动作 → ② 机械修复（`fix_slots` / `fix_points`；已选配图张数时勿用 `pipeline_tail --fix-hangs`）→ ③ 复检 → ④ 仍无解才按 validate 点名改内容。禁止新写解析/拼接脚本。

| 症状 | 立刻做 |
|------|--------|
| 开场想跑 pip / selfcheck | **禁止**；立刻 `pipeline_boot`（或缺路径先 `find_source`） |
| `ModuleNotFoundError` | **一次** `python -m pip install -r requirements.txt` → 重跑；禁止为 docx 装 `python-docx` |
| Write aborted / 想写 outline | Write `outline.md` 或一份 `outline.json` |
| 已有 map、无 outline，却在 Read/长推理 | 下一工具必须 Write `outline.md`；不确定则先 `pipeline_run` |
| 无大纲时 Read `img_desc.json` | 违规；用 map 题注 + `_img_cheat`；Write `outline.md` |
| 已发布 outline 无 ERROR 仍整本重写 | 禁止；ERROR 页走 `patch_outline` |
| pptx 已出仍追 soffice/PDF/二次组装 | 禁止；结构完成即停 |

取文优先级：`read_document` → 必要时 `--images-only` → 全量 parse。材料已够（实质正文 ≥800 字且文档图 ≥3）禁止为补画面/叙事联网；原文与 `tables.json` 优先于搜索结果。

---

## 用户硬约束

1. **百分比**：只有显式 `%`/`％`（或 progress/pct 的 0–100）才画占比条。带单位数量禁止当进度。
2. **页数 / 封面 / 品牌**：用户明确要求时写入 `user_constraints.json`；`validate_*` 按此核对。快速默认约 10 页（Soft）；质量默认 13–15。
3. **验收分层**：结构验收 = outline + 可打开 pptx/html；视觉/栅格另记，且仅渲染后端可用时宣称通过。无后端 → 只交结构成稿，不宣称视觉通过。
4. **字体**：跨 OS 按宿主回退（Win 雅黑 / mac 苹方 / Linux Noto）；与上传套版无关。

---

## 质量门控摘要（Hard）

1. 先写 image-plan 再选版面；页内槽位数 == 挂图数；禁止用户选了配图却把材料图全进 `_unused` 后零挂（零挂 Soft WARN，仍开场强调要挂）
2. 字数/条数：仅写作指引（双句 points、页约 180–220、motif≥5），**不对齐 Soft 门**；质量不套用快速薄条硬顶
3. 真数据：图表须 `chart.series`；表须 `table_headers`+`table_data`
4. 栏数对齐：二栏↔2、三栏↔3、四栏↔4
5. 配图 cover：`band_split=False` 走 cover，禁止拆 chip 辅区
6. 一句话/短主题：先调研再写大纲；封面标题对齐用户原句
7. 目录 chrome：三模板（biz/report/tech）均出点亮页，不出总目录
8. 分章：内容页 ≥4 必须 `chapters` + 每页 `chapter`

---

## 硬约束清单

- 生成路线仅本地本技能；禁止金山云端 `aippt` / `kdocs-cli`；禁止 `skill` 调用其他技能
- Todo 只能用上述六条原文；禁止第 N 步未完成时做第 N+1 步
- 禁止递归搜源文件；禁止 USERPROFILE 后再叠 `electron-dev\…\home`
- 禁止问用户描述图；禁止 `mobilework_auth` / `scripts/image_gen.py`。材料图/生图用宿主 Read / ImageGen。抽样审页优先宿主 Read 截图（失败再降级其他识图工具）
- 禁止 PowerShell here-string / 管道写中文 JSON；禁止多轮 bash 拼大纲
- 禁止一次读完全部 references / examples
- 禁止运行时改技能安装目录
- 禁止 `svglib` / `cairosvg` / 任意 SVG→PNG 做验收；交付后立刻收口
- 禁止 `visual:infographic` / GenerateImage 凑装饰矢量
- 变体名来自 `recipes/index.json`
- 只选模板后必须交付成稿；信息不足则联网（国内），禁止缺料硬编
- 禁止手改内容页 SVG；成稿只用 `assemble_html_deck.py`
