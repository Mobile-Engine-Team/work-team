# deeptrading-agent-team（财经分析专家团）版本改动记录

> 版本字段以 `expert.json` `version` 为准。本团改造与修复集中在
> `fix/deepinsight-team-presets` 分支（develop/main 仍为 1.0.0 旧版）；
> 主修复记录见 `docs/fix-records/2026-09-01-four-expert-teams-prod-run-execution-issues.md`
> 与《四专家团/深度洞察/四专家团机械步脚本化实施规格-2026-09-03.md》。

## 2.1.0 — 2026-10-30（日期搜索内部取时）

### 变更项
- 公共技能、标的识别与团队指引直接传 freshness；日期窗口由搜索内部取得，保留其他业务日期核验要求。

### 修复项
- 移除搜索前强制调用 local_time 的旧提示，避免额外模型往返。

### 优化项
- 同步 Skills.md、技能版本及资源摘要；不修改研究步骤、来源选择或现有正文缓存。

## 2.0.0 — 2026-10-12（agent 团队统一重命名：主 agent deeptrading-mw + 子 agent trading- 前缀）

### 变更项
- **主 Agent ID 变更**：`deeptrading-lead` → `deeptrading-mw`（`.opencode/agents/deeptrading-mw.md`、
  `avatars/deeptrading-mw.png`、`opencode.json` agent 键与 skill allowlist、`expert.json`
  primary_agent、AGENTS.md/README.md/Skills.md 全部引用同步）。外部按旧 ID 的调用/@ 触发失效，属破坏性变更。
- **子 Agent ID 统一 `trading-` 前缀**：`intake-agent` → `trading-intake`、`market-analyst` →
  `trading-market-analyst`、`social-analyst` → `trading-social-analyst`、`news-analyst` →
  `trading-news-analyst`、`fundamentals-analyst` → `trading-fundamentals-analyst`、
  `research-manager` → `trading-research-manager`、`trader` → `trading-trader`、
  `report-overview` → `trading-report-overview`、`visual-report` → `trading-visual-report`；
  agent md / avatar / `opencode.json` agent 键与 task allowlist / `expert.json`
  subagents 与 workflows 同步改名。
- **skills 目录与 skill 名同步改名**（`deeptrading-agent-team-<新 agent 名>`，共 10 个，
  `deeptrading-agent-team-common` 保持不变）；`expert.json` skills 列表与
  package_resources 路径同步，全部 SKILL.md 的 sha256 已重算。
- workspace 产物文件名（`21-trader-plan.md`、`35-visual-report.json` 等）与 scripts
  硬编码路径**不变**，历史 run 产物与脚本兼容性不受影响。

### 修复项
- （无）

### 优化项
- （无）

## 1.2.0 — 2026-10-08（两层化重构 + 吸收 expert 版优点 + 版本记录规范建立）

> 自本版起，条目固定三分类：变更项 / 修复项 / 优化项（规范见 AGENTS.md「版本与变更记录规范」）。

### 变更项
- **架构坍缩：三层 → 两层**：删除 3 个 L3 agent（query-planner / web-researcher /
  reflector）及 opencode.json agent 段；四分析师改为**自带完整研究循环**：生成查询 →
  检索+质控（AkShare 优先 / URL 质量分层 / 引用自检 / URL 缓存）→ 覆盖度自检
  （对照领域必需数据点硬性下限，仅致命缺口补搜第 2 轮，最多 2 轮）。
- **权限矩阵变更**：四分析师 `mobilework_search`/`webfetch`/分域 `akshare_*` 由
  deny 改 **allow**（自己搜），task 白名单移除 L3；`subagent_depth` 5 → 3
  （两层调用链足够）。
- **新增 PDF 导出链（自包含）**：新脚本 `export-report-pdf.mjs` 探测本机
  Chrome/Edge（含 `CHROME_PATH` 覆盖）无头 print-to-pdf，`40-report.html` →
  `45-report.pdf`；中文字体审计（仅 WARN）；不依赖宿主仓库技能（包自包含）。
  `publish.mjs` 加第 7 步调起，**失败降级 WARN 不阻塞** HTML/markdown 交付；
  lead md 交付清单 / result_file 登记加 45-report.pdf。
- **模板渲染器变更**：`echarts.init(el, null, { renderer: 'svg' })`——SVG 文本
  随字体内嵌，print-to-pdf 字体可审计（canvas 会把缺字体豆腐块烤进位图）。
- **新增单维度直调路由（Workflow 2）**：lead md 新增《单维度直调路由》，用户只看
  单一维度且未要求投资决策时直调单个分析师交付，可从阶段 3 升级续跑完整链；
  expert.json workflows 增加第二条「单维度直调」。
- **viz 契约外置**：35 JSON 结构契约（七章表 / 11 种 block / chart 约束 / tone /
  信息密度硬性下限 / 8 条自检）从 `visual-report.md` 迁入
  `skills/deeptrading-agent-team-visual-report/SKILL.md`（唯一权威定义）；
  团长派单词刻意**不传**图表结构描述（防 schema 漂移）。
