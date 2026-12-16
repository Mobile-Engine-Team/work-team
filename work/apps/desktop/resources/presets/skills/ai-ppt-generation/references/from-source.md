# 多源一站式生成

## 用户输入契约

用户通常只需：**源材料** + **模板选择**。 
**未说明模板时**：按 `SKILL.md` Step 0 弹框（与其他仍缺题同框依次问；中文全称、仅三套）并等待，不得默认代选，不得发明名单外的风格 id。**本版澄清不提供**文字「自定义」（`custom` 实现保留、下版再开）；用户口述自定义风格时引导改选三套之一。用户带来的 `.ppt` / `.pptx` 只作源材料解析，**禁止**当版式母版套用、禁止因此跳过风格或制作方式。对用户只用中文全称（可附序号）与对外观感描述，**禁止**向用户展示「套用 …」内部壳层映射；脚本再用内部 id。 
选完后禁止再追问页数/风格；自主跑通并导出（多选则每模板各导出一套）。

## 优先解析路径

```bash
python scripts/postprocess.py --action init_project --project <project> --template <template>

# 单文件 / URL / 逗号混合（推荐）— 只抽文本/表/图 + 尺寸 stub，不烧 VL
python scripts/parse_all.py --input "<材料路径>" --output <project>
# 或 URL：
python scripts/parse_all.py --input "https://example.com/page.html" --output <project>
```

写大纲并挂好 `images[]` / `section.img` 后，可选跑一次 stub（公众版不调 VL）：

```bash
python scripts/postprocess.py --action ensure_img_desc --project <project>
```

纯图 / 图很少时，可用宿主 Read 看图写图意；可选 `ensure_img_desc` 只写尺寸 stub。禁止 `--force` 空转，禁止 `mobilework_auth`。

产出（写入项目根，勿另建子目录）：

| 文件 | 用途 |
|------|------|
| `input.txt` / `source.txt` | 合并正文（同源同步） |
| `tables.json` | 结构化表 `[{source,sheet,title,headers,rows}]`，**图表/表格页必须用真数据，禁止编造** |
| `images/` | PDF/DOCX/PPTX 抽图（跳过 emf/wmf 与过小占位）；**PDF 默认最多保留 24 张**（`AIPPT_PDF_IMG_MAX`，去重/跳过小图，避免十万嵌图卡死）；挂图看文件名 + `img_desc`，留下的图必须挂进 outline |
| `img_desc.json` | `{文件名:{desc,width,height,orientation}}`；图意优先题注/文件名，缺口由宿主 **Read** 看图后补 `desc`。**禁止问用户** |

轻量备用（一句话 / 纯图 / csv 目录）：`scripts/ingest_source.py`（见下）。纯图摄入后请再跑：

```bash
python scripts/postprocess.py --action ensure_img_desc --project <project>
# 或：python scripts/describe_images.py --project <project> --append-source [--only-referenced]
```
旧入口：`ingest_pdf.py`。

### 图片：禁止问用户（Hard）

宿主 Agent 往往**不能**直接读像素（Read 报错 / 「模型不支持看图」）。本技能已内置 VL，**图意不靠宿主眼睛**：

```bash
python scripts/postprocess.py --action ensure_img_desc --project <project>
```

然后 Read `img_desc.json` 与 `source.txt` 中的 `IMAGE_DESC_BLOCK`，据此写大纲、选挂图。

| 禁止 | 正确 |
|------|------|
| 「模型不支持读图，请用户描述」 | 公众版用宿主 **Read** 看图；禁止问用户 |
| Read 图片失败就停工 / 追问 | 忽略像素 Read；用 VL 描述 + 正文继续 |
| 跳过描述空着 `desc` 还装看不见 | 先描述；VL 不通则 `desc=""` 仍按路径挂图 |
| parse 后再立刻全量盘图空转 / `--force` | 挂图后 stub 或宿主 Read 补图意 |

`parse_all` / `ingest_source` 结束时只写尺寸 stub；图意由宿主 **Read** 补（公众版 `can_vl()` 恒假，ensure 不烧 VL）。

### 边界

