# AGENTS.md — DeepTrading Agent Team 工作指南

阶段 0→8、角色职责与产物契约见本包 `deeptrading-mw` 与各角色 md / skills / scripts。交易员与研究经理保持独立。**默认**靠 mobilework_search/webfetch 抓公开财经站；**可选**启用本包 AkShare MCP（见下文）以加速并稳住行情/财报口径。

## 仓库布局

```
.opencode/agents/            # 角色契约（运行时用）
AGENTS.md                    # 本文件
opencode.json                # 本包运行配置（subagent_depth: 5）
tmp/                         # 研究工作区（per-run 状态，已 gitignore）
```

## 子代理布局（三层结构）

```
.opencode/agents/
  deeptrading-mw.md         # L1 团长编排
  trading-intake.md             # L2 标的识别
  trading-market-analyst.md           # L2 市场技术分析
  trading-social-analyst.md           # L2 舆情情绪分析
  trading-news-analyst.md             # L2 新闻公告政策
  trading-fundamentals-analyst.md     # L2 基本面财务
  trading-research-manager.md         # L2 研究经理综合
  trading-trader.md                   # L2 交易员方案
  trading-report-overview.md          # L2 七章总报告写作
  trading-visual-report.md            # L2 可视化报告
.opencode/agents/templates/
  report.html.tpl             # HTML 模板
.opencode/scripts/            # 本包确定性脚本（assemble-parts / export-report-pdf / publish / phase-check / reuse-scan / workspace-safe）
.opencode/lib/                # 随包前端库（marked / echarts，publish 内联用）
```

### 两层 subagent 架构

```
L1  deeptrading-mw（团长，可见）
      │
      ├── trading-intake (L2) ── mobilework_search/webfetch
      │
      ├── 阶段 2：四分析师并行（L1 同一消息扇出 4 个 L2，无协调层）
      │     ├── trading-market-analyst (L2) ─┐
      │     ├── trading-social-analyst (L2) ─┤  每个 L2 自带研究循环：
      │     ├── trading-news-analyst (L2) ───┤    生成查询 → 检索+质控
      │     └── fundamentals (L2) ───┘    （AkShare 优先 / URL 分层
      │                                   / 引用自检 / URL 缓存）
      │                                 → 覆盖度自检（仅致命缺口
      │                                    补搜第 2 轮，最多 2 轮）
      │
      ├── trading-research-manager (L2) ── read
      ├── trading-trader (L2) ── read
      ├── trading-report-overview (L2) ── read
      └── trading-visual-report (L2) ── read
```

- L1 编排代理 `deeptrading-mw` 通过 Task 工具：阶段 1 调 intake；阶段 2 **同一消息并行**调 4 个 L2 分析师；阶段 3-7 顺序调其余 L2 worker
- 4 个 L2 分析师**自带完整研究循环**（生成查询 → 检索+质控 → 覆盖度自检），自己完成检索与反思，再用领域专长合成专题报告
- 研究循环的**唯一权威定义**在 `.opencode/skills/deeptrading-agent-team-common/SKILL.md`《分析师研究循环》——分析师 md 只写领域差异（AkShare 工具映射 / 起手查询方向 / 领域必需数据点清单），避免 4 份拷贝漂移
- **质控内嵌循环**：采集时 URL 质量分层 + 引用完整性自检（边搜边筛）；采集后覆盖度自检（对照领域必需数据点，挑剔复查）
- L2 worker 对用户透明（隐藏 subagent），**不**出现在 `@` 自动补全里
- `deeptrading-mw` 的 `permission.subagent` 用**显式 agent 名枚举 allowlist**（deny-all + 9 个 L2 白名单）限定只能调用这些 worker
- 原图里的条件控制节点（`should_continue_*`）由编排代理内部决策逻辑承担；分析师内部的补搜路由（硬门槛判定）由 L2 分析师自己承担
- `opencode.json` 的 `subagent_depth: 3` 足够支撑两层调用链（build → L1 → L2）

## 调用入口

主代理（`build`）识别到用户要做 A 股标的深度研究时，通过 Task 工具委派：

```
Task(subagent_type="deeptrading-mw",
     description="A股研究：<公司简称或代码> <交易日>",
     prompt="<用户原始研究需求，整段原样传递>")
```

