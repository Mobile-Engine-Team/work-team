# 旧版（jax-ui / LangGraph）→ 新版（openwork / apps/app）功能迁移评估方案

> 范围：把旧版 `jax-ui-official-dev-v2-gmz-20260607`（Next.js 15 + LangGraph）的功能，迁移进新版 `openwork/apps/app`（React + Vite，OpenCode 原生）。
> 本次重点迁移模块（用户指定，对应 `docs/migration-functional-modules.svg`）：
> ① 文件浏览 UI 外壳 · ② 消息渲染 · ③ HITL 审批 · ④ 子智能体流水线 · ⑤ 文件预览数据源 · ⑥ Replay 演示回放。
> 同时对 SVG 中其余模块给出完整性归类，确保无遗漏。

---

## 0. 结论速览（TL;DR）

**计划已变更**：不再「在旧项目里把 LangGraph 换成 OpenCode」，而是「把旧项目的功能搬进已基于 OpenCode 的新项目 `apps/app`」。这把任务性质从"重写后端协议层"改成了"**在一套已可用的原生 OpenCode React 应用上做差距补齐与组件移植**"。

旧评估文档（`docs/migration-langgraph-to-openwork.md`）有一条核心判断**在本次方案下失效**，必须修正：

| 旧文档判断 | 本次实际情况（已核验） |
|---|---|
| 「OpenWork 没有 React 即插即用框架，官方 UI 是 SolidJS，交互层需从零自建」 | ❌ 不成立。`apps/app`（`@openwork/app`）就是 **React + Vite** 渲染器，已实现完整会话/消息/工具/权限/侧栏预览。`packages/ui` 同时产出 React 与 Solid 两套。**旧版 React 组件可移植，而非重写。** |
| 「StreamProvider 重写 = 极高工作量/回归面巨大」 | ⚠️ 大幅缩小。新版数据层已基于 `@opencode-ai/sdk` + SSE `/event` + `@ai-sdk/react` useChat 适配器实现（`domains/session/sync/*`）。**消息聚合/流式/loading/abort 已是原生且可用，不需要重写**，旧版 `StreamProvider` 不迁移。 |
| 「HITL 要把 interrupt/resume 全部重写」 | ⚠️ 新版已有原生 `permission-approval-modal`（once/always/reject）。**这正是 OpenCode 的正确 HITL 模型**，旧版 LangGraph `interrupt`/`Command` 逻辑不适用、不迁移。HITL 是「复用原生 + 可选 UI 增强」而非移植。 |

**一句话定调**：本次迁移以"**最大化复用新版原生能力**"为第一原则。6 个目标模块里，真正需要从旧版搬代码的只有 **少数渲染增强（DOCX/PPTX/PDF/数学/Mermaid）** 与 **两套需要重建的体系（子智能体流水线可视化、Replay 回放）**；其余以适配数据源、复用原生为主。规模为**中等**（约 3–5 人周单线），远低于旧文档"重写级 / ≈6 个月"的估算（因为后端层不再重做）。

---

## 1. 两个项目现状对照

### 旧版 jax-ui（迁出方）
- Next.js 15 / React / Tailwind 4 / shadcn(New York)；196 个 ts/tsx。
- 数据层：`@langchain/langgraph-sdk` `useStream()`，`StreamProvider` 把 messages/ui/swarms/工具选择塞进 LangGraph state 容器。
- 渲染依赖：`react-markdown` + `rehype-katex`(数学) + `mermaid` + `react-syntax-highlighter`；`docx-preview` / `pptx-preview` / `pdfjs-dist` 文件预览。
- 文件预览数据源：`result_file` 工具消息 + `FILE_SAVE_DIRECTORY` + `api/file/preview-proxy/[threadId]`。
- 子智能体：两套（`subagent/` deepagents 抽取 + `subagent-opencode/` opencode 风格），均读 `stream.values.subagents/swarms`。
- HITL：`thread/agent-inbox/` + `use-interrupted-actions`（`interrupt`→`stream.resume(Command)`，含 `END`）。
- Replay：`src/lib/replay/`，**56 个 JSON fixture** + tsx case，全部基于 LangGraph `Message`/`ToolMessage`/`ToolCallWithResult` 快照。

