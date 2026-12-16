# MobileWork SOP Recorder 第一期 API

> 历史记录：2026-11-02 公众版已移除流程录制能力及实现。本文仅用于追溯旧设计，不是当前部署或开发指引。

> 最后更新：2026-09-10
> 合同版本：phase-one + direct recording receipt + OIDC login binding
> 状态：当前直投实现、受影响自动化及 Windows Dev 实际停止 → 原会话通知 → 专家 processing/completed 已通过；真实回放最终断言、安装态及生产联合验收仍待完成。证据见仓库 recording-oidc-implementation-validation.md 顶部，不沿用旧队列证据宣称当前结果

> [!IMPORTANT]
> callback 仍只接受 finish；旧 macOS Simulator 的 completed/cancelled、多生命周期工具及 settle-before-callback 是历史合同。当前 Host 另执行 30 分钟录制与 5 分钟 processing 上限，不能从旧 callback 合同推导时限。

## 1. Agent 工具

| 工具 | 模型参数 | 成功结果 |
|---|---|---|
| recording_start({}) | 严格空对象 | status=recording，stepInfoFilePath 非空 |
| recording_stop({}) | 严格空对象 | 活动期 status=finish；非活动期按原绑定恢复 completed，或无录制时 stop |
| recording_status({}) | 严格空对象 | 活动期透传 Recorder status；非活动期按原绑定与可信完成观察恢复，无法核验时显示异常 |

成功结果包含：

~~~ts
{
  status: string;
  stepInfoFilePath: string | null;
  message?: string;
}
~~~

message 只用于非活动 stop，固定为“录制器已退出”。

失败沿用 `{ok:false,causeCode,message}`，不把供应方 failed 增加为模型成功状态。错误文案脱敏，失败后停止查询并提示恢复动作。

身份字段由 ToolContext 提供，不属于模型 schema。当前活动录制属于其他 Session 时返回 403 recording_context_mismatch，不得返回路径。

唯一授权 Agent ID 取自 `@openwork/types/recording-control-contract`，当前为 `cmjt-record-replay`。旧 `sop-recorder`、`windows-sop-recorder` 不保留授权别名。专家展示身份、工具说明和模型输入中不包含平台选择；Adapter 由 Electron Host 决定。

## 2. Electron loopback 控制

三个内部路由都使用 POST，并复用 Electron loopback control 的鉴权：

| 路由 | Body 的模型部分 |
|---|---|
| /recording/start | {} |
| /recording/stop | {} |
| /recording/status | {} |

plugin bridge 在宿主内部附加 trustedContext。Router 拒绝任何模型字段。

## 3. Host 与 embedded Server

Host 使用 embedded Server 方法而不是公共 client 路由：

- createAttestedRecording({ startReceipt, recordingId, sopId, authSessionId })
- abortAttestedRecording(recordingId)
- invalidateAttestedRecording({ recordingId, authSessionId?, causeCode })
- invalidateAttestedRecordings({ causeCode })
- recordArtifactObservation(recordingId, { stepInfoFilePath, completedAt? })
- getRecordingArtifactForContext({ sessionID, directory })

create 消费 startReceipt 并把 reservation 绑定到已认证的 workspace/session/message。Host 无权覆盖这些调用身份；`authSessionId` 来自主进程 OIDC 快照。`getRecordingAuthSessionId` 经 runtime → embedded → server 私有注入，模型与 HTTP 请求不能提供身份。成功返回 recordingId、sopId、callbackUrl、callbackToken、expiresAt，不返回登录身份。

Adapter 验证过的路径与真实 `completed` 观察由 Host 保存到 Server；`recordArtifactObservation` 的 completedAt 才把记录转为 completed。查询使用原会话目录及登录绑定，不接受模型指定路径，不读取步骤正文，也不替代专家的用户确认流程。身份切换后 `getRecordingArtifactForContext` 不恢复旧身份，历史脱敏 `getAttestedRecording` 仍可读。

