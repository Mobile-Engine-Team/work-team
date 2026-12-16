# 布局 ↔ 大纲数据契约（六模板共用）

> **cmit / simple / tech / beta / cmext / cmint** 内容页都走 `beta_layouts.render_page`（`apply_theme` 换肤）。 
> 本契约对六套模板同样生效。内容不全时**加厚字段**，不要改 `layout_raw.txt` 制造重复页。 
> **通用原则**：渲染引擎不得针对某一源文件或某一产品硬编码列名或演示数据。品牌与对比项写在 outline 的 `table_headers` / `column_tags` / `table_data` 里。缺省仅为通用「方案A/B/C」。观感靠本页字段写全，不靠引擎特判。

## 1. 铁律

1. **用户说「内容没填完整」≠「布局不对」**。默认保持 `layout_raw.txt`，只改 `outline.json` / `layout/page_N.json` 后重跑 `build_page_briefs` + `scaffold_*`。
2. **栏数必须对齐（写 outline 时就要做对）**：变体有多少展示槽，outline 就准备多少个有效 `sections`（见 §3）。`insight` / `tags` **不能**顶一格；少了引擎**跳过空卡**，多了丢掉。不足与超额均为 ERROR。
3. **表格页必须给结构化单元格**，不能只写段落 `desc`。
4. **禁止手改 `svg_output`**：不要赌「哪些页可以手改」。栏页 / 表 / 图一律走 outline → brief → scaffold → export。手改常破坏导出分组导致错位。
5. **`outline.pages` = 内容页 only**：封面 → `meta` + `render_cover`；目录 → `render_toc`。不要写 `page_type: cover|toc` 进 pages，也不要给它们分配 `layout_raw` 行（会把「目录」渲成四栏矩阵等内容母题）。
6. **每页 `title` 必填（页眉）**：`pages[].title` → `<g id="header">` h1。`section_title` 只喂栏/卡头。空 title /「第N页」→ `validate_layout` ERROR，禁止靠栏标题顶页眉。

## 2. 表格页（`表格页-洞察` / `表格页-*`）

脚手架按以下优先级读数（`beta_layouts.table_rows_from_brief`，全模板）：

1. `table_data`（或 `table_rows`）
2. section 上的 `cells` / `row`
3. section `desc` 里用 `|` 分列（旧标杆写法）

列名来自 `table_headers[1:]` 或 `column_labels`；**表格页必须显式写 headers**（`validate_layout` 硬拒绝缺省）。未写时渲染虽会回退「方案A/B/C…」，但那只是兜底，正式稿不允许依赖。 
可选 `column_tags` 作为列表头副标题。 
缺列渲染为红色 **`[缺]`**；空格过多时 `validate_layout` / `svg_quality_lite` 会失败。

**页级总述（硬 · `表格页-洞察`）**：必须写 `lead`（≥16）或 `insight`（≥36）；`lead` 画在标题下，矩阵占主视觉——**不**再画「内容总览」角标、「对照要点」阶梯或实心「总述」底栏。无 `lead` 时才用浅色「要点」条承载 `insight`。单元格写清**论点 / 建设动作 / 验收结果**（多数格 ≥12 字）。禁止只扔关键词空表。headers/points/insight 须含论点·论据形态。数字与 `evidence[].quote` 见 [`grounding.md`](./grounding.md)。

### 热力矩阵（`表格页-热力`）

| 字段 | 要求 |
|------|------|
| `table_headers` | 显式行列名（禁止 `对比N` / `列1`） |
| `table_data` | ≥ **2×2** 可数值 cells（0–1 或 `%`）；**禁止**引擎编 0～1 |
| `heat_scale` | 可选 `risk`（默认）/ `seq` |
| `insight` | 有文才画底栏，无则不画 |

```json
{
 "title": "风险热力",
 "variant": "表格页-热力",
 "table_headers": ["", "影响低", "影响高"],
 "table_data": [
 {"dim": "概率高", "cells": [0.2, 0.9]},
 {"dim": "概率低", "cells": [0.1, 0.4]}
 ],
 "heat_scale": "risk",
 "insight": "高影响高概率优先处置。"
}
```

### 装框 / 状态（flag，非新母题）

| 字段 | 用法 |
|------|------|
| `frame` | `browser` \| `phone`，`section` 优先于 page；**有真图**才画 chrome |
| `status` / `status_tone` | 行动清单 pill；`tone∈ok\|warn\|risk\|neutral` |
| `recommend` / 表头含「推荐/主推」 | 评估矩阵 `corner_tab`；无语义不画 |

