# PRD:左边栏会话「运行状态」展示

> 状态:已实现(A–E 已拍板并落地),待联调/走查。
> 基线:`origin/0730`(worktree `claude/sidebar-session-status-3d9789`)。
> 关联:活跃态状态机 `apps/app/src/react-app/domains/session/status/session-activity-store.ts`;
> 侧栏渲染 `apps/app/src/react-app/domains/session/sidebar/app-sidebar.tsx`;
> 交付物/`result_file` 现状 `apps/app/src/react-app/domains/session/artifacts/deliverable-cards.ts`;
> 设计 token `mobilework-design-tokens.md`。

## 1. 背景与现状

左边栏有两处会话列表,现状对状态展示的覆盖都不完整:

1. **工作任务(平铺,`RecentTasksSection`)** —— 顶部「工作任务 (N)」跨工作区最近任务列表,
   每行只有 `标题 + 相对时间`,**完全无运行状态**。
2. **工作空间树里的会话行(`SessionMenuItem`)** —— 有一个 `SessionStatusIndicator`
   (`app-sidebar.tsx:117`),但只是**一个小圆点 / 转圈 spinner**,非文字:
   - `thinking`/`responding` → 转圈;`waiting` → 蓝点;`error` → 红点;其它活跃 → 品牌蓝点;
   - `idle`(含正常结束)→ **什么都不显示**。

底层活跃态状态机 `session-activity-store` 目前只有 6 态:
`idle / thinking / responding / waiting / compacting / error`,由**工作区级事件流**驱动
(`client.event.subscribe(undefined)`,`session-sync.ts:1802`)——即同一工作区内**未打开**的
后台会话也能实时收到 `waiting`/`error`/tool part 事件。但该事件流**只对"当前选中的
工作区"建立**(`ReactSessionRuntime` 仅用 `selectedWorkspaceEndpoint.workspaceId` 渲染,
`session-route.tsx:6276`)。

**缺口**:产品需要的 5 态里,①待确认 ②执行中 ③报错 已有数据(仅缺文字化),而
**④已完成未查看 ⑤已查看** 完全没有——代码库无「已读/未读」跟踪,也无单独的
「会话是否产出 result_file」列表级信号(交付物归属存在于**会话 transcript 的
`result_file` tool part** 中,见 §5)。

## 2. 目标 / 非目标

**目标**
- 在**工作空间树的会话行**(`SessionMenuItem`)上,把会话运行态展示为**文字标签 + 颜色**,
  覆盖以下 5 态(互斥,按 §4 优先级取第一命中):
  1. 待确认(出现 HITL / 权限确认)
  2. 执行中
  3. 报错(会话运行异常)
  4. 已完成未查看(运行结束、产出 `result_file`、用户未查看)
  5. 已查看 / 无交付物结束(展示会话结束时间 `HH:mm`)
- 新增 openwork-server 端点,按 sessionId 汇总「是否产出 result_file + 最后产出时间」,
  使 ④⑤ 在**冷启动 / 跨工作区**下也判定准确。
- 「已查看」用前端本地(localStorage)跟踪。

**非目标**
- 不改 `result_file` 工具本身、不改 opencode 核心。
- 不改 outbox 落盘目录结构(仍 `.mobilework/outbox/`)。
- 不做状态的桌面通知 / 角标聚合(后续可迭代)。

## 3. 定稿决策(原开放问题 A–E)

- **A. 展示位置** = **工作空间树内会话行**(`SessionMenuItem`)**+ 顶部平铺「工作任务」列表**
  (`RecentTasksSection`)。
  - 后续补充:仅在树内展示会导致**默认/快速工作区的任务**(只出现在平铺列表、被排除出树)
    永远没有状态,且非选中工作区默认折叠也看不到——故把同一套指示器扩展到平铺列表。
  - 平铺列表的 `done_seen` 沿用本列表原有的**相对时间**(「2小时前」)语义(经
    `SessionStatusIndicator` 的 `doneSeenText` 覆盖),树内仍用 `HH:mm`。