- **产物链新增 45-report.pdf**：workspace 数据流、AGENTS.md 数据流清单同步。

### 修复项
- **AGENTS.md 文档漂移**：三层架构图改两层；`deeptrading` → `deeptrading-lead`
  （Agent ID 实名，含调用入口 Task 模板与 @ 触发写法）；「`dt-*` glob 限定」
  更正为显式 agent 名枚举 allowlist；性能纪律补齐第 8 条（防上下文溢出）；
  耗时预期改为 9 次 Task / 6–15 分钟。
- **模板误导文案**："ECharts CDN 加载失败" → "ECharts 库加载失败"（库为内联，
  实际不存在 CDN）。
- **README / Skills.md / 4 个分析师 skill stub**："L3 循环" 等过期表述同步
  两层结构。
- **expert.json `package_resources` sha256 过期**：6 个改动过的 SKILL.md
  （common / 四分析师 / visual-report）指纹重算同步，并全量比对 11 条
  与磁盘一致（漏同步会 造成包完整性校验失败）。
- **Skills.md 版本漂移**：version 1.0.1 → 1.2.0；各 SKILL.md `metadata.version`
  统一对齐包版本（此前 common 1.0.3 / 分析师 1.0.1 各自漂移）。

### 优化项
- **QC 规则收敛单一权威源**：研究循环全部共性规则下沉 common 技能
  《分析师研究循环（单一权威源）》；四个分析师 md 只写领域差异
  （AkShare 工具映射 / 起手查询方向 / 必需数据点清单 / 硬门槛），
  消除 4 份拷贝漂移面。
- **防溢出数字纪律内嵌**：原 web-researcher 的查询分批 ≤5、webfetch 累计 ≤8、
  失败快跳过、数齐少 fetch 与 99-url-cache 读写规则并入 common 技能与
  分析师 md；`05-findings-*` 保留为可选断点锚点。
- **删 L3 减少调度开销**：Task 调用次数从 9+12 降到 9（每分析师省 3 次
  worker 往返），成员 shell 接触面进一步缩小。

## 1.1.3 — 2026-09-23（workspace_dir 路径纪律，防错路径落盘）

### 产物错路径落盘修复（硬规则）
- 10 个成员 agent（intake、四分析师、web-researcher、research-manager、
  trader、report-overview、visual-report）的 `workspace_dir` 输入定义统一加路径纪律：
  **相对路径按 prompt 原样使用、相对当前工作目录解析；如需绝对路径只可以当前工作目录
  为前缀拼接，严禁自行拼接到其他根目录后再写入**。
- 背景：2026-09-23 实跑（run 20260923-0948）原轮 news-analyst 把 `tmp/trading-workspace/
  <run-id>/` 自行拼成 `C:\Users\ROG\MobileWork\tmp\...`（丢了会话工作区目录段），
  产物落到工作区外，团长核验缺失后重派整整多耗一轮（约 40 分钟）。

## 1.1.2 — 2026-09-23（web-researcher 查询分批派发，防上下文溢出）

### L2 查询分批派发（硬规则）
- 四个 L2 分析师（market/social/news/fundamentals）性能纪律新增第 7 条：单次派给
  web-researcher 的 `queries` 不得超过 5 条，超过时拆批（每批 ≤5 条）**串行派发**——
  批 1 返回落盘后再派批 2，后续批次 prompt 带 `batch: <批号>` 与
  `previous_findings_summary`（去重）；聚合所有批次产物生成报告与 meta。
- `web-researcher.md` 输入参数新增第 10 条（可选）`batch: k`：产物文件名在
  `-r<round>` 后加 `b<k>` 后缀（`05-findings-<domain>-r<round>b<k>.md(/.meta.json)`），
  URL 缓存路径不变。
- 背景：2026-09-23 实跑单会话网页抓取累积反复撞 ContextOverflowError（135k 上限），
  compaction 瘦身速度赶不上抓取累积，分批限制单会话查询量从源头收敛。

## 1.1.1 — 2026-09-22（去 browser 适配 + 子 agent edit 放行 + mobile search 并行放开）

### mobilework_search 并行放开
- 删除「同一会话逐条查询，收到结果后再发下一条」「同会话串行/逐条执行」
  串行口径，改为「同一会话可并行发起多条独立查询」——涉及
  `web-researcher.md`（联网路由约束/依赖与并发/角色定位/按计划搜索执行
  四处）、`intake-agent.md`、`deeptrading-lead` 之外的
  `skills/deeptrading-agent-team-common/SKILL.md`（搜索执行流程 + 阶段
  并行说明）、`AGENTS.md`（联网路由 + 真并行节）。
- freshness/timeRange 依赖 `local_time` 先行的时序约束不变。