- `.pptx` → 抽幻灯片文本、表与 `ppt/media` 图片作**素材**；不复用原版式，仍按所选模板重新大纲/渲染
- `.xmind` → 脑图展平为层级 Markdown 写入 `source.txt`（`#`/`##`/… + 可选笔记）；**不**直接生成 `outline.json`，仍由 Agent 按模板写大纲
- `.xls` → 请用户另存 `.xlsx`（脚本会提示）
- HTML/URL：静态抓取；正文过少时提示另存静态页
- 网页图默认不下载（多为装饰）
- **配图引用看 `img_desc.json` 文件名与 desc**；**禁止因宿主不能看图而询问用户**。VL 不通则 desc 可空，仍挂路径继续生成。
- **宿主浏览器/Write 失败（Hard · 禁空转）**：宿主浏览器工具 404、Write aborted、outline `oldString` 失败 → **禁止重试同一工具**。立刻：`parse_all` / `ingest_source` / `write_utf8 --b64-file` / `patch_outline`（见 `SKILL.md`「宿主工具失败：一次绕行」）。取文勿以浏览器为主路径；两项目共用只写一份 `source.txt` 再复制。不因此多跑 VL / 生图 / 二次 convert。`parse_all` / `ingest_source` 非零退出 = 解析契约报「全部来源失败/零产出」（stdout JSON `failed_sources` 列明细）：换源或补材料，`partial=true` 时好源已保留。**禁止新写解析/拼接脚本。**

## 联网搜索补全（通用能力，不限一句话）

**只要信息不足就可以联网搜索**——不限于短输入。写大纲前、写大纲中、精修页时，凡判定素材撑不起密页或关键事实缺失，均应使用 `mobilework_search` 检索，按需用 `webfetch` 读取真实 URL 的正文。

### 搜索调用规则

- 普通资料使用 `mobilework_search` 的 `scope=web`，新闻使用 `scope=news`。同一会话可并行查询、不限并行数；`count` 是上限，少量或零结果均如实记录，不为凑数重查。
- 仅明确筛选本条新闻的发布时间时，才传 `freshness`（today/yesterday/1d–7d）或带时区的 `timeRange`，二者不能同时使用。`freshness` 由搜索内部取时，日期以搜索结果的 `requestedTimeRange` 为准。汇报日期、财报期间、行业背景和“最新资料”不自动限制发表日期。
- 参数错误可更正；收到 `SEARCH_QUERY_STOPPED` 只停止对应日期查询并记录缺口，其他独立查询继续。不得通过改词、去掉日期、重新委派或正文抓取绕过限制。
- 搜索失败不自动重试、不换供应商、不改用 shell 或浏览器搜索，禁止 Google。工具不可用、未授权或无结果时，基于已有材料继续，并在交付中说明未补全的内容；不得硬编来源或数据。本规则优先于通用工具失败绕行指引。
- `webfetch` / `fetch_urls.py` 仅抓取搜索结果或用户材料中的真实 URL 正文，不访问搜索结果页来代替搜索；同一失败地址不换工具重试。多个独立正文 URL 可并行抓取，搜索调用亦可并行、不限并行数。

### ⚠ Mobile Work：优先国内站点（Hard）

MW / 内网环境里 **`webfetch` 打国外站经常超时或失败**（Wikipedia、Medium、海外官网、GitHub raw 等）。检索与深读时：

| 规则 | 说明 |
|------|------|
| **优先 `.cn` / 国内媒体** | 检索词可加「官网」「白皮书」「报告」；结果优先点国内 URL |
| **先国内再国外** | 国内无权威来源时再读取搜索结果中的国外 URL；抓取失败仅使用已有结果中的其他独立来源，同一地址不换工具重试 |
| **失败不硬编** | 搜不到则按已有材料生成，交付说明「部分缺口未联网补全」 |

**可用国内来源（按主题选用，不限于此）**：