### 新版 openwork/apps/app（迁入方）
- React + Vite（也可 `build:web`），shadcn(Base UI) / TanStack Query / Zustand；架构见 `PAGE_MAP.md`、`react-app/ARCHITECTURE.md`。
- 数据层：`@opencode-ai/sdk` + SSE `/event` + `@ai-sdk/react` useChat 适配（`domains/session/sync/{runtime-sync,session-sync,usechat-adapter,message-merge,parse-tool-parts}.ts`）。
- 已原生具备：
  - **消息渲染**：`surface/{session-render-state.ts,markdown.tsx}` + `components/tools/*`（bash/edit/glob/grep/webfetch/todowrite/skill/question…）。Markdown 用 `marked` + `shiki`。
  - **HITL**：`chat/permission-approval-modal.tsx`（once/always/reject + metadata 详情）、`modals/question-modal.tsx`。
  - **Todos / 长任务**：`chat/task-progress-card.tsx`、`components/tools/todowrite.tsx`。
  - **文件 / Artifact 预览**：`artifacts/{artifact-panel,preview,open-target,artifact-text-editor,artifact-spreadsheet-editor}.tsx` + `panel/side-panel.tsx`。预览类型枚举 `OpenTargetPreview = browser|markdown|sheet|slides|image|pdf|html|text|external`；数据走 OpenCode file read/write。
  - 终端、浏览器面板、语音、模型选择、会话历史侧栏等。
- 产品方向：`MobileWork_Prototype/MobileWork_PRD.md` + `apps/app/pr/mobilework-desktop-*.md`（P0–P5 已基本落地：换肤、侧栏、能力页、专家/自动化/知识中心 mock、云端入口）。迁移须与该 IA 对齐。

### 关键结论
新版已经覆盖了 6 个目标模块的"骨架"。迁移= **找差距、补渲染、换数据源**，而非重建骨架。

---

## 2. 迁移定级总表（6 个目标模块）

策略图例：🟢 复用原生（基本零迁移）· 🟡 适配（接数据源/小改）· 🔵 移植（搬旧版组件并改造）· 🟠 重建（按新模型重写）

| # | 模块（SVG） | 旧版实现 | 新版现状 | 差距 | 迁移策略 | 适配性 | 工作量 |
|---|---|---|---|---|---|---|---|
| ① | 文件浏览 UI 外壳（DOCX/PPTX/PDF/XLS） | `dashboard/{office-preview,pdf-preview,csv-preview}.tsx`（JitViewer/pptx/pdfjs） | `artifacts/preview.tsx` 有 text/md/html/pdf(iframe)/image/sheet(xlsx)；**无 DOCX/PPTX/富 PDF 渲染器** | DOCX、PPTX、富 PDF（分页/缩放）渲染器缺失 | 🔵 移植 + 🟡 适配 | 部分适配 | 中 |
| ② | 消息渲染 | `messages/*` + `markdown-text` + KaTeX + Mermaid + 代码高亮 | 原生 `marked`+`shiki`+`components/tools/*` 已强；**无 KaTeX 数学、无 Mermaid** | 数学公式、Mermaid 图 | 🟢 复用 + 🔵 移植两项增强 | 高度适配 | 小 |
| ③ | HITL 审批 | `agent-inbox` + `interrupt`/`resume`/`Command` | 原生 `permission-approval-modal`（once/always/reject）已是 OpenCode 正确模型 | 旧 interrupt 模型不适用；仅 UI 富化（文案/编辑态/工具表）可选移植 | 🟢 复用原生（旧逻辑不迁） | 完全适配（语义重映射） | 极小 |
| ④ | 子智能体流水线 | `subagent/SubagentPipeline` + `subagent-opencode/`（title-resolver、subagent_type、进度、虚拟化） | 仅 `task-progress-card`（todos 派生），无流水线可视化 | 子任务卡片流水线、子 session 聚合、标题/进度映射 | 🔵 移植（以 `subagent-opencode/` 为起点）+ 🟡 接 opencode 子 session/todos 事件 | 半适配（数据形状不同） | 中–大 |
| ⑤ | 文件预览数据源 | `result_file` 工具消息 + `FILE_SAVE_DIRECTORY` + `preview-proxy/[threadId]` | OpenCode file read/write/diff + `open-target.ts` 路由 | 旧的 result_file 卡 → 新的 file part / artifact open-target 映射 | 🟡 适配（以原生为准）+ DOCX/PPTX 二进制取流复用旧 proxy 思路 | 高度适配 | 小–中 |
| ⑥ | Replay 演示回放 | `lib/replay/`（56 JSON + tsx），LangGraph 快照格式 | 无任何回放能力，但已有 `applyEvent`/`seedSessionState` 注入点 | 引擎(可插拔事件源) + fixture 格式 + 56 个案例 | 🟠 重建（复用 `applyEvent` 管线，无需重写渲染）+ fixture 重制 | 引擎适配好/fixture 格式失效 | 引擎中·重制大 |

