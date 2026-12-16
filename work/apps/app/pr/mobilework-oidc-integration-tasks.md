# MobileWork OIDC 登录对接 Task 拆解

> 来源方案：`apps/app/pr/mobilework-oidc-integration.md`
>
> 目标：将 MVP Phase 1-4 拆成可执行、有依赖顺序、有验证口径的任务清单，供开发、联调、测试和验收直接使用。
>
> 本次范围：仅桌面端 Electron OIDC SSO，上线验收目标为「点击 OIDC 登录 -> 外部浏览器认证 -> `openwork://oidc/callback` 回调 -> 桌面端自动进入已登录状态」。

---

## 0. 执行跟踪

| 任务 | 当前状态 | 执行子代理 | 返工轮次 | 最近一次动作 | 验收结论 |
|---|---|---|---|---|---|
| 01 | 已完成 | 主代理 | 0 | 契约冻结，环境变量/redirect URI/payload 口径已对齐 | 代码走查通过 |
| 02 | 已完成 | `electron-desktop-agent` | 0 | `oidc.mjs` 代码走查通过：PKCE/state/token/userinfo/session 全覆盖 | 代码走查通过 |
| 03 | 已完成 | `electron-desktop-agent` | 0 | `store.mjs` 新增 `saveOidcSession`/`currentSession` 兼容旧密码会话 | 代码走查通过 |
| 04 | 已完成 | `electron-desktop-agent` | 0 | `ipc.mjs` 新增 `auth:oidc:start`，`auth:current` 过期清理已接入 | typecheck:electron + test:sessions 通过 |
| 05 | 已完成 | `electron-desktop-agent` | 0 | `main.mjs` open-url/second-instance/启动参数三入口拦截 OIDC 回调 | 代码走查通过 |
| 06 | 已完成 | `electron-desktop-agent` | 0 | `preload.mjs` `onOidcResult` 带 pending replay + unsubscribe | 代码走查通过 |
| 07 | 已完成 | `general` | 0 | `mobilework-client.ts` 类型扩展 + `loginWithOidc()` + `onOidcResult()` | typecheck 通过 |
| 08 | 已完成 | `general` | 0 | `auth-provider.tsx` OIDC 状态机 + 错误映射 + 审计日志 | typecheck 通过 |
| 09 | 已完成 | `general` | 0 | `login-page.tsx` OIDC 主按钮 + 等待态 + 密码降级入口 | typecheck 通过 |
| 10 | 已完成 | `general` | 0 | 10 语言 × 7 key = 70 条 i18n 全覆盖 | 代码走查通过 |
| 11 | 已完成 | `electron-desktop-agent` | 0 | 新增 `oidc-pure.test.mjs` / `store.test.mjs` / `oidc-buffer.test.mjs`，62 项 node:test 全绿 | `node --test` + typecheck 全部通过 |
| 12 | 进行中 | 主代理 + `qa-agent` | 0 | 验收清单已形成；已完成静态验证、脚本回归，并确认 `pnpm dev` 可启动到 Electron/CDP 暴露阶段 | 待 IdP 环境下人工联调收尾 |

---

## 1. 执行原则

- 先打通主进程安全链路，再接 renderer 和 UI，避免前端先行后返工。
- `client_secret`、`code_verifier`、`access_token`、`refresh_token`、`id_token` 仅允许停留在 Electron 主进程。
- renderer 只接收最小 `account` 信息，不新增 token 暴露面。
- deep-link 回调结果必须做双缓冲：`main.mjs` 缓冲一次，`preload.mjs` 再 replay 一次，避免冷启动丢结果。
- `session.json` 兼容现有密码登录会话；OIDC 用户不写入 `accounts.json`。
- Web 模式、GitLab 凭据打通、token 自动刷新、HTTP fallback 回调、RP-Initiated Logout 均不在本次任务范围。

## 2. 已知假设

- MaxKey 可以注册自定义 scheme 的 redirect URI，且允许 `openwork://oidc/callback`。
- 桌面端运行环境可注入 `OIDC_BASE_URL`、`OIDC_CLIENT_ID`、`OIDC_REDIRECT_URI`、`OIDC_SCOPE`（PKCE 公共客户端，无需 `client_secret`）。
- 登录页仍保留账号密码入口，但只作为折叠/降级入口，不作为本次主验收路径。
- 当前仓库验证命令以 `pnpm typecheck`、`pnpm --filter @openwork/desktop typecheck:electron`、`pnpm test:health`、`pnpm test:sessions`、`pnpm dev` 为主。

## 3. 待确认但不阻塞

- dev 环境是否只依赖 `OIDC_REDIRECT_URI` 环境变量覆盖，还是还需要同步申请 `openwork-dev://` 类 scheme。
- 登录页中密码登录入口的最终折叠样式，是否需要额外设计稿或交互稿。
- OIDC 错误文案是否直接使用方案文档中的 key/copy，还是需要产品再审一轮中文/英文措辞。

## 4. 本次不包含的范围

- Web 端 OIDC 登录流程。
- OIDC access token 到 python-auth / GitLab 的打通。
- token 自动刷新与 refresh token 失效处理。
- 本地 HTTP callback server 兜底。
- OIDC 登出通知 IdP。
- OIDC 用户首次登录后的本地密码补齐与离线兜底。

