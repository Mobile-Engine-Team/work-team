# 视觉与配图质量规则

> 2.0.0 运行时不读本文件。质量档、快速档、配图以 `docs/html-delivery-spec.md`、`references/content-design-prompt.md`、`references/fast-slot.md`、`references/image-plan.md` 为准。下面是旧变体体系的记录。


Agent 在写 `outline.json`、挂图、精修内容 SVG 时遵守本文件。实现参考：`scripts/beta_layouts.py`。

**结果目录只验收**：用户对观感的要求写进本文件 / `SKILL.md` / `image-slots.md`。禁止只改某次交付 outline 当结案。

## 标题 / 导语 / 栏框间距

| 元素 | 建议 y |
|------|--------|
| `h1` 标题 baseline | ≈ 94（chevron `y=56`） |
| `lead` 导语 | ≥ 130 |
| 有 lead 时内容栏顶 | ≥ 156 |
| 无 lead 时内容栏顶 | ≈ 112–130 |

**页标题必填**：每页 `pages[].title` 才是页眉 h1。禁止空字符串、「第N页」、`标题` / Untitled。`section_title` 是栏/卡标题，填了它不等于有页标题——空 `title` 会渲出空白 `<g id="header">`，成片看起来「每页标题都没了」。

反例：导语 `y=100` 与标题重叠；只写了 `试用范围` 等栏标题、页 `title` 留空。

## 文案长度甜区

| 字段 | 地板（dense） | 软上限（char_budget WARN） | 建议 |
|------|---------------|---------------------------|------|
| 卡族 `desc` | ≥36 | 默认 120 / 陈述≈100 | **36–100**；超上限无省略号可忽略 WARN |
| `points` 单条 | — | 按卡宽派生（宽 120 / 窄 80 / 栏式 84） | **`短标题：说明正文`**；标题 4–12 字；正文按 strategy.md「选句六档阶梯」字数跟料走（薄点/超容量=ERROR），独立成句，单行填满再换行；禁止口号、禁止多条共用一句 desc |
| 时序阶段名 | — | section_title 软帽 | ≤18 字 |

**禁止**为清 char_budget WARN 删 `points` / 压扁结构（违 G0/G12）。

## 全页几何契约（间距 / 溢出 / 遮挡）

适用于**所有模板、所有内容页**（引擎 `beta_layouts` + 门禁 `regress_delivery`）：

| 规则 | 要求 |
|------|------|
| **不过近** | 正文行距 ≥ `MIN_LEADING`(20)；色带/标题 → 下文 ≥ `MIN_REGION_GAP`(12) |
| **不过远** | 拉伸行距 ≤ `MAX_LEADING`(52)；空半屏靠加厚 outline，不靠把三点拉满屏 |
| **不溢出** | 内容视觉底边 ≤ `SAFE_BOTTOM_VISUAL`(688)；文字/色块不得画出卡片或画布 |
| **不遮挡** | 色条内图标不得 bleed；desc 不得盖住标题/圆标（步骤页硬检；其它页禁止叠字） |
| **不删层** | 有 points/tags 时禁止为「腾空」清掉 bullet 或 chip；挤则压缩 leading / 等行高，保密度 |

实现：`clamp_leading` / `safe_bottom` / `fit_h`；交付后跑 `regress_delivery`（含 visual `CONTENT_DY`、shape bottom、cramped WARN）。

## 叙事标杆与表格族观感

- **叙事**：字段按 `references/layout-data-contract.md` 写全；不参照其他产品的成稿。`regress_delivery` 的 hard 须为 0。
- **成稿验收**：`assemble_html_deck.py` + `svg_quality_lite.py` / `regress_delivery.py`（不再维护全变体 SVG 签批目录）

表格族观感（不得串味）：

| 变体 | 必有 chrome |
|------|-------------|
| `表格页` | `对照表` + 状态胶囊 + 底栏洞察 |
| `表格页-全宽` | `全宽对照` + 近全幅铺表、无洞察底栏 |
| `表格页-洞察` | 无角标/对照阶梯；主视觉=lead+矩阵；仅无 lead 时浅色「要点」条 |
| `表格页-表说明` | `表说明` + `读表指引` + 浅底「说明」条 |