**不要**把「架构说明 / 网关能力 / 单列要点」硬套成表格页——用二栏架构或三栏。

### 推荐写法（任意模板）

```json
{
 "title": "方案对比",
 "page_type": "table",
 "table_headers": ["维度", "方案A", "方案B", "方案C"],
 "column_tags": ["主推", "备选", "合规"],
 "table_data": [
 {"dim": "定位", "cells": ["平台型", "工具型", "安全型"]},
 {"dim": "周期", "cells": ["12周", "6周", "16周"]}
 ],
 "insight": "按场景选型，避免一刀切。"
}
```

`normalize_outline` 会把 `table_data` 同步成带 `cells` + `|` desc 的 sections，并写入 brief。

### 图表对比（宽表 → grouped）

两种等价写法均可：

```json
{
 "chart": {
 "type": "grouped",
 "title": "MCP Tool数量对比",
 "series": [
 {"label": "Excel/表格", "WorkBuddy": 51, "CPAHelper": 38},
 {"label": "Word/文档", "WorkBuddy": 37, "CPAHelper": 41}
 ]
 }
}
```

或显式 `groups: [{label, values:[{label,value},...]}]`。引擎会把宽表转成分组柱，不再把缺失的 `value` 画成 0。

## 3. 变体容量（slots）

| 变体族 | 展示槽 | outline sections |
|--------|--------|------------------|
| 二栏页-*（除架构） | 2 | 恰好 2 |
| 二栏页-架构 | 4 | 1 左图文 + 最多 3 右侧模块 |
| 三栏页-* | 3 | 恰好 3 |
| 四栏页-* | 4 | 恰好 4（不足 → ERROR，不会用 insight 补格） |
| 二栏页-架构 | 4 | **≥2**（左图文 + 右侧模块）；`section_right` / `modules` 在 `normalize_outline` 合并进 `sections` |
| 时序演进页-* | 4 | 2–4 |
| 图表页-* | 灵活 | 2–5 + 可选 `chart`（勿手改 SVG 画柱状图） |
| 图表页-双栏 | 2 | 须 `chart.panels[0/1].series`（或 ≥4 条 page series 可对半分 / 2 张源图） |
| 表格页-* | 行数 | `table_data` 行或 sections；洞察表优先把垂直空间给矩阵（有 lead 时不留底栏）；表说明变体仍保留读表指引 + 说明条 |

`validate_layout` / `scaffold_*`：sections **多于或少于** slots（灵活骨架除外）→ **ERROR**。

### 源图必须挂载

挂图数量跟用户 `image_option` + `.temp/image-plan.md` 走（**不是** min(eligible,6) 地板）。精简最多 2 个内容页有图，源图与生图合计；有可用材料图时至少挂 1，禁止整本零挂；无可用源图且生图失败/已降级才允许 0。用户已选档位时不按抽出张数抬地板。与 VL_MAX 分离：挂图可>6，多余张可用文件名 stub。配图页必须 `photo_slots == hung`。脏图（logo/QR/过小）不计可挂。细则见 `SPEC.md` §1.1。
## 3.1 内容密度（真实字段，禁止引擎编造）

栏页观感来自 outline 真字段，**不是**引擎垫假 bullets / 假 KPI / 写死产品叙事。

| 变体 | 每栏最低真实列表 |
|------|------------------|
| 二栏/三栏一般（配图/矩阵…） | ≥3 条 `points`（或 `steps`/`tags`/`subsections`）+ `desc`≥20 字 |
| 片感 / 宜忌 / 步骤 / 风险色 / 对比 / 前后对比 / 陈述 / 漏斗 / 强调 / 论点 / 架构 / 流程 / 横幅 / SWOT | ≥3 条 + `desc`≥24 字（已有 ≥4 条列表时可略放宽） |
| 四栏页 | ≥2 条/栏 |
| 强调 / 论点 / 配图 / 二栏页-2 / 横幅 / 对比 / 宜忌 / 前后对比 / 陈述 / SWOT / 漏斗 额外 | 页或栏 `tags`≥2，或页级 `insight`/`quote`（撑满下半屏） |
| 图表/配图页（有 `images` / `chart.series` / metrics≥2） | **不强制** points；`desc`/`insight` 即可 |
| 表格页 | 用 `table_headers`+`table_data`，不靠 points |