---

## 5. 顺序总览

| 序号 | 任务 | 依赖 | 产出 |
|---|---|---|---|
| 01 | 冻结 OIDC 契约与联调输入 | 无 | 环境变量、redirect URI、错误 key、回调 payload 口径一致 |
| 02 | 新建主进程 OIDC 引擎 | 01 | `oidc.mjs` 完成 PKCE、authorize、token、userinfo、session 构建 |
| 03 | 扩展本地 session 持久化 | 02 | `session.json` 支持 `oidc` 字段，兼容旧密码会话 |
| 04 | 接入 IPC 与 OIDC 过期判定 | 02,03 | `auth:oidc:start` 可调用，`auth:current` 能处理过期会话 |
| 05 | 主进程 deep-link 拦截与结果缓冲 | 02,03,04 | `open-url` / `second-instance` 可处理 OIDC 回调且不丢结果 |
| 06 | preload 回调 replay 桥接 | 05 | renderer 订阅晚于事件到达时仍能收到结果 |
| 07 | renderer client 类型与桌面端 API 扩展 | 04,06 | `loginWithOidc()`、`onOidcResult()`、`MobileWorkAccount` 扩展完成 |
| 08 | AuthProvider 增加 OIDC 状态机 | 07 | `oidcWaiting` / `oidcError` / `loginWithOidc` 接入完成 |
| 09 | 登录页改为 SSO 主入口 | 08,10 | OIDC 按钮、等待态、错误态和密码降级入口落地 |
| 10 | 补齐 10 语言 i18n key | 07 | 所有 locale 文件具备 OIDC 文案 |
| 11 | 增加自动化测试覆盖关键边界 | 02-10 | OIDC 引擎、store、缓冲/replay 等关键逻辑可回归 |
| 12 | 桌面端联调、回归与上线验收 | 11 | 完整 Electron 手工流通过，形成验收记录 |

---

## 6. 详细任务

## Task 01：冻结 OIDC 契约与联调输入

- 任务类型：文档 / 对接
- 描述：在开改前统一外部依赖输入，明确 MaxKey 侧 redirect URI、client auth method、scope、userinfo claims、错误 key、主进程到 renderer 的结果 payload，避免后续代码实现时来回改接口。
- 验收标准：
  - [ ] `OIDC_*` 环境变量名称、用途和默认策略冻结。
  - [ ] redirect URI 明确为 `openwork://oidc/callback`，如 dev 例外则通过环境变量覆盖，不改本次默认值。
  - [ ] `mobilework:oidc:result` payload 口径冻结为 `{ ok, account?, error? }`。
  - [ ] 登录页使用的 i18n key 集合冻结，不在 UI 开发阶段临时改 key 名。
- 验证：
  - [ ] 方案文档和任务文档评审通过。
  - [ ] 与 MaxKey/运维对接人确认 redirect URI 与 client 配置可落地。
- 依赖：无
- 并行组：无
- 协调点：需要外部 IdP 管理员确认 redirect URI、client auth method、测试账号。
- 可能涉及的文件：
  - `apps/app/pr/mobilework-oidc-integration.md`
  - `apps/app/pr/mobilework-oidc-integration-tasks.md`
- 预估范围：XS
- 复杂度说明：不改代码，但决定后续实现边界，属于前置冻结任务。

## Task 02：新建主进程 OIDC 引擎

- 任务类型：实现
- 描述：新增 `apps/desktop/electron/mobilework/oidc.mjs`，承接 PKCE 生成、authorize URL 构建、外部浏览器拉起、code 换 token、userinfo 获取、session 构建、state/nonce 校验和 pending 登录态 TTL 清理。
- 验收标准：
  - [ ] `startOidcLogin()` 能构建合法 authorize URL，并通过 `shell.openExternal()` 打开浏览器。
  - [ ] `handleOidcCallback()` 能识别 `openwork://oidc/callback?code=...&state=...`，并严格校验 `state`。
  - [ ] `exchangeCodeForToken()` 以 PKCE 公共客户端方式交换（仅 `client_id` + `code_verifier`，无 `client_secret`）。
  - [ ] `fetchUserInfo()` 能从 userinfo 响应映射出方案文档规定的 claims。
  - [ ] `buildSession()` 产出的对象字段与方案文档一致，包含 `accessTokenExpiresAt` 和 `updatedAt`。
  - [ ] `pendingLogins` 具备超时清理能力，过期 state 会返回明确错误。
- 验证：
  - [ ] `pnpm --filter @openwork/desktop typecheck:electron`
  - [ ] 代码走查确认 token、client secret、code verifier 未暴露到 renderer。
- 依赖：01
- 并行组：无
- 协调点：若 `oidcSessionToAccount()` 放在本文件，需要与 Task 03 的 session/store 结构保持一致。
- 可能涉及的文件：
  - `apps/desktop/electron/mobilework/oidc.mjs`
- 预估范围：M
- 复杂度说明：这是本次改造的核心安全链路，涉及外部协议、网络请求、错误映射和会话模型。

## Task 03：扩展本地 session 持久化

