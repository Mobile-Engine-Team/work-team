# ADR-0001：第一期通过 Host 路由选择 SOP RecordingAdapter

> 历史记录：2026-11-02 公众版已移除流程录制能力及实现。本文仅用于追溯旧设计，不是当前部署或开发指引。

- 状态：Accepted for source implementation
- 日期：2026-08-18
- macOS 合成等价验收：synthetic E2E pass（自动化与源码 Electron 正式闭环）
- Windows 运行验收：not verified

> [!IMPORTANT]
> 本 ADR 取代本文件此前“launch-scoped WebSocket Bridge”决策在第一期中的适用性。WebSocket、ACK/replay、pause/resume、取消、30 分钟 watchdog、artifact settle 和专用 Skill 写入均移入后续迭代。

## 背景

最新版项目方 Recorder 已提供 localhost HTTP 接口和 finish callback 能力。第一期只需要启动、结束、查询、回调唤醒及步骤文件路径交接。保留旧 Bridge 会形成第二套状态机、额外 capability 和失去入口的生产代码。

供应方 x86-64 PE 不能在 macOS 运行，但本机仍可验证真实 MobileWork Session、签名 invocation proof、callback 与新 Agent turn。为使平台切换只发生在 Recorder 边界，需要一个通用 `RecordingAdapter` facade，以及一个复现供应方面板可达 UI/命令的 macOS 合成实现。专家自身不得承担平台发现或选择职责；macOS 合成结果也不能替代 Windows 默认 PJ、GSUT 和非空步骤验收。

## 决策

Electron 主进程使用 `recording-adapter-factory` 选择唯一运行模式：

- `win32 + x64` 在源码和 packaged 形态都选择 `windows-real`；附件中的“x86”按实际 x86-64 处理，`ia32` 不支持；
- `darwin + arm64 + unpackaged + MOBILEWORK_DEV_MODE=1 + MOBILEWORK_RECORDING_DEV_MODE=synthetic` 选择 `macos-synthetic`；
- macOS x64、Windows ia32/arm64、Linux、packaged macOS synthetic 及其他组合均返回 `unsupported`，不得隐式降级；
- 两个 Adapter 统一实现 `RecordingAdapter` 的 `start / stop / status / subscribe / dispose`；`recording-host` 不再依赖 `WindowsRecordingAdapter` 类型；
- unsupported 对 Agent 统一返回 `recorder_adapter_unavailable`，不暴露具体系统或架构文案；
- 路由只读取 Host 的 `process.platform / process.arch / app.isPackaged / dev gates`，模型和专家不能选择 Adapter。

专家发现使用同一个 Host 派生的 `hiddenExpertIds`：旧 `windows-sop-recorder-skill-generator` 永久隐藏；新 `sop-recorder-skill-generator` 只在 Adapter 可用时出现在 `presets:listExperts`、`myExperts:list` 和 `experts:catalogList`。Web fallback 无 Desktop Adapter，固定隐藏。旧 `platforms:["win32"]` 与开发期 preset override 已删除。

`windows-real` 使用内置、已解压目录：

- 仓库直接跟踪 `resources/windows/sop-recorder/win32-x64` 的 2,286 个文件；schema-3 manifest 固定来源 ZIP Hash/大小/条目数、x64/cp313 属性和每个文件的大小/Hash/origin。
- Windows x64 源码启动和 Windows 构建只运行只读 verifier；不解压 ZIP、不运行 `pip`、不安装 Recorder 依赖，也不调用系统 Python。运行时仍由 bundled Python 3.13 x64 sidecar 启动 `main.py`。
- 外部 ZIP 只能通过显式 importer 更新；importer 校验固定来源、路径、PE/ABI 与依赖清单后原子替换，依赖漂移直接失败且不联网。仓库和安装包都不携带 `sop-recorder.zip`。
- manifest 标记为 `layout=expanded`、`embedded/hash_verified`、`developmentOnly=false`、`signed=false`。Electron Builder 只复制 `win32-x64/**/*`。
- Adapter 启动 main.py --port 18002，并只调用：
  - POST /start_record，Body 恰好为 recordingId、sopId、callbackUrl、callbackToken
  - POST /stop_record，Body {}
  - GET /record_status
- `/start_record` 不传 `controlServerUrl/controlServerToken` 或 `PJ_URL/PJ_TOKEN`；Recorder 使用自身默认 PJ 地址并自动获取 Token。callback capability 不得充当 PJ credential。
- 不再注入 Bridge overlay、WebSocket credential、stdin launch envelope 或平台控制 Token。
- 未知进程占用 18002 时 fail closed，不终止或接管它。
- Adapter 以 MobileWork runtime home（与子进程 `HOME/USERPROFILE` 相同）作为 `PJ-SOPRecord/events` 的路径信任根，避免开发运行时系统 home 与重定向 home 不一致。

`macos-synthetic` 是开发期受限例外：

- 在受控运行目录原子生成稳定 POSIX 绝对步骤路径，内容只含无敏感信息的 click/input/scroll 合成步骤；
- start 返回 `recording`，结束后并行进入 `processing → completed` 和发送 exact `{"event":"finish"}` callback；
- callback 使用 Bearer、稳定 `Idempotency-Key`，对 `session_busy`、网络错误和可重试 5xx 使用同 key、同 JSON 重试；
- Agent stop 与面板 StopRecord 汇合到同一个幂等结束转换，只产生一个逻辑 delivery；
- 进程打包后不可启用，不能作为 Windows 真实采集证据。

独立 `recording-development-panel` 复现已验证的供应方可达行为：

