# 变更记录

本文件记录专家团包的版本演进，版本号与 `expert.json` 的 `version` 保持一致（一致性由 `validate-zyzx-mw.sh` 机器校验）。规则：纯修复升 patch；新增能力加修复升 minor；破坏兼容升 major。

## 1.4.0（2026-10-10）

新增**可视化与发布阶段**（参考已安装 deepinsight-mw 的可视化实现）：主链由"截止到 50-final-report.md"扩展为"组装验收 → 必经一次可视化渲染 → 交付"。

### 变更

- vendor 共享渲染技能 `report-render`（11 个文件，含 chart-builder 图表校验组装与 report-pdf CDP 无头浏览器导出两个内嵌依赖），按原样引入、`edit_policy: preserved`，不为单团队修改其脚本与模板；团队差异只写在薄壳说明里。
- 新增 `zyzx-viz` 子 Agent（report-render 技能薄壳，第 8 个 agent）：加载技能后按 `references/viz-contract.md` 契约读取 `50-final-report.md`，一次产出 `50-final-report.visual.json`（图表数量由报告内真实、可比且有独立分析价值的数据决定，不设上限；零图需说明原因），渲染 `30-report.html`、导出 `30-report.pdf`；权限收敛为 skill/read/write/edit + 仅渲染导出脚本 bash + 全部检索 deny。
- 主理 Agent：`validate` 后必经且只一次 `Task(zyzx-viz)`（prompt 只传 workspace 路径，不描述图表结构）；Task 失败/HTML 不合法时确定性降级（残留 visual JSON 覆盖为 `{}` 后用技能脚本渲染纯正文 HTML；PDF 缺失补导一次）；bash 白名单加入两个渲染脚本；交付物扩展为 Markdown/HTML/PDF 与可视化回执。可视化不在 runtime state 登记（不占语义 segment 预算），与 deepinsight-mw 的 pipeline-state 登记实现不同但语义等价。
- DAG：新增 `visualization` 节点（zyzx-viz，`failure_allows_fallback: true`）与 `markdown_assembly→visualization` 边；`visualization_agent: true`；delivery 扩展为 `["markdown","html","pdf"]`（含 `html_artifact`/`pdf_artifact`/`pdf_failure_policy`）。
- expert.json：subagents +zyzx-viz（7 个）；skills 声明 report-render（uploaded/preserved）；workflow/交付契约同步。zyzx-viz 头像暂用团队头像（`avatars/deepinsight-zyzx-mw-light.png`）——需要专属图标时从 deepinsight-mw 复制 `di-viz.png` 为 `avatars/zyzx-viz.png` 并更新 expert.json 即可。
- 测试与验收：agents 契约测试排除薄壳 zyzx-viz（其权限形态为渲染型而非 commits 投影型）；validate-zyzx-mw.sh 新增 4 个渲染脚本 `node --check`、可视化 DAG 节点/交付物/回退契约、skills 声明与 zyzx-viz 权限矩阵检查。
- AGENTS.md/Skills.md：主链图、默认交付（三件套）、打包树（+ `.opencode/skills/`）、"可视化与发布"章节、渲染纪律与验证命令同步。

### 已知边界

- 可视化产物不进 runtime state：`01-run-state.json` 的 `delivery` 仍以 Markdown 链路为准（图表/PDF 成败在最终消息与薄壳回执中披露）。
- PDF 导出依赖系统 Chrome/Edge/Chromium 与中文字体（微软雅黑即满足），可用 `CHROME_PATH`/`REPORT_PDF_FONT_*` 覆盖；HTML 图表库默认走 npmmirror CDN（需外网），离线场景可在 `.opencode/lib/` 放入 `echarts.min.js` 与 `marked.min.js` 随包内联（本仓未 vendor 这两个大文件）。
- `expert.json.package_resources` 保持为空（未做 SKILL.md sha256 锁定）；技能以目录形式由宿主发布（catalog skillIds 来源于目录扫描），如宿主后续强制哈希校验再补。
- 上一条主链中"图表建议：…"等正文素材继续保留——渲染薄壳优先取用正文与可视化素材附录中的真实原值，但只为同单位同口径数据绘图。

### 修复（响应首次真实运行的复盘：材料通道权限故障 20.6 分钟、写作提交校验 14 分钟）