**description 字段必须用中文**——它是子会话在 TUI 里显示的标题。例如：
- 用户输入"帮我研究一下贵州茅台最近怎么样" → description="A股研究：贵州茅台"
- 用户输入"600519 在 2024-05-10 的交易决策" → description="A股研究：贵州茅台（600519）"

用户也可以在对话里直接 `@deeptrading-mw <标的>` 触发。

## 数据流：workspace 文件约定

每次研究会创建独立 workspace 目录 `tmp/trading-workspace/<run-id>/`（run-id 是时间戳）。每个 worker 的产出按编号顺序落盘，下一个 worker 通过 `read` 工具读取：

```
00-input.json              # 用户原始输入与配置（编排代理写）
01-intake.json             # 标的识别结果（trading-intake 输出）
10-market-report.md        # 市场技术面报告（trading-market-analyst 输出）
10-market-report.meta.json # 市场分析的 URL→title 映射
11-sentiment-report.md     # 舆情情绪报告（trading-social-analyst 输出）
11-sentiment-report.meta.json
12-news-report.md          # 新闻公告政策报告（trading-news-analyst 输出）
12-news-report.meta.json
13-fundamentals-report.md  # 基本面财务报告（trading-fundamentals-analyst 输出）
13-fundamentals-report.meta.json
20-research-plan.md        # 研究经理投资建议（trading-research-manager 输出）
21-trader-plan.md          # 交易员执行方案（trading-trader 输出）
30-final-report.md         # 七章总报告（trading-report-overview 输出；publish.mjs 后处理 cite→[N] + 引用来源）
35-visual-report.json      # 结构化可视化 JSON（trading-visual-report 输出；publish.mjs 填充正文占位符）
40-report.html             # 最终 HTML 可视化报告（publish.mjs 渲染：包内模板 + lib 内联，ECharts SVG renderer）
45-report.pdf              # PDF 版报告（publish.mjs 调 export-report-pdf.mjs 无头浏览器导出；失败降级 WARN 不阻塞）
50-stats.json              # 本次研究统计（publish.mjs 生成：耗时、字数、token、引用数）
05-findings-<domain>-r<N>.md # 分析师中间发现（可选，断点续作锚点）
99-url-cache/<domain>.json # 跨分析师 URL 正文缓存（market/sentiment/news/fundamentals）
```

## 引用机制（中间格式 → 编号）

所有 worker 报告里引用公开网页事实时统一用中间格式 `<cite>URL</cite>`（各 worker 独立、无法做全局编号）。`publish.mjs`（团长阶段 7.1 单命令）对 `30-final-report.md` 原地后处理：扫描 `10/11/12/13-*.meta.json` 构建 url→title 映射 → `<cite>` 按首次出现替换为 `[N]` → 文末追加「## 引用来源」（`N. [页面标题](URL)`）→ UTF-8 无 BOM。

## HITL（保留人机交互）

编排代理会在一个点用 `question` 工具向用户发起澄清：

1. **标的确认**（阶段 1）：`trading-intake` 报告 `is_ambiguous=true` 或 `confidence != "high"` 或 `ticker` 仍为空时

## 重要约束

1. **核心链路不依赖 Python**。默认靠宿主 LLM + mobilework_search/webfetch 跑通；AkShare MCP 为可选加速。所有 A 股数据（行情/指标/财报/公告/新闻）从东方财富/新浪/同花顺/巨潮资讯等公开财经网站抓取。
2. **worker 是无状态的**：每次 Task 调用都是全新会话，所有上下文必须由编排代理通过 prompt 或 workspace 文件传入。
3. **workspace 必须落盘**：worker 直接用 `write` 落盘产出文件，编排代理负责 `read` 抽查质量。
4. **不要把 worker 暴露给用户**：它们的 `hidden: true`，对用户透明。
5. **耗时预期**：一次完整研究涉及 9 次 Task 调用（intake + 四分析师 + 经理/交易员/报告/可视化）、20+ 次 mobilework_search/webfetch，单次 6–15 分钟很正常。
6. **`tmp/trading-workspace/`** 已加入 `.gitignore`，可放心存放中间产物。
7. **免责声明**：所有报告末尾必须保留"本报告不构成投资建议"。本流程产出仅供学术研究、工程实验与教学演示。

## 编码规范（Windows 平台兼容）

