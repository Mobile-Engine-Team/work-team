# OIDC 登录卡死整改方案：IdP 退出后无法重新登录

## 背景

OIDC 登录过程中存在两个关联问题：

1. **浏览器侧**：在 IdP（MaxKey）浏览器页面点「退出登录」（清除浏览器登录信息）后，再在登录页面点登录，浏览器直接报错「登录状态无效，请重新登录」。期望此时应显示 IdP 的登录操作页面（输入账号密码），而不是直接报错终止流程。
2. **端侧**：在问题 1 的状态下切回端侧应用，一直显示「登录中」，按钮被禁用，无法重新发起登录。

## OIDC 登录流程概要

1. 端侧点「立即登录」→ 渲染进程 `loginWithOidc`（auth-provider.tsx:172）→ IPC `auth:oidc:start`（mobilework-client.ts:361）→ 主进程 `oidc.startOidcLogin`（oidc.mjs:279）。
2. `startOidcLogin` 生成 `state`/`nonce`/`codeVerifier`，存入内存 `pendingLogins`（TTL 5 分钟，oidc.mjs:108），启动 loopback 回调服务 `http://127.0.0.1:1456/callback`（`startLoopbackCallbackServer`，oidc.mjs:151），`shell.openExternal` 打开系统浏览器到 IdP authorize URL。
3. 返回 `{ ok: true }` 后渲染进程 `setOidcWaiting(true)`（auth-provider.tsx:176），按钮锁定显示「登录中」（login-page.tsx:250、278）。
4. 用户在浏览器完成 IdP 登录 → IdP 重定向回 loopback callback（带 `code`+`state`）→ `finalizeOidcLogin`（oidc.mjs:126）交换 token、拉取 userinfo、构建 session。
5. 结果经 `emitLoginResult`（oidc.mjs:81）→ `loginResultHandler`（main.mjs:1501）→ `queueOidcResult`（main.mjs:1458）→ IPC `mobilework:oidc:result` → preload 转发（preload.mjs:14）→ 渲染进程 `subscribeOidcResult`（auth-provider.tsx:140）→ `setOidcWaiting(false)`。

## 根因定位

### 问题 1：loopback 回调服务对无效请求「一刀切」终止流程

`startLoopbackCallbackServer`（oidc.mjs:171-263）对任何打到 `/callback` 的请求，只要不是合法授权回调，都执行 `cleanup()`（关闭 server）+ `rejectResult()`（reject 整个 callbackPromise）：

- **oidc.mjs:193-199**：`state` 不匹配/缺失 → 浏览器返回「登录状态无效，请重新登录」+ 关闭 server + reject。
- **oidc.mjs:201-209**：pending 过期 → 同上。
- **oidc.mjs:211-217**：缺少 `code` → 返回「缺少授权码」+ 关闭 server + reject。

当用户在 IdP 浏览器页面点「退出登录」后，IdP 的退出/重定向流程会把浏览器打回 `redirect_uri`（`http://127.0.0.1:1456/callback`）。这次请求不是合法授权回调（不带 `code`，或 `state` 已失效/不匹配）。loopback server 收到后立即返回「登录状态无效」并**关闭自己、reject 流程**。此后即使用户在 IdP 重新登录，IdP 再重定向回 callback 时 server 已关闭；且旧的 authorize 上下文已被 IdP 清除，无法形成有效回调。

**核心问题**：loopback server 无法区分「合法授权回调」与「IdP 退出/噪声重定向」，对后者也直接终结流程，缺少「忽略无效请求、继续等待」的容错。

### 问题 2：进行中的登录无法取消，oidcWaiting 锁死按钮

`oidcWaiting` 一旦置 `true`，只有收到 OIDC result 才会 `setOidcWaiting(false)`（auth-provider.tsx:141）。而：

1. **loopback server 最长 pending 5 分钟**（`PENDING_LOGIN_TTL_MS`，oidc.mjs:108、L249）。当 IdP 退出后未重定向回 callback（authorize 上下文已丢，重登也不会回调）时，server 一直等待到超时，期间按钮 `disabled={auth.oidcWaiting}`（login-page.tsx:250），用户无法重新登录。
2. **无取消机制**：`startOidcLogin` 的 `loopbackServer` 是局部变量（oidc.mjs:314），模块外无法引用/关闭；`pendingLogins` 也无法被外部清理。渲染进程没有「取消当前登录」的 API，UI 也没有取消按钮。
3. **重入端口冲突**：即便 `oidcWaiting` 被重置，旧 server 若未完全释放端口 1456（`server.close()` 异步），重新点登录时 `startLoopbackCallbackServer` 会 `EADDRINUSE` 失败（oidc.mjs:318-324），返回 `{ ok: false }`，仍然无法登录。

