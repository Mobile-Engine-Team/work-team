# ADR-0001：签名 invocation proof 与 recording-scoped finish capability

> 历史记录：2026-11-02 公众版已移除流程录制能力及实现。本文仅用于追溯旧设计，不是当前部署或开发指引。

- 状态：Accepted for source implementation
- 日期：2026-08-18；统一队列与 OIDC 整合修订：2026-09-09
- 本次统一队列 Windows 端到端及最终上下文验收：not verified

> [!IMPORTANT]
> 第一期 callback 只接受 finish。旧 completed/cancelled/progress 和多事件 capability 是历史方案；当前 Host 的 30 分钟录制与 5 分钟 processing 时限独立于 callback 收件合同。

## 背景

Recording Expert 必须控制发起调用的原 Session，但模型不能选择 workspace、Session、recordingId 或 callback。Recorder 在结束采集时需要直接唤醒 Server，因此必须获得比 MobileWork client credential 更小的录制级 capability。

## 决策

### 工具调用

- Server plugin 只暴露 recording_start、recording_stop、recording_status。
- 三个 schema 都是严格空对象。
- 每次 managed engine 启动生成独立 32 字节 HMAC-SHA256 key 和 engine epoch；key 只交给 Server attestor 与内置 recording plugin。
- plugin 初始化后把 key 保存到闭包并立即删除环境变量。`recording_start` 在 `context.ask` 允许后、真正进入 tool `execute` 时签发 proof；status/stop 在各自 `execute` 中使用同一合同。
- proof 绑定 engine epoch、session、message、callID、工具名、canonical 参数摘要、directory、agent、签发时间和 32 字节 nonce；有效期 15 秒，最多允许 1 秒未来时钟偏差。
- Server 校验 exact fields、HMAC、上下文、epoch、时间和 nonce 单次性，不再查询 OpenCode message、ToolPart 或 Session busy 状态。
- 唯一授权身份复用 `@openwork/types/recording-control-contract`，当前 Agent ID 为 `cmjt-record-replay`；旧 `sop-recorder`、`windows-sop-recorder` 不保留授权别名。
- 缺 proof 或旧 engine 无 key 返回 `recording_attestation_unavailable` 并要求重启；伪造、过期、未来时间、字段/参数错配、engine 轮换和 replay 均返回 `recording_invocation_unverified`。不保留 ToolPart 回退。
- 签名、时效、参数及 nonce 检查通过后，若 `proof.agent` 不在唯一授权身份列表中，三个工具统一返回 403 `recording_expert_required`，提示“流程录制工具需要绑定流程录制专家才可使用，请先选择流程录制专家。”；不创建可信上下文、不进入 Host。该提示不用于伪造或失效 proof，也不自动选择专家；选择专家后由用户重新发送请求。
- Host 调用超时按工具区分：`recording_start` 为 75 秒，`recording_stop` 与 `recording_status` 为 5 秒；vendor `/start_record` 单次 HTTP 预算为 45 秒。

### reservation

- Host 生成 recordingId 和 sopId。
- embedded Server 消费一次性 startReceipt 后创建 reservation；authSessionId 来自主进程一致 OIDC 快照，与 ToolContext 的 workspace/session/message 分别校验。
- 公共 client API 不提供创建、查询或 abort reservation 的路由。
- Server 状态只有 active、completed、aborted、expired。
- capability TTL 为两小时；仅 Token Hash 落库。已收件通知的投递不再依赖 capability 的剩余寿命。
- 普通 Host-only abort 与 TTL 只释放未收件 reservation。普通退出后已收件通知可恢复；用户取消通知不会中止仍在 processing 的 Recorder，也不改变产物状态。
- 身份失效与实际录制失败使用 invalidateAttestedRecording(s) 私有事务：活动记录变为 aborted 并保存 cause；completed 的状态、时间与产物保留，仅取消 pending/claimed/failed 通知。sending/uncertain 必须保留稳定消息身份以核验真实发送结果。
- auth_session_id 与 terminal_cause_code 通过幂等可空列迁移加入 recordings；旧身份保持 NULL，不归属当前账号，队列不复制身份。失效事务不读 store，避免在串行身份锁中自等。

### callback

唯一合法请求：

~~~http
POST <callbackUrl>
Authorization: Bearer <callbackToken>
Content-Type: application/json
Idempotency-Key: <stable 1-128 characters>
~~~

