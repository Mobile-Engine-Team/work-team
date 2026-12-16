# M0 · 事件契约确认（子智能体 + Replay）

> 阶段 M0 交付物。目标：在动 ④子智能体 / ⑥Replay 代码前，锁定 OpenCode 的真实事件/类型契约与注入点。
> 来源：`@opencode-ai/sdk@1.15.12`（`constants.json` `opencodeVersion: v1.15.12`）的 `dist/v2/gen/{types,sdk}.gen.d.ts`，及 `apps/app/src/react-app/domains/session/sync/session-sync.ts`。
> 标注：✅ 已从类型/源码核实 · ⚠️ 需对接活体 server 运行时确认（M0 退出门槛）。

---

## 0. 版本锁定 ✅
- OpenCode：`v1.15.12`（`constants.json`）。本契约仅对此版本成立；升版须重核 `types.gen.d.ts`。
- SDK 客户端：`@opencode-ai/sdk/v2/client`（事件走 `client.event.subscribe()`）。

---

## 1. 子智能体（④）契约

> **🔬 活体实测修正（2026-06-08，OpenCode v1.15.12）**：在真实会话（workspace `ws_17b7cb22f8e1`，父 session `ses_159e5ad2cffe…`，"用 3 个子智能体搜索 AI 新闻"）上抓取确认——**本版子智能体走的是 `task` 工具调用，而非 `SubtaskPart`**。父消息 parts 里 `subtask` 类型为空 `[]`；派生体现为 `tool:"task"` 的 ToolPart。下面 §1.1–§1.3 已据实测改写，§1.3 阻塞项**已关闭**。

### 1.1 子智能体如何产生 —— `task` 工具调用（ToolPart）✅实测
父会话助手消息里，每派生一个子智能体 = 一个 `type:"tool"` 且 `tool:"task"` 的 part：

```jsonc
// 实测样本（截断）
{
  "type": "tool", "tool": "task",
  "state": {
    "status": "completed",                 // running | completed | error
    "title": "Search AI news 1",           // 卡片标题
    "input": {
      "description": "Search AI news 1",   // = 标题来源
      "prompt": "…",                       // 交给子智能体的任务
      "subagent_type": "general"           // ★ 子智能体类型（= 旧 subagent_type，名字一模一样）
    },
    "metadata": {
      "parentSessionId": "ses_159e5ad2cffe…",      // 父会话
      "sessionId": "ses_159c24d2effe…",            // ★★ 子会话 id（关联键，见 §1.3）
      "model": { "modelID": "…", "providerID": "…" },
      "truncated": false
    }
  }
}
```
> 注：SDK 类型里 `SubtaskPart`（`type:"subtask"`）存在但**本版运行时不发**；以 `task` ToolPart 为准。升版需重测此点（§5）。

### 1.2 子智能体的运行内容 —— 子 `Session`（`parentID`）✅实测
子智能体跑在独立子会话里，可独立查询：

```ts
// 子会话（实测 children 返回）：{ id, parentID=父, agent:"general", title:"Search AI news 1 (@general subagent)", time.created }
session.children({ path:{ id: 父SID } })        // sdk.gen.d.ts:983，返回 3 个子会话
session.messages({ path:{ id: 子SID } })        // 子会话内容：{info, parts}，part 类型同主会话(text/tool/reasoning/file…)
// 子会话状态：EventSessionStatus（"session.status" → { sessionID, status }）
// 嵌套：实测 子会话.children = 0 → 流水线为 2 层（父→子），与旧 UI 假设一致
```

### 1.3 关联键 —— ✅已确定（实测，最干净方案）
**`task` ToolPart 的 `state.metadata.sessionId` 直接就是子会话 id**，与 `session.children` 返回的 3 个 id 逐一精确对上（`Search AI news 1→ses_159c24d2…`，2→`ses_159c24a1…`，3→`ses_159c2473…`）。
→ **无需任何顺序/标题启发式**：父消息 `tool:"task"` part → `metadata.sessionId` → 子会话，一对一显式映射。原 §1.3 的 4 个候选假设作废，门槛关闭。