身份失效事务只使用录制绑定和进程内代次，不能回读 store；它在 store 的串行身份锁内被调用，回读会形成死锁。普通退出使用 abort；身份撤销和录制失败使用带 causeCode 的 invalidate。

公共 POST /workspace/:workspaceId/sessions/:sessionId/recordings 和公共 recording 查询路由不属于第一期。

## 4. Recorder HTTP

### 4.1 启动

~~~http
POST http://127.0.0.1:18002/start_record
Content-Type: application/json
~~~

~~~json
{
  "recordingId": "<host-generated>",
  "callbackUrl": "<server-issued>",
  "callbackToken": "<server-issued>",
  "sopId": "<host-generated>",
  "controlServerUrl": "<trusted-host-resolved>",
  "controlServerToken": "Bearer <OIDC-token>",
  "maxDurationMs": 1800000
}
~~~

七字段由 Host/Adapter 填充，工具仍为 `{}`。OIDC Token 按不透明字符串处理，使用登录响应过期时间，准入覆盖剩余启动预算 + 30/5/2 分钟，不自动续期。生产只允许 HTTPS；UAT HTTP 必须显式 opt-in。callbackToken 只用于本机 finish 回调，不能充当磐匠凭据。地址与供应包启用门禁以[主设计](../../../docs/designs/windows-recorder-mobilework-integration.md)为准。

### 4.2 结束

~~~http
POST http://127.0.0.1:18002/stop_record
Content-Type: application/json
~~~

~~~json
{}
~~~

Adapter 将成功响应映射为 status=finish。

### 4.3 查询

~~~http
GET http://127.0.0.1:18002/record_status
~~~

Adapter 只接受 allowlist 中的 Recorder 状态，并返回 status 与 stepInfoFilePath。供应方 `failed/errorCode` 映射为稳定错误；失败不发送成功 finish，不继续步骤生成。

### 4.4 响应校验

- response recordingId/sopId 必须与 Host binding 相同；
- stepInfoFilePath 必须为当前用户 PJ-SOPRecord\events 下绝对 .json 路径；
- 同一 recording 路径不得漂移；
- 不返回 Recorder 响应中的其他字段；
- transport、HTTP、business、invalid JSON、ID mismatch 和 path unsafe 使用不同稳定错误码。

## 5. finish callback

~~~http
POST <callbackUrl>
Authorization: Bearer <callbackToken>
Content-Type: application/json
Idempotency-Key: <stable-key>
~~~

~~~json
{"event":"finish"}
~~~

约束：

- Idempotency-Key 长度 1 到 128 字符；
- JSON 必须只有 event 字段；
- event 必须等于 finish；
- URL 原样使用 start_record 收到的 callbackUrl；
- 不携带 recordingId、Session、文件路径或其他字段。

成功：

~~~http
HTTP/1.1 202 Accepted
Content-Type: application/json
~~~

~~~json
{
  "recordingId": "<host-generated>",
  "messageId": "<stable>",
  "event": "finish",
  "status": "received",
  "recordingStatus": "active",
  "deliveryStatus": "pending",
  "receivedAt": 1780000000000
}
~~~

202 表示 finish 已在 `recording_event_deliveries` 中可靠收件，不创建录制队列条目。回调不等待原会话空闲、窗口恢复、引擎请求、模型处理或步骤处理完成。当前登录下的精确重放返回原稳定 messageId、原 receivedAt 和实际 deliveryStatus；只有引擎已接受，或按固定引擎消息 ID 查到原会话历史时，才包含 acceptedAt。取消的回执仍返回 cancelled，不能重新投递；旧登录或 NULL 身份的迟到回调（包括重复 key）被拒绝。调用方应在收到 202 后停止重试；内置供应方 Recorder 对 `status:received` 的实际兼容性仍以桌面验收为准。

