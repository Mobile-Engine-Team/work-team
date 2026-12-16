# 方案：去除 OIDC clientSecret + 移植 token 刷新

> 参考实现：`/home/liu-huimin/data/code/oidc-demo/mobile-coder-demo.mjs`（PKCE-only 公共客户端，无 `client_secret`，MaxKey app client_secret 配置为 NULL）。
>
> 当前桌面端在 PKCE 基础上额外发送 `client_secret`（支持 `client_secret_post` / `client_secret_basic` 两种方式），且 token 过期时强制登出而非刷新。本方案将桌面端登录改为与 demo 一致的 **PKCE-only 公共客户端**，并补齐 **token 刷新** 能力。

## 范围界定

`clientSecret` 的使用**仅限于桌面端 MaxKey 登录流程**。以下实现属**独立流程，不在本次改动范围**：

- EE 侧服务端组织级 SSO（不在本仓库内，基于 Better-Auth 的服务端 OIDC 配置）。
- Google Workspace OAuth 连接器（`apps/server/src/extensions/google-workspace.ts`）。
- Lark / GSC 等技能脚本（`apps/desktop/resources/presets/skills/...`）。

## A 部分 — 去除 clientSecret（核心需求）

### A1. `apps/desktop/electron/mobilework/oidc.mjs`

- **`readOidcConfig()`（35-51 行）**：从返回的 config 对象中删除 `clientSecret`（40 行）与 `clientAuthMethod`（41-45 行）两个字段。
- **`exchangeCodeForToken()`（402-449 行）**：删除整个 `client_secret_basic` / `client_secret_post` 分支（411-422 行）。改为在初始 `URLSearchParams` 中直接设置 `client_id`（对齐 demo 194-198 行 —— 纯 PKCE 公共客户端），headers 仅保留 `Content-Type`。
- **JSDoc（395-400 行）**：去掉对两种认证方式的描述（397 行）。

### A2. `apps/desktop/.env.demo.local`（6-7 行）

删除 `OIDC_CLIENT_SECRET=...` 与 `OIDC_CLIENT_AUTH_METHOD=...` 两行。

### A3. `apps/desktop/.env.demo.local.example`（20-21 行）

删除同样的两行；更新 OIDC 注释块（13-17 行），注明为 PKCE 公共客户端（无需 secret）。

### A4. CI / 仓库 Secret（运维步骤，需你手动执行）

`build-desktop-release.yml` 当前只校验 `OIDC_BASE_URL` + `OIDC_CLIENT_ID`，**无需改代码**、构建不会因移除 secret 而失败。

但依据 `AGENTS.md`：修改 `.env.demo.local` 后，**必须**重新生成 `ENV_DEMO_LOCAL_B64` 仓库 secret（`base64 -w0 apps/desktop/.env.demo.local`），否则打包出的安装包在重新生成前仍会带上旧的 secret 值。（GitHub secret 无法由我设置。）

### A5. 文档更新

- `apps/app/pr/mobilework-oidc-integration.md`（43、121、155-156 行）
- `apps/app/pr/mobilework-oidc-integration-tasks.md`（42、112、495 行）

两处均改为反映 PKCE-only 公共客户端；从环境变量清单中移除 `client_secret` / `OIDC_CLIENT_AUTH_METHOD`。

## B 部分 — 补齐 token 刷新（按你的选择）

session 结构已存储 `refreshToken`（`oidc-pure.mjs:90`），刷新可行。依赖图已核对：`oidc.mjs` 可安全 import `store.mjs`（无环 —— `store.mjs` 不 import `oidc.mjs`）。

### B1. `apps/desktop/electron/mobilework/oidc.mjs`

- 新增 `refreshOidcToken(refreshToken)` -- 纯 token endpoint 调用（对齐 demo 243-271 行），PKCE 公共客户端（`client_id` + `refresh_token`，无 secret），返回 `{ ok, token, error }`，与 `exchangeCodeForToken` 形状一致。函数入口对 `refreshToken` 做非空校验，空值直接返回 `{ ok: false, error: "..." }`，避免空请求发往 MaxKey（评审意见 9）。
- 新增 `ensureValidOidcSession(session)` 编排函数：接收 `{ account, oidc }`，用 `isOidcTokenExpired`（见 B4）按 ~30s leeway 检查过期；若已过期且存在 `refreshToken`，调用 `refreshOidcToken`，更新 session 字段（`accessToken`、若返回则更新 `refreshToken`、`accessTokenExpiresAt`、`updatedAt`），并通过 `store.saveOidcSession(account, oidc)` 持久化（这同时会经由 465 行重写 `report-token.json`，该写入为 best-effort `catch warn`，写失败不影响刷新成功，评审意见 4）。成功返回刷新后的 `{ account, oidc }`；**刷新失败 / 无 `refreshToken` 时，函数内部直接调用 `store.logout()` 并返回 `{ account: null }`**（评审意见 8 -- 集中登出逻辑，简化调用方）。
- **必须**：模块级 in-flight refresh promise 守卫（`pendingRefresh`），确保同一时段只发一次刷新请求，所有并发调用者共享结果（评审意见 1 -- 升级为必须，避免 MaxKey 刷新轮换 refresh_token 时并发请求用旧 token 失败导致误登出）。

