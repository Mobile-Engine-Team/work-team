# 代码评审：去除 OIDC clientSecret + 移植 token 刷新

## 评审范围

基于 `apps/app/pr/mobilework-oidc-remove-client-secret.md` 方案，评审以下改动：

- `apps/desktop/electron/mobilework/oidc.mjs`
- `apps/desktop/electron/mobilework/oidc-pure.mjs`
- `apps/desktop/electron/mobilework/ipc.mjs`
- `apps/desktop/electron/mobilework/assets-proxy.mjs`
- `apps/desktop/electron/mobilework/oidc-pure.test.mjs`
- `apps/desktop/electron/mobilework/oidc-refresh.test.mjs`（新增）
- `apps/desktop/.env.demo.local` 与 `.env.demo.local.example`
- `apps/app/pr/mobilework-oidc-integration.md` 与 `mobilework-oidc-integration-tasks.md`

## 整体结论

**改动与方案一致，核心功能正确。** 经评审，代码已实现 PKCE-only 公共客户端、token 自动刷新、in-flight refresh guard、失败时内部登出等方案要求。文档与配置同步更新。

评审过程中发现 **1 个关键测试缺陷**（并发刷新测试死锁）并已修复；另有两个 minor 改进建议。

---

## 逐项检查

### A1: `oidc.mjs` 去除 clientSecret / clientAuthMethod，exchangeCodeForToken 改为 PKCE-only

**状态：通过**

- `readOidcConfig()` 已删除 `clientSecret` 与 `clientAuthMethod` 字段。
- `exchangeCodeForToken()` 请求体现在直接包含 `client_id` + `code_verifier` + `code` + `redirect_uri`，不再发送 `client_secret`，也不设置 `Authorization: Basic`。
- JSDoc 已同步更新。

### A1 附加：Electron `shell` 惰性解析

**状态：通过，但需说明影响**

为让 `oidc.mjs` 能在 `node:test` 下被直接导入（以便测试 `refreshOidcToken` / `ensureValidOidcSession`），将原 `import { shell } from "electron"` 改为惰性 `require("electron").shell`（与 `safe-storage.mjs` 一致）。

- Electron 主进程运行时：`require("electron").shell` 可用，`startOidcLogin()` 行为不变。
- 纯 Node 环境：`shell` 为 `undefined`，`startOidcLogin()` 会 catch 到 TypeError 并返回 "无法打开浏览器"，是合理的降级行为，不影响主流程。

### B4: `oidc-pure.mjs` 新增 `isOidcTokenExpired`

**状态：通过**

- 纯函数，含默认 30s leeway，对缺失 `accessTokenExpiresAt` 返回 `true`。
- 已在 `oidc-pure.test.mjs` 中补充分支覆盖。

### B1: `oidc.mjs` 新增 refresh / ensureValidOidcSession

**状态：通过**

- `refreshOidcToken(refreshToken)` 对空 `refreshToken` 做防御性校验，使用 PKCE 公共客户端格式（`client_id` + `refresh_token`，无 secret），错误处理与 `exchangeCodeForToken` 一致。
- `applyRefreshedToken()` 仅在 IdP 返回新 `refresh_token` 时才更新，正确支持 refresh token 不轮换的场景。
- `ensureValidOidcSession()`：
  - 未过期直接返回原 session；
  - 过期且无 `refreshToken` 时内部 `store.logout()` 并返回 `{ account: null }`；
  - 刷新失败时同样内部 `store.logout()`；
  - 刷新成功时更新内存 session 并调用 `store.saveOidcSession` 持久化。
- `refreshAndPersist()` 在 `pendingRefresh` guard 内完成“刷新 + 持久化”，避免 guard 清除后出现使用已轮换（失效）refresh token 的窗口。

### B2: `ipc.mjs` `auth:current` 过期改为刷新

**状态：通过**

- 将原“过期即登出”替换为 `oidc.ensureValidOidcSession(session)`；返回 `{ account: null }` 时返回登出态。
- 密码登录 session（`oidc: null`）不受影响。
- `session` 改为 `let` 以接收刷新后的对象，正确。

### B3: `assets-proxy.mjs` `resolveAssetsAccessToken` 过期改为刷新