> 注：问题 1 中「报错」与问题 2 中「一直登录中」对应两种 IdP 行为子场景——IdP 退出重定向回 callback 时走 reject 路径（报错），IdP 退出后未重定向回 callback 时 server 一直 pending（一直登录中）。两者共同根源是「进行中的 OIDC 登录无法被取消/重置，loopback server 生命周期与渲染进程状态耦合不当」。

## 整改方案

### 改动 1：loopback server 收到无效请求时直接进入 IdP 登录页（oidc.mjs）

将 oidc.mjs:193-217 中「state 不匹配/缺失」「缺少 code」两个分支，改为**不返回本机提示页、不关闭 server、不 reject 当前登录流程**，而是在同一个 loopback server 内生成一轮新的 OIDC authorize 请求，并对浏览器返回 `302 Location: <new authorizeUrl>`，让浏览器直接进入 IdP 登录页。

- `state` 不匹配/缺 `code`：删除旧 pending state，生成新的 `state`/`nonce`/`codeVerifier`/`codeChallenge`，写入 `pendingLogins`，更新当前 server 期望的 state，对浏览器 302 到新的 authorize URL。
- 新的 authorize URL 仍使用当前 OIDC 配置的 `client_id`、`redirect_uri`、`scope`、PKCE 参数；为满足浏览器端失败后直接进入登录页，应附加 `prompt=login`（若 MaxKey 不支持该标准参数，则使用 MaxKey 等效的强制登录参数），避免 IdP 复用残留 SSO 状态。
- 仅保留三条终止路径：合法回调成功（oidc.mjs:219-227）、IdP 显式 `error`（oidc.mjs:185-191，如 access_denied，用户主动拒绝）、超时（oidc.mjs:249-253）。
- `pending` 过期分支（oidc.mjs:201-209）保留终止（属正常超时，state 已失效无继续等待意义），但确保 `pendingLogins` 清理干净。

为避免重复代码，建议抽出 `createPendingOidcLogin()` 和 `buildAuthorizeUrl(pending)` 两个小 helper，供 `startOidcLogin` 初始登录和无效回调重试共同使用。`startLoopbackCallbackServer(expectedState)` 需要改成持有可变的当前 state，例如闭包变量 `expectedState = initialState`，无效回调重试时同步更新。

效果：IdP 退出产生的噪声重定向不再误杀流程；浏览器不会停在本机错误页，而是直接回到 IdP 登录操作页面。

### 改动 2：主进程支持取消进行中的登录（oidc.mjs + ipc.mjs）

**oidc.mjs**：

- 新增模块级引用 `activeOidcLogin`（保存当前 `{ state, cancel }`）。
- `startLoopbackCallbackServer` 返回值扩展 `cancel()`：内部 `cleanup()` + `rejectResult(new Error("OIDC_LOGIN_CANCELLED"))`。`cleanup`/`rejectResult` 均幂等（`closed` 守卫 + promise 单次 settle），对已结束流程安全。
- 新增导出 `cancelOidcLogin()`：若存在活跃 server，调用其 `cancel()`，清理对应 `pendingLogins`，置空 `activeOidcLogin`。
- `startOidcLogin` 开头先调用 `cancelOidcLogin()`（关闭旧 server、释放端口、清理旧 state），再启动新一轮——同时解决端口冲突。
- 流程结束（成功/reject/超时/取消）后在 callbackPromise 的 `finally` 中置空 `activeOidcLogin`。

**ipc.mjs**：新增 `case "auth:oidc:cancel"` → `oidc.cancelOidcLogin()`。

取消会走 oidc.mjs:339-343 的 `.catch` → `emitLoginResult({ ok: false, error: "OIDC_LOGIN_CANCELLED" })`。在 auth-provider 的 `resolveOidcError`（auth-provider.tsx:43-69）中识别该标记，`return null`（不显示错误），仅 `setOidcWaiting(false)`。