| 用途 | 站点示例 |
|------|----------|
| 百科 / 概念 | [百度百科](https://baike.baidu.com)、[搜狗百科](https://baike.sogou.com) |
| 科技 / 产业 | [36氪](https://www.36kr.com)、[虎嗅](https://www.huxiu.com)、[钛媒体](https://www.tmtpost.com)、[机器之心](https://www.jiqizhixin.com) |
| 资讯 / 时政 | [新华网](https://www.news.cn)、[人民网](http://www.people.com.cn)、[中国新闻网](https://www.chinanews.com.cn) |
| 政策 / 标准 | [中国政府网](https://www.gov.cn)、[工信部](https://www.miit.gov.cn) |
| 财经 / 数据 | [东方财富](https://www.eastmoney.com)、[新浪财经](https://finance.sina.com.cn)、[证券时报](https://www.stcn.com) |
| 技术文章 | [掘金](https://juejin.cn)、[CSDN](https://blog.csdn.net)、[博客园](https://www.cnblogs.com) |
| 学术（国内） | [知网](https://www.cnki.net)、[万方](https://www.wanfangdata.com.cn)（有权限时） |

用户材料已是 PDF/Word/表格时：**先吃本地**，联网只补缺口；冲突以原文 / `tables.json` 为准。

### 典型触发（满足任一即可，可多次）

- 一句话 / 短主题 / 正文过短，撑不满目标页数 
- 长文档仍缺：时间线、竞品对比、公开指标、行业背景、定义澄清 
- `tables.json` 无相关表，但某页需要可比数据 / 占比 
- 用户要「最新」「联网」「补充」 
- 大纲或某页 `desc`/`points` 只能空泛发挥、不得不编造时 → **先搜再写，禁止硬编**

### 流程

1. 从缺口提炼 3–6 个检索词 → 调用 `mobilework_search`（**优先国内结果**，可并行、不限并行数）；遵循上述搜索调用规则。
2. **已有 2–4 个国内 URL 时用 `webfetch` 抓正文**，追加 `search_results.txt`。`webfetch` 没有落盘、又要一次抓多条时才用： 
 `python scripts/fetch_urls.py --project <project> --urls "https://a.cn/…,https://b.cn/…"` 
 脚本墙钟 ≈ **最慢一次**（默认 timeout 10s、最多 4 条、4 worker）。 
 **禁止**为「能并行」而多搜/多开 URL。失败条目记 LOG，**不重试拉长，也不换工具重试同一地址**。
3. **下载**公开示意图到 `images/` 并更新 `img_desc.json`（张数按 SPEC §1.1，精简不因此必须凑满；有 PDF/PPTX 源图时优先挂源图，禁止有图不挂；图床也优先国内可访问链接） 
4. **冲突规则：原文与 `tables.json` 优先于搜索结果**，不得用搜索覆盖文档里的真实数据 
5. 搜索失败或正文抓取失败：按上述规则停止对应失败查询或地址，基于已有材料尽力生成，交付时说明「部分缺口未联网补全」及具体缺口；其他独立查询按计划继续。
6. 短主题大纲：标题对齐用户原句。字段按 `references/layout-data-contract.md` 写。**禁止**把另一份演示稿或另一个产品的叙事套到当前主题。

**耗时边界（效果绝对优先）**：并行（`mobilework_search` 搜索与多 URL 抓取）只压缩串行等待；材料**真够**才跳过联网；不因此多跑无效 VL / 装饰生图 / 二次 convert。 
禁止为省时：降 dense、跳 validate、缺料硬编、少挂该挂的图、交付薄大纲。速度细则见 `SKILL.md`「速度」。

## 大纲与真数据

写 `outline.json` 时：

- 读 `source.txt` + `tables.json` + `img_desc.json` + 可选 `search_results.txt`
- **`pages` 只含内容页**：封面标题/副标题写顶层 `title` / `meta`。目录由 `themes/<template>.json` 的 `features.toc` / `lit_toc` 驱动——**仅 cmext** `toc=true` 出总目录 `00*_toc`（≈5 题/页）；cmit / simple / tech / beta / cmint 为 `toc=false`，只出点亮页 `NNa_lit_toc`。禁止 `page_type: cover|toc` 进 `pages` 并占 `layout_raw` 行（`normalize_outline` 会剥离；`validate_layout` 硬拒绝）
- **≥4 内容页写 `chapters` 总分组**（F-82）：2–6 章 × 每章 2–4 页（首/末章可 1 页；开篇章:背景/结论先行 → 主体章:方案/证据 → 收尾章:行动/结论；范式见 `planning.md`），顶层 `chapters[{title,lead?}]` + 每页 `chapter:k`；总目录（cmext）/ 点亮页**列章**、不逐页列题；分章不占 `layout_raw` 行
- **每页必须写 `pages[].title`（页眉）**：这是内容页 h1，不能空、不能「第N页」/「标题」/ Untitled。`section_title` 只是栏/卡标题——只填栏标题、页标题留空 → 成片页眉全无字。`validate_layout` / scaffold / convert 质量门都会硬拦
- 图表页 / 表格页的数字、表头来自 `tables.json` / `source.txt`，**禁止瞎编占比**（`validate_layout` / `validate_grounding` 数字白名单）
- 表/图页尽量写 `evidence: [{quote, loc}]` 贴原文；或让 lead/insight/points 与原文有 ≥12 字连续重合（见 [`grounding.md`](./grounding.md)）
- Excel 主题页优先 `表格页-洞察` / `图表页-全宽|双栏`（洞察表用「论点|论据|验收」列或 points）
- **图表页默认用矢量 chart**（全模板共用 `scripts/svg_charts.py`）：写 `chart.type` + `chart.series`（或 `groups` / `panels`）；宽表对比 `{"label":"类目","方案A":51,"方案B":38}` 可自动转分组柱；`validate_layout` 缺数据硬失败；引擎不再从「2025年约110亿」误抽年份或编造 peer×0.35 
- 生成图 / 下载图必须写入对应页的 `images` / `fallback_images`（仅有 `images/` 文件不挂路径 = 空白配图）
- 栏页每个 section 写显式 `points[]`（**dense**：≥**4**；`desc`≥**36**；tags 不凑点数；或同量 `steps`/`subsections`）。仅有 `desc` → 校验失败 
- **要点格式（硬）**：`短标题：说明正文`（标题约 6–12 字，正文独立成句）。不要只写六字口号；不要把 `desc` 按句号切开、多条共用最后一句。引擎画加粗标题 + 正文。
- 用户对观感的要求写进 `SKILL.md` / 本目录 references；交付目录只用于确认效果。配图框与源图比例不符 → `image-slots.md` §7 + `beta_layouts`，禁止只改交付 outline。
- 导语箭头链步数必须与变体槽一致（4 步 → 时序/四栏，勿用三栏丢掉一步）；`quote` 仅写源文金句；`page_motif: do_dont` ↔ `二栏页-宜忌`；`page_motif: compare` ↔ `二栏页-对比`（勿混用）
- 宜忌：`steps`/`tags`/`points` 驱动信息图与要点；标题勿含 `✓/✗`
- 对比：两侧方案用品牌色 + VS，写满 `points`/`tags`；**不要**用 `二栏页-宜忌` 冒充对比
- 片感：页级 `tags`≥2 或每栏 ≥3 points/tags，供信息图节点
- 校验：`validate_outline`（容量 + **内容密度**）；失败则从源材料加厚重写，勿带着稀疏大纲往下跑。引擎不会发明 bullets/产品文案
- 布局容量：`validate_layout` / `scaffold` 检查 **内容页** section 数与变体槽位——不足与超额均硬失败（insight 不能顶格）。契约见 [`layout-data-contract.md`](./layout-data-contract.md) 
- **交付完整性**：`check_handoff` 要求 outline + layout_raw + layout/ + svg_output/（内容 SVG 数 ≥ layout 行数）；只交 pptx 无法回归；整理目录用 `handoff_pack.py`（只拷贝，不改成片）
- **速度（不降质）**：parse 不烧 VL；图意宿主 Read / 文件名；生图宿主 ImageGen；成稿只跑一次 `assemble_html_deck.py`；跳过 emf/小图；禁止 `--force`。不要再跑 `convert` / `export_pptx`
- **内容不全时保持 layout_raw**，只补 outline 字段后重跑 brief/scaffold；禁止改布局堆重复页；**禁止手改 svg_output**（图表/表格也走字段 + scaffold） 
- **JSON / Python 引号（勿误判）**：
 - 中文弯引号 `“”` 在 UTF-8 的 `.py` 与 JSON 正文里都**合法**
 - **禁止**因「怕语法错误」把弯引号改成 `\u201c\u201d` 或另写纯 ASCII 生成脚本
 - 真正会炸：正文 ASCII `"`（`"从"逻辑"到"`）、手工拼 JSON、PowerShell `python -c` 塞中文
 - 落盘：`json.dumps(..., ensure_ascii=False)` 或编辑器 Write；坏文件 → `repair_outline` / `normalize_outline`

## 工程习惯

- 路径一律正斜杠 `/`（防 Python `\U`）
- **禁止** PowerShell 管道 / `Out-File` / `echo >` 传中文 HTML/SVG/JSON（控制台 GBK → 变成 `?`）
- **禁止** 在 PowerShell 里用 `python -c` 塞大段正文 / 裸词如 `Q1`（易被当成 cmdlet/参数；`--%` 只是权宜之计）
- **安全落盘**：编辑器**整文件** Write；或 `write_utf8.py --b64` / `--b64-file`；改大纲字段用 `patch_outline.py`（**禁止**对 `outline.json` 做 StrReplace / oldString，易因 CRLF/缩进报找不到）
- 改单页示例：`python scripts/patch_outline.py --project <project> --page 3 --merge-file page3.json`（`page3.json` 为要合并的字段对象）
- 导出占用 → `exports/*_vN.pptx`
- 视觉质量 → `references/visual-quality.md`（含**分层卡片栈**：全部栏卡+时序须厚卡；图表/表格/架构除外）

## 一句话 / 短主题（Hard · 先调研再出大纲）

适用：用户只有一句话/短主题、或 `ingest_source` 后正文撑不满目标页、无可挂图。  
**禁止**跳过调研直接写 `outline.md` / `outline.json`。联网**只用** `mobilework_search`（禁 Google、禁换搜索工具）。

### 顺序（对齐「先规划后生成」）

1. **内容规划（动手前）**  
   结构化提取用户原句 → 精简论点 → 明确受众 / 目的 / 语气 / 内容深度（Step 0 已答则复用；未答则合理默认并在执行摘要标明）。可选落盘 `.temp/topic_brief.md`（短）。
2. **调研与需求（大纲之前）**  
   - `ingest_source.py --project <project> --text "…"` 写入轻量 `source.txt`  
   - `mobilework_search`（`scope=web` / `news`，国内优先，可并行）摸清主题与可引用事实  
   - 2–4 个真实国内 URL → `webfetch` 抓正文 → 追加 `search_results.txt`（未落盘才用 `fetch_urls.py`）  
   - 可挂图张数跟配图方案，不另设张数地板（SPEC §1.1）  
   - 失败不硬编：交付说明「部分缺口未联网补全」
3. **风格（快速档）**  
   选定全稿 `style_recipe`（Sharp / Soft / Rounded / Pill）与模板主色，**再**写页。
4. **页大纲**  
   `outline.md`（每页标题 + 短要点）→ 轻量 `outline.json`；封面标题对齐用户原句；数字/结论须能在 `search_results.txt` / 已抓正文中找到依据，**禁止杜撰**。

有长文档且材料已够时：先吃本地，只按上文「典型触发」补缺口，不受本条强迫全量重搜。

```bash
python scripts/ingest_source.py --project <project> --text "一句话主题"
# → mobilework_search 调研 → webfetch 追加 search_results.txt → 再写大纲
```

## beta 默认母题

```
二栏页-片感
图表页-全宽
时序演进页
三栏页-步骤
三栏页-2
表格页-洞察
图表页-双栏
三栏页-风险色
二栏页-架构
二栏页-宜忌
```

## 依赖

> **Hard**：用**跑脚本的那条** `python` 装包。Mobile Work 下 `python` 与系统 `pip` 经常不是同一解释器（如 3.13 vs 3.10）——裸 `pip install httpx` 会白装。一律：

```bash
python -m pip install -r requirements.txt
# 或单项：
python -m pip install openpyxl beautifulsoup4 httpx python-pptx Pillow
# docx 解析用 scripts/docx_ooxml.py（标准库）；正文优先引擎 read_document；禁止 pip install python-docx
```

先确认：`python -c "import sys; print(sys.executable)"`。