---

## 3. 逐模块详细方案

### ① 文件浏览 UI 外壳（DOCX/PPTX/PDF/XLS）

**现状差距**：新版 `artifact-panel.tsx` 的预览分支只覆盖 `markdown / html / pdf(二进制 iframe) / image / sheet(xlsx 编辑器) / text`；`open-target.ts` 的扩展名映射里**没有 `.docx`/`.pptx`**（会落到 text/二进制兜底），PDF 仅 iframe 不分页缩放。旧版有成熟的 `office-preview.tsx`(JitViewer，DOCX/PPTX/XLS) 与 `pdf-preview.tsx`(pdfjs)。

**迁移做法**：
1. 在 `open-target.ts` 扩展名映射补 `.docx→"slides"?`／新增 `"doc"` 与 `"slides"(pptx)` 预览枚举（`slides` 枚举已存在但未接渲染器）。
2. 移植旧版渲染器为新版 `artifacts/preview-*.tsx`：
   - `DocxPreview`（`docx-preview` 或旧 JitViewer 思路）；
   - `PptxPreview`（`pptx-preview`）；
   - `PdfPreview`（`pdfjs-dist`，替换当前 iframe，支持分页/缩放/下载）。
   - XLS/XLSX：**新版已有 `xlsx` 编辑器**，优先复用，不迁旧 `csv-preview`。
3. 把渲染器接到 `artifact-panel.tsx` 的预览分支（按 `target.preview` 派发），二进制数据走新版已有的 `binaryObjectUrl`，**不引入旧的 `threadId` proxy 概念**。
4. 依赖：新增 `docx-preview`、`pptx-preview`、`pdfjs-dist`（注意 pdfjs worker 在 Vite 下的打包配置，与旧版 Next 不同）。

**适配性**：部分适配。渲染组件本身与协议无关、可直接搬；接缝在「数据从 OpenCode file API 来，不是 result_file proxy」。

**风险**：JitViewer 是 `<script>` 全局加载（旧版 `office-preview` 依赖 `window.JitViewer`），Vite 下建议改用 npm 包（`docx-preview`/`pptx-preview`）而非全局脚本。

---

### ② 消息渲染

**现状差距**：新版消息/工具渲染已很完整且是原生 parts 模型（优于旧版）。**唯二缺口**：KaTeX 数学公式、Mermaid 图。旧版靠 `rehype-katex` + `mermaid` + `react-mermaid`。