- 任务类型：实现
- 描述：在 `store.mjs` 中扩展 `session.json` 结构，新增 `saveOidcSession()`，并让 `currentSession()` 能兼容历史密码会话和新 OIDC 会话，同时明确 OIDC 用户不写入 `accounts.json`。
- 验收标准：
  - [ ] `saveOidcSession(account, oidcSession)` 会写入 `{ account, oidc, savedAt }`。
  - [ ] 历史密码登录会话仍能通过 `currentSession()` 读取为 `{ account }`，不破坏现有逻辑。
  - [ ] OIDC 用户不会被追加到 `~/.mobilework/accounts.json`。
  - [ ] `logout()` 继续能清空整个会话文件，不遗留 `oidc` 数据。
  - [ ] 账户映射逻辑稳定复用现有 `accountId(username)` 规则。
- 验证：
  - [ ] `pnpm --filter @openwork/desktop typecheck:electron`
  - [ ] 人工检查 `store.mjs` 中 `saveSession()` / `currentSession()` / `logout()` 的兼容路径。
- 依赖：02
- 并行组：无
- 协调点：如果 `oidcSessionToAccount()` 放在 `store.mjs`，需与 Task 02 对齐字段命名。
- 可能涉及的文件：
  - `apps/desktop/electron/mobilework/store.mjs`
- 预估范围：S
- 复杂度说明：文件改动不大，但兼容性要求高，不能破坏现有密码登录会话恢复。

## Task 04：接入 IPC 与 OIDC 过期判定

- 任务类型：实现
- 描述：在 `ipc.mjs` 中引入 `oidc.mjs`，新增 `auth:oidc:start` action；同时扩展 `auth:current`，在恢复会话时检查 OIDC token 是否已过期，过期则清空 session 并返回 signed-out。
- 验收标准：
  - [ ] renderer 可通过 `auth:oidc:start` 发起桌面端 OIDC 登录。
  - [ ] `auth:current` 能识别 `session.oidc.accessTokenExpiresAt`，过期时执行 `store.logout()`。
  - [ ] 现有 `auth:login` / `auth:register` / `auth:logout` 路径行为不被改变。
  - [ ] OIDC 会话未过期时，仍走现有 `setActiveGitlabCreds()` / `ensureDoltIdentity()` 恢复流程。
- 验证：
  - [ ] `pnpm --filter @openwork/desktop typecheck:electron`
  - [ ] `pnpm test:sessions`
- 依赖：02,03
- 并行组：无
- 协调点：过期清理策略必须与产品确认一致，本次固定为“过期即要求重新登录”。
- 可能涉及的文件：
  - `apps/desktop/electron/mobilework/ipc.mjs`
- 预估范围：S
- 复杂度说明：逻辑简单，但它决定会话恢复路径，回归风险主要在现有密码登录链路。

## Task 05：主进程 deep-link 拦截与结果缓冲

- 任务类型：实现
- 描述：在 `main.mjs` 中对 `open-url`、`second-instance`、启动参数转发三条入口统一增加 OIDC 回调拦截逻辑；新增 `pendingOidcResult`、`queueOidcResult()`、`flushPendingOidcResult()`，确保冷启动和窗口未加载完成时不丢结果。
- 验收标准：
  - [ ] `openwork://oidc/callback` 在进入通用 `queueDeepLinks()` 之前就被 OIDC 专属逻辑拦截。
  - [ ] `open-url` 和 `second-instance` 两条系统事件路径都能处理 OIDC 回调。
  - [ ] 成功回调会执行 `handleOidcCallback()` -> `saveOidcSession()` -> `queueOidcResult({ ok: true, account })`。
  - [ ] 失败回调会发送 `{ ok: false, error }`，并且不会把错误 deep-link 再推入通用管道。
  - [ ] 窗口尚未 `did-finish-load` 时，OIDC 结果会先缓存在主进程，待页面加载后再 flush。
- 验证：
  - [ ] `pnpm --filter @openwork/desktop typecheck:electron`
  - [ ] Electron 开发态手工模拟 deep-link，验证窗口未加载完成时结果不会丢失。
- 依赖：02,03,04
- 并行组：无
- 协调点：需要复用现有 deep-link/登录回调管道，不能污染现有登录链路。
- 可能涉及的文件：
  - `apps/desktop/electron/main.mjs`
- 预估范围：M
- 复杂度说明：这是回调可靠性的关键任务，涉及跨平台事件入口和窗口生命周期时序。

## Task 06：preload 回调 replay 桥接

- 任务类型：实现
- 描述：在 `preload.mjs` 的 `__MOBILEWORK__` 桥接对象中新增 `onOidcResult()`，并在 preload 层维护 `pendingOidcResult` 与订阅者集合，保证 React 晚订阅时仍能接到最近一次结果。
- 验收标准：
  - [ ] `ipcRenderer.on("mobilework:oidc:result")` 收到事件后先缓存 payload。
  - [ ] `onOidcResult(callback)` 在首次订阅时会立即 replay pending payload。
  - [ ] 至少有一个订阅者消费 pending payload 后，缓存被清空，避免重复推送。
  - [ ] 取消订阅后不会继续收到后续事件。
  - [ ] 现有 `invoke()`、`seedance*` 桥接不受影响。
- 验证：
  - [ ] `pnpm --filter @openwork/desktop typecheck:electron`
  - [ ] 手工模拟 renderer 晚于主进程发事件的场景，确认 replay 生效。