- **B. 视觉形态** = **文字标签 + 颜色**(非圆点)。结束态 ⑤ 展示 `HH:mm` 结束时间。
- **C. ④「有无 result_file」数据源** = **openwork-server 加端点**(准确、冷启动/跨工作区都准);
  不动 opencode。
- **D. ④的呈现** = 绿字 `已完成` + 一个品牌蓝**未读圆点**;`title`(hover)补全「已完成未查看」。
  不直接写「未查看」四字(过长挤占窄行)。
- **E. 结束时间口径** = `session.time.updated`(近似完成时间;冷启动也在),
  当后端返回 outbox `lastAt` 时优先用 `lastAt`。

## 4. 状态判定(优先级从高到低,互斥)

对每个会话行,按顺序取**第一个命中**的状态:

| # | 状态 | 判定来源 | 文案 | 配色 token |
|---|------|----------|------|-----------|
| 1 | 报错(实时) | `activityStatus === "error"`(选中工作区 SSE) | `报错` | 红 `text-red-9` |
| 2 | 待确认 | `activityStatus === "waiting"`(`waitingPermissionIds`/`waitingQuestionIds` > 0) | `待确认` | 琥珀 `text-amber-11` |
| 3 | 执行中 | `activityStatus ∈ {thinking, responding, compacting}` | `执行中` | 品牌蓝 `var(--mw-brand)` |
| 3b | 报错(settled) | 非忙非错 且 `deliverable.errored`(非选中工作区兜底) | `报错` | 红 `text-red-9` |
| 4 | 已完成未查看 | 非忙非错 且 `hasResultFile` 且 `viewedAt < completedAt` | `已完成` + 未读蓝点 | 绿字 + `var(--mw-brand)` 点 |
| 5 | 已查看 / 无交付物结束 | 非忙非错,其余情况 | `HH:mm` | 灰 `text-muted-foreground` |

**变量定义**
- `activityStatus`:来自 `sessionStatusById`(已由 `session-activity-store` 经工作区级事件流维护)。
- `hasResultFile` / `completedAt`:来自新端点 `deliverableBySessionId[sessionId]`。
  `completedAt = deliverable.lastAt ?? session.time.updated`。
- `viewedAt`:新前端本地 store(见 §6.1);点开会话即写 `viewedAt = Date.now()`。
- **④→⑤ 自动流转**:点开会话 → `viewedAt = now`(> `completedAt`)→ 落到 ⑤。
  若之后重跑产出**新**交付物 → `completedAt` 前移超过 `viewedAt` → 重新回到 ④(符合预期)。
- 从未运行过的空会话(无交付物、`activityStatus` = idle)落 ⑤,展示 `session.time.updated`
  的 `HH:mm`。

**判定函数(纯函数,带单测)**
```
resolveSidebarSessionState({
  activityStatus, hasResultFile, completedAt, viewedAt, updatedAt,
}): { kind: "error"|"waiting"|"running"|"done_unseen"|"done_seen"; endTime?: string }
```
放在 `sidebar/session-status-state.ts`,配 `session-status-state.test.ts`(覆盖 5 态优先级 +
④/⑤ 边界:`viewedAt` 缺失、`completedAt` 前移、无交付物结束等)。

## 5. 后端端点:per-session 交付物汇总

**为什么需要后端**:`result_file` 交付物的**会话归属**在 transcript 的 `result_file`
dynamic-tool part 里(`deliverable-cards.ts` 即据此把 part 对回已核验 outbox 文件);
`.mobilework/outbox/` 目录(现 `GET /workspace/:id/artifacts`,`server.ts:3915`)是
**工作区级**文件列表,**不带 sessionId**。因此列表级「某会话是否产出过交付物」无法纯靠
文件系统得到,需扫会话消息。