`write` 工具产物使用 UTF-8（带不带 BOM 均可，publish 读取时自动剥除）。交付链最终产物（30 后处理版、35 填充版、`40-report.html`、`45-report.pdf`、`50-stats.json`）由 `publish.mjs` 统一以 UTF-8 无 BOM 落盘。

## 版本与变更记录规范（硬规则，修复/变更时就同步，禁止攒批事后补）

- **版本号唯一权威源**：`expert.json` 的 `version`。其余位置跟随它——`Skills.md` 的 frontmatter `version`、各 `SKILL.md` 的 `metadata.version`（统一对齐包版本，不各自漂移）。
- **版本语义**：修复 → patch（如 1.2.1）；新增能力或行为变更 → minor（如 1.3.0）；破坏性/不兼容 → major（如 2.0.0）。
- **记录位置**：`CHANGELOG.md`，每个版本一节 `## <版本> — <日期>（<一句话主题>）`，节内固定三分类：`### 变更项` / `### 修复项` / `### 优化项`；一条一行，写清涉及文件与行为差异，历史版本条目不改写。
- **每个修复/变更/优化批次落盘时，同批次完成三件事**：
  1. bump `expert.json` `version`（连同 `Skills.md` 与被改 SKILL.md 的版本字段）；
  2. `CHANGELOG.md` 在对应三分类下加条目；
  3. **改过任何 SKILL.md → 必须重算 `expert.json` `package_resources[].sha256`**（`Get-FileHash -Algorithm SHA256`），否则包完整性指纹过期（1.1.1 与 1.2.0 均有同步先例）。
- **收尾自检**：`node -e` 逐条比对 `package_resources` 哈希与磁盘文件一致、`expert.json` 可解析、版本号三处（expert.json / Skills.md / 各 SKILL.md）一致。

## 数据源与未来扩展

### 当前数据源（默认）

| 数据类型 | 来源 |
|----------|------|
| 行情/OHLCV | 东方财富、新浪财经、同花顺（webfetch 抓页面） |
| 技术指标 | 东方财富、同花顺（webfetch，或 LLM 基于行情数据自行计算 MACD/RSI/BOLL） |
| 财务报表 | 东方财富财务数据页、巨潮资讯原始财报 |
| 公司公告 | 巨潮资讯 `cninfo.com.cn`、交易所官网 |
| 公司新闻 | 东方财富、新浪财经、同花顺 |
| 市场政策 | 财联社、证监会/央行官网、第一财经 |
| 舆情情绪 | 东方财富股吧、雪球、微博 |

### AkShare MCP server（已实现，推荐启用）

mobilework_search/webfetch 抓网页有硬伤：复权口径不明、指标参数不一、财报口径混用、日期错位。AkShare 返回结构化、权威、口径明确的数据，对交易决策至关重要。

**本包已封装 AkShare MCP server**（`.opencode/mcp/akshare_server.py`），把 9 个 A 股数据工具暴露为 MCP tools。架构是**双模式**：
- **未装 AkShare**（默认）：四分析师 / `trading-intake` 全程 mobilework_search/webfetch，clone 即用，零 Python 依赖
- **已装 AkShare**（推荐）：MCP server 自动注册，四分析师优先用 `akshare_*` 工具取结构化数据（行情/指标/财报/公告/新闻），mobilework_search 只补定性内容（舆情/政策解读）。工具不存在时自动降级，prompt 无需改

#### 启用步骤

1. **安装 Python 依赖**（akshare 自带 pandas / requests 等）：
   ```powershell
   pip install akshare mcp
   ```
2. **重启会话/宿主**——MCP 配置在启动时加载，不热更新
3. 启动后日志里应看到 `akshare` MCP server 加载成功；四分析师工具列表里会多出各自分域的 `akshare_*` 工具

#### 9 个 AkShare 工具

| 工具 | 用途 | 主要使用者 |
|------|------|-----------|
| `akshare_get_stock_data` | 日线 OHLCV（前复权） | market 分析师 |
| `akshare_get_indicators` | 技术指标（MACD/RSI/BOLL/ATR/均线，口径统一） | market 分析师 |
| `akshare_get_fundamentals` | 公司概况+主营+财务摘要 | fundamentals 分析师 / trading-intake |
| `akshare_get_balance_sheet` | 资产负债表 | fundamentals 分析师 |
| `akshare_get_cashflow` | 现金流量表 | fundamentals 分析师 |
| `akshare_get_income_statement` | 利润表 | fundamentals 分析师 |
| `akshare_get_news` | 公司新闻（带真实 URL） | news / sentiment 分析师 |
| `akshare_get_market_news` | 市场政策宏观快讯 | news 分析师 |
| `akshare_get_company_announcements` | 公司公告（带真实 URL） | news 分析师 |