缺 → `validate_outline` / `validate_layout` **ERROR**。信息不够先搜/`tables.json`，禁止硬编。

引擎侧铺满（不编造文案）：无源图默认软底板（不写 `visual=infographic`、不画 illust）；有 `tags` 必出 chip；稀疏时拉高色块；有 `insight` 无 `lead` 时升为标题下总览（不画页底横条）。`regress_delivery` 栏页 `max_y<500` ERROR。`visual:"infographic"` 已停用 / 勿再写。

### 四层视觉层次（Agent 写大纲时自检）

| 层 | 字段/表现 | 缺了会怎样 |
|----|-----------|------------|
| 1 色条标题 | `section_title` | 无栏头 |
| 2 正文块 | `desc`（够长） | 只有标题+空卡 |
| 3 要点块 | `points`/`steps`/`subsections` ≥3 | 下半留白 |
| 4 页级总览 | 栏内 `tags` chips；`lead`/`insight` 在标题下完整显示 | 栏脚空；或页底灰横框重复收束 |

引擎只负责把真字段铺满色块，**不会**发明第 3/4 层文案。

### 分层卡片栈

**全部**二/三/四栏+时序卡族（图表/表格/架构/热力/评估矩阵/指标对除外），引擎按 **色顶栏+序号 → 摘要徽章+desc → 关键要点编号行 → chip/色脚 → insight** 出图（详见 `visual-quality.md`「分层卡片栈」）。 
Agent 侧（** 默认 dense**）：卡族每栏喂齐 `desc`（≥**36** 字）+ `points`≥**4** + `tags`≥2；页级尽量写 `insight`（陈述优先 `quote`）。短料可设 `AIPPT_DENSITY_PROFILE=baseline`（≥24 / ≥3）。**禁止**为喂栈编造 meter/% 进 outline。

**desc 长度**：地板 dense≥36；char_budget 软上限（默认 120，陈述≈100）。**甜区 36–100**。超软上限仅 WARN；无 SVG 省略号时勿为清 WARN 删 points / 压扁。

**`points` 格式（硬）**：每条 `短标题：说明正文`。标题 4–12 字；正文≥**20** 字（宜 24–48），写清动作/原因，且各条不重复。禁止口号；禁止用 desc 切句给多条共用同一句。引擎 `_numbered_rows` 画加粗标题 + 灰字正文，**单行填满再换行**（最多约 4 行）。

### `page_role` / `verbosity`

| 字段 | 说明 |
|------|------|
| `page_role` | 可选：`opening` / `agenda` / `compare` / `process` / `metrics` / `risk` / `evidence` / `action` / `closing` / `other`。与 `layout_raw` 变体冲突 → **WARN**（含 `page_role`），不改变体名 |
| `verbosity` | 规划默认 `text-heavy`（按 dense 写满）；`concise` 仅用户点名 |

选型：内容形状 → **page_role** → 2～3 变体候选 → 决胜。冲突表见 `planning.md` / `docs/spec-f31-aggressive-open-source-migration.md` 附录 A。

### 导语步骤链 / motif / 金句

| 规则 | 说明 |
|------|------|
| 导语箭头链 | 仅检查 `lead`（不看 title）写成 `A→B→C→D` 时，sections/变体槽必须装得下；**禁止**为过校验改成三栏而丢掉一步 |
| `page_motif` | `do_dont` → **仅** `二栏页-宜忌`；`compare`/`对比` → **仅** `二栏页-对比`（A\|B + VS）；`before_after` → `二栏页-前后对比`；`statement` → `二栏页-陈述`；`swot` → `四栏页-SWOT`；`funnel` → `三栏页-漏斗`。motif/变体不一致 → WARN |
| `page_role` | 与上表并用；role=compare 却选宜忌 → WARN |
| 色块层次 | 栏标题用品牌色条/底；`desc`/`points` 分落在浅色块上，避免白底文字糊成一片 |
| section.`points` | 步骤页无 points → 不画空「关键动作」壳（扩写 `desc` 即可）；有 points 才出动作面板 |
| 交付产物 | 正式交付须含 `outline.json` + `layout_raw.txt` + `layout/` + `svg_output/`（`check_handoff`）；**禁止**只交 pptx |

### 图片字段约定

| 字段 | 含义 | 示例 |
|------|------|------|
| `img` / `images` | **真实图片路径** | `../images/foo.png` |
| `image` / `icon` | **矢量图标名** | `network` / `shield` / `rocket` |