## 引擎自愈

- `normalize_outline` / `validate_outline` / `validate_layout` 会调用 `autofix_outline`：
 - 宜忌栏序写反（左痛点/右期望）→ 自动对调前两栏
 - `images/` 覆盖不足 → 按门槛挂 `images/<file>`（不覆盖已有 img）
 - 无 list 的长 desc → 拆 `points`；**不再**补 `visual:"infographic"`（装饰矢量已停用）；points≥3 无 tags → 从短 point 升 tags（chip 显示截到 12 字）
- **只加厚不压扁**；不编造 bullet/KPI
- 关闭：环境变量 `AIPPT_NO_AUTOFIX=1`
- 槽位与出图配方：`references/image-slots.md` · `references/image-recipes-cm.md`
- 产品截图优先 `frame: browser|phone`（有 `img` 才装框；无图走软底板，禁止空浏览器框）
- 挂图：有 `images/` 须挂载；多栏禁双胞胎；无图走软底板 + dense（禁止装饰矢量 / illust / infographic）

## 配图决策树

```
有用户文档源图且主题匹配？
 ├─ 是 → images[] / section.img
 └─ 否 → 有联网检索图？
 ├─ 是 → images[] / fallback_images
 └─ 否 → 软底板 + dense（不生成装饰矢量 / illust / infographic）
 · 数据图表仍 chart.series → svg_charts
 · 栏头图标 chip 保留
```

有挂图时本页变体槽位数必须 == 本页挂图数（禁止空槽 / 禁止多挂浪费）。无图勿选配图页留空槽，改 0 槽文案变体。`visual:"infographic"` **已停用 / 勿再写**（装饰矢量默认关；仅 `AIPPT_ALLOW_VECTOR=1` 可开）。页面 scaffold SVG 是交付管线，不是装饰矢量图生成。

**按档位 + image-plan 配图（Hard）**：挂图数量跟用户 `image_option` 与 `.temp/image-plan.md` 走（精简最多 2 个内容页有图，源图与生图合计；有可用材料图时至少挂 1；适合放图的页各 1 张），**禁止**按抽出可挂图张数抬地板。清单要求贴图的页须改成配图槽变体并语义挂满；`槽位数≠挂图数` → **ERROR**。

**禁止**：在信息图里写死某一演示稿或某一产品的叙事文案。无 tags/points 时只用中性占位（理解/计划/执行/反馈），换主题后必须跟着该页大纲变。

用户通常只选模板：Agent 必须按 `references/from-source.md` 自动完成解析（`parse_all.py` 四件套）、联网补全、写大纲、挂图、导出。图表数字以 `tables.json` / 搜索真值为准，禁止编造。

**效果绝对优先（Hard）**：成片观感与信息密度高于一切耗时优化。只允许砍重复劳动与空转工具；禁止用降 dense、跳门禁、空配图、薄大纲换速度（见 `SKILL.md`「速度」）。