**迁移做法**：
1. **不迁** 旧版 `messages/ai.tsx`、`tool-calls.tsx` 等（基于 LangGraph Message，新版 parts 已覆盖）。
2. 在新版 `surface/markdown.tsx`（基于 `marked`）里增量增强：
   - 数学：接入 KaTeX（`marked` 的 math 扩展 + `katex` 渲染），覆盖 `$...$` / `$$...$$`。
   - Mermaid：为 ` ```mermaid ` 代码块加渲染分支（懒加载 `mermaid`，注意 SSR/HMR 下的 `mermaid.run()` 时机与主题）。
3. 复用旧版 `markdown-styles.css` 中数学/表格相关样式片段（按需）。

**适配性**：高度适配。纯前端渲染增强，挂到现有 `marked` 管线即可。

**风险**：Mermaid 在流式增量渲染下的"半截图"闪烁；需在 block 完成后再渲染（参考旧版 `node-view-mermaid.tsx` 的去抖策略）。

---

### ③ HITL 审批

**现状差距**：几乎无差距。新版 `permission-approval-modal.tsx` 已实现 OpenCode 原生 `permission.asked` → reply(`once`/`always`/`reject`) + metadata 详情（command/cwd/filepath/url…）。这是协议正确实现。

**迁移做法**：
1. **放弃迁移** 旧版 `agent-inbox/`、`use-interrupted-actions`、`deepagent-approval-interrupt`、`generic-interrupt`、`interrupt.tsx`——它们绑定 LangGraph `interrupt`/`Command`/`END`，在 OpenCode 下无对应概念。
2. 语义映射对齐文档：旧"通过/拒绝/编辑后继续" → 新"once/always/reject"。「编辑后继续」在 OpenCode 权限模型下**无等价**（权限只批准/拒绝，不携带编辑载荷）——记为功能降级，若产品强需要，需改走「拒绝后用户改写消息重发」。
3. **可选 UI 增强**（性价比看产品）：把旧版审批卡的"工具调用参数表（tool-call-table）/差异高亮"观感移植进新版 modal，提升可读性。属锦上添花，非必须。

**适配性**：完全适配（语义重映射）。**这是工作量最小、风险最低的模块。**

---

### ④ 子智能体流水线

**现状差距**：新版只有 `task-progress-card`（从 `todos` 派生的进度卡），**没有**旧版那种"子智能体卡片流水线"（横向卡片列表、`subagent_type` 图标/标题映射、逐卡进度、>30 虚拟化、点击进右栏看子会话）。

**关键资产**：旧版 `subagent-opencode/`（`index.tsx`/`card.tsx`/`types.tsx` + `subagent/title-resolver.ts`）**本就是 opencode 风格**，是旧文档点名"唯一原生前端资产"，作为移植起点。

**迁移做法**：
1. 数据源改造（最大改造点）：旧版读 `stream.values.subagents[taskUniqueId]` / `values.swarms`（LangGraph state 容器，新版**不存在**）。新版要从 **OpenCode 子 session（`parentID`）+ `task` 工具调用 + todos 事件** 聚合出等价结构。需在 `domains/session/sync/` 新增一个 `subagent-aggregate.ts`：订阅 `/event`，按 `parentID`/`task` part 把子会话归并为"流水线项"。
2. UI 移植：把 `subagent-opencode/index.tsx` + `card.tsx` 搬进 `domains/session/`（去掉 `nuqs`/`useDashboard`/`useStreamContext` 依赖，改用新版 Zustand store + 右栏 `side-panel` 联动），保留虚拟化与进度逻辑。
3. `subagent_type` 标题/图标映射（旧 `title-resolver.ts` + `subagent-types.*.json`）按需保留为静态映射表。
4. 入口：在 `session-surface` 的 transcript 中、`task` 工具调用处渲染流水线；点击卡片 → 右栏 `side-panel` 打开对应子 session。

**适配性**：半适配。UI 可大量复用，**数据聚合层需新写**（旧的 state 容器在 OpenCode 无对应，须用子 session/事件拼）。

**风险**：OpenCode 子 session 的事件顺序/标题/进度语义不如旧 deepagents 的 `task`/`write_todos` 精细，进度映射可能粗化（旧文档已预警）。

---

### ⑤ 文件预览数据源

**现状差距**：两套数据模型不同。旧版：LLM 产出 `result_file` 工具消息（含 `output_path`），前端用 `ResultFileToolCallCard` + `preview-proxy/[threadId]/[path]` 取文件，`FILE_SAVE_DIRECTORY` 为根。新版：OpenCode 原生 file part / 文件读写 API + `open-target.ts` 把文件/URL 解析成预览目标，`artifact-panel` 直接读 OpenCode file。

**迁移做法**：
1. **以新版原生为准**：文件预览统一走 OpenCode file API + `open-target.ts`，**不移植** `api/file/*` proxy 与 `FILE_SAVE_DIRECTORY` 模型。
2. 兼容产物卡片：若仍需要"AI 产出文件后在聊天流里出现一张可点开的产物卡"，把旧 `ResultFileToolCallCard` 的**观感**移植为新版一个工具/文件 part 的渲染分支，点击 → `open-target` → 右栏 `artifact-panel`（新版已有 `artifacts/open-target.ts` + `artifact.tsx` 雏形）。
3. 仅当 DOCX/PPTX 需要二进制取流且 OpenCode file API 不直供时，才在 `apps/server` 或 desktop 侧补一个轻量取流端点（对齐模块①），但路径模型用 workspace 相对路径，不用 `threadId`。

**适配性**：高度适配。新版模型更干净；迁移主要是"把旧的 result_file 心智映射到 file part/open-target"。

---

### ⑥ Replay 演示回放

**现状差距**：新版完全没有回放能力。旧版 `lib/replay/` 是完整体系：56 个 JSON fixture + tsx case + provider 覆盖（在 `StreamProvider` 里用快照替换 live messages/interrupt/subagents/loading），`case-utils.ts` 直接构造 LangGraph `ToolMessage`/`ToolCallWithResult`。**fixture 格式与 LangGraph 强绑定，整体失效。**

**迁移做法（重建）**：
1. 定义新 fixture schema：基于 **OpenCode 事件 / message parts / todos / permission** 时间线（而非 LangGraph Message）。一条 case = 有序事件流（含延时），可直接喂给新版 `usechat-adapter`/`runtime-sync` 的"回放模式"。
2. 在 `domains/session/sync/` 增加 **replay source**：一个可替换 live SSE 的事件发生器，按 fixture 时间线推送事件，复用现有的 `message-merge`/`parse-tool-parts`，**让回放走与真实一样的渲染管线**（关键设计：不旁路渲染，保证演示=真实）。
3. fixture 重制：56 个旧 JSON **无法自动转换**（无对应 part/event）。策略：先建 1–2 个标杆 case（含子智能体流水线 + 文件产物 + HITL）打通管线，再批量重录/转写其余。提供 `json-to-openwork-case` 转换脚本承接可机械映射的字段。
4. 旧 `json-to-graph-py.py`（生成 LangGraph 流）**废弃**。

**适配性**：fixture 格式不适配需重建；但**引擎适配性好**——`session-sync.ts` 已有单一事件漏斗 `applyEvent(entry, workspaceId, event)` 与快照灌入口 `seedSessionState(workspaceId, snapshot)`，Replay 只需做"可插拔事件源"复用现有渲染管线，**无需重写渲染层**。引擎工作量「中」，**真正的大头是 56 个 fixture 人工重制**。

**与排序的关系**：本模块**已前置**（见 §4）。引擎先于子智能体落地，正好充当 ④ 的确定性开发/调试台；但回放的**完整演示观感**仍依赖 ①②⑤（富文件/数学/Mermaid），故建议 §4 的 M4 并行补齐。

**风险**：56 个案例的人工重制成本高（演示/销售资产）；建议按业务优先级分批，而非一次性全量。

---

## 4. 阶段划分（已调整：④子智能体 + ⑥Replay 前置）

> **优先级变更（2026-06-08）**：应需求改为**先做 ④子智能体流水线 + ⑥Replay 重建**，其余模块后置。本节据此重排，并在 §4.0 给出对该排序的可行性评估。

### 4.0 前置 ④+⑥ 的可行性评估

**两个已核验的代码事实（决定可行性）：**
- **⑥ Replay 注入点已天然存在**：`session-sync.ts` 中全部 80+ 事件汇聚到单一漏斗 `applyEvent(entry, workspaceId, event)`；另有 `seedSessionState(workspaceId, snapshot)` 直灌 transcript 缓存。→ Replay **无需重写渲染层**，只做"可插拔事件源（live SSE ↔ fixture 时间线）"复用同一管线。引擎难度由「大」**下修为「中」**；真正大头是 **56 个 fixture 人工重制**。
- **④ 子智能体在新版是真·空白**：全 `apps/app` 对 subagent/child-session/parentID/task **零处理**，事件漏斗只认 session/message/todo/permission。→ 数据侧 greenfield，须从 OpenCode 子 session（`parentID`）自聚合。

**评估结论：可行，有强协同，但需接受一个代价。**

| 维度 | 判断 |
|---|---|
| ✅ 协同 | Replay 引擎=确定性"假事件源"。先搭好它，即成为 ④ 的开发/调试台：用含子 session 的 fixture 驱动流水线 UI，**不依赖真实多智能体后端**。且两者都改同一层 `domains/session/sync/`，合做避免重复改动。 |
| ✅ 早期去风险 | ④⑥ 是全表风险最高两项，前置=第一周即撞最大不确定性，子 session 聚合若不可行可立刻暴露。 |
| ⚠️ 代价：演示观感后置 | Replay 的演示画面依赖 ①②⑤（文件预览/数学/Mermaid/产物卡）。先 ④⑥ 意味着**回放跑得通但画面"素"**——子智能体能演，但 DOCX/PPTX/公式/图仍是占位，直到 ①②⑤ 补齐才完整。若近期有对外演示硬需求，须先与产品对齐。 |
| ⚠️ 依赖倒置 | 给子智能体写 fixture 须先**定义** OpenCode 子 session 事件契约（即 ④ 要确立的）。故 M0 必须先敲契约，再动 ⑥ fixture。 |

### 4.1 阶段表（新优先级）

| 阶段 | 内容 | 覆盖模块 | 依赖 | 工作量 | 交付物 |
|---|---|---|---|---|---|
| **M0 契约**（先做，阻塞后续）✅**完成** | 锁 OpenCode 版本（`constants.json`）；敲定**子智能体事件契约** + **Replay 注入点**（`applyEvent` 插拔 + `seedSessionState`）→ 见 `jax-migration-m0-event-contract.md`。**门槛已通过**：活体实测确认子智能体 = `task` ToolPart，关联键 = `metadata.sessionId`（显式，无需启发式）。M2 解锁。 | ④⑥ 共同前提 | — | 极小 | ✅ 契约文档 + 实测验证 |
| **M1 Replay 骨架** ✅**完成** | ⑥ 可插拔事件源（live↔fixture 时间线）+ 新 fixture schema + 复用 `applyEvent` 管线；1 个纯文本标杆 case。**已落地**：`sync/replay.ts`（`ReplayCase`/`driveTimeline`，speed=∞ 为确定性同步模式）+ `session-sync.ts` 新增导出 `startReplaySession`（复用 live entry 或建合成 entry，直接管理 `trackedSessionRefs` 绕过 `retainSession`，完播自动拆除）+ `replay-fixtures/text-benchmark.ts`（白标安全文案）+ 头less 验证脚本 `scripts/replay.ts`（`pnpm test:replay`，5 断言全过）。`makeSyncEntry` 抽出去重。**typecheck 0 / test:replay 0**。 | ⑥（引擎） | M0 | 中 | ✅ 文本回放可跑（确定性时间线） |
| **M2 子智能体流水线** ✅**核心完成** | ④ 新写聚合 + 流水线 UI。**已落地**：`sync/parse-tool-parts.ts` 给 `task` part 透传子会话关联（`callProviderMetadata.opencode.{subagentSessionId,subagentType,subagentTitle,subagentStatus}`，补回被 DynamicToolUIPart 丢弃的 `state.metadata`）；`subagent/subagent-aggregate.ts`（纯函数 `aggregateSubagents` + `SubagentItem` + `collectTaskParts`，可单测）；`subagent/subagent-pipeline.tsx`（MobileWork 原生：智能体蜂群头/进度条/卡片/状态点，卡片点击内联展开子会话结果——**非移植旧 nuqs/useStreamContext/swarm/avatar 图**）；接线点 `components/chat/utils.ts` 新增 `subagents` 渲染组 + `message-list.tsx` 渲染 `<SubagentPipeline>`；fixture `replay-fixtures/subagent-benchmark.ts`（3 路并行）+ 头less `scripts/subagents.ts`（`pnpm test:subagents`，4 断言全过）。**typecheck 0 / test:subagents 0**。 | ④ | M1（用 fixture 当调试台） | 中–大 | ✅ 聊天流内可见流水线（数据链路实测）；**点击进子会话的右栏 session tab 待 M3**（当前为卡片内联展开结果） |
| **M3 合并标杆 + 批量** 🟡**标杆完成/批量未启** | ⑥ 一个含 子智能体+todos+HITL 的标杆 fixture 验闭环。**已落地**：`replay-fixtures/showcase-benchmark.ts`（一条确定性时间线串起 文本/Markdown·推理·bash 工具·todos·permission 审批·2 子智能体）+ headless `scripts/showcase.ts`（`pnpm test:showcase`，7 项功能断言全过，全部经真实 `applyEvent` 与现有消费端）。**按用户决定先不转旧版 56 案例**；`json-to-openwork-case` 转换脚本 + 批量重制**未启**。**typecheck 0 / test:showcase 0**。 | ④⑥ | M2 | 大 | ✅ 合并标杆 case（功能闭环实测）；转换脚本/56 案例待启 |
| **M4 演示观感补齐**（原 M1/M2） | ③ HITL 复用原生；② KaTeX + Mermaid；① DOCX/PPTX/PDF 渲染器；⑤ file part/open-target 映射 | ①②③⑤ | 可与 M2/M3 并行 | 小–中 | 回放/会话画面完整（富文件/公式/图/权限） |
| **M5 收尾与回归** | 依赖清理（不带入旧 LangGraph 渲染依赖）；`pnpm typecheck` + `apps/app` 测试脚本；与 mobilework IA/换肤走查 | 全部 | M1–M4 | 中 | 回归通过、视觉一致、案例齐 |

> 并行建议：**M4（①②③⑤ 渲染补齐）与 M2/M3 无强依赖，可并行另一人推进**——这样既前置了 ④⑥，又让演示观感同步追上，缓解"画面素"的代价。Replay 56 案例重制贯穿 M3–M5。

---

## 5. 风险清单

| 级别 | 风险 | 对策 |
|---|---|---|
| 🔴 高 | ④ 子智能体数据聚合：OpenCode 子 session/事件语义不如 deepagents 精细，进度/标题可能粗化 | M0 先核验事件契约；UI 容忍缺字段；保留 `subagent_type` 静态映射兜底 |
| 🔴 高 | ⑥ Replay 56 案例无法自动转换，人工重制成本高 | 分批、按业务优先级；先标杆后批量；提供半自动转换脚本 |
| 🟠 中 | ① pdfjs/docx/pptx 在 Vite 下的 worker/打包与旧 Next 不同 | 用 npm 包替代全局 `<script>` JitViewer；提前验证 worker 配置 |
| 🟠 中 | ③ HITL「编辑后继续」无原生等价 → 功能降级 | M0 与产品确认；降级为"拒绝+改写重发" |
| 🟠 中 | ② Mermaid 流式渲染闪烁 | block 完成后再渲染 + 去抖 |
| 🟡 低 | OpenCode/openwork 上游较新、API 漂移（`@opencode-ai/sdk` 不在 `minimumReleaseAge` 限制内、易跳版本） | 锁版本于 `constants.json`；迁移以 SDK 类型为契约 |
| 🟡 低 | 与 mobilework 换肤/IA 冲突 | 功能分支与换肤分支分离；M5 统一走查 |

---

## 6. 完整性审查（对照 SVG 15 行 + 用户 6 项，确保无遗漏/无偏离）

### 6.1 用户明确指定的 6 项 —— 全部覆盖 ✅

| 用户列项 | 本方案章节 | 策略 | 状态 |
|---|---|---|---|
| 文件浏览 UI 外壳 | §3① + M2 | 移植渲染器 + 适配数据源 | ✅ 覆盖 |
| 消息渲染 | §3② + M1 | 复用原生 + 移植 KaTeX/Mermaid | ✅ 覆盖 |
| HITL 审批 | §3③ + M1 | 复用原生（旧逻辑不迁，语义映射） | ✅ 覆盖 |
| 子智能体流水线 | §3④ + M3 | 移植 UI + 新写聚合层 | ✅ 覆盖 |
| 文件预览数据源 | §3⑤ + M2 | 适配 OpenCode file/open-target | ✅ 覆盖 |
| Replay 演示回放 | §3⑥ + M4 | 重建引擎 + 重制 fixture | ✅ 覆盖 |

### 6.2 SVG 全 15 行归类（含本次未列入 6 项的，标明处置，避免遗漏/偏离）

| SVG 行 | 模块 | 本次处置 | 说明 |
|---|---|---|---|
| R1 | 渲染外壳（布局/MD/代码/数学/Mermaid） | 🟢 复用原生 + 数学/Mermaid 见 §3② | 部分进 6 项（消息渲染） |
| R2 | 文件预览 UI 外壳 | ✅ 本次 §3① | 6 项之一 |
| R3 | 流式聊天/消息渲染 | ✅ 本次 §3② | 6 项之一 |
| R4 | HITL 审批 | ✅ 本次 §3③ | 6 项之一 |
| R5 | 子智能体流水线 | ✅ 本次 §3④ | 6 项之一 |
| R6 | MCP / Skills | ⏭️ 不在本次；新版 settings 已原生（`pages/{mcp,skills,plugins}-view`） | 无需迁移 |
| R7 | 多模式切换 | ⏭️ 不在本次；映射 OpenCode agent / mobilework 专家(P3) | 产品侧已另有方案 |
| R8 | 会话历史 | ⏭️ 不在本次；新版 `sidebar/app-sidebar` 已原生 | 无需迁移 |
| R9 | Dashboard / 大屏 | ⏭️ 不在本次；旧版专有大屏，mobilework 另有云端入口(P5) | 出范围 |
| R10 | 文件预览数据源 | ✅ 本次 §3⑤ | 6 项之一 |
| R11 | A2A / SCP / 知识库 | ⏭️ 不在本次；mobilework 知识中心(P4) 为 mock，原生重建/下线另行立项 | 出范围 |
| R12 | 多租户 / 组织 | ⏭️ 不在本次；由后续云端服务承载 | 出范围 |
| R13 | 生成式 UI / Artifact 推送 | ⏭️ 不在本次；OpenCode 无 push-UI，降级为 file part/tool 卡 | 已知降级 |
| R14 | Replay 演示回放 | ✅ 本次 §3⑥ | 6 项之一 |
| R15 | LangSmith 可观测 | ⏭️ 不在本次；改用 OpenCode 日志/事件 | 已知降级 |

> **无偏离确认**：用户 6 项 100% 落在 §3 与阶段表内；其余 9 行均给出明确处置（原生已覆盖 / 出范围 / 已知降级），无遗漏、无把"出范围项"误纳入工作量。

### 6.3 对旧评估文档的修正点（防止沿用错误前提）
- ❌ 不再"重写 StreamProvider / 自建交互层"——新版 `domains/session/sync/*` 已原生可用。
- ❌ 不再受"官方 UI 是 SolidJS 不可用"约束——`apps/app` 即 React。
- ❌ HITL 不"重写 interrupt/resume"——直接复用原生 permission 模型。
- ✅ 仅保留旧文档中仍成立的判断：生成式 UI/LangSmith 降级、A2A/SCP/KB 需原生重建（均不在本次 6 项内）。

---

## 7. 落地建议（下一步）

1. **M0 先行**：核验 3 个 OpenCode 事件契约（子 session 聚合、文件产物 part、回放可注入点），产出一页"事件契约确认"。
2. 从 **M1（HITL 复用 + 数学/Mermaid）** 起步——最快见效、最低风险、可立即验收。
3. Replay（M4）单独排子轨，先 1 个标杆 case 打通管线，再谈 56 案例批量。
4. 全程与 `apps/app/pr/mobilework-desktop-*.md` 的换肤/IA 对齐，避免重复改同一文件。