#### 设计原则：worker prompt 数据源无关

worker 的 prompt 描述"需要什么数据"（价格、成交量、技术指标），而非"怎么调 AkShare"。换数据层时：
- 默认 mobilework_search：用 `mobilework_search`/`webfetch` 抓公开财经网站
- 启用 AkShare：用 `akshare_*` 工具取结构化数据
- 未来换其它数据源：再接一个 MCP server，prompt 几乎不动

## 博查搜索

普通资料和新闻检索默认使用 `mobilework_search`（360；新闻 scope=news），同一会话可并行发起多条独立查询。仅本条新闻查询明确要求按发布时间筛选时才传 freshness（today/yesterday/1d–7d）或带时区的 timeRange，二者不能同时使用；freshness 由搜索工具内部取时并计算范围，以 requestedTimeRange 为准；无需另行调用取时工具。今日操作建议、交易日、财报期间和背景资料不自动限制发表日期。参数错误可更正；收到 SEARCH_QUERY_STOPPED 只停止对应日期查询并记录缺口，其他独立查询继续。count 是上限，少量或零结果按实际覆盖报告，不为凑数重查。改写同一日期需求的关键词仍须保留日期，不重派绕过。禁止 Google，不自动换供应商、放宽日期、改用 shell 或打开浏览器。`webfetch` 只读取真实 URL 的正文，按需核验关键事实；同一失败地址不换工具重试。不使用内置浏览器；用户明确指定已授权连接器时才使用对应服务。

## 性能纪律（不降低研究深度）

墙钟主要耗在阶段 2（四分析师 × 网页抓取）。下列优化**不砍查询条数目标、不砍报告结构**，只去掉无效等待：

1. **真并行**：L1 阶段 2 四个分析师 Task 必须同消息发出；每个分析师内的 mobilework_search 可并行；互不依赖的 webfetch/akshare 调用也可并行。
2. **数齐少 fetch**：结构化核心数字已齐时，每 query 只抓 1–2 个定性页（见 common 技能《分析师研究循环》）。
3. **硬门槛达标即写报告**：四分析师覆盖度自检达标则直接写报告，仅致命缺口进第 2 轮。
4. **URL 正文缓存**：`workspace/99-url-cache/<domain>.json`，命中不重复 webfetch；分领域写入避免并行抢写。
5. **第 2 轮仅致命缺口**；失败快跳过；报告仅明显失败才重试；expand ≤1。
6. **intake / 整次产物复用**：同 ticker+trade_date 可跳过重复研究。
7. **团长 bash 轻核验**：用字数/`<cite>` 计数代替整篇 read。
8. **防上下文溢出**：分析师内查询分批 ≤5 条、webfetch 累计 ≤8 次（实测撞过 ContextOverflowError 135k 上限）。
9. **启用 AkShare（若可用）**：额外加速且口径更稳；见上文「AkShare MCP」。

## 调试与运维

- **查看某次研究进度**：`read tmp/trading-workspace/<run-id>/` 目录下的文件，最新写入的就是当前阶段
- **重跑某个 worker**：编排代理失败后可手动调用对应 worker，把结果覆盖到对应文件，然后让编排代理从断点续作
- **清空所有研究**：删除 `tmp/trading-workspace/` 整个目录
- **更换模型**：在对应 agent 文件的 frontmatter 加 `model: provider/model-id` 即可单独覆盖（默认所有 worker 继承编排代理的模型）

## 开发提示

- 想验证流程：直接 `@deeptrading-mw <某个简单标的>`（如某只大盘股），target_hanzi 调到 5000 跑一遍最快
- 想看 worker 的原始返回：在编排代理调用 Task 时，结果会显示在 TUI 的子会话里
- 想换 worker 的提示词：直接编辑 `.opencode/agents/*.md`，保存后**重启会话** 才生效（配置不热加载）
- 想增删分析师：在 `deeptrading-mw.md` 阶段 2 的 `selected_analysts` 与 Task 调用列表里调整；研究循环定义在 common 技能，改一处全体分析师生效