- **恢复 1.3.0 合并时丢失的 worker 提交纪律段落**：合并脚本按 `<<<<<<< HEAD\n` 匹配失败，导致 5 个 worker（query-planner/local-researcher/problem-consolidator/outline-architect/web-researcher）的"直接提交"段落整段丢失并残留冲突标记残片——材料专家因此丢失 Cannot find module 回退指引，是 material-002 权限打转 20.6 分钟后跳过的直接诱因之一。已恢复段落并清掉残片（report-writer 当时由 git 正确自动合并）。
- **worker 路径与权限加固**：`external_directory` 由仅 `*/research-workspace/*/commits*` 放宽为 `*/research-workspace/*`（与主理一致，bash 运行 context 需要触达工作区）；bash 白名单新增绝对路径变体（`node */.opencode/scripts/runtime.mjs context|evidence *`）；主理定位包根后在 Task prompt 附带 `packageRoot=`，worker 优先以绝对路径执行同一命令，不依赖子会话工作目录；探测回退仅在未提供 packageRoot 时使用，两次机会用尽立即回报缺口，不尝试读取缓存或 state 绕行。
- **SRC 来源标记确定性归一**：writing commit 在校验前把 `SRC-00N` 自动转为 `[N]`（来源编号与 citations 顺序一致，映射无损），消除"SRC-数字清理 4 次失败尝试"整类故障；新增对应测试。
- **提交校验报错可定位**：checkMarkdown 错误信息列出违规片段与修复规则（内部标签枚举、SRC→[N] 说明、未知引用列出可用编号），一次修复即可通过，不再靠猜。

## 1.3.0（2026-10-10）

同步上游 main 分支 `f831d51`（Normalize recoverable submissions and preserve results across the pipeline），mw 分支保持 MobileWork 适配（zyzx-\* 唯一 agent ID、小写主理 ID、包根探测、mobilework_search、Windows 工具解析、纯 JS ZIP fixture）。

### 变更

- 新运行默认 `policy.submission_mode='preserve_and_forward'`：接收成果优先、格式自动兼容——分片名支持标准 part-NN、短横线序号与直接连写序号，重复清单只读一次；issues/records/findings 同时出现时合并保留；分片元数据冲突降级为提示不丢结果；数组正文包装为 records、chunks 别名兼容 parts。
- `buildWritingUnits` 新增 flexible 模式（preserve_and_forward 自动启用）：规划可选字段与章节写法由完整用户要求补齐，大纲预算不足按原比例上调，长章不强拆 6000 字，缺失子节预算/证据映射确定性补齐，相同章名标题层级自动对齐；写作正文首行标题轻微差异自动对齐。
- 写作篇幅不足不再硬拒绝：保留稿件、记 quality_notes 与警告并继续组装（披露缺口），只有用户要求补充时才编辑原稿。
- 新增 `inspect-submission` 命令：提交失败时先取得当前文件可读状态、字段与缺口短诊断（不返回正文），按 next_action 处理；commit-writing-batch 与 wave 错误均携带 `next_action:'inspect_current_submission'`。
- 覆盖缺口识别升级（hasCoverageGap）：否定表述不再误判为缺口；主理 Agent 新增 `glob: allow`、Glob 定位输入目录、提交异常先 inspect-submission 的调度纪律；全部 worker 追加"可恢复问题由脚本处理"章节。
- AGENTS.md 同步"接收成果优先，格式自动兼容"章节与 preserve_and_forward 语义；mw 侧保留 MobileWork 打包说明与调用入口。

### 保留

- MW 适配层不变：小写主理 `deepinsight-zyzx-light`（宿主 roleId/safeSlug 要求）、zyzx-\* worker 前缀（避开 deepinsight-mw 占用的 di-\*）、包根探测序列、mobilework_search 权限矩阵、runtime 引擎的 Git 目录 unzip/pdftotext 自动定位、测试内置纯 JS ZIP fixture 与 fileURLToPath 修复。
- 测试同步上游新增用例（含分片命名兼容、symlink 跨目录拒绝、preserve_and_forward 流程），agent 目录过滤保持 zyzx- 前缀。

## 1.2.2（2026-10-10）

修复 MobileWork 宿主上"专家准备失败 扩展操作失败(MW105050909)"的**真实根因**：主理 Agent ID `DeepInsight-zyzx-light` 含大写字母，不是合法 slug。宿主 `roleId()` 用 `safeSlug(role.id)` 提取主 Agent ID，混合大小写被拒 → `inspectMyExpertPackage` 返回"专家包缺少主 Agent ID"→ 渲染层对无 errorCode 的失败按 `engine:*` 兜底成 io_error（MW105050909），报错文案"请检查本地文件、磁盘空间和目录权限"完全误导。deepinsight-mw（`deepinsight-dispatcher`）与 deeptrading（`deeptrading-lead`）主理 ID 均为小写，因此不受影响——这也解释了换机器同样失败（问题在包内，与宿主环境无关）。