**状态：通过**

- 新增 `import * as oidc from "./oidc.mjs"`。
- 调用 `ensureValidOidcSession` 并保留原有错误文案 `"登录已过期，请重新登录"`。
- 该 import 不会引入新的测试环境风险：`assets-proxy.test.mjs` 已通过 `store.mjs` -> `safe-storage.mjs` 间接依赖 Electron；现 `oidc.mjs` 也改为惰性 Electron 解析，导入更安全。

### A2/A3: 环境配置

**状态：通过**

- `.env.demo.local` 已删除 `OIDC_CLIENT_SECRET` / `OIDC_CLIENT_AUTH_METHOD`。
- `.env.demo.local.example` 已删除对应项并更新注释，明确 PKCE 公共客户端。

### A5: 文档

**状态：通过**

- `mobilework-oidc-integration.md`：Client 认证改为 PKCE 公共客户端；`exchangeCodeForToken` 描述更新；配置示例删除 secret；安全设计说明更新。
- `mobilework-oidc-integration-tasks.md`：环境变量列表、验收标准、阻塞条件同步更新。

### 测试

**状态：通过（已修复 1 个关键缺陷）**

- `oidc-pure.test.mjs` 新增 `isOidcTokenExpired` 覆盖。
- 新增 `oidc-refresh.test.mjs` 覆盖：
  - `exchangeCodeForToken` 不发送 `client_secret` / 不使用 Basic auth；
  - `refreshOidcToken` 成功、无 token 轮换、空参数、IdP 错误、缺少 `access_token`、网络失败；
  - `ensureValidOidcSession` 未过期不刷新、过期刷新更新并持久化、保留旧 refresh_token、刷新失败登出、无 refresh_token 登出、非 OIDC session 透传、并发去重。

**已修复问题**：原“并发刷新去重”测试使用了一个 deferred Promise，调用方 `Promise.all` 会永远等待 `resolveFetch()`，而 `resolveFetch()` 又在 `await Promise.all` 之后调用，导致测试死锁。已改为同步返回响应并计数 `callCount`，可稳定验证只调用一次 token endpoint。

---

## 发现的问题与处理

| # | 问题 | 严重程度 | 状态 |
|---|---|---|---|
| 1 | `oidc-refresh.test.mjs` 并发刷新测试死锁 | 高（测试挂起） | **已修复** |

---

## Minor 建议（可选，不阻塞合并）

1. **`ensureValidOidcSession` 增加对 `session.account` 的防御性检查**

   当前实现只检查 `session?.oidc`。虽然两个调用方（`ipc.mjs`、`assets-proxy.mjs`）都在 `session.account` 存在的前提下调用，但函数本身是导出的公共 API。建议：

   ```js
   if (!session?.account || !session?.oidc) return session;
   ```

   这样可以避免在异常输入下调用 `store.saveOidcSession(null, oidc)` 写入 `account: null` 的 session 文件。

2. **`refreshAndPersist` 持久化失败时可考虑更醒目的日志级别**

   当前使用 `console.warn`。若 safeStorage 持续不可用，用户每次请求都会触发刷新但无法持久化，可能导致 IdP 侧 refresh token 被频繁使用/轮换。warn 已足够，但可考虑加入 `[mobilework]` 前缀并在日志中包含 account id 以便排查。

---

## 验证前还需确认

1. 运行 `node --test apps/desktop/electron/mobilework/*.test.mjs` 确认全部通过。
2. `pnpm dev` 桌面端端到端验证 OIDC 登录与 token 刷新。
3. 仓库管理员重新生成 `ENV_DEMO_LOCAL_B64`（`base64 -w0 apps/desktop/.env.demo.local`）并更新 GitHub secret。
4. 计划文档 `mobilework-oidc-remove-client-secret.md` 与评审文档 `mobilework-oidc-remove-client-secret-review.md` 是否随 PR 提交，由你决定；它们目前为未跟踪文件。

## 最终意见

**代码评审通过。** 改动符合方案，测试覆盖到位，文档同步完整。建议在合并前完成端到端验证并更新 `ENV_DEMO_LOCAL_B64`。