**硬规则补强**
- 有 `images/` 源图 → 必须挂到匹配页（`images` / `section.img`）；**六模板同一引擎**，不限 beta
- **挂图覆盖**：多配图档位却零挂载 → 记清单（相关图全进 `_unused` 旁路同样记清单）。精简有可用材料图时禁止整本零挂；无可用源图且生图失败才允许 0。数量以档位 + image-plan 为准，不按抽出张数抬门槛
- **档位 Soft 强调**：`lite` / `lite_candidates` 有料零挂为 Soft WARN（不挡发布）；挂图内容页超过 2 才记清单（源图与生图合计；1、2 不记）。`multi` 整本零挂亦 Soft，不设张数 Hard 下限。禁止为了凑满精简上限另找一张。源图对不上再为这一页生图
- **槽位精确匹配（F-32）**：配图页 `photo_slots == 本页 distinct hung`；禁止空槽软底板，禁止同页多挂闲置；双胞胎挂载 → ERROR
- **视觉燃料**：飞轮 / 流程 / 配图 / 架构 / 片感 → 有源图/联网图则挂图并选对应槽位数变体；无图则 0 槽 + dense + 软底板。**禁止**写 `visual:"infographic"`（已停用）。禁止「配图页无图」空壳——改 0 槽文案变体
- **易空母题**：飞轮/流程/行动清单/架构 → 每栏 ≥4 `points|steps|tags` + `desc`≥36 + 页/栏 `insight|quote|tags`；有界面截图时优先 `二栏页-配图` / `三栏页-配图` / `二栏页-架构`，少用裸飞轮
- **同页配图**：多栏配图槽**禁止双胞胎图**。`assign_slot_rasters`：先 `section.img`，再未用池图；**禁止** `pool[i % n]`。图不够槽 → **改更少槽变体或补挂图**（禁止「半页贴图半页空槽」）。无任何源图/联网图 → 全页 0 槽 + 软底板 + dense
- **有配图槽（须 N 图）**：`二栏页-配图/片感/宜忌/对比*/前后对比*/双竖屏`、`二栏页-通栏配图`(1)、`三栏页-配图/指标/流程`、`四栏页-1`、`图表页-双栏`。**无多栏配图槽**（勿硬凑挂图）：强调/步骤/甘特/表/图标网格；架构/左文右图/通栏为单槽（*对比类：无挂图时 0 槽）
- 一句话主题 → 配图张数按 SPEC §1.1，不另设至少 2 张；无图页走软底板 + dense；真数仍写 `chart.series`。**禁止** `visual:"infographic"` / GenerateImage 凑装饰矢量
- 图表页无 `chart.series` → 校验失败，不要指望引擎「猜」数字
- 宜忌四步：用 section `steps`/`tags`/`points`；缺省为中性占位（勿依赖产品专名）
- **禁止手改 svg_output**（含删 quotes.svg）；缺资源走引擎修复后重 scaffold
- 片感装饰矢量信息图（`loop` / `resonance` / `funnel` / … / `"infographic": "funnel"`）**已停用**；无图时用分层卡 + tags/points + 软底板。仅 `AIPPT_ALLOW_VECTOR=1` 可开旧路径
- 宜忌信息图仅用于 `二栏页-宜忌`（`layout_do_dont`）；**对比**用 `二栏页-对比`（`layout_compare`，品牌色+VS），二者不可互换
- 栏页应填到 `safe_bottom` 附近；下半屏大片留白 = outline 缺 points/tags 或布局未做密度预算
- **页级内容简介（`lead` / 升格 `insight`）**：与页标题**左对齐**、**微软雅黑 16 号**、行距 **1.2 倍**；全文同色（**不标红**；`**…**` / 【】 / 《》仅作去标记，不改色）。内容框顶边贴近简介（`BODY_TOP_WITH_LEAD`）。最多两整行、无 `…`；装不下则整段不画。**禁止**页底灰横框重复收束。**简约/yingxiao**：底图左侧色条约占 y112–133，简介基线用 `SIMPLE_LEAD_Y`（≈152）避开色条，禁止压条遮挡。
- **文字溢出（全变体）**：栏内 desc / 要点 / 总览 / 页标题 **禁止省略号**。页标题**单行**自动缩小字号直至整句放下；空间不够时**先减要点条数**。页级 `insight` 升为标题下纯文字总览（无灰横条样式）。
- **分层卡片栈**：全部二/三/四栏+时序卡族（含步骤/宜忌/飞轮/竖向/甘特等），引擎必须按下方「分层卡片栈」出图；图表/表格/架构/指标对除外。禁止退回「顶栏 + 一段字 + 勾选列表」的扁平卡
- **密度门槛（默认 dense）**：卡族每栏 ≥**4** 列表项 + `desc`≥**36** 字 + tags/insight；`AIPPT_DENSITY_PROFILE=baseline` 时回退 ≥3 / ≥24。薄大纲 → `validate_*` **ERROR**（不编造补点）
- **反留白**：内容页禁止「呼吸感」大空；装饰不得挤掉要点；`max_y<500` ERROR，`500–559` 视为偏稀（G13 WARN，W4）；目标 ≥560
- **引擎铺满**：无源图默认软底板（不画 illust / infographic）；有 `tags` 必出 chip；内容少时拉高色块。有 `insight` 且无 `lead` 时升为标题下总览（不编造文案，不画页底横条）
- 空半屏：`regress_delivery` 栏页 `max_y<500` **ERROR**（四栏 `<480`），`<560` WARN；scaffold 前务必过校验
- **并列缺口 / 罗列制约**：4 条体验缺口、能力短板、**且无匹配界面图** → `四栏页-图标网格`。禁止 `四栏页-左图右文` 六格缩略图。有匹配源图且图多 → `四栏页-1`（`meet`）挂满，不要用图标网格把图闲置。
- **竖屏截图**：`二栏页-左文右图`；两张竖屏对照 → `二栏页-双竖屏`。单张横幅主视觉 → `二栏页-通栏配图`。套不上现有变体 → 加渲染器 + `recipes/` + `planning.md`。
- **要点正文**：`points` 必须 `短标题：说明正文`（正文按 strategy.md 选句六档：字数跟料走、按卡宽派生——薄点/超容量=ERROR；点数≥5 的短点合规），各条独立；引擎单行填满再换行（最多约 4 行）；标题与正文留足行距，并在斑马行内垂直居中；禁止口号、禁止 desc 切句复用。