- 依赖：05
- 并行组：无
- 协调点：`onOidcResult()` 的 Bridge 类型必须与 Task 07 完全一致。
- 可能涉及的文件：
  - `apps/desktop/electron/preload.mjs`
- 预估范围：S
- 复杂度说明：实现不大，但这是避免首帧丢回调的最后一道保险。

## Checkpoint A：完成 Task 01-06 后

- [ ] `pnpm --filter @openwork/desktop typecheck:electron` 通过。
- [ ] `auth:oidc:start` 可拉起浏览器。
- [ ] 主进程收到 `openwork://oidc/callback` 时能完成拦截、换 token、写 session、发结果。
- [ ] 冷启动/窗口未 ready 的场景下不会丢失 OIDC 回调结果。

## Task 07：renderer client 类型与桌面端 API 扩展

- 任务类型：实现
- 描述：在 `mobilework-client.ts` 中扩展 `MobileWorkAccount`、`OidcResult`、`Bridge` 类型，并新增 `loginWithOidc()`。Web / dev fallback 需要明确返回“仅桌面端可用”，不能误走 password login 分支。
- 验收标准：
  - [ ] `MobileWorkAccount` 仅增加 `email?` 和 `authType?`，不新增任何 token 字段。
  - [ ] `Bridge` 新增可选 `onOidcResult()` 定义。
  - [ ] `loginWithOidc()` 在桌面端通过 `b.invoke("auth:oidc:start")` 发起登录。
  - [ ] 无 bridge 时返回明确错误，不影响现有 Web / dev fallback 登录逻辑。
  - [ ] `currentAccount()` 和其他现有 API 签名不被破坏。
- 验证：
  - [ ] `pnpm typecheck`
- 依赖：04,06
- 并行组：无
- 协调点：与 Task 06 对齐 `onOidcResult()` 的 callback 参数结构。
- 可能涉及的文件：
  - `apps/app/src/react-app/domains/auth/mobilework-client.ts`
- 预估范围：S
- 复杂度说明：改动集中，但这是主进程协议进入 renderer 的唯一类型入口。

## Task 08：AuthProvider 增加 OIDC 状态机

- 任务类型：实现
- 描述：在 `auth-provider.tsx` 中引入 `loginWithOidc()`、`oidcWaiting`、`oidcError` 和 `onOidcResult()` 订阅逻辑，统一管理「浏览器已打开 -> 等待回调 -> 成功登录 / 错误提示」状态流。
- 验收标准：
  - [ ] `AuthContextValue` 暴露 `loginWithOidc()`、`oidcWaiting`、`oidcError`。
  - [ ] 调用 `loginWithOidc()` 成功后进入等待态，失败则直接返回错误。
  - [ ] 收到成功结果时更新 `account`、`status`，并写入 OIDC 登录审计日志。
  - [ ] 收到失败结果时退出等待态并展示 `oidcError`。
  - [ ] 原有 `fetchCurrentAccount()` 恢复逻辑和 `logout()` 行为保持可用。
- 验证：
  - [ ] `pnpm typecheck`
- 依赖：07
- 并行组：无
- 协调点：登录审计文案需要和产品确认是“登录成功”还是“OIDC 登录成功”。
- 可能涉及的文件：
  - `apps/app/src/react-app/domains/auth/auth-provider.tsx`
- 预估范围：S
- 复杂度说明：状态机不复杂，但直接决定 UI 等待态和登录成功跳转时机。

## Task 09：登录页改为 SSO 主入口

- 任务类型：实现
- 描述：在 `login-page.tsx` 中将主 CTA 改为 OIDC SSO，增加浏览器等待态和 OIDC 错误展示，同时保留现有密码登录入口但降级为折叠/次要入口。
- 验收标准：
  - [ ] 主按钮点击后调用 `auth.loginWithOidc()`，成功时进入“请在浏览器中完成登录...”等待态。
  - [ ] OIDC 错误与密码登录错误分开展示，不混用同一个状态来源。
  - [ ] 登录成功后仍复用现有 signed-in 自动跳转逻辑。
  - [ ] 密码登录仍可保留，但不再是默认视觉主路径。
  - [ ] 新增样式优先使用现有设计 token，不再引入新的品牌色硬编码。
- 验证：
  - [ ] `pnpm typecheck`
  - [ ] `pnpm dev` 下用 Electron 手工验证按钮等待态与自动跳转。
- 依赖：08,10
- 并行组：A
- 协调点：需要先冻结 i18n key；如果密码登录折叠交互未最终确认，先落最小可用方案。
- 可能涉及的文件：
  - `apps/app/src/react-app/domains/auth/login-page.tsx`
- 预估范围：M
- 复杂度说明：文件已有高保真视觉实现，改动虽集中在单文件，但对交互体验影响大。

## Task 10：补齐 10 语言 i18n key

- 任务类型：实现
- 描述：按方案文档补齐 OIDC 登录所需的 i18n key，覆盖 `zh`、`en`、`ja`、`fr`、`es`、`ru`、`th`、`pt-BR`、`vi`、`ca` 十种语言，保持 key 集合一致。
- 验收标准：
  - [ ] 所有 locale 文件都包含 `login.oidc_login`、`login.oidc_waiting`、错误 key、`login.password_login`。
  - [ ] 新增 key 命名与方案文档一致，不在实现中再发散命名。
  - [ ] 没有遗漏语言文件，运行时不会落到 undefined 文案。