### 去 browser（MW 0929 去 inner-browser 五工具配套）
- `web-researcher.md`：删除 `openwork_inner_browser_open_url` +
  `browser_snapshot` + uid 操作链，改为通用禁令（禁浏览器快照与 uid 操作；
  宿主浏览器工具失败或不可用即停止重试，改走 `webfetch` 与结构化数据）；
  联网路由约束尾句「仅明确且已授权的网页交互使用内置浏览器」改为
  「不使用内置浏览器」。
- `skills/deeptrading-agent-team-common/SKILL.md`：搜索执行流程同款尾句
  同改；「内置浏览器与联网工具协议（硬规则）」删除 open_url + 快照 uid
  指引行，改为不通过内置浏览器执行网页交互 + 宿主浏览器工具失败停止重试。
- 补漏：`intake-agent.md` / `AGENTS.md` 中同款「授权网页交互使用内置
  浏览器」尾句一并改为「不使用内置浏览器」。

### 子 agent edit 权限放行
- `query-planner` / `reflector`（纯推理角色）`permission.edit` 由 `deny`
  改为 `allow`（`.opencode/agents/*.md` frontmatter 与 `opencode.json`
  agent 段双写同步）；read/bash/webfetch/skill/task 维持 deny 不变。
- expert.json 同步 common SKILL.md 新 sha256。

## 1.1.0 — 2026-09-15（上线基线版本，随四团版本段对齐重置）

### 2026-09-15 收口批
- 研究员产出收敛为自落盘交付：政企拓客/财经分析研究员结果直接落盘，
  规避 task 返回通道截断风险（fb1afd343）。
- 安全附件补齐、财经版本对齐、四团生产运行修复记录落库（a62facca3）。
- 版本随上线基线重置为 1.1.0（四团版本段对齐）（23c9dea20）。

### 2026-09-12 检索适配批
- 适配内置检索工具 bug 修复与新增 mobilesearch 搜索工具、调整 search
  时间参数（c6098574a / a72b88793 / 47336f564）。

### 2026-09-08 场景升级批
- 首页「数据分析」升级为「深度洞察」，四个内置专家团同步更新（7d2ecc97f）。

### 2026-09-07 冒烟修复批（339b97690 + 66f320630）
- seed 两步式：逐字单行 PowerShell 被工具 shell 双层解析吃引号导致
  parse error，改 write tmp/seed.ps1 → powershell -File（B15）。
- 交付链绝对路径：result_file 模板 tmp/... → `<workspace_dir>` 占位（B18）。
- 研究员体量预算：webfetch ≤8 次 + 通道失败不换姿势 + 上下文水位约束（B20）。
- 检索降级收敛硬规则 + di-reflector evidence_gap_reasons 字段（B21）。
- 研究员检索通道优先级：浏览器发现层 360（so.com）优先、bing 备用、
  死通道（百度/搜狗/Google/DDG）直跳（66f320630）。

### 2026-09-05 机械步脚本化批（W1/W4 + 评审修复）
- W1 交付链脚本化：`publish.mjs` 一键发布（cite→fill→stats①→render→
  stats②→变体扫描，幂等，函数式占位替换）+ vendor workspace-safe.mjs +
  lead md 五段 PS 删除/seed 单命令 + 白名单 publish 前缀；011 定案裁
  分支——库链仅 包内 lib → workspace 缓存，缺库 LIB_MISSING 报错退出，
  不下载、无豁免（6fcb19e62）。
- W4 阶段核验脚本化：phase-check / reuse-scan 单命令替代 PS 核验
  （--phase 2/3/4/6/7 + trading-day）（de9f85fb9）。
- 评审 Important 三项：env 前置、sections=7 硬校验、7.2 禁读大 HTML
  （e55b7f68a）；复审残留 Nit——fill 判据统一为「以 OK 退出为准」
  （5c4afea87）。

### 2026-09-04 去授权形态
- expert.json 声明 sha256 对齐实际文件，落地去授权形态（cfed5fdaa）。

### 2026-09-03 交付包同步
- 同步 0903 财经专家团与智慧巡察专家团交付包（7cb27e2ef）。

### 2026-09-01 第二轮 prod 运行实证修复批
- 团长补 task 拒绝熔断与工具链隔离，去跨团依赖与点名残留（1ee37aa59）。
- 交付链去卡点与头像 UI 对齐源码：serve 脚本、宽表回填、花名头像（9a4763ddd）。
- 财经团长去可视化 JSON 降级结构，改重调度 visual-report 保效果（8c5c02a57）。
- 团队隔离：serve-report 端口按团分段（deeptrading 8736-8739）+
  团长提示词加隔离硬规则（95397ee2d）。
- 封降级逃生口 + 渲染库随包分发 + JSON 校验编码配套（d61336965）。
- 预置包验收修补（b55906634）。

## 1.0.0 — 2026-08-30（基线）
- 首页新增「数据分析」场景内置四专家团，财经分析专家团入库
  （afb556a89）；修 agent 撞名、漏发布与漏登记（95a39fc39）。