### 修复

- 主理 Agent ID 改为全小写 `deepinsight-zyzx-light`：agent 文件名、expert.json（id/name）、opencode.json（default_agent）、DAG（layer_1.agent）、AGENTS.md 与验收脚本引用同步更新；调用方式变为 `@deepinsight-zyzx-light`。
- 已安装包（personal 目录）同步修复：重命名 agent 文件、改写 expert.json、删除旧大小写混用的全局池文件与过期 catalog 条目（下次激活自动重新发布登记）。
- 用宿主自有代码（从 app.asar 提取的真实模块）在沙箱验证：修复前 inspect 失败（"专家包缺少主 Agent ID"）；修复后 inspect 与 `syncMyExpertPackage` 全部成功（action: installed）。

### 已知边界

- 1.2.1 之前命名的旧全局池文件/注册残留已在本机清理；其他机器安装旧版本时同样需要删除 `DeepInsight-zyzx-light.md` 池文件并让宿主重新发布，或直接覆盖安装本版包。
- 附带发现（与本包无关，不阻塞使用）：宿主"实例准备"链路把含中文的目录写入 `x-opencode-directory` 请求头，在中文用户名的机器上该调用 100% 失败（undici 抛 ByteString 异常），但预热路径与既有会话不受影响；建议反馈宿主开发团队。

## 1.2.1（2026-10-10）

修复 MobileWork 宿主上"专家准备失败 扩展操作失败(MW105050909)"：**宿主全局 agent 池是扁平命名空间，不同专家包不得发布同名 agentId**。本包原 6 个 worker 使用 `di-query-planner`、`di-local-researcher`、`di-outline-architect`、`di-report-writer`、`di-web-researcher`，与已安装的 `deepinsight-mw`（深度洞察三档量级）占用的同名 agent 冲突，个人包发布（`syncExpertPackageToStore`）被 `agent-id-conflict` 拒绝，导致准备失败。

### 修复

- 6 个 worker agent 全部改用 `zyzx-` 前缀唯一 ID：`zyzx-query-planner`、`zyzx-local-researcher`、`zyzx-problem-consolidator`、`zyzx-outline-architect`、`zyzx-report-writer`、`zyzx-web-researcher`；主理 `DeepInsight-zyzx-light` 无冲突保持不变。与 deepinsight-mw、deeptrading 等已安装包可共存，无需卸载任何已有专家团。
- 同步更新：agent 文件名与头像文件名、expert.json subagent 清单、DAG agent 映射、主理 Agent 的 task 白名单与全部正文引用、验收脚本与测试的 agent 目录过滤（`zyzx-` 前缀）。
- 验收脚本新增防回归：`.opencode/agents/` 内不得再出现 `di-*` 前缀的 agent 文件。

### 已知边界

- 运行时 CLI、状态契约与报告产物不受 agent ID 更名影响；`subagent_depth` 等包配置保持与 1.2.0 一致（实测已安装的 deepinsight-mw 同配置在宿主上正常）。

## 1.2.0（2026-10-10）

同步上游 main 分支 `5ec6e7c`（Accept plain Markdown writing and recover legacy escaped bodies），并把 MobileWork 版本收敛为源仓库的 `mw` 分支（替代独立目录 `E:\cmcc\2026\Mobilework\deepinsight-zyzx-mw-light`）。

### 变更

- 写作正文改为纯 Markdown 直写：`policy.writing_payload='markdown'`，新写作任务的提交文件为 `commits/writing-<segment>-a<attempt>.md`；写作专家直接写正文，不再要求 `{"markdown":...}` JSON 包装与长字符串转义。
- `readWritingPayload` 兼容接收：纯 Markdown、围栏 markdown 代码块、旧 JSON 包装、JSON 字符串，以及丢失 JSON 前缀的转义正文无损恢复；`existing_draft`、`skip` 保留短稿、`start` 重试播种均改用该读取器；commit 清理对非 JSON 提交文件容错。
- 主理 Agent 新增"写作正文交接"章节：缺少正文时只检查文件是否存在和真实缺口，禁止 Read→Grep→Edit 猜首尾再派专家的修复循环；`di-report-writer` 改为直接写纯 Markdown，工具缺失时返回一次完整正文。
- 本包迁移为 `mw` 分支形态：mw 分支删除 README/docs/根 scripts（保留在 main），仅保留 MobileWork 专家团包布局（AGENTS/CHANGELOG/Skills/expert.json/avatars/.opencode）；`expert.json`/`Skills.md` 升版 1.2.0。