**新端点**
```
GET /workspace/:id/deliverables-summary
→ 200 { sessions: { [sessionId]: { count: number, lastAt: number, errored: boolean } } }
```
- 实现:遍历工作区会话,对每个会话扫其消息里的 `result_file` dynamic-tool part
  (server 已有 `client.session.messages`,`server.ts:1068`),统计出现次数与最大 part 时间戳;
  **同一趟扫描**顺带判定 `errored`(最后一条 assistant 消息 `info.error` 存在且非
  `MessageAbortedError`)——零额外读取。`count === 0 且 !errored` 的会话不入表。
- **成本控制(硬约束)**:按 `sessionId + session.time.updated` 做**缓存**——已结束会话只扫一次;
  仅 `updated` 变化的会话重扫。避免每次侧栏加载全量重扫 transcript。
- 只需**存在性 + 最后时间**,可在命中首个 `result_file` part 后继续只取 max 时间戳,不必解析文件内容。

**app 侧接入**
- `apps/app/src/app/lib/openwork-server.ts` 加 typed client 方法 `deliverablesSummary(workspaceId)`。
- 新 TanStack Query(工作区级),key = `["deliverables-summary", workspaceId]`;
  `staleTime` 适中,并在**会话状态由忙转 idle**(run 结束)时 invalidate 该 workspace,
  以及 window focus 时 refetch。
- 产出 `deliverableBySessionId: Record<string, { count; lastAt }>`,在 `session-route.tsx`
  的 `sidebarSessionStatusById`(:2296)旁并入 sidebar props。

> 兼容:端点/能力缺失(旧 server、远程工作区不支持)时,`deliverableBySessionId` 为空,
> ④永不命中,④⑤统一退化为 ⑤(展示结束时间),不报错、不阻塞。

## 6. 前端改动清单

### 6.1 新 store:已查看跟踪
- `sidebar/session-view-state-store.ts`:`viewedAtById: Record<string, number>`,
  localStorage 持久化(仿 `session-management-store.ts` 的 pin/order 持久化套路)。
- API:`markViewed(sessionId)`(写 `Date.now()`)、`useViewedAt(sessionId)` selector。
- 触发点:`onOpenSession`(sidebar 与 session 打开路径)统一调用 `markViewed`。

### 6.2 状态解析
- `sidebar/session-status-state.ts` + `.test.ts`(见 §4)。

### 6.3 `SessionStatusIndicator` 改造(`app-sidebar.tsx:117`)
- 由「圆点 / spinner」改为渲染 **文字标签 + 颜色 / `HH:mm`**;入参改为解析后的
  `{ kind, endTime }`(或原始信号 + 内部调用解析函数)。
- ④:`已完成` 文本 + 前置 `var(--mw-brand)` 小圆点;`title="已完成未查看"`。
- 行右侧 gutter:当前 `pe-8`(无子)/`pe-12`(有子)不足以容纳 3 字中文标签,
  放宽至约 `pe-14`;hover 时标签淡出、让位三点菜单(沿用现有
  `group-hover/menu-sub-item:opacity-0` 机制,避免标题位移)。

### 6.4 props 串联
- `AppSidebarProps` 增 `deliverableBySessionId?: Record<string, { count: number; lastAt: number }>`。
- 经 `app-sidebar-provider.tsx` 的 `SidebarContextValue` 透传到 `SessionMenuItem`;
  `viewedAt` 由 `SessionMenuItem` 内部读 store(6.1)。

### 6.5 i18n
- 新 keys(zh 默认 + 其余 9 语言补齐):
  `session_status.pending_confirm = 待确认`、`session_status.running = 执行中`、
  `session_status.error = 报错`、`session_status.done = 已完成`、
  `session_status.done_unseen_title = 已完成未查看`。
- 走 `t()`,禁止裸字符串(项目 i18n 硬约束)。

## 7. 数据流总览