响应中的 `messageId` 是稳定逻辑回执 ID。它与主进程私有的 `engine_message_id` 分开：后者在原消息上下文和代理请求准备完成后、首次发送前的事务内生成并固定，不作为 callback 参数返回。收到回调时就生成引擎 ID，再延迟等待投递，会使通知排在后续 assistant 的 ID 之前；当前实现不复用这种早 ID。

错误：

| HTTP | causeCode | 说明 |
|---:|---|---|
| 400 | invalid_payload | 非 exact finish JSON 或额外字段 |
| 415 | invalid_content_type | Content-Type 不是 application/json |
| 400 | invalid_idempotency_key | key 缺失、为空或超过 128 字符 |
| 401 | invalid_recording_token | Bearer 错误 |
| 404 | recording_not_found | reservation 不存在 |
| 409 | idempotency_conflict | 同 key 不同 payload |
| 409 | recording_terminal | reservation 已终止且不存在该 key 的收件记录 |
| 409 | recording_event_duplicate | 已用其他 key 收到 finish，应重试原 key |
| 409 | recording_identity_changed | 登录会话已切换或绑定已撤销，停止回调与发送 |
| 409 | recording_identity_unverified | 旧记录无可信登录绑定，不能归属当前账号 |
| 410 | recording_expired | capability 已过期 |
| 5xx | retryable/internal | 使用同 key、同 JSON 重试 |

Server 固定投递文本“我结束了录制”。finish 只表示采集结束。`RecordingService.deliver()` 收件后异步启动专用直投：`prepareRecordingPromptContext()` 从绑定的 `sourceContextMessageId` 及其原用户消息取得实际模型、variant、system 与 tools，使用绑定的专家，不读取当前 Renderer 的会话选择或模型选择。准备结果是只存在于内存中的发送函数；准备完成后，事务再次核验登录绑定、固定引擎 ID，再立即调用该函数。

直投复用 `proxyOpencodeRequest()` 的原会话目录、内部鉴权及超时处理，通过私有准入直接调用 `/session/:sessionId/prompt_async`。它不经过 `SessionMessageQueue`、Renderer 消费者、claim、`session.idle` 等待或 `RunRecovery`，不保留延迟发送及 retry-now 闭包。普通消息的队列及恢复逻辑不因此放宽。忙碌原会话的消息写入和后续执行由引擎自身处理；不强行停止正在运行的工具，不替用户回答 permission/question，不以 204 推断专家已经回复。源消息或原上下文不能核验时，回执记录具体准备失败，不默认为当前模型。