### 保留

- 1.1.0 的全部 MW 适配与上游同步内容不变：单次派发、要求文件与章节权威、reconcile-requirements、按需归并、写作批次并行、包根探测、mobilework_search 权限矩阵、Windows unzip/pdftotext 自动定位、纯 JS ZIP fixture、`fileURLToPath` 修复。
- 测试同步上游新增 3 项（合计 57 项）并全部通过。

## 1.1.0（2026-10-10）

同步上游 `deepinsight-zyzx-light` main 分支 `9bd3e90..82287cc` 的四个提交（移除合成/长文写作默认时钟阈值；要求冲突原运行修复与单次语义执行；按规划要求决定归并；直接主编排与并行多章写作专家）。MW 适配层（包根探测、mobilework_search 权限矩阵、Windows 工具解析、纯 JS ZIP fixture）全部保留。

### 变更

- 单次派发与局部恢复：`policy.attempts_per_segment=1`；`start` 对已完成/活动/已用完预算的任务返回 `already_completed/already_running/reuse_existing_result` 而不再断言失败；失败任务仍可接收当前尝试修正后的文件；`commit`/`skip` 幂等返回 `already_committed/already_completed`；失败策略改为 `single_pass_local_repair_then_partial_forward`，`upgrade-run` 同步收紧。
- 要求文件与章节权威：`input.requirement_files` 或 `files[{path,role:"requirements"}]` 声明的用户指定要求文件在 init 缓存原文且不进入事实深读批次；`chapterAuthority` 从要求文件提取权威章节结构（显式 `input.sections` 优先），规划/大纲/skip 统一经 `normalizeSections` 对齐并记录 `section_contract` 与 `requirements_revision` 事件；新增 `context requirements` 分页投影，全部 worker 可读。
- 要求冲突在原运行修复：新增 `reconcile-requirements` 命令，返回 `reconciled/needs_alignment/already_aligned/preserved`，只修订章节台账并保留全部已完成任务、事实、归并与 attempt；outline 提交与用户权威章节冲突时返回 `needs_alignment`，只编辑现有提交，不重派专家。
- 按需归并：规划输出 `needs_consolidation/consolidation_reason`；false 时 `start-synthesis` 对 consolidation 返回 `not_required` 且不派专家（逐项事实完整保留），outline 必经不受影响；`bypassConsolidation` 自动登记 `not_required` 任务。
- 并行多章写作专家：新增 `buildWritingBatches` 与 `start-writing-batches`/`commit-writing-batch` 命令；写作单元按预计篇幅均衡分组为 `writer-batch-*`，全部批次同回合并行派发 `di-report-writer`，每个专家在一个 Task 内逐单元读写；并发按批次记账；`status` 返回 `writing_batches`、`requirements_revision`、`chapter_requirements` 等新字段；写作 context 新增批次投影（units + 各自 output_path）。
- 耗时提醒改按节点配置：`task_timeout_seconds/writer_timeout_seconds` 默认 null，归并/大纲/写作默认无时间阈值；`input.task_advisory_seconds` 支持按节点自定义提醒（0/null 关闭）；任务记录 `advisory_seconds` 与可空 `deadline_at`。
- 主编排直连：`opencode.json` 设 `subagent_depth=1`、`default_agent=DeepInsight-zyzx-light`、禁用 build/plan 入口与 todowrite/todoread；DAG `host_entry` 改为 `direct_orchestrator`；主理 Agent 明确不再 Task 委派另一主理人、不建通用待办列表；MW 版主理同时移除 1.0.0 的六阶段待办纪律，改为一波一句中文进度。
- 验收脚本与文档同步新契约（单次派发、按需归并、写作批次、权威章节、todo 禁用）；`expert.json`/`Skills.md` 升版 1.1.0。

### 保留

- MW 适配层不变：包根探测序列与 PowerShell 只读白名单、worker context/evidence 投影命令白名单与 `Cannot find module` 一次回退、`di-web-researcher` 仅 `mobilework_search`（搜索返回即最终口径）、全包禁 websearch/webfetch、runtime 引擎的 Git 目录 unzip/pdftotext 自动定位、测试内置纯 JS ZIP fixture 与 `fileURLToPath` 路径修复。
- 测试同步上游新增 18 项（合计 54 项）并全部通过；交付边界仍为 `50-final-report.md`（Markdown），不内置渲染技能。