若把图标名误写入 `img`（如 `"img": "network"`），脚手架**不会**生成 `<image href="network"/>`，会当作无图走软底板，并把该 token 用于栏头图标主题。`normalize_outline` 会把这类误用提升为 `image` 并清空 `img`。

真图井宽高跟源图走（`fit_photo_well`，六模板共用）。`scaffold_*` 的工作目录须是**项目根**，否则 `probe_image_wh` 读不到 `images/`、井会退回默认横图。细则 `image-slots.md` §7。

### 3.2 章分组（`chapters` · ≥4 内容页必填 · F-82）

总分结构：一份 deck 按叙事分成少数几章，一章覆盖多页。**内容页 ≥4 必须写**；缺省会退回逐页 1:1（每页一张 `lit_toc`）——`validate_*` **ERROR**。

```json
{
 "chapters": [
 {"title": "背景与结论", "lead": "为什么是现在"},
 {"title": "主体方案", "lead": "三层能力怎么落地"}
 ],
 "pages": [
 {"title": "…", "chapter": 1, "sections": […]},
 {"title": "…", "chapter": 2, "sections": […]}
 ]
}
```

| 规则 | 级别 |
|------|------|
| 内容页 ≥4 却缺 `outline.chapters`（None/空） | **ERROR** |
| `chapters[].title` 非空（章节页/目录需要标题） | **ERROR** |
| 每页 `chapter: k` 必填且为 int（写了 `chapters` 就不能漏页） | **ERROR** |
| `k` 连续非空 run 覆盖 `1..C`（禁止空章/乱序/断续） | **ERROR** |
| 共 **2–6 章**、每章 **2–4 页**（首/末章可 **1** 页；内容页 ≥4） | **ERROR** |
| 内容页 <4 → 可缺省 chapters（legacy 1:1） | — |

- 章号 = `chapters` 列表顺序（勿写 `no`；`normalize_outline` 会剥掉；字符串章名会转 `{"title": s}`）
- **编号策略**：内容页脚号 = **全局内容页序号**（分章不改页码）；章号只出现在总目录 / `NNa_chapter` / `NNa_lit_toc` 过渡页
- 分章**不占** `layout_raw` 行：`pages` 仍 1:1 对应布局行
- 总目录（**仅 cmext**）列**章题**；其余模板**无** `00*_toc`，只用点亮页。cmext 章节页 / 五模板点亮目录**每章首内容页前一张**（文件名 `NNa_chapter` / `NNa_lit_toc`，NN=章首页码）
- 校验入口：`validate_outline` / `validate_layout`（结构 ERROR 双拦）；冒烟 `_smoke_chapter_grouping.py`

## 4. 修复流程（内容空洞 / `[缺]` / 空白栏）

**正确**：改 outline（或一次换匹配变体）→ brief → scaffold → export。 
**错误**：直接编辑 SVG 加格子 / 改坐标。

```bash
python scripts/postprocess.py --action normalize_outline --project <p>
python scripts/postprocess.py --action validate_outline --project <p>
python scripts/postprocess.py --action validate_layout --project <p> --template <t>
python scripts/postprocess.py --action build_page_briefs --project <p> --template <t>
python scripts/postprocess.py --action scaffold_page --project <p> --template <t> --page <N>
```

`<t>` 可为 cmit / simple / tech / beta / cmext / cmint。

## 5. 封面标题

顶层 `title` 为「未命名演示」时，`normalize_outline` / `render_cover` 会从 `meta.title` 提升。

## 6. JSON / Python 引号（弱引擎常踩坑）

- **安全**：正文用 `“逻辑推理”` 或 `「逻辑推理」`；或全程 `json.dumps(..., ensure_ascii=False)`；编辑器直接 Write `outline.json` 亦可。 
- **会炸**：手工 JSON 写 `"desc": "从"逻辑推理"到执行"`（中间是 ASCII `"` U+0022）。 
- **不会炸**：真正的弯引号 `“”`（U+201C/U+201D）写在 UTF-8 的 `.py` 字符串或 JSON 正文里——**不是** SyntaxError 来源。 
- **禁止过度工程**：不要把弯引号改成 `\u201c` 转义，也不要为此另写「纯 ASCII 专用生成 outline」脚本。 
- **修复**：`python scripts/postprocess.py --action repair_outline --project <p>`（或 `normalize_outline`，读入时自动修复并回写）。