## 分层卡片栈

> **适用范围**：全部二栏/三栏/四栏/时序**卡族**（每次输入都按此出图）。**除外**：图表页、表格页、架构、指标对（专项结构）。 
> 实现核心：`paint_layered_card` + 各 `layout_*`；几何夹紧在卡内与 `SAFE_BOTTOM_VISUAL=688`（禁溢出/叠字）。 
> **一次过关**：厚 outline → `validate_layout` → scaffold → `python scripts/_smoke_all_card_stack.py`（+ `_smoke_f28_layered_cards.py`）。

### 单卡必出层（自上而下）

| # | 层 | 要求 |
|---|----|------|
| 1 | **色顶栏** | 品牌色头带 + 矢量图标 + 标题；右侧 **序号胶囊** `01/02…`；可选眉标（阵营 A / 行动侧 / 红灯） |
| 2 | **定位/摘要板** | 浅色圆角板 + 小徽章 + `desc`：**优先整段显示**（可 2–4 行，禁止 `…` 腰斩）；空间不够时**先减要点条数**再考虑缩行 |
| 3 | **关键要点** | `关键要点 · N` + 编号斑马行；`N` **按剩余高度动态收敛**（outline 可仍 ≥4，成片可更少）；正文无省略号 |
| 4 | **微度量（可选）** | `meter_bar`（演进%/占比%/严重度）——仅作视觉燃料，**禁止编造 KPI 文案进 outline** |
| 5 | **底 chip + 色脚** | section `tags` → chip（优先无图标，避遮挡）；卡片底 **4–5px 色条** |
| 6 | **页级总览** | 有 `lead` 或 `insight` 画在标题下（完整两行封顶）；**不**再画页底灰横框；对比页 VS 用双环 +「对照」标签 |

### 硬禁止

| 禁止 | 原因 |
|------|------|
| 全高左侧竖 spine 刷色 | 观感闷、易抢正文（用户否决） |
| 徽章与 desc 同 y / 空隙 &lt; 8px | 叠字 |
| 只有顶栏 + 灰底 bullets、无摘要板/无序号/无 chip|总览 | 层次不足 |
| 为炫层删 `points` / 假造百分比进 outline | 违三达标与真字段原则 |
| 表格单元格固定 `y+46` 不跟 `row_h` 居中 | 行高变化后文字上飘/下沉 |

### 变体 ↔ 栈映射（选型时就要想到）