~~~json
{"event":"finish"}
~~~

Body 必须只有 event 一个字段。completed、cancelled、progress、额外字段、错误 Content-Type、错误 Token 和无效 idempotency key 均拒绝。

Server 先核对 callback capability 和原登录绑定，再为每个 recording/key 固定 message ID 与 part ID，在同一事务中保存 receipt 和统一会话队列后返回 `202 received`，文本固定为“我结束了录制”。该应答不等待会话空闲、窗口恢复或步骤处理。当前登录的重复 key 返回原 receipt 与实际队列状态；旧登录与 NULL 身份的迟到回调被拒绝，不能重新入队。

普通消息与录制通知共用 `SessionMessageQueue` 的顺序、版本和队首认领。全局消费者跟随原工作区的既有同步状态，认领后复用显式原目标的手动发送链，保留模型、专家、工具、知识库、权限、MAF、余额及附件检查。HITL、未知状态或错误时暂停原会话。结果不明的投递必须先检查稳定消息 ID；消息已接受后，不因后续模型错误重发。细节与完整图以[现有设计 6.6](../../../../docs/designs/windows-recorder-mobilework-integration.md#66-完成通知与统一会话队列2026-09-08)为准。

claim、发送与恢复均核对登录会话，异步返回后用进程内代次和数据库绑定再次封锁旧请求。私有 AbortSignal 只停止本次稳定消息的 RunRecovery，不影响普通消息。旧身份 sending 返回 accepted 时保留事实，结果不明转 uncertain；retry 先只读查询稳定 ID，存在则 accepted，明确不存在才取消旧身份通知，不能改成新登录下的 pending。

## Recorder capability 例外

通常 Recorder 不应获得 MobileWork capability。第一期为直接 finish callback 引入以下录制级例外：

- callbackUrl/token 只授权一个 recording 的 finish；
- 无 Session/workspace 读取能力；
- Recorder 与 Host 只短期内存保存；
- 禁止日志、磁盘、UI、argv、环境变量、stdin 和工具结果；
- Host 在 start_record 返回后立即释放明文引用；
- Server 重启后由持久队列和稳定 prompt ID 对账恢复；应用重启另需验证 Host 已保存的真实完成观察、结果文件与原绑定。普通草稿正文/File 不跨应用重启恢复。

callback capability 不是供应方 PJ credential。Windows Adapter 的 `/start_record` 使用七字段：recordingId、sopId、callbackUrl、callbackToken、controlServerUrl、controlServerToken、maxDurationMs。磐匠凭据是 `Bearer <OIDC token>`，由主进程私有授权解析器提供；不恢复旧 `/recordings/:id/control` 代理，不回退供应方默认地址或 Token。Token 保持不透明，剩余有效期覆盖启动预算加 30/5/2 分钟，不自动续期；生产 HTTPS、UAT HTTP 显式 opt-in 与受验供应包门禁沿主设计执行。

## 结果

- finish 会进入真实 Session history 并启动新的 Agent turn，而不是直接写数据库。
- finish 收件不等待步骤 settle；Agent 被唤醒后按原流程查询 Recorder。只有 Host 的 recordArtifactObservation(completedAt) 写入真实 completed；通知接受和取消不修改产物状态。Server 在应用重启恢复时校验同一登录、完成观察和文件，不读取步骤正文。
- 固定消息唤醒专家后首个动作是查询状态；首查为 `recording` 时才 stop，首查为 `processing/completed` 时不得先 stop。
- processing 继续按原会话节流查询；失败立即停止。可信 completed 后依次完成只读授权、预览、生成确认、全局技能创建能力检查与独立回放选择，详细流程以主设计为准。
- 普通退出保留已收件通知；start/processing 失败及身份撤销使用专门失效事务，不伪造 cancelled callback。
- Bun/Node/Electron runtime 自动化不替代真实 Windows GSUT、非空步骤、账号一致性或生产联合验收；供应包静态及受控验证也不授予 OIDC 生产验收资格。

## 后续迭代

用户取消待发通知属于统一队列操作，event union 仍只有 finish。30 分钟到期正常 stop、5 分钟 processing 中止在 Host 执行；cancelled callback、pause/resume、多事件流和 WebSocket Bridge 不在本修订中加入。