- 验证：
  - [ ] `pnpm typecheck`
- 依赖：07
- 并行组：A
- 协调点：中文和英文文案需要先作为基准文本冻结，其他语言可先做占位翻译但不能缺 key。
- 可能涉及的文件：
  - `apps/app/src/i18n/locales/zh.ts`
  - `apps/app/src/i18n/locales/en.ts`
  - `apps/app/src/i18n/locales/ja.ts`
  - `apps/app/src/i18n/locales/fr.ts`
  - `apps/app/src/i18n/locales/es.ts`
  - `apps/app/src/i18n/locales/ru.ts`
  - `apps/app/src/i18n/locales/th.ts`
  - `apps/app/src/i18n/locales/pt-BR.ts`
  - `apps/app/src/i18n/locales/vi.ts`
  - `apps/app/src/i18n/locales/ca.ts`
- 预估范围：S
- 复杂度说明：逻辑低风险，但文件分散且容易漏改，需要一次性收齐。

## Checkpoint B：完成 Task 07-10 后

- [ ] `pnpm typecheck` 通过。
- [ ] 登录页主按钮已切换为 OIDC，点击后能进入等待态。
- [ ] renderer 可通过 `onOidcResult()` 收到并消费主进程回调结果。
- [ ] 所有新增文案 key 在 10 个 locale 中齐全。

## Task 11：增加自动化测试覆盖关键边界

- 任务类型：测试
- 描述：为本次新增链路补齐最少但关键的自动化覆盖，重点关注 PKCE、state 校验、session 兼容、过期处理、deep-link 结果缓冲/replay 等高风险边界。
- 验收标准：
  - [ ] `oidc.mjs` 有针对 PKCE helper、authorize URL、token exchange、userinfo、session build 的测试。
  - [ ] `store.mjs` 有针对 `saveOidcSession()` / `currentSession()` 兼容行为的测试。
  - [ ] `main.mjs` / `preload.mjs` 的结果缓冲与 replay 逻辑有可回归测试，或抽成可测 helper 后覆盖。
  - [ ] 至少覆盖 state 不匹配、pending login 过期、OIDC session 过期三类错误路径。
- 验证：
  - [ ] `pnpm exec node --test apps/desktop/electron/mobilework/*.test.mjs`
  - [ ] `pnpm typecheck`
  - [ ] `pnpm --filter @openwork/desktop typecheck:electron`
- 依赖：02-10
- 并行组：B
- 协调点：如果 `main.mjs` / `preload.mjs` 直接测成本过高，需要先抽纯函数 helper，再落测试。
- 可能涉及的文件：
  - `apps/desktop/electron/mobilework/oidc.test.mjs`
  - `apps/desktop/electron/mobilework/store.test.mjs`
  - `apps/desktop/electron/mobilework/` 下新增的缓冲/replay 测试文件
- 预估范围：M
- 复杂度说明：测试改动横跨主进程和桥接层，重点是把高风险时序问题沉淀为回归用例。

## Task 12：桌面端联调、回归与上线验收

- 任务类型：测试 / 验收
- 描述：在真实 Electron 环境完成 OIDC 全链路联调，验证正常路径、冷启动路径、过期路径和错误路径，并产出最终验收记录。
- 验收标准：
  - [ ] `pnpm dev` 启动后，点击 OIDC 登录可拉起外部浏览器并完成回调登录。
  - [ ] 应用尚未加载完成时触发回调，加载完成后仍能自动进入登录状态。
  - [ ] 将 `accessTokenExpiresAt` 人工置为过去时间后，重启应用会回到登录页。
  - [ ] 模拟 state 无效或网络错误时，登录页能显示 OIDC 错误提示。
  - [ ] 形成上线验收记录，至少包含环境变量说明、验证步骤、结果和已知限制。
- 验证：
  - [ ] `pnpm typecheck`
  - [ ] `pnpm test:health`
  - [ ] `pnpm test:sessions`
  - [ ] `pnpm dev`
- 依赖：11
- 并行组：无
- 协调点：必须在 Electron 桌面端验证，不能仅用 Vite Web 预览替代。
- 可能涉及的文件：
  - `apps/app/pr/mobilework-oidc-integration-tasks.md`
  - PR 描述、测试记录或验收附件
- 预估范围：S
- 复杂度说明：代码量不大，但这是最终放行关口，必须覆盖真实桌面时序。

---

## 7. 并行执行安排

- 串行主链路：01 -> 02 -> 03 -> 04 -> 05 -> 06 -> 07 -> 08
- 并行组 A：09 和 10 可以在 08 完成后并行，但前提是 i18n key 名称已冻结。
- 并行组 B：11 可以拆成两支并行执行。
- 并行组 B 1：`oidc.mjs` / `store.mjs` 相关测试。
- 并行组 B 2：`main.mjs` / `preload.mjs` 缓冲与 replay 测试。
- 最终关口：12 必须在所有代码与测试任务结束后串行执行。

## 8. 检查点与放行标准

### Checkpoint 1：主进程能力完成后