| 变体 | 布局函数 | 徽章文案 | 额外元素 |
|------|----------|----------|----------|
| `二栏页-对比` | `layout_compare` | 定位 | VS 双环+对照；有图时顶图带；生态/垂直 meter；insight |
| `二栏页-前后对比` | `layout_before_after` | 现状/目标 | 箭头；有图时顶图带 |
| `二栏页-通栏配图` | `layout_hero_flush` | 通栏配图 | 全宽 meet + 图注（1 槽） |
| `二栏页-双竖屏` | `layout_dual_phone` | 双竖屏 | 双 phone chrome + 右解读 |
| `三栏页-风险色` | `layout_risk_rag` | 概要 | 红黄绿清爽色 `#E53935/#FB8C00/#43A047`；严重度 meter |
| `时序演进页-标准` | `layout_timeline` | 阶段 | 箭头轨序号；演进 meter；insight |
| `四栏页-矩阵` | `layout_four_col_1` | 价值 | 2×2 色顶栏+十字线；insight |
| `二栏页-陈述` | `layout_statement` | 定位（右） | 左「核心主张」+主张要点编号；右「行动侧」 |
| `二栏页-强调` | `layout_two_col_2` | 概要 | 双栏色头+序号+编号要点（短标题：正文）+chip |
| `三栏页-强调` | `layout_three_col_1` | 概要 | 三栏 F-28 分层卡，关键要点同构（不再 KPI 大方块） |
| `四栏页-指标` | `layout_four_col_2` | 结构 | 大 KPI（tags/metric）+ 占比 meter + 关键要点 |
| `四栏页-图标网格` | `layout_icon_grid` | 能力 | 色头序号+能力板+编号要点 |
| `时序演进页-甘特` | `layout_gantt` | 阶段 | 左阶段卡+进度条+关键要点 chip |
| `表格页-洞察` | `layout_table_insight` | — | 标题+lead+矩阵为主；去掉内容总览/对照要点/实心总述；无 lead 时浅色要点条；单元格写清论点/动作/结果 |

其它栏页（步骤/宜忌/行动清单/片感/流程/SWOT/前后对比等）由 `paint_layered_card`（或等价栈）强制对齐：色头 · 摘要 · 编号要点 · chip/insight；矮卡可省概要不可无「关键要点」；挤则压 leading，不删层。

### 专项剪影（非卡栈 · 六模板同几何）

几何只在 `beta_layouts` 写一次；各模板经 `apply_theme` 换 `CARD_ACCENTS` / 页眉，禁止为单模板另写结构。

| 变体 | 签批脸 | 禁止 |
|------|--------|------|
| `二栏页-指标对` | 左「主指标」色桅大数字 + 右解读票卡 | 左右孪生数字井 |
| `三栏页-主图配图` | 色头「主视觉」+ 收小主图 + KPI 条 +「图注」；右三场景卡 | 左栏通高铺满 |
| `二栏页-论点` | 左实底「主张」+ 右描边「反方」 | 左右同构卡 / 中缝辩盘 |

验收：`svg_quality_lite.py` / `regress_delivery.py`；`_smoke_kpi_pair_chrome` / `_smoke_six_template_silhouette`。

### 配图井按源图比例（F-76 · 六模板同几何）

栏内顶图 / 框上图 / 底图 / 侧图 / 图+辅区图井 / `四栏页-1` / 左图右文 / 左文右图：井宽高 = 源图 contain 进最大可用区（`meet_fill_size`）。图注贴实际图底。

### 四栏格栈

`四栏页-1`：格内左图右文分层卡。

### 配图栏统一入口（F-78 · 六模板同几何）

所有配图栏：`media_with_aux_geom` 先开井，`paint_media_with_aux` 画图+辅区（H 横拆 / V 竖叠）。`media_band_split` / `stack` / inset / side / foot 均为薄封装。改只改引擎。

**F-97**：`band_split=False` 必须走 cover（`inset_cover` / `foot_cover` / `side_cover`），禁止再拆 chip 辅区。属性矩阵（`模型/方案…` × ≥4 结论列）不得走洞察产品台——见 `docs/review-table.md` / `docs/bug-table.md`。

| 正例 | 反例 |
|------|------|
| 1691×834（≈2:1）→ 井 ≈312×154；四栏图顶 `01 · OA门户入口` + 下辅区 | 232×258 正方形井 + `meet`；条写 `image_16` /「配图」；图挡竖条 |
| `photo(fit="meet")` + 无灰底 | `h_lo` 把井撑回固定高；`letterbox_fill` 灰板 |
| 主图马赛克 / 页背景才 `slice` | 产品截图 `slice` 裁 UI |
| `band_split=False` → 居中 meet 铺满、无 chip | 传了 `False` 仍 `paint_media_with_aux` |

