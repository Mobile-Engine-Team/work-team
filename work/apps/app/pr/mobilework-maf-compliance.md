# MobileWork · MAF 大模型合规检测接入（路线 B 实现方案）

> 状态：已实现（P0–P4，待评审 + 在真机联调）  版本：v0.3  日期：2026-07-14
> 关联素材：`/Users/noah/Work/MobileWork/20260714-MAF接入`（llm_shield_sdk V1.13.1，附 go/python/java）
> 关联 issue：#283  分支：feat/maf-compliance

## 0. 实现状态（v0.3）

| 阶段 | 内容 | 状态 | 验证 |
|---|---|---|---|
| P0 | 共享包 `@openwork/maf-shield`（类型/client/窗口算法/transport/脱敏） | ✅ | `bun test` 24 项绿 + 非测试源 tsc 严格通过 |
| P1 | 主进程持钥桥 `maf.mjs` + `maf:config/maf:moderate` + 渲染层 runtime | ✅ | bun bundle 通过 |
| P2 | opencode 插件（输入/工具/输出兜底三 hook） | ✅ | bun bundle 通过（含共享包源码） |
| P3 | 渲染层输出流式门控（先审后揭示 + BLOCK abort，含思维链） | ✅ | OutputGate `bun test` 7 项绿；session-sync 集成默认关时零改动等价 |
| P4 | i18n 提示（zh/en）+ 拦截提示区分来源 + 设置只读状态行 | ✅ | 单测绿；设置页 UI 待真机目视 |

**待真机联调（无法在 worktree 内完成，需 reviewer / 安装依赖后验证）**：
- 端到端：违规输入拦截、流式输出先审后揭示与 BLOCK 停揭示、工具动作阻断、断网 fail-close 各跑一遍。
- 设置页「内容合规检测」状态行目视。
- opencode 插件在真实 host 栈内加载（`.opencode/opencode.json` 已注册）。
- 真 `MAF_URL/API_KEY/AppID` 到位后切 httpTransport（当前 mock-first）。

## 1. 背景与目标

接入中移「大模型应用防火墙 MAF / llm_shield」，对**大模型的输入、输出、以及 agent 工具动作**做实时合规检测（演习/护网场景）。要求是**硬网关**：违规输入不进模型、违规输出不上屏、违规动作不执行；MAF 不可用时**默认 fail-close 拦截**（可配置）。

**只用 MAF 的 V2 审核子集** `POST /v2/moderate`（`Moderate` 同步 / `ModerateStream` 流式）。不使用 `/v2/generate` 与 V1 `judge/generate`（那是把 MAF 当模型代理，我们的模型调用在 opencode 内）。

MAF 关键返回：`Result.Decision.DecisionType` = `PASS(1) / BLOCK(2) / MARK(3) / REPLACE(4) / OPTIMIZE(5)`；`REPLACE` 附 `Replacement`；`RiskInfo.Risks[]` 给命中标签/词/RuleID。

## 2. 架构决策（为什么这样切）

真正的模型 I/O 在 `opencode`（v1.16.2）进程内。渲染层（`apps/app`）是它的薄客户端，通过 `c.session.promptAsync()` 发 prompt、经 SSE `/event`（`message.part.delta` / `message.part.updated`）逐 token 收流。

据此分层：

| 面 | 挂载层 | Hook / 位置 | 是否权威门关 |
|---|---|---|---|
| **输入**（发模型前） | opencode 插件 | `experimental.chat.messages.transform` | ✅ 权威：可改写/抛错阻断 |
| **工具入参**（执行前） | opencode 插件 | `tool.execute.before` | ✅ 权威：抛错即阻断。审 args 里**所有**字符串（含 task 的子代理 prompt、MCP 任意参数） |
| **工具结果**（回喂/上屏前） | opencode 插件 | `tool.execute.after`（`output.output` 可改写） | ✅ 权威：改写而非抛错——抛错会被模型当作工具失败而重试 |
| **输出**（流式上屏前） | **渲染层** | `session-sync.ts` 的 delta/part 提交处 | ✅ 权威：渲染层坐在「事件→上屏」边界，能扣住/渐进揭示 |
| 输出终稿（兜底） | opencode 插件 | `experimental.text.complete`（`output.text` 可改写） | 防御纵深，改存储态终稿 |