```
【①②③ 执行/待确认/报错】
opencode 事件(工作区级流) → session-sync.ts → session-activity-store
   → sidebarSessionStatusById → SessionMenuItem → resolveSidebarSessionState → 文字标签

【④⑤ 交付物 / 已读 / 结束时间】
openwork-server GET /workspace/:id/deliverables-summary(扫 result_file part,带缓存)
   → app TanStack Query → deliverableBySessionId ─┐
onOpenSession → session-view-state-store.markViewed(viewedAt) ─┤→ resolveSidebarSessionState
session.time.updated / deliverable.lastAt(completedAt) ────────┘   → 已完成(未读点) / HH:mm
```

## 8. 跨工作区实时性 + 边界与降级

**①②③(执行中/待确认/报错)的实时性分两条来源:**
- **当前选中的工作区** → 走 SSE 事件流(`ReactSessionRuntime` 订阅 `client.event.subscribe(undefined)`),
  秒级实时;且 `SessionRoute` 是所有模块的父布局壳,切到专家/自动化/首页等页面 shell 不卸载,
  实时流不中断。
- **非选中工作区** → 无 SSE 流,且会话列表不带运行状态。故新增**低频轮询兜底**:app 每 **20s**
  对「非选中且已连接」的工作区各拉一次:
  - `GET /workspace/:id/activity-summary`(服务端把 `session.status()` + `permission.list()` +
    `question.list()` 聚合为一次 HTTP)→ 经 `applyPolledActivity` 校准 **执行中 + 待确认**;
  - `GET /workspace/:id/deliverables-summary`(已按 `sessionId+updated` 缓存,重复拉取廉价)
    携带的 `errored` → 经 `resolveSidebarSessionState` 命中 **报错**(settled error:最近一次运行
    以报错收场,取最后一条 assistant 消息 `info.error`,排除 `MessageAbortedError` 用户中断)。
  - 页面隐藏(`document.hidden`)时跳过;无长连接。兜底为「准实时(≤20s)」,选中工作区仍秒级。
    要秒级全工作区需 N 路 SSE(未采用)。
  - 优先级:实时忙碌(执行中/待确认)高于 settled `errored`,故重跑中的会话不会误显报错。

**降级:**
- **远程工作区 / 旧 server 无端点** → `deliverableBySessionId` / `activity-summary` 空 → ④不命中退化 ⑤、
  ①②③退化为无(不报错、不阻塞)。
- **子会话行(depth>0)**:沿用父行同一套判定(各自独立取自身信号)。
- **归档会话**:同样适用;结束态展示 `HH:mm`。
- **性能**:交付物端点缓存键 `sessionId+updated`,按 run 结束精准 invalidate;活跃态轮询固定 20s、
  仅非选中工作区、页面隐藏即停,单工作区每轮 1 次 HTTP。

## 9. 验收(手测口径)

1. 触发权限/HITL → 该行显示 `待确认`(琥珀);批准后转 `执行中`(蓝)。
2. 运行中 → `执行中`;运行异常 → `报错`(红)。
3. 会话产出 `result_file` 且未点开 → `已完成` + 蓝色未读点(hover 提示「已完成未查看」)。
4. 点开该会话后回到侧栏 → 转为灰色 `HH:mm` 结束时间。
5. 无交付物正常结束 → 灰色 `HH:mm`。
6. 重启 app 后:上述 ③④⑤ 判定仍正确(端点驱动,不依赖上次运行的实时事件)。
7. `resolveSidebarSessionState` 单测全绿;`pnpm typecheck` 通过。

## 10. 开放问题(待实现中确认,不阻塞定稿)

- 端点遍历会话的**并发/分页**策略:会话极多的工作区是否需要限流或增量;实现时按实测决定。
- `已完成` 未读点与已有 pin 图标 / 三点菜单在窄行的**像素级排布**:实现时以 hi-fi 规范微调。