### 改动 3：渲染进程允许重新发起登录（auth-provider.tsx + login-page.tsx + mobilework-client.ts + preload.mjs）

- **mobilework-client.ts / preload.mjs**：暴露 `cancelOidcLogin()` → IPC `auth:oidc:cancel`。
- **auth-provider.tsx**：
  - `loginWithOidc` 开头，若 `oidcWaiting` 为 true，先 `await cancelOidcLogin()` 再 `startOidcLogin`。
  - 新增 `cancelOidc` 方法供 UI 调用（`setOidcWaiting(false)` + `setOidcError(null)` + 调用 `cancelOidcLogin`）。
  - `resolveOidcError` 识别 `OIDC_LOGIN_CANCELLED` 标记，返回 `null` 不显示错误。
  - `AuthContextValue` 类型增加 `cancelOidc`。
- **login-page.tsx**：按钮在 `oidcWaiting` 时不再 `disabled`，改为点击即「取消并重新发起」（`handleLogin` 内部处理）；或保留 disabled 但旁边加「取消」按钮调用 `auth.cancelOidc()` 后恢复为「立即登录」。

### 改动 4：保留 5 分钟登录时长

- `PENDING_LOGIN_TTL_MS` 继续保持 5 分钟，不做缩短。
- 无效回调触发的浏览器端重试应复用同一轮 5 分钟登录窗口，不额外延长总等待时间；端侧主动重新发起登录时才开启新的 5 分钟窗口。

## 涉及文件清单

| 文件 | 改动 |
|------|------|
| `apps/desktop/electron/mobilework/oidc.mjs` | 改动 1（无效请求重新生成 authorize 并 302 到 IdP 登录页）、改动 2（`cancelOidcLogin` + `startOidcLogin` 重入清理）、改动 4（保留 5 分钟时长） |
| `apps/desktop/electron/mobilework/ipc.mjs` | 改动 2（`auth:oidc:cancel` action） |
| `apps/desktop/electron/preload.mjs` | 改动 3（暴露 `cancelOidcLogin`） |
| `apps/app/src/react-app/domains/auth/mobilework-client.ts` | 改动 3（`cancelOidcLogin` 封装） |
| `apps/app/src/react-app/domains/auth/auth-provider.tsx` | 改动 3（`loginWithOidc` 先取消、`cancelOidc` 方法、`resolveOidcError` 识别取消标记） |
| `apps/app/src/react-app/domains/auth/login-page.tsx` | 改动 3（oidcWaiting 时可重新点击/加取消按钮） |

## 验证方法

1. **问题 1 复现 + 验证**：`pnpm dev` 启动端侧，点登录打开 IdP → 在 IdP 点退出 → 期望 loopback server 不再报「登录状态无效」终止流程，浏览器被 302 到新的 IdP authorize/login 页面，可直接进行登录操作。
2. **问题 2 复现 + 验证**：上一步后切回端侧，点「取消」或直接再点「立即登录」→ 期望 `oidcWaiting` 立即重置，重新打开 IdP authorize 发起全新登录，端口不冲突。
3. **回归**：正常 SSO 免登流程、IdP 登录页输入账号密码流程、access_denied 拒绝授权流程、超时流程均不受影响。
4. 跑现有测试 `apps/desktop/electron/mobilework/oidc-buffer.test.mjs` 及 oidc 相关 test，补充 `cancelOidcLogin` 单测。

## 风险与权衡

- **改动 1 自动重试**：理论上若 IdP 持续产生无效回调，浏览器可能进入 authorize 重试循环。实现时应限制同一登录窗口内的自动重试次数（建议 1 次），超过后终止并下发失败结果，避免无限 302。
- **取消标记走 emitLoginResult**：取消会触发一次 `{ ok: false }` 结果下发。需在 `resolveOidcError` 中识别并静默，避免显示「登录失败」误报。
- **端口释放时序**：`server.close()` 异步，`startOidcLogin` 开头先 `cancelOidcLogin()` 后立即 `listen` 可能仍有 `EADDRINUSE` 窗口。必要时在 `startLoopbackCallbackServer` 的 `onServerError` 中对 `EADDRINUSE` 做短重试，或显式 `server.closeAllConnections()` 后再 close。