改井只改 `beta_layouts.fit_photo_well`；禁止为单模板 fork。细则 `image-slots.md` §7。

### Agent 写 outline 的配套（否则栈画不出来）

```json
{
 "title": "…",
 "insight": "一页一句收束（有则必画底条）",
 "quote": "陈述页大字主张优先",
 "sections": [
 {
 "section_title": "短标题",
 "desc": "≥24 字定位句（喂摘要板）",
 "points": ["入口覆盖：同步验证门户与移动端入口，避免只看一端得出片面结论。", "责任到人：缺口当日升级并回放，禁止口头对齐代替制度确认。"],
 "tags": ["chip1", "chip2"]
 }
 ]
}
```

- 二栏对比 / 陈述：恰好 2 sections，每侧 `desc`+`points`≥3+`tags`≥2 
- 风险色：恰好 3；时序：2–4 阶段；矩阵：恰好 4 
- **不要**为「看起来密」编造 meter 数字进 JSON——meter 由引擎装饰；真 KPI 只进 `chart`/`metrics`/`table_data`
- **不要**写 `["续约清单周更","扩科路径清晰",…]` 这种无正文口号；必须 `续约清单周更：……`。不要用脚本把 `desc` 按句号切开、多条要点共用最后一句。

### outline 字段约定

```json
{
 "title": "…",
 "lead": "可选；有则布局必须下移栏框",
 "images": ["../images/mounted_xxx.png"],
 "fallback_images": ["../images/gen_p1_0.png"],
 "sections": [
 { "section_title": "…", "desc": "…", "img": null, "image": "shield" }
 ]
}
```

- `images`：源图槽；空数组 = 本页不用源图 
- `fallback_images`：并入页级源图池（与 `images`/`section.img` 一起经 `assign_slot_rasters` 分配，禁轮询重复） 
- `visual: "infographic"`：**已停用 / 勿再写**（装饰矢量默认关；仅 `AIPPT_ALLOW_VECTOR=1` 可开）
- `section.img`：栏级贴图（优先）；凡 `_PHOTO_SLOT_VARIANTS` 内变体用 `assign_slot_rasters`：**每栏不同图**，不足则该栏软底板 
- `chart`：**全模板共用**矢量图表（`scripts/svg_charts.py`），见下节；**必须**有 `series`/`panels` 
- `prefer_image: true`：图表页强制用源图，不用自绘 chart 
- `points`：必须 `短标题：说明正文`；缺省时布局只渲染 `desc`，不再把同一段拆成假 bullets。禁止口号列表。 
- 宜忌 `steps` / `tags`：驱动 `二栏页-宜忌` 四步结构文案（勿写 `visual:infographic`） 

## 统计图表（全模板）

`图表页` / `图表页-全宽` / `图表页-双栏` 默认画 SVG 图表，由 html2pptx 变成可编辑形状。实现：`beta_layouts.draw_chart` + `svg_charts.py`，**6 套模板同一套引擎**，色板跟当前 `apply_theme` 主色。不再经 `svg_to_pptx`。

```json
"chart": {
 "type": "donut",
 "title": "核心能力权重",
 "center": "5维",
 "series": [{"label": "多渠道", "value": 26}, {"label": "记忆", "value": 22}]
}
```

双栏页用 `chart.panels[]`，每栏 `{type, title, series}`。 

`type`（8 种）：

| type | 用途 |
|------|------|
| `vbar` / `hbar` | 柱 / 条 |
| `donut` | 甜甜圈（`pie` 别名） |
| `grouped` | 分组柱（或 wide-row series / `chart.groups`） |
| `funnel` | 转化漏斗 |
| `waterfall` | 瀑布/桥图（`total: true` 或标签含合计/期末；负值为减少） |
| `radar` | 雷达（≥3 维；`spider` 别名） |
| `line` | 折线趋势（`trend`/`area` 别名） |

数字必须来自 `tables.json` / 原文；无数据时不要硬编占比。参考自 slides_maker / ppt-agent 清单，**自研 SVG**（勿拷 AGPL 代码）。