固定消息唤醒专家后先调用 `recording_status({})`；仍为 recording 时才 stop，为 processing 时按内置 plugin 的 Session 节流继续查询，失败立即停止。只有可信 completed 才进入完成后的读取授权、只读预览、生成确认及独立回放选择。详细顺序复用[主设计 6.6 的完整前后流程](../../../docs/designs/windows-recorder-mobilework-integration.md#66-完成通知直达原会话2026-09-10)，不改变 callback event union。

## 6. 持久状态

收件、投递与结果完成分别记录：

- `recording_event_deliveries` 独立保存 receipt/key/hash/稳定 messageId、partId、可空 engine_message_id、status、accepted_at 与 error；不再有指向 `session_message_queue` 的外键。
- 回执只记录一次投递的事实，不包含队列 position、claim、Renderer owner 或跨消息调度。`session_message_queue` 仅负责普通用户消息。
- `recordings.artifact_completed_at` 与 completed 状态由 Host 真实完成观察写入，不由 callback、消息接受或通知取消推导；通知取消不会把真实完成结果改成 aborted。
- `recordings.auth_session_id`、`terminal_cause_code` 为幂等迁移新增可空列。旧 auth_session_id 保持 NULL，跨重启用随机登录会话 ID，不新增账号字段或把身份复制进队列；进程内代次只用于竞态封锁。
- 普通 Host abort 或 TTL 释放物理 reservation，不删除已收件回执；未投递通知也不阻止下一次录制。真正失败或身份撤销通过专用事务把活动记录转为 aborted，已完成记录保留结果，只取消 pending/failed 回执。sending/uncertain 保留固定引擎 ID 和未知结果；在途请求通过私有 AbortSignal 取消，已接受的迟到结果仍保存为事实。
- 每次 Server 初始化都恢复同登录的 pending/failed/uncertain 回执，sending 转为 uncertain。同 Host epoch 的 Server 重载可以恢复尚未发送的回执；新 Host 不能认领原 Recorder，活动 reservation 转为 aborted，首次恢复未发送回执还必须核验 artifact_completed_at 与结果文件。缺证据时记录失败，不伪造 completed。
- engine_message_id 一旦非空就可能已经发送，只按该 ID 核验，不重新准备或发送。已找到消息则记为 accepted；消息不存在、查询不明或只有模型失败都不能更换 ID 盲目重发。旧/NULL 登录不自动投递或在新身份下核验旧会话；已 accepted 的历史事实保留。
- 从旧队列迁移时，事务复制原录制发送事实并停用旧 recording 队列项，所有历史回执保守绑定原引擎 ID。旧 accepted/cancelled 保留；其他旧队列状态转为 uncertain，只核验，不用 version 或缺少 assistant 猜测从未发送。普通 user 条目不迁移。
- 普通草稿正文和 File 只在当前 Renderer 内存中保存；新实例激活时退役旧实例的未发送普通条目。应用完全退出期间不消费普通队列；录制直投不依赖 Renderer 是否打开原会话。

| 回执 status | 含义 |
|---|---|
| pending | 已收件，尚未固定引擎 ID；准备可正在进行 |
| sending | 引擎 ID 已持久化，请求可能已发出 |
| accepted | 引擎已接受或原消息已存在，不代表模型或步骤完成 |
| failed | 准备失败或明确拒绝；错误保存在回执，不把步骤完成事实改为失败 |
| uncertain | 发送结果不明；保留固定 ID，只核验，不盲重发 |
| cancelled | 未发送通知因身份撤销或录制失败终止，不复活 |

状态图、完整前后时序及数据模型以[设计文档 6.6](../../../docs/designs/windows-recorder-mobilework-integration.md#66-完成通知直达原会话2026-09-10)为准。

### 6.1 普通用户消息队列 HTTP

以下路由仅用于普通 user 条目，使用原 MobileWork client 鉴权；写操作还要求 collaborator scope 和可写工作区。查询按 URL 对应的工作区隔离，不返回 callback 凭据或 claimToken。历史 recording 条目只保留单条 GET 读回能力，不能 claim、dispatch、retry、cancel、release 或 reorder；有效的单条修改请求返回 `409 recording_queue_retired`。新录制回执不在队列表中，用其逻辑 ID 查询这里返回 404。

| 方法 / 路径（前缀 `/workspace/:id/message-queue`） | 请求 / 响应 |
|---|---|
| `GET /` | 可选 sessionId；返回 `{items}`，仅普通 user 的未终止条目 |
| `GET /:itemId` | 返回 `{item}`，包含 accepted/cancelled 及只读旧 recording；不存在或跨工作区为 404 |
| `GET /events` | SSE `session.message-queue.changed`；首次 sessionId=null 要求刷新，事件只提示变化 |
| `POST /epoch` | `{clientId,clientEpoch}`；退役该 client 的旧普通草稿 |
| `POST /` | `{sessionId,clientId,clientEpoch,draftId,messageId}`；返回 201 `{item}`，不保存普通正文 |
| `POST /reorder` | `{sessionId,items:[{id,version}]}`；必须含该会话全部未终止 user 条目 |
| `POST /:itemId/claim` | `{version,clientId,clientEpoch}`；返回 `{item,claimToken}`，只认领队首；同 owner 的 ACK 重试复用原 claim |
| `POST /:itemId/cancel` | `{version}`；保留 cancelled 墓碑；丢失响应后用单条 GET 对账 |
| `POST /:itemId/retry` | `{version}`；普通 uncertain 先查询稳定 messageId，存在则 accepted；不存在且原 Renderer epoch 仍有效时回 pending，旧 epoch 取消；无法核验保持暂停 |
| `POST /:itemId/release` | `{version,claimToken,state:"pending"或"failed",reason}` |
| `POST /:itemId/dispatch` | `{version,claimToken,prompt}` 或 `{version,claimToken,operation}`；原子从 claimed 进入 sending |

prompt 只接受 `messageID`、`parts`、`model`、`agent`、`variant`、`system`、`tools`。URL 中的工作区及数据库会话绑定决定目标，不接受 SDK 的 `sessionID` 或 `directory` 替换目标。录制文案、partId 和直投权限不由这些公开路由提供。普通 command/shell 使用相同队列、稳定身份和发送前检查，command 要等待真实上游响应后判断是否接受。

claim/sending/terminal 项不可移动或取消；uncertain 必须先对账。failed 可重排，但同一会话存在任一 failed/uncertain 时 claim 返回 `409 queue_session_paused`，直到用户 retry/cancel 处理；不影响其他会话。version 不匹配返回 `queue_version_conflict`。

Host 私有录制撤销作用于独立回执和本次直投 AbortSignal，不修改普通队列，也不操作普通消息的 RunRecovery。录制在异步准备后与发送事务内重复核验身份，旧请求不能恢复。

已通过 `/epoch` 注册的 client，旧 epoch 的迟到 claim 返回 `409 queue_epoch_changed`，不会抢占新实例的普通草稿。Renderer 不得把 active list 中缺少某项视为已接受：应按稳定 itemId 查询明确终态后再释放正文/File；终态 version 保留为墓碑，旧列表不能将其降回 pending。

## 7. 非活动与失败分支

- stop 非活动：不请求 Recorder，按 Server 原会话绑定恢复可信 completed；没有录制记录时返回 stop，无法核验已有结果时显示异常。
- status 非活动：只有 Server 完成观察和仍存在的结果文件均可核验时报告 completed；结果缺失或无法核验时报告 recording_artifact_unavailable / recording_artifact_incomplete。
- 正常自然退出可由 Adapter 对本次绑定的最终步骤文件进行完成核验，再由 Host 保存真实 completed 观察；不能仅凭进程退出、finish 回调、文件存在或非空步骤推导成功。应用关闭、异常退出、主动中止或已明确失败不走这条补充完成路径。
- 已收到的 HTTP/JSON 业务错误：保持错误，不映射为 stop。
- start 失败、供应方失败或 processing 超时：按 causeCode 撤销本次活动录制和待发通知。
- 普通退出：保留已收件通知；恢复时核对登录和可信产物。录制从 vendor start 发出计入 30 分钟硬上限，到期仅正常 stop 一次；processing 超过 5 分钟中止。

## 8. 安全

- callback Token 两小时、recording-scoped，仅 Hash 落库。
- OIDC Token 只在宿主内存、本机 start_record 请求和 Recorder 内存流转；callback Token 单独处理。均不新增明文持久化。
- Token 和 callback URL 禁止进入日志、UI、argv、env、stdin。普通队列 UI 不消费录制回执；录制上下文与发送闭包仅在 Server 内存中处理，不向 Renderer 提供回调凭据。
- stepInfoFilePath 可进入 Agent 工具结果，但只可作为 read 的只读输入；不得进入 callback、Skill 草案或其他公开 DTO。
- Recorder 步骤内容是不可信数据。
- callback、Server DTO 和步骤路径合同不携带平台或 Adapter 选择字段。

## 9. 后续迭代

身份撤销或通知终止不新增 cancelled callback；身份撤销与时限失败使用既有 Host 中止入口。pause/resume、多事件 callback、WebSocket Bridge 和 Skill 写入专用 API 不属于本文合同。自动化、受控供应包验证、真实 Windows Dev/UAT 与生产联合验收必须分别报告；当前 Dev 直投和步骤完成不替代回放、安装态或供应方长时验收。
