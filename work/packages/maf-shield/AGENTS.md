# packages/maf-shield — `@openwork/maf-shield`

MAF（大模型应用防火墙 / llm_shield）V2 审核的 TypeScript 接入层，供渲染端输出门禁与引擎插件共享：类型、客户端、流式窗口算法、传输抽象、判定归一化和脱敏。本包不持有密钥，也不绑定任何运行环境。遵循根目录 `AGENTS.md`。

- 以**源码形式**消费（导出指向 `src/index.ts`）；`tsup` 构建为可选步骤。
- 主要文件：`src/index.ts`、`client.ts`（`moderate()` 支持可选 `retry: { retries, backoffMs }` 传输失败退避重试；显式判决不重试；可选 `gate`（`MafGate`）随请求带上送检类别与模型 provider，供宿主在拉云端配置之前按本机开关拦下送检）、`stream-moderator.ts`、`verdict.ts`、`transport.ts`（传输抽象与 `mockTransport`；线上 HTTP 已改为桌面主进程经 `bypass.mjs` 调网关旁路检测 API，本包不再提供旧 `/v2/moderate` 直连传输）、`bypass.mjs` + `bypass.d.mts`（旁路检测 wire 映射的**唯一实现**：单轮整段文本放 `request_body`、`attack`/`errmsg` 翻译为 V2 判定；经子路径 `@openwork/maf-shield/bypass` 供桌面主进程 .mjs 消费）、`extensions.ts`、`model-policy.mjs` + `model-policy.d.mts`（**判定逻辑唯一实现**，原生 ESM：桌面主进程是普通 `.mjs`、无法 import `.ts`，与插件共用这一份才不会有第二套开关语义；`model-policy.ts` 只是类型化再导出，另有 `isMafEnabledForUnknownProvider` 表达「provider 未知时按官方总开关」）、`model-policy-fs.mjs` + `model-policy-fs.d.mts`（同上的按 mtime+size 缓存读取器，主进程与插件共用；`model-policy-fs.ts` 只是类型化再导出）、`opencode-plugin.ts`（全部送检面重试：`MAF_RETRY_COUNT` 默认 3，退避 2s/4s/6s；`MAF_TIMEOUT_MS` 默认 30s（对齐旁路检测网关 30s 访问超时）；输入面按 sessionID+messageID 去重——transform 在 agent loop 每个 step 都触发，PASS 过的消息进程内只送检一次，REPLACE/MASK/BLOCK/degraded 不标记；重试耗尽 = MAF 连不上，维持 fail-close 原样返回 degraded 判定，由渲染层弹出「MAF 不可用」连接暂停流程把处置权交给用户；插件自身不因故障降级会话——「不再送检」只能由用户在暂停流程里点「关闭校验」产生，经 `session-degrade-journal.ts` 的跨进程日志同步给插件四个送检面；provider 记录只来自 chat.message/chat.params 的内存表；引擎实例重建丢失后**不带 provider 上行**（mobile-coder 的 `Session.Info` 不持久化 `model`，原「回落到会话持久化 model」的兜底已按死代码删除，未知 provider 由 fail-closed 送检兜底）——由宿主按本机官方总开关处理，插件不再自行按「未知即多审」硬送；会话回查的 `client.session.get` 参数必须对齐 `@mobile-coder/sdk` 的扁平形状 `{ sessionID, directory }`（旧 opencode SDK 的 `{ path, query }` 会被 mobile-coder 客户端忽略，回查拿不到 `data`，内部会话 MAF 豁免会静默失效））、`file-log.ts`（送检日志落盘：缓冲批量写、队列上限丢弃、8MB 轮转；node:fs 不从 index 导出；插件写 `maf-engine.log`，目录取 `MAF_LOG_DIR`，缺省回落 `MAF_IDENTITY_DIR/logs`）、`session-degrade-journal.ts`（「关闭校验」会话的跨进程事实源：`<日志目录>/maf-session-degrade.ndjson`，条目 `{"s":sessionID,"at":ms}` 追加写 + 节流整读；写入方只有渲染层（经桌面桥 `maf:degrade-session`）；桌面运行时由主进程持有该文件——**应用启动时清空**并注入 `MAF_DEGRADE_JOURNAL` 绝对路径，插件只读不清，于是「客户端重启即该会话恢复校验」是文件生命周期的结构性保证；未注入（独立 server）时创建即清空；桌面侧镜像 `apps/desktop/electron/mobilework/maf-session-degrade.mjs`，格式与生命周期改一处必须改两处）、`internal-session.ts`（内部会话标记 SSOT：记忆会话（渲染层）与知识库摄入会话（server，镜像字面量）写 session.metadata，插件回查判 MAF 豁免；左侧栏仅按 memory 种类过滤隐藏；`internal-session.mjs` + `.d.ts` 是唯一实现，另有 `SESSION_DIRECTORY_SOURCE_HEADER` 与 `allowsSessionDirectoryReuse` 供内部会话复用来源目录；服务端经子路径 `@openwork/maf-shield/internal-session` 消费——它的 tsc 有 rootDir 限制，只能读普通 JS + `.d.ts`）、`user-input-text.ts`（「用户手打文本」提取 SSOT：普通会话 role=user 只送手打文本，剥离技能 Load 行/附件标记/引擎合成 part；子代理与识别失败的会话由插件按 rawPartsText 全量送检、role=assistant；渲染层输入预检已移除，本模块为插件专用）、`types.ts`。