选型权威表（内容形状 → type → 必备字段）：[`docs/chart-catalog-f31.md`](../docs/chart-catalog-f31.md)（**Catalog-only**，无新图类型）。

## 矢量图标（全模板）

母题页用 `scripts/svg_icons.py`（**≥80** 个 24×24 填充 path，`ICON_PATHS`）丰富信息密度：圆标徽章、列表勾选、步骤/风险头、chip、标题旁小标。按 `theme_for` / 标题关键词自动选图。图标随 SVG→DrawingML 转为可编辑形状，勿外链 PNG 图标包。微件（meter/pill/chip）不得挤掉「关键要点」行。

### 主题 / 关键词 → icon（节选 e）

| 输入 | icon |
|------|------|
| theme `risk` / 词「风险」「告警」 | `alert` |
| theme `metrics` / 「指标」「KPI」 | `chart` / `trend` |
| theme `process` / 「流程」「步骤」 | `workflow` / `list` |
| theme `action` / 「行动」「清单」 | `clipboard` |
| 「安全」「网关」「合规」 | `shield` / `globe` / `legal` |
| 「性能」「冷启动」「并发」 | `perf` / `timer` / `cpu` |
| 「增长」「漏斗」「飞轮」 | `growth` / `funnel` / `wheel` |
| 「数据」「存储」「算力」 | `database` / `memory` / `cpu` |

完整映射：`THEME_ICONS` + `KEYWORD_ICONS` in `svg_icons.py`；门禁 `_smoke_f31_icons.py`。

## 三栏跳色（合风格、高区分）

多栏页 `CARD_ACCENTS` 前 3 色用「主色 + 跳色」三元组（非近邻蓝）：

| 模板 | Col1 | Col2 | Col3 | 思路 |
|------|------|------|------|------|
| beta | `#2F6FB0` | `#9BC4CB` | `#F5A623` | 蓝 / 青灰 / 琥珀 |
| cmit | `#0070BF` | `#00A0E9` | `#8CC121` | 主蓝 / CM 青 / 品牌绿 |
| simple | `#0070C0` | `#00A9A5` | `#ED7D31` | 主蓝 / 青绿 / 橙 |
| tech | `#0972FF` | `#756AF7` | `#00C2D4` | 电蓝 / 紫 / 青 |
| cmext | `#003A70` | `#0070C0` | `#00A3B5` | 海军蓝 / 主蓝 / 青 |
| cmint | `#003A70` | `#0070C0` | `#76C5FF` | 深蓝 / 主蓝 / 亮蓝 |

cmint 0922 六色定案（用户口径）：主蓝 `#0070C0`、深蓝 `#003A70`、亮蓝 `#76C5FF`、
浅蓝 `#C6E8FF`、中性灰 `#969696`（四栏第 4 色）、面板 `#F1F5FD`。六色外杂色
（`#00A3B5` 等）与蓝底黄字（`#FFFF00`）一律不进 cmint 渲染；色带标题/序号/徽章
统一白字；页总述（lead）黑字加粗（16pt `#000000`/700）。

语义红 `#C00000` 仅用于强调文案 / RAG / 宜忌，不进三栏与图表系列。

## 典型错配（禁止）

| 页面意图 | 错误挂图 | 正确做法 |
|----------|----------|----------|
| 宜·可控落地 | 星标增长图 | 宜四步结构（`二栏页-宜忌` + steps/tags） |
| 忌·裸奔上云 | 内存对比图 | 忌侧 steps/tags（勿写 `visual:infographic`） |
| 三足鼎立格局 | 部署饼图塞一列 | 三栏分层卡 + dense；无图走软底板 |
| 时代转折/范式 | 功能分布饼图 | 0 槽流程/飞轮 + dense；匹配图则挂联网/文档图 |

## 母题观感

- 步骤飞轮、三足鼎立：有 lead 时标题区要透气，栏框同步下移 
- 表格洞察：色列表头 + KPI 占比 + 赛道阶梯 + 洞察条，禁止纯灰表 
- 简陋「两框一箭头」flowchart PNG：改 0 槽步骤/流程变体 + dense（禁止装饰 infographic 凑画面） 

## 导出

目标文件被占用 → 写 `exports/<name>_vN.pptx`。