### 1.4 聚合层 `subagent-aggregate.ts` 的 I/O 形状（按实测定稿）
- **输入**：父会话 transcript 里 `tool:"task"` 的 ToolPart[] + 每个 part `metadata.sessionId` 指向的子会话 `messages/parts` + 子会话 `session.status`。
- **输出（喂 UI，对齐旧 `subagent-opencode/types.tsx` 的 `Subagent`）**：

```ts
interface SubagentItem {
  id: string;                 // = task ToolPart.id（稳定键）
  childSessionId: string;     // = taskPart.state.metadata.sessionId（★ 显式，必有）
  subagentType: string;       // = taskPart.state.input.subagent_type（如 "general"）
  task: string;               // = input.description || state.title（如 "Search AI news 1"）
  status: "running" | "completed" | "error"; // = taskPart.state.status（亦可由子会话 status 校正）
  result: Part[];             // = 子会话 message parts（text/reasoning/tool/file）
}
```
- **实现要点**：① 直接从父 transcript 抽 task parts（无需先调 `children`，metadata 已带 sessionId；`children` 仅作兜底/校验）；② live 更新 = 订阅父会话 `message.part.updated`（task 状态/标题）+ 各子会话事件（result 增量）；③ 旧 UI（`subagent-opencode/{index,card}.tsx`）所需字段被本结构完全覆盖，移植时把数据源由 `stream.values.subagents` 换成 `SubagentItem[]` 即可。

### 1.5 新版现状确认 ✅
`apps/app` 全量对 task 子会话/parentID **零处理**（`actions-store.ts` 仅用 `SubtaskPartInput` 做发送侧），`applyEvent` 只认 session/message/todo/permission/question。→ ④ 数据侧为 greenfield，UI 侧复用旧 `subagent-opencode/`。

---

## 2. Replay（⑥）契约

### 2.1 渲染管线注入点 ✅
所有 live 事件汇聚到**单一内部漏斗**：
```ts
// session-sync.ts:543（未导出）
function applyEvent(entry: SyncEntry, workspaceId: string, event: OpencodeEvent)
//   → 写 TanStack Query：transcriptKey(workspaceId, sessionId) via upsertMessage/setQueryData
// 已导出的快照灌入口：
export function seedSessionState(workspaceId, snapshot: OpenworkSessionSnapshot) // session-sync.ts:1005
```
live 路径：`client.event.subscribe()` → `for await` → `normalizeEvent` → `applyEvent`。

### 2.2 两条可选 Replay 架构
| 方案 | 做法 | 优点 | 代价 |
|---|---|---|---|
| **A · 前端回放驱动**（推荐） | 在 `session-sync.ts` 新增导出 `replaySession(workspaceId, events[], {speed})`，按 fixture 时间线把合成 `OpencodeEvent` 逐条喂给 `applyEvent`（需把 `applyEvent` 提为可复用/导出）。纯前端、无后端。 | 确定性、零后端依赖、复用真实渲染管线（演示=真实） | 需小幅重构暴露 `applyEvent`；fixture 自造 |
| **B · 原生 `sync.replay`** ✅发现 | SDK 自带 `POST /sync/replay`（`SyncReplayData.body.events:[{id,aggregateID,seq,type,data}]`，"validate and replay a complete sync event history"）+ `sync.history.list`。把 fixture 灌进真实 server 回放成真实会话，前端正常订阅。 | 高保真（真实 session）、官方机制 | 耦合 server + 须按 `aggregateID/seq` 事件溯源 schema 造 fixture，较重；演示需起 server |

> **建议**：演示回放用 **方案 A**（确定性、可离线、最贴"演示资产"诉求）；方案 B 作为"状态恢复/高保真"备选，先不投入。**M0 决策：采用 A。**