- [ ] `auth:oidc:start` 可稳定拉起浏览器。
- [ ] `openwork://oidc/callback` 能在主进程被专门拦截。
- [ ] 主进程写入的 `session.json` 已包含 `oidc` 结构。

### Checkpoint 2：前端接线完成后

- [ ] 登录页可进入等待态。
- [ ] `onOidcResult()` 可把登录结果送达 `AuthProvider`。
- [ ] 所有 locale key 齐全，未出现文案 fallback 缺失。

### Checkpoint 3：上线前

- [x] `pnpm typecheck` 通过。（test-engineer 独立复验 2026-07-06）
- [x] `pnpm --filter @openwork/desktop typecheck:electron` 通过。（test-engineer 独立复验 2026-07-06）
- [x] `pnpm test:health` 通过。（test-engineer 独立复验 2026-07-06）
- [x] `pnpm test:sessions` 通过。（test-engineer 独立复验 2026-07-06）
- [x] `pnpm exec node --test apps/desktop/electron/mobilework/*.test.mjs` 通过。（主代理复验 2026-07-06，62/62 pass）
- [x] `pnpm dev` 可启动到 Electron + Vite + CDP 暴露阶段。（主代理复验 2026-07-06，`DevTools listening on ws://127.0.0.1:9823/...`）
- [ ] Electron 手工验收四条路径通过：正常登录、冷启动回调、过期重登、错误提示。**← 阻塞：缺少 IdP 环境与桌面运行条件**
- [x] Task 11 自动化测试覆盖已落地：`oidc-pure.test.mjs` / `store.test.mjs` / `oidc-buffer.test.mjs`。

## 9. 风险与缓解措施

| 风险 | 影响 | 缓解措施 |
|---|---|---|
| deep-link 回调早于 renderer 订阅，导致登录结果丢失 | 高 | 主进程 + preload 双层缓冲与 replay，且加入冷启动专项验收 |
| dev 环境自定义协议注册不稳定 | 中 | 默认只保证 `openwork://` 正式路径；dev 通过 `OIDC_REDIRECT_URI` 明确覆盖，HTTP fallback 留到后续版本 |
| OIDC token 明文落盘到 `session.json` | 高 | 本次明确记录为已知风险；后续优先接 `safeStorage` 或系统密钥链 |
| 修改登录链路导致现有密码登录回归 | 中 | 保持 `auth:login` / `auth:register` / `auth:logout` 原逻辑不动，并跑 `pnpm test:sessions` |
| i18n key 分散在 10 个文件中，容易漏改 | 中 | 单独拆 Task 10，并在 Checkpoint 2 做集中校验 |

## 10. 建议实施顺序

1. 先完成 Task 01-06，把 OIDC 主进程链路与回调可靠性做扎实。
2. 再完成 Task 07-10，把 renderer、AuthProvider、登录页和 i18n 一次性接好。
3. 最后完成 Task 11-12，把关键时序问题沉淀成测试，再做 Electron 真机联调和上线验收。

按以上顺序执行，可以在不扩大范围的前提下，最短路径交付本次 OIDC 桌面端 MVP。

---

## 附录 A：Task 12 验收清单与执行记录

> 执行人：test-engineer | 日期：2026-07-06 | 角色：测试验收工程师

### A.1 验收清单（按四条路径分类）

#### 路径一：正常 OIDC 登录

| # | 验收项 | 验证步骤 | 预期结果 | 可否当前验证 | 阻塞条件 |
|---|---|---|---|---|---|
| N1 | OIDC 按钮为主入口 | 登录页加载，观察主按钮文案与样式 | 主按钮显示「统一身份认证登录」，渐变品牌色，密码登录为折叠次要入口 | ✅ 代码走查通过 | — |
| N2 | 点击触发浏览器打开 | 设置 OIDC_* 环境变量后 `pnpm dev`，点击 OIDC 按钮 | 系统默认浏览器打开 MaxKey authorize URL，按钮进入等待态「请在浏览器中完成登录...」 | ❌ 需桌面+IdP | 无 IdP 实例、无 OIDC_* 环境变量、无 Electron 桌面运行条件 |
| N3 | IdP 认证后回调 | 在浏览器中完成 MaxKey 登录 | 浏览器重定向到 `openwork://oidc/callback?code=...&state=...`，桌面端接收 | ❌ 需桌面+IdP | 同 N2 |
| N4 | 回调后自动登录 | 完成 N3 后观察桌面端 | 桌面端从等待态自动跳转到已登录状态（/product-select 或来源页），account 包含 username/displayName/email | ❌ 需桌面+IdP | 同 N2 |
| N5 | 登录审计记录 | 登录成功后查看登录审计 | 审计日志包含「用户 {username} OIDC 登录成功」 | ❌ 需桌面+IdP | 同 N2 |
| N6 | token 仅在主进程 | 登录后检查 `~/.mobilework/session.json` | session.json 包含 `oidc.accessToken/refreshToken/idToken`，renderer 侧 `account` 不含 token 字段 | ❌ 需桌面+IdP | 同 N2 |
| N7 | OIDC 用户不写入 accounts.json | 登录后检查 `~/.mobilework/accounts.json` | accounts.json 不包含 OIDC 用户条目 | ❌ 需桌面+IdP | 同 N2 |