### 已知边界

- `needs_consolidation=false` 时跳过归并专家，报告中的共性/个性关系保留材料阶段的初步路由与事实本身；如需正式共性研判，应在要求中明确跨单位归并。
- 1.0.0 建立的运行目录使用旧版运行快照，不自动迁移；`upgrade-run` 只切换校验器并收紧 attempts 策略，不重置任务与产物。
- 静态测试、Agent 加载与真实端到端运行是不同证据；本版本未做真实模型端到端对照，不承诺具体提速比例。

## 1.0.0（2026-10-09）

初始 MobileWork 版本：从 `deepinsight-zyzx-light`（本地 OpenCode Runtime）移植为 MobileWork / WorkBuddy 专家团包，业务语义与确定性引擎保持一致。

### 变更

- 打包形式迁移：`expert.json` 采用 MobileWork team 清单（primary agent `mode: primary`、6 个隐藏 subagent、头像映射、quick_prompts/default_prompt、route_triggers 与 quality_gates）；根目录只保留团队清单与说明文件（AGENTS.md / CHANGELOG.md / Skills.md / expert.json / avatars / opencode.json），运行时全部收敛到 `.opencode/` 内。
- 主编排 Agent 改为 `mode: primary`，用户可直接 `@DeepInsight-zyzx-light` 调用；新增开工即建六阶段待办（客户端任务面板进度粒度）与脚本包根探测序列（先相对路径直调，报 `Cannot find module` 时按 MobileWork `MOBILEWORK_EXPERTS_DIR`/`.mobilework` 的 preset/installed 候选定位后 `cd`），避免会话工作目录不在包根时找不到脚本。
- 可选公共制度补充专家 `di-web-researcher` 从 `websearch`/`webfetch` 改为仅 `mobilework_search`：同一工具调用回合并行执行净化公共查询，搜索返回即最终口径，禁止原页复核；全包（含主编排与其余 worker）一律 `mobilework_search: deny`，`websearch`/`webfetch` 权限全部 deny。
- bash 权限收敛：主编排为 `node .opencode/scripts/runtime.mjs *` 白名单加 PowerShell 只读探测命令；本地材料 worker 为 runtime.mjs 的 context/evidence 投影命令，并在命令报 `Cannot find module` 时允许一次 Test-Path 探测与一次 cd 回退。
- 验收脚本迁入 `.opencode/scripts/validate-zyzx-mw.sh`，新增 MobileWork 契约检查（mode primary、mobilework_search 权限矩阵、websearch/webfetch 禁用、DAG provider、版本一致性、头像存在、不得写死模型）；根 `opencode.json` 停用过期 bocha MCP。

### 修复（移植时修正的宿主环境问题）

- 测试文件中 `new URL(...).pathname` 在 Windows 上生成非法路径导致 CLI 子进程用例失败：改为 `fileURLToPath` 解析。
- 测试依赖 `zip` 二进制生成 DOCX/XLSX fixture（Windows 常见无 zip）：改为测试内置 store 模式 ZIP 写入器，无外部依赖。
- Windows 宿主 PATH 常无 `unzip`/`pdftotext`（Git Bash 内可用）：运行引擎新增工具解析回退——PATH 未命中时沿 `git.exe` 所在的 Git for Windows 目录（`usr/bin`、`mingw64/bin`）定位，仍未找到则抛出明确错误并作为来源缺口披露。

### 保留

- `runtime.mjs` 确定性引擎与 `.opencode/tests/test-runtime.mjs` 全量 36 项测试保持行为一致（状态 `pipeline` 标识改为 `deepinsight-zyzx-mw-light`）。
- 默认禁网、单一状态、一次材料缓存、并行 synthesis、最多 5 批材料波/写作波、有限失败 partial 交付边界、salvage/upgrade-run 语义与原版巡察事实纪律全部保留。
- 交付边界仍为 `50-final-report.md`（Markdown）；不内置渲染技能，可视化由宿主产品链独立接管。

### 已知边界

- MobileWork 移动端宿主如不提供 bash/node 工具链，无法运行本包脚本；本包面向提供完整 OpenCode 工具链的 WorkBuddy 桌面宿主。
- `unzip`/`pdftotext` 自动定位依赖标准 Git for Windows 安装布局；非标准安装需将其加入 PATH，否则对应 DOCX/XLSX/PDF 来源标记读取失败并披露缺口。
- 静态测试、Agent 加载与真实端到端运行是不同证据；本版本未做真实模型端到端对照，不承诺具体提速比例。