### 2.3 新 fixture schema（方案 A，设计）
```ts
interface ReplayCase {
  id: string; title: string;
  workspaceId?: string; sessionId: string;
  timeline: Array<{
    atMs: number;              // 相对起点的播放时刻
    event: OpencodeEvent;      // 直接复用 SDK 事件形状（message.part.updated / todo.updated / permission.asked / session.status / 子会话 session.* …）
  }>;
}
```
- **复用 SDK 事件形状**，让 fixture 直接走 `applyEvent`，避免自造中间格式。
- 子智能体演示 = 在 timeline 里编入父会话的 `message.part.updated`（`tool:"task"` part，含 `metadata.sessionId`）+ 子会话的 `session.created`/`message.part.updated`/`session.status` 事件；关联键即 task part 的 `metadata.sessionId`（§1.3，无需启发式）。

### 2.4 旧资产处置 ✅
- 旧 56 个 `replay-case-*.json` + tsx + `json-to-graph-py.py`：基于 LangGraph `Message/ToolMessage`，**格式失效，不可自动转**。
- 提供 `json-to-openwork-case` 半自动脚本承接可机械映射的文本/标题/顺序；子智能体/工具/文件部分需按新事件形状人工补。

---

## 3. 旁证：HITL / todos 事件（供 Replay/子智能体标杆复用）✅
- `EventPermissionAsked` / `EventPermissionReplied`（`permission.asked`/`permission.replied`）→ 新版 `permission-approval-modal` 已消费。
- `EventTodoUpdated`（`todo.updated`）→ `task-progress-card` 已消费。
- `EventQuestionAsked/Replied/Rejected`、`EventMessagePartDelta`（流式增量）均已被 `applyEvent` 处理。
→ 合并标杆 case（M3）可直接编排这些事件，无需新增消费端。

---

## 4. M0 结论与退出门槛

**已确认（可据此开工 M1/M2）✅ —— 无遗留阻塞项**
1. 子智能体原生模型 = 父会话 `tool:"task"` ToolPart（`input.subagent_type` + `state.metadata.sessionId`）+ 子 `Session.parentID`（运行）；**关联键已实测确定**为 `task part.metadata.sessionId`（§1.3）；聚合输出 `SubagentItem[]` 见 §1.4。
2. Replay 注入点 = `applyEvent`（漏斗）+ `seedSessionState`（快照）；架构选 **方案 A 前端回放驱动**；fixture schema 见 §2.3。
3. HITL/todos/question/流式 事件均已有消费端，标杆可复用。

**M0 退出门槛 ✅ 已通过**
- 原唯一阻塞项（subtask↔子会话关联键）已于活体 OpenCode v1.15.12 实测关闭：用 `task` ToolPart 的 `metadata.sessionId` 显式映射，3 个子会话逐一对上。**M2 已解锁，可直接定稿 `subagent-aggregate.ts`。**

**给下游的接口约定**
- `subagent-aggregate.ts`：输出 `SubagentItem[]`（§1.4），供移植后的 `subagent-opencode/` UI 直接消费。
- `replaySession(workspaceId, events, opts)`：新增导出于 `session-sync.ts`，输入 `ReplayCase.timeline`（§2.3）。
- 需要的一处小重构：把 `applyEvent` 从内部函数提为模块内可复用入口（保持 live 行为不变），供 Replay 驱动调用。

---

## 5. 待办（M0→M1 交接）
- [x] ✅ 活体验证 §1.3 关联键 —— 已确定 = `task` ToolPart `metadata.sessionId`（不再阻塞 M2）。
- [x] ✅ 确认 `task` 形态 —— 本版子智能体即 `tool:"task"`；`SubtaskPart` 类型存在但运行时不发。
- [ ] ⚠️ **升版守卫**：OpenCode 升级后需重测「子智能体是否仍为 `task` ToolPart、`metadata.sessionId` 是否仍在」——若上游切到 `SubtaskPart`，聚合层关联键需相应改。
- [x] ✅ §2.3 fixture schema 定稿并实现为 `sync/replay.ts` 的 `ReplayCase`/`ReplayTimelineEntry`（M1 已落地，`pnpm test:replay` 验证通过）。`§1.4 SubagentItem` 留待 M2 子智能体聚合定稿。
- [ ] 录一份真实 task 子智能体会话的事件流作为 **M3** 子智能体标杆 fixture 的素材（本次会话即可用：`ses_159e5ad2cffe…` + 3 子会话）。M1 已先用合成文本 case 打通管线。