#### 路径二：冷启动回调（窗口未加载完成时触发回调）

| # | 验收项 | 验证步骤 | 预期结果 | 可否当前验证 | 阻塞条件 |
|---|---|---|---|---|---|
| C1 | 主进程缓冲 | 桌面端未启动时，系统触发 `openwork://oidc/callback?code=...&state=...` | 主进程 `pendingOidcResult` 缓存结果，不丢失 | ❌ 需桌面+IdP | 需桌面运行 + 协议注册 |
| C2 | did-finish-load flush | 窗口加载完成后，`flushPendingOidcResult()` 发送结果 | renderer 收到 `mobilework:oidc:result` 事件 | ❌ 需桌面+IdP | 同 C1 |
| C3 | preload replay | renderer AuthProvider 晚于事件订阅 | `onOidcResult()` 首次订阅时立即 replay pending payload | ✅ 代码走查通过 | — |
| C4 | 端到端冷启动 | 从头触发：关闭应用 → 浏览器回调 → 应用启动 → 自动登录 | 加载完成后自动进入已登录状态，无需手动操作 | ❌ 需桌面+IdP | 同 C1 |

#### 路径三：过期重登

| # | 验收项 | 验证步骤 | 预期结果 | 可否当前验证 | 阻塞条件 |
|---|---|---|---|---|---|
| E1 | 过期检测 | 人工将 `~/.mobilework/session.json` 中 `oidc.accessTokenExpiresAt` 改为过去时间 | 重启应用后 `auth:current` 检测过期 → 执行 `store.logout()` → 返回 `{ account: null }` | ✅ 代码走查通过 | — |
| E2 | 过期后回登录页 | 完成 E1 后观察 UI | UI 回到登录页，显示 OIDC 登录按钮 | ❌ 需桌面运行 | 需 Electron 桌面运行 |
| E3 | 重新 OIDC 登录 | 过期后在登录页重新点击 OIDC 登录 | 可正常完成新一轮 OIDC 登录，旧 pending state 已清理 | ❌ 需桌面+IdP | 同 N2 |
| E4 | 密码会话不受影响 | 密码登录用户重启应用 | 密码会话正常恢复，不触发 OIDC 过期逻辑 | ✅ 代码走查通过 | — |

#### 路径四：错误提示

| # | 验收项 | 验证步骤 | 预期结果 | 可否当前验证 | 阻塞条件 |
|---|---|---|---|---|---|
| F1 | state 不匹配 | 构造 `openwork://oidc/callback?code=x&state=invalid` | 登录页显示「登录状态无效，请重试」(`oidc_error_state`) | ✅ 代码走查通过（oidc.mjs L196-198 + auth-provider resolveOidcError） | — |
| F2 | pending login 过期 | 发起登录后等待 >5 分钟再回调 | 返回「登录状态无效，请重试」，pendingLogins TTL 已清理 | ✅ 代码走查通过（oidc.mjs L200-203） | — |
| F3 | token 交换失败 | 模拟 token endpoint 返回错误 | 登录页显示「令牌交换失败」(`oidc_error_exchange`) | ✅ 代码走查通过（oidc.mjs L272-277 + resolveOidcError） | — |
| F4 | userinfo 获取失败 | 模拟 userinfo endpoint 不可达 | 登录页显示「获取用户信息失败」(`oidc_error_userinfo`) | ✅ 代码走查通过（oidc.mjs L295-308 + resolveOidcError） | — |
| F5 | 网络错误 | 模拟 IdP 不可达（断网/错误 URL） | 登录页显示「无法连接认证服务」(`oidc_error_network`) | ✅ 代码走查通过（exchangeCodeForToken catch + resolveOidcError） | — |
| F6 | IdP 返回 error | 回调 URL 包含 `?error=access_denied` | 登录页显示 IdP 错误描述 | ✅ 代码走查通过（oidc.mjs L183-185） | — |
| F7 | OIDC 未配置 | 未设置 OIDC_* 环境变量点击登录 | 返回「OIDC 尚未配置」错误提示 | ✅ 代码走查通过（oidc.mjs L119-124） | — |
| F8 | 错误与密码错误分离 | OIDC 错误和密码登录错误使用不同状态源 | `oidcError` 和 `passwordError` 独立 state，不混用 | ✅ 代码走查通过（login-page.tsx 独立 state） | — |
| F9 | 错误后可重试 | 错误后再次点击 OIDC 登录 | `oidcError` 被清除，可重新发起登录 | ✅ 代码走查通过（auth-provider loginWithOidc 先 setOidcError(null)） | — |

### A.2 当前已验证项（test-engineer 独立执行）