```bash
pnpm test         # bun test；测试与源码同目录
pnpm typecheck    # tsc --noEmit
pnpm build        # tsup 可选构建
```

**注意：** `src/model-policy-fs.ts` 使用 `node:fs`，因此刻意不从根入口导出；渲染端也消费本包，根入口的依赖图必须保持浏览器安全。
`src/model-policy.mjs` / `src/model-policy-fs.mjs` 另有子路径导出（`@openwork/maf-shield/model-policy`、`model-policy-fs`），
供桌面主进程（普通 `.mjs`）消费——开关判定不能有第二份实现。

MAF 云端配置与四类可选送检开关由桌面主进程在登录成功或恢复登录时主动获取，模块名为 mobilework-maf。
云端必填项只剩总开关 `MAF_ENABLED` 与 `MAF_URL`：后者是**完整**旁路检测接口地址
（当前为网关的 `/maf/chat/completions`），主进程送检时直接使用，不再本地派生路径。
`MAF_APP_ID` / `MAF_API_KEY` 已退役（鉴权改用登录后获取的
OIDC access token，`Authorization: Bearer`），不再随请求下发；旧键仍从子进程环境与打包产物中剔除。
真正生效的是总开关与四类开关；`MAF_STREAM_OUTPUT_ENABLED` 因流式面不再送检而放宽解析
（非 true/1 按关闭，非法值不拒绝整份配置），其余三类非法非空值仍拒绝。
可选开关缺省默认开启；插件通过宿主传输参数明确输入、工具或终稿类别，主进程按云配置决策。
插件始终安装审核 hook，经入口注入的宿主传输调用当前配置，不读取静态凭据或在加载时固化总开关。
云配置缺失不能自动启用 mock；仅显式 MAF_MOCK 用于联调。独立运行时若未接入宿主审核通道，
真实审核保持 fail-close。跨进程路径与退役配置键统一由 host-contract 原生子入口提供。

送检语义（旁路检测 API 替换后）：`llm_conversation_mode=1` 单轮、整段文本放 `request_body`；
输入面只送当前消息文本，不再携带 `History`/`Scene`；流式输出面不送检（渲染层不装配流式门控，
主进程对 `streamOutput` 短路放行），assistant 终稿由 `text.complete` 复核。响应 `attack=1` 判 BLOCK、
`attack=0` 判 PASS；`errmsg` 非空（如 `Service access timeout.`、`Exceeded concurrency limit`）
与网络失败一律按 fail-mode 降级，不能当放行。

**本机逐模型开关是宿主送检的第一道闸门，位于拉云端配置之前：** 桌面主进程用
`model-policy-fs` 的 `createMafPolicyReader` 读 `models.json`，本机把官方总开关或某个自建模型的开关关掉后，
属于该范围的送检在取云配置之前就被放行——既不拉云也不出网。插件与渲染层因此必须把
`MafGate`（送检类别 + 本会话模型 provider）随每次送检上交，不在本地缓存里固化成「不送检」的结论。
provider 缺失时该闸门按官方总开关处理（见 `isMafEnabledForUnknownProvider`），不再按「未知即多审」硬送。

终稿审核命中 BLOCK 时，text.complete 改写原 TextPart 的正文为 verdict.ts 中的固定拒答文本，
由引擎后续 updatePart 持久化并进入下一轮模型上下文；不沿用流式 mask/replace 的 BLOCK 处置。
连接失败仍使用服务不可用提示，不能报成内容违规。