### B2. `apps/desktop/electron/mobilework/ipc.mjs`（`auth:current`，68-84 行）

将「过期即登出」块（73-78 行）替换为调用 `oidc.ensureValidOidcSession(session)`；若返回 `{ account: null }` 则直接返回登出态（登出已在函数内部完成），否则继续使用刷新后的 session。

### B3. `apps/desktop/electron/mobilework/assets-proxy.mjs`（`resolveAssetsAccessToken`，76-89 行）

将「过期即登出」（79-82 行）替换为调用 `oidc.ensureValidOidcSession(session)`；若返回 `{ account: null }` 则抛出 `new Error("登录已过期，请重新登录")`（**保持原有错误文案**，评审意见 3），登出已在函数内部完成；成功则使用刷新后的 `session.oidc.accessToken`。新增 `import * as oidc from "./oidc.mjs"`（约 22 行）。该 import 不会引入新的测试环境风险 -- `assets-proxy.test.mjs` 已通过 `store.mjs` -> `safe-storage.mjs` -> `electron` 间接依赖 Electron（评审意见 2），review 时确认 CI 能加载 Electron 模块即可。

### B4. `apps/desktop/electron/mobilework/oidc-pure.mjs`

无需改动（refreshToken 已存储）。**必须**：新增纯函数 `isOidcTokenExpired(oidc, leewaySeconds)`（对齐 demo 281-286 行），供 `ensureValidOidcSession` 使用并可独立单测（评审意见 10 -- 升级为必做，避免 `ensureValidOidcSession` 内出现 `Date.now()` 魔法数字）。

## 验证

- 运行桌面 mobilework 测试：`node --test apps/desktop/electron/mobilework/*.test.mjs`（oidc-pure、oidc-buffer、store、assets-proxy）。预期通过 -- 现有测试不直接断言 `exchangeCodeForToken` 的 secret。
- **必须**：为 `refreshOidcToken` / `isOidcTokenExpired` / `ensureValidOidcSession` 补单测（评审意见 5 -- 升级为必须），至少覆盖：
  1. 未过期时 `ensureValidOidcSession` 不调用刷新、不持久化；
  2. 过期且有 `refreshToken` 时成功刷新并更新 `accessToken`、`accessTokenExpiresAt`、`refreshToken`（若服务端返回新 refresh_token）、`updatedAt`；
  3. 刷新 endpoint 返回错误时返回 `{ account: null }` 并触发 `store.logout()`；
  4. 无 `refreshToken` 时直接返回 `{ account: null }`；
  5. `exchangeCodeForToken` 不再发送 `client_secret` / `clientAuthMethod` 相关参数。
- 端到端（`AGENTS.md` MobileWork 验证要求）：`pnpm dev` 启动桌面端，完成一次 OIDC 登录，等待至临近过期，确认是刷新而非强制登出；确认刷新后 `report-token.json` 已更新。

## 本地开发者环境清理（评审意见 7）

代码合并后，本地开发者需清理残留配置：

- 删除或注释本地 `apps/desktop/.env.demo.local` 中的 `OIDC_CLIENT_SECRET` / `OIDC_CLIENT_AUTH_METHOD`；
- 若通过 `ENV_DEMO_LOCAL_B64` 注入，由仓库管理员重新生成并更新 GitHub secret。残留的旧环境变量对运行无影响（代码不再读取），但建议清理避免混淆。

## 改动文件清单

| 文件 | 改动 |
| --- | --- |
| `apps/desktop/electron/mobilework/oidc.mjs` | 移除 clientSecret/clientAuthMethod；`exchangeCodeForToken` 改 PKCE-only；新增 `refreshOidcToken`（含入参校验）+ `ensureValidOidcSession`（内部登出 + in-flight guard） |
| `apps/desktop/electron/mobilework/ipc.mjs` | `auth:current` 过期改为刷新 |
| `apps/desktop/electron/mobilework/assets-proxy.mjs` | `resolveAssetsAccessToken` 过期改为刷新（保留原错误文案）；新增 oidc import |
| `apps/desktop/electron/mobilework/oidc-pure.mjs` | 新增 `isOidcTokenExpired` 纯函数 |
| `apps/desktop/electron/mobilework/*.test.mjs` | 新增 `refreshOidcToken` / `isOidcTokenExpired` / `ensureValidOidcSession` 单测 |
| `apps/desktop/.env.demo.local` | 删除 `OIDC_CLIENT_SECRET` / `OIDC_CLIENT_AUTH_METHOD` |
| `apps/desktop/.env.demo.local.example` | 同上 + 更新注释 |
| `apps/app/pr/mobilework-oidc-integration.md` | 文档同步为 PKCE-only 公共客户端 |
| `apps/app/pr/mobilework-oidc-integration-tasks.md` | 同上 |
| `.github/workflows/build-desktop-release.yml` | **无需改代码**（仅校验 BASE_URL + CLIENT_ID） |
| GitHub `ENV_DEMO_LOCAL_B64` secret | **运维步骤**：重新生成（你手动执行） |