| 验证项 | 命令/方法 | 结果 | 日期 |
|---|---|---|---|
| Electron 主进程类型检查 | `pnpm --filter @openwork/desktop typecheck:electron` | ✅ PASS | 2026-07-06 |
| Renderer 类型检查 | `pnpm typecheck` | ✅ PASS | 2026-07-06 |
| Session 回归测试 | `pnpm test:sessions` | ✅ PASS | 2026-07-06 |
| 健康检查 | `pnpm test:health` | ✅ PASS | 2026-07-06 |
| i18n key 覆盖检查 | grep 10 locale × 7 key | ✅ 70/70 全覆盖 | 2026-07-06 |
| oidc.mjs 代码走查 | 逐函数审查 PKCE/state/token/userinfo/session/TTL | ✅ 所有验收标准在代码层面满足 | 2026-07-06 |
| store.mjs 代码走查 | saveOidcSession/currentSession/logout 兼容性 | ✅ 向后兼容旧密码会话 | 2026-07-06 |
| ipc.mjs 代码走查 | auth:oidc:start + auth:current 过期检测 | ✅ 现有 auth 路径不受影响 | 2026-07-06 |
| main.mjs 代码走查 | open-url/second-instance/启动参数三入口 + 缓冲/flush | ✅ OIDC 拦截在通用 deep-link 之前 | 2026-07-06 |
| preload.mjs 代码走查 | onOidcResult + pending replay + unsubscribe | ✅ 双层缓冲完整 | 2026-07-06 |
| mobilework-client.ts 代码走查 | 类型扩展 + loginWithOidc + Web fallback | ✅ Web 模式返回明确错误 | 2026-07-06 |
| auth-provider.tsx 代码走查 | 状态机 + 错误映射 + 审计日志 | ✅ | 2026-07-06 |
| login-page.tsx 代码走查 | OIDC 主按钮 + 等待态 + 密码降级 + token 使用 | ✅ 使用 var(--mw-*) token | 2026-07-06 |

### A.3 未验证项（阻塞清单）

| 未验证项 | 阻塞原因 | 所需环境/条件 |
|---|---|---|
| N2-N7 正常 OIDC 登录全链路 | 无 IdP 实例、无 OIDC_* 环境变量、无 Electron 桌面运行条件 | MaxKey IdP 实例 + OIDC_BASE_URL/CLIENT_ID/CLIENT_SECRET 环境变量 + Electron 桌面 `pnpm dev` |
| C1-C2/C4 冷启动回调端到端 | 需桌面运行 + 协议注册 + IdP | 同上 + `openwork://` 协议已注册到 OS |
| E2-E3 过期重登真机验证 | 需 Electron 桌面运行 + session.json 人工修改 | Electron 桌面 + 已有 OIDC session.json |
| F1-F7 错误路径真机验证 | 代码走查通过但未在真实 Electron 中触发 | Electron 桌面 + 可模拟错误回调的测试手段 |

### A.4 阻塞条件与所需环境

1. **MaxKey IdP 实例**：需要可访问的 MaxKey 服务，已注册 `openwork://oidc/callback` redirect URI，已创建 test client（client_id，client_secret 配置为 NULL -- PKCE 公共客户端）
2. **OIDC 环境变量**：`OIDC_BASE_URL`、`OIDC_CLIENT_ID`、`OIDC_REDIRECT_URI`、`OIDC_SCOPE`（PKCE 公共客户端，无需 `client_secret`）
3. **Electron 桌面运行环境**：当前已确认 `pnpm dev` 可启动到 Electron + Vite + CDP 暴露阶段；仍需具备可操作 GUI / 浏览器回调条件完成人工联调
4. **协议注册**：`openwork://` scheme 需在目标 OS 注册（`app.setAsDefaultProtocolClient`）

### A.5 风险结论

| 风险项 | 等级 | 说明 |
|---|---|---|
| 真机 OIDC 端到端未验证 | **高** | 所有正常路径、冷启动、过期、错误路径仅在代码走查层面确认，未在真实 Electron + IdP 环境验证 |
| token 明文落盘 | 中（已知风险） | `session.json` 中 OIDC token 明文存储，方案文档已记录为已知限制，后续接 safeStorage |
| nonce 校验为 best-effort | 低 | `oidc.mjs` L219-221 注释说明 nonce 校验降级为 best-effort，MaxKey 可能不返回 nonce claim |
| dev 环境协议注册 | 中 | 未打包时 `app.setAsDefaultProtocolClient` 可能不生效，需在打包后或手动注册验证 |

### A.6 对是否可以进入人工联调阶段的结论

**结论：有条件地可以进入人工联调准备阶段，但不具备完成条件。**

**理由：**
- Task 02-10 的代码实现已完成，4 项基础验证命令全部通过，代码走查确认实现覆盖了方案文档的所有验收标准。
- Task 11 自动化测试已补齐并通过：`oidc-pure.test.mjs`、`store.test.mjs`、`oidc-buffer.test.mjs`，主代理复验 `pnpm exec node --test apps/desktop/electron/mobilework/*.test.mjs` 为 62/62 pass。
- 登录页 UI、i18n、AuthProvider 状态机、主进程 OIDC 引擎、deep-link 拦截、preload replay 的代码结构完整且正确。
- **当前仍有一个阻塞项：**
  1. **缺少 IdP 环境** — 无 MaxKey 实例和 OIDC_* 环境变量，无法执行任何真机验收路径。
- **建议放行口径：**
  - 当前可以进入人工联调准备阶段：准备 IdP、环境变量和协议注册条件。
  - 在 IdP 环境就绪后，一次性执行四条路径真机验收。
  - 若 IdP 环境短期内无法就绪，当前代码已具备继续评审/提测的自动化与静态验证基础，但不能宣称 OIDC 真机链路已验收通过。