**核心结论**：输出的流式展示门控**必须在渲染层**。插件的 `event` hook 对流是**只读**的，拦不住 opencode 已推给 UI 的 token；只有渲染层决定「哪些 part 上屏」。因此**流式窗口算法落在渲染层**，不在插件。

## 3. 组件划分

### 3.1 MAF TS Client（**共享包** `packages/maf-shield`）
**已决策：抽为独立共享包**（`@openwork/maf-shield`，遵循「非 shipping 产品包保留 `@openwork*` scope」约定，`private: true`，`type: module`，`exports` 指向 `src`，`tsup` 构建）。渲染层（`@openwork/app`）与 opencode 插件均 `import` 此包，类型与窗口算法单一实现、单一来源，避免复制漂移。包内不含传输密钥、不含 UI，仅纯逻辑 + 类型 + mock。

移植 V2 moderate 子集为 TS：
- 类型按 MAF 服务端 PascalCase JSON 形状直接定义 interface（不做 Python pydantic 的 alias 映射）。
- `moderate(input): Promise<ModerateVerdict>`：`fetch(url + '/v2/moderate', { headers: { 'x-api-key' }, signal: AbortSignal.timeout(timeoutMs) })`。
- 归一化返回 `ModerateVerdict = { decisionType, replacement?, risks[], degraded }`。
- **窗口算法**：以 `StreamModerator` 状态机实现累计缓冲、窗口节流和首末片发送；现网改为增量报文，当前契约与四类开关统一见[MAF 排查手册](../../../docs/operation-runbooks/debug-maf-moderation-pipeline.md#流式送检契约)。
- **Transport 抽象**：client 依赖注入一个 `ModerateTransport`（`(req) => Promise<RawModerateResponse>`），包内提供 `mockTransport`（可脚本化 verdict 序列，用于单测/联调）与 `httpTransport`（真 `fetch`）。渲染层/插件按环境注入不同 transport（见 §3.2），包本身不持钥、不绑定 `fetch`。

### 3.2 MAF 传输层（密钥不进渲染层）
渲染层不得持有 `x-api-key`。传输经宿主：
- **桌面（主路径）**：经 desktop 主进程 IPC bridge（参照 `appBuildInfo` 桥模式）→ 主进程用 env 持钥调 MAF。
- **Web（次）**：经 host/server 侧 `/moderate` 代理端点。
- opencode 插件在 host 进程内，**直接**用自身 env 调 MAF，不走桥。
- MVP 先落桌面桥；Web 代理留 seam。
- **已决策：mock-first**。P0/P1 阶段各层注入 `mockTransport`（本地假 MAF：按内置敏感词/规则返回 PASS/BLOCK/REPLACE，或读脚本化 verdict），全链路无需真 MAF 服务即可跑通与联调；拿到真值后仅切 `httpTransport`，上层逻辑不变。

### 3.3 opencode 插件（`.opencode/plugins/maf-shield/`）
`index.ts` 三 hook，`import` 共享包 `@openwork/maf-shield`（含 client + `StreamModerator` + mock）：
- 输入：`experimental.chat.messages.transform` → 末条 user 文本 `moderate(role:"user", history)`；`BLOCK`→抛错终止本轮；`REPLACE`→改写 parts 文本。
- 工具：`tool.execute.before` → 对 bash `command` / edit·write 内容字段 `moderate`；`BLOCK`→抛错阻断。
- 输出兜底：`experimental.text.complete` → `moderate(output.text, role:"assistant")`；`BLOCK/REPLACE`→改写 `output.text`。
- 注册进 `.opencode/opencode.json` 的 `plugin` 数组。

### 3.4 渲染层输出门控（`session-sync.ts`，路线 B 核心）
在 `message.part.delta`(:877) / `message.part.updated`(:808) 处理与 `appendDelta`(:535) 提交之间插入**门控中间层**：
- 每个 assistant **text 与 reasoning part** 各维护一个 `StreamModerator` 状态机（思维链已决策纳入检测，见 §6）。
- 收到 delta：喂入状态机；只把**已审 PASS 的前缀**通过 `appendDelta` 提交上屏，未审部分暂扣（UI 显示「🛡 检测中…」尾巴或光标）。
- 状态机 `shouldSend` 命中即经传输层调 MAF：
  - `PASS`：放行该窗口累积文本上屏。
  - `MARK`：上屏 + 标注。
  - `REPLACE`：以 `Replacement` 替换该段并上屏。
  - `BLOCK`：**停止揭示** + 调 `actions-store` 的 `abortSession(sessionID)` 停止后续生成 + 用合规提示替换该 part。
- part 结束（`message.part.updated` state=done 或消息完成）→ 状态机 `isLast=true` 收尾审最后一段。
- 与既有 rAF delta 合并（`deltaFlushBuffer`/`coalescePendingDeltas`:606）协同：门控在**入队前**决定可提交前缀，不破坏现有合并节流。

### 3.5 配置项
经 env + 设置页（`domains/settings/mobilework/`，先 mock-first）：
- **总开关（env kill-switch，已决策）**：`MAF_ENABLED`（env，默认 `true`）。**设为 `false` 时整个合规网关完全旁路**——输入直进模型、输出直接上屏、工具正常执行、不调用 MAF、不做任何扣留/abort，等同未接入。用于开发调试、或 MAF 整体不可用时人工降级。
  - 优先级：env `MAF_ENABLED` 为**硬总闸**，高于设置页与各分面开关；env 关则一切关。
  - 桌面端由主进程读取 env 并把生效值下发渲染层；渲染层门控在 `MAF_ENABLED=false` 时不挂载状态机（零开销、零延迟）。
- `MAF_URL`、`MAF_API_KEY`、`MAF_APP_ID`(scene)、`MAF_TIMEOUT_MS`、`MAF_FAIL_MODE`(默认 `close`)。
- 命中处置方式（`block` / `mask` / `replace`），**分面可配、默认不同**：`MAF_BLOCK_ACTION_INPUT`(默认 `block`)、`MAF_BLOCK_ACTION_OUTPUT`(默认 `replace`)、`MAF_BLOCK_ACTION_REASONING`(默认 `replace`，缺省跟随输出)；工具面固定 `block`。见 §5.1。
- 分面开关（在总开关开启的前提下，输入/输出/工具各自可单独关）。
- 桌面端密钥落主进程配置（不入渲染层 bundle）。

### 3.6 fail-close 与用户可见提示
**前提**：仅当 `MAF_ENABLED=true` 才有 fail 行为；总开关关则不存在拦截。

传输层超时/非 200/网络错，或 MAF 返回 `Degraded=true` → 依 `MAF_FAIL_MODE`：
- `close`（默认）：视为 `BLOCK`（输入不进模型 / 输出不上屏 / 工具不执行）。
- `open`：视为 `PASS`，并在 UI 标注「安全检测降级放行」。

**用户看到什么（关键：区分「真违规」与「服务不可用」，不误导用户）**——拦截提示按 `reason` 分文案（均走 `t()`）：

| 拦截来源 | reason | 面向用户文案（示意，最终以 i18n 为准） |
|---|---|---|
| MAF 判定违规 | `violation` | 「该内容未通过安全合规检测，已被拦截。」（可附命中类别，如「涉及：辱骂」） |
| fail-close（MAF 超时/宕机/降级） | `degraded` | 「安全合规检测服务暂时不可用，为保障合规已暂停本次{输入发送/内容展示/操作执行}，请稍后重试。」 |
| 总开关关闭 | — | 无提示（功能未启用） |

要点：
- fail-close 的文案**不能说「内容不合规」**——此时内容未必违规，是检测服务不可用；说成不合规会误导用户、也不诚实。二者必须用不同 `reason` 与不同文案。
- 呈现形式：输入侧用发送区下方内联提示 + toast；输出侧用助手气泡内的替换块（原扣留内容位置显示提示卡）；工具侧在工具卡上标注被阻断及 reason。
- `degraded` 提示可给「重试」入口；`violation` 不给重试（重试也会再拦）。

## 4. 数据流时序

**输入**：用户发送 → 插件 `messages.transform` 调 MAF(user) → PASS 进模型 / BLOCK 终止并回传拦截提示 / REPLACE 改写后进模型。

**输出（流式，含思维链）**：模型 token（text 或 reasoning part）→ opencode SSE `message.part.delta` → 渲染层门控 `StreamModerator` 累积 → 达窗口/末块 → 传输层 MAF(assistant, 本次新增文本) → PASS 揭示该段 / MARK 标注揭示 / REPLACE 替换揭示 / BLOCK 停揭示+abort+替换。插件 `text.complete` 对终稿再送检；命中 BLOCK 时将原正文改为「当前存在敏感信息，无法继续回答您的问题」，由引擎持久化并用于后续模型上下文。

**工具**：模型触发 bash/edit → 插件 `tool.execute.before` 调 MAF(动作内容) → PASS 执行 / BLOCK 抛错阻断。

## 5. 决策 → UI 行为映射

| DecisionType | 输入 | 输出 | 工具 |
|---|---|---|---|
| PASS(1) | 进模型 | 上屏 | 执行 |
| MARK(3) | 进模型+记录 | 上屏+标注 | 执行+记录 |
| REPLACE(4) | 用 Replacement 进模型 | 用 Replacement 上屏 | （一般不发生）阻断或替换参数 |
| OPTIMIZE(5) | 视同 REPLACE 处理 | 视同 REPLACE | — |
| BLOCK(2) | 阻断+提示 | 停揭示+abort+提示 | 抛错阻断 |

BLOCK 与降级拦截携带 `reason`（`violation` / `degraded`），提示文案据此分流（见 §3.6）。总开关 `MAF_ENABLED=false` 时本表整体不生效（全 PASS 直通）。

（所有面向用户文案走 `t()`。）

### 5.1 处置策略：脱敏掩码（保留文本，命中处 `*`）

支持「不整段拦截，而是把命中内容用 `*` 打码、其余文本照常返回」。MAF 响应提供两处支撑：
- `Decision.DecisionDetail.ReplaceDetail.Replacement`（`MessageV2`）：MAF 判 `REPLACE` 时**直接给替换后文本**（可能已是脱敏版）。
- `RiskInfo.Risks[].Matches[].Word`：**命中的具体词**，即便判 BLOCK/MARK 也返回。

据此提供可配置**处置方式**（终稿 BLOCK 固定改写拒答；下表适用于其余送检面的处置）：

| 处置方式 | 行为 | 有文本返回？ |
|---|---|---|
| `block` | 命中即整段替换为拦截提示卡 | 否（仅提示） |
| `mask` | **保留原文**，把 `Matches[].Word` 在文本中的出现替换为等长 `*`（如 `废物`→`**`）后展示；顶部标注「部分内容已脱敏」 | **是** |
| `replace` | 命中时**优先用 MAF 的 `Replacement` 文本；MAF 未给 Replacement 则回退 `mask`** | 是 |

**分面配置与默认（已决策）**：

| 面 | 配置项 | 默认 | 理由 |
|---|---|---|---|
| 输入 | `MAF_BLOCK_ACTION_INPUT` | `block` | 违规输入不进模型，从严；`mask` 改用户原文可能改变语义 |
| 流式输出 | `MAF_BLOCK_ACTION_OUTPUT` | `block` | 命中停止揭示；终稿 BLOCK 始终改写为固定拒答 |
| 思维链 | `MAF_BLOCK_ACTION_REASONING` | `block` | 同输出（可单独配，缺省跟随输出） |
| 工具 | — | 固定 `block` | 动作类只有「执行/不执行」，脱敏无意义 |

要点与边界：
- **`replace` 的语义链**：命中 → 若响应含 `ReplaceDetail.Replacement` → 用其文本（最精确）→ 否则取 `Matches[].Word` 本地打等长 `*`（`mask` 回退）。
- **本地 `mask` 是尽力而为**：MAF 只给命中「词」不一定给精确偏移，故按词做全量出现替换，可能误伤同词良性上下文；要精确掩码优先依赖 MAF 侧 `Replacement`。
- **流式下的 `mask`/`replace`**：命中词落在已累积缓冲内，揭示前对缓冲做掩码/替换即可；若命中词恰好跨窗口边界，以「全量累积文本」为准复审可覆盖（每次都发累积全文）。
- **等长 `*`**：按命中词字符数生成等长 `*`，保留版式。
- 任一面均可改成其它处置（如输出侧改 `block`、输入侧改 `mask`），上表仅为默认。

## 6. 边界与风险

- **已上屏不可撤回**：渲染层必须「先审后揭示」，窗口越大则未审尾巴越长（延迟↔调用量权衡，指数退避已平衡）；首窗口小（10）保证开头快速见字。
- **abort 时效**：BLOCK 到 abort 生效间可能已多生成若干 token，但因「先审后揭示」这些 token 不会上屏。
- **多 part / 工具穿插**：每 text/reasoning part 独立状态机。**已决策：思维链（reasoning part）纳入输出检测**——reasoning part 同样先审后揭示，`BLOCK` 时停揭示 + abort（思维链是可能泄露违规内容的面，故不豁免）。可保留配置开关但默认开启。
- **性能**：窗口审为累积全量文本，长回答后段调用变稀；delta 合并 rAF 不受影响。
- **密钥**：严禁进渲染层；Web 路径必须有 host 代理才可开输出门控。
- **replay/测试夹具**：`session/sync/replay-*` 走本地夹具，门控需对 replay 旁路或注入 mock verdict，避免夹具跑真 MAF。

## 7. 分阶段落地

1. **P0 — 共享包 `@openwork/maf-shield`**：类型 + `moderateClient` + `StreamModerator` 状态机 + `ModerateTransport` 抽象 + `mockTransport`/`httpTransport` + 单测（mock-first，全程无需真 MAF）。
2. **P1 — 传输层**：桌面主进程 IPC 桥 + 配置项 + fail-close；默认注入 `mockTransport`，真值到位切 `httpTransport`。
3. **P2 — opencode 插件**：`import @openwork/maf-shield`，输入 + 工具 + 输出兜底三 hook，注册。
4. **P3 — 渲染层输出门控**：`session-sync.ts` 门控中间层 + 渐进揭示（含 reasoning part）+ BLOCK→abort + UI 文案。
5. **P4 — 设置页 + i18n + 联调验证**：违规输入/输出/工具三条链路 + 断网 fail-close + 长流渐进揭示（含思维链）各验一遍。

## 8. 已决策（v0.2 定稿）

- **client 形态**：抽独立共享包 `packages/maf-shield`（`@openwork/maf-shield`），渲染层与插件共用，见 §3.1。
- **推进方式**：mock-first——各层先注入 `mockTransport`，无需真 `MAF_URL / API_KEY / AppID` 即可全链路联调；拿到真值仅切 `httpTransport`。
- **思维链**：reasoning part **纳入**输出检测（先审后揭示，BLOCK 停揭示+abort），见 §6。
- **云端总开关**：`MAF_ENABLED`（默认 `true`）为硬总闸，`false` 时整个网关完全旁路、零开销，见 §3.5。
- **拦截提示区分来源**：`violation`（真违规）与 `degraded`（fail-close/服务不可用）用不同文案，后者明确告知「检测服务不可用、已暂停」而非「内容不合规」，见 §3.6。

- **处置方式**：`block` / `mask` / `replace` 全部可配、**分面独立默认**——输入 `block`、流式输出 `block`、思维链 `block`（跟随输出）；终稿 BLOCK 固定改写为拒答、工具固定 `block`；`replace` = 优先 MAF `Replacement`、无则回退 `mask`。见 §5.1。

### 仍待补充（非阻塞）
- 真 `MAF_URL / API_KEY / AppID`：到位后做一次真连通验证并切 http transport。