- Windows Tauri `recordpanel.exe` 外窗 264×104、内胶囊 244×64；录制红色、暂停橙色、完成绿色；
- 精确命令 envelope 为 `PanelReady / PauseRecord / ContinueRecord / StopRecord` 加固定 `caller:"panel"`；暂停期间计时冻结；
- bundle 中没有入口的删除确认组件不实现；不增加取消功能；
- preload 只暴露 exact command sender，独立 `RECORDING_PANEL` sender role 校验固定文档、主 frame 和 webContents；
- Session、recordingId、路径和 callback capability 不进入 renderer、UI 或日志。

recording-host 是深封装边界：

- 原子持有全局 lease 和可信 Session；
- 生成 recordingId/sopId；
- 创建或撤销 Server reservation；
- 只在 start 调用期间把 callback binding 交给 Adapter；
- 按 Session 在内存缓存可信 stepInfoFilePath；
- 观察进程退出，给 callback 5 秒收尾窗口；
- 不代替 Recorder 发送 finish callback，也不等待步骤文件 settle。
- record_status 返回 completed 后清除本次 Adapter binding、释放 Host lease，但保留 Session 路径缓存并复用常驻 main.py 服务。
- 活动 status 传输不可达时只停止 MobileWork 自己启动的服务并清除 Adapter binding，按合同返回 stop；Host 保留 5 秒 callback 收尾窗口，随后撤销 reservation 并释放 lease。HTTP/JSON 业务错误保持错误。

模型只看到三个严格空对象工具。每个 managed engine 为内置 recording plugin 和 Server attestor 生成独立 32 字节 HMAC key；plugin 在真实 tool `execute` 中签发 15 秒一次性 proof，Server 校验 engine、Session/message/call/tool、参数摘要、directory、agent、时间与 nonce，不读取 ToolPart。缺 proof 要求重启旧 engine，伪造/错配/重放 fail closed。Router 拒绝所有 caller-supplied 字段，Host 再校验当前可信 Session。

专家 3.0.1 收到固定消息“我结束了录制”后先查询状态；首查仍为 `recording` 时才调用 stop，`processing/completed` 时不得先 stop。`processing` 时不结束当前 Agent turn，而是在同一 turn 内查询直到 `completed`，不要求用户补发消息或手动查询；内置 plugin 按 directory + Session 在上一次 `processing` 后至少等待 5 秒，并在等待完成后才签发 proof。进入 `awaiting_confirmation` 后发送固定问题，只有用户在该问题后明确肯定才读取可信路径并创建、验证和安装 Skill；否定结束，含糊继续询问。开始或结束前的自动生成要求不能替代完成后确认。录制启动后的公开引导只要求用户使用录制面板完成。

## 路径与 capability 边界

stepInfoFilePath 必须是当前 Windows 用户 PJ-SOPRecord\events 下稳定的绝对 .json 路径。它可进入工具结果并作为专家 read 的只读输入，但不能进入 callback、日志、Skill 草案或其他公开 DTO。

第一期允许 Recorder 在 start_record JSON 中收到 recording-scoped callbackUrl/token。该例外只授权单次 finish callback，短期保存在内存，禁止日志、磁盘、UI、argv、环境变量和 stdin。Host 完成 start 调用后释放明文引用。它不授权供应方 PJ/GSUT 请求，不能被复制到 `controlServer*`。

## 结果

正面结果：

- 接口与 Recorder 供应方第一期合同一致；
- 删除两套状态机和失去入口的 Bridge/Skill 写入代码；
- transport、HTTP、业务错误、响应错误和路径错误可独立测试；
- callback 唤醒和步骤处理可并行。
- macOS 可以在不真实采集的情况下验证供应方面板可达行为和完整 MobileWork 上层链路；
- Windows 真实 Recorder 与 macOS 合成 Recorder 共享一个 Host Adapter 合同，不产生平台分叉的 Agent 工具。
- 专家展示身份和提示完全平台中性；平台信息只保留在 Host 诊断和设计文档。
- 未选出 Adapter 时三个专家列表入口与 Web fallback 同步隐藏，避免先展示后失败。
- 完成 callback 不再自动触发步骤读取，用户保留是否生成草案的最终决定。

限制：

- 当前机器在四字段启动时得到供应方办公网/内网通错误；真实 main.py 离线文本已核对，但新包的在线 5 轮、至少 30 次 status、每轮非空 steps 和网络恢复后一轮成功仍未验证；
- 内置目录未签名；本 ADR 的 Hash/inventory 校验不是 Authenticode 或再分发授权证明，packaged/UAT 安装运行仍未验收；
- macOS 合成闭环不能证明供应方 PE、PYD 或真实桌面采集运行态。
- 上游 OpenCode 的 permission/read/LSP INFO 日志会记录外部步骤文件的绝对路径；callback capability 未发现泄漏，但“绝对路径不进入日志”在当前运行时仍为 partial。

## 被取代或延期的方案

- WebSocket Bridge、HMAC challenge、ACK/replay：后续需要有序双向事件时重新设计。
- pause/resume Agent 工具、取消、30 分钟自动取消：不属于第一期；供应方面板已有的内部 PauseRecord/ContinueRecord 仅作为等价兼容行为保留。
- Host 等待 artifact settle 后发送 completed：与 finish callback 语义冲突。
- recording_skill_candidate_write/preview/apply：第一期专家只输出会话内草案。
- monkeypatch 或执行 vendor Panel：拒绝采用；macOS 只依据只读提取到的嵌入前端与精确命令重新实现可达行为，并保持开发模式隔离。

完整流程与验证矩阵见 docs/designs/windows-recorder-mobilework-integration.md。
