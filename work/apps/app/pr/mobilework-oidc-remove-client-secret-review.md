# 评审意见：去除 OIDC clientSecret + 移植 token 刷新

## 评审结论

**方案总体可行，建议按调整后的细节执行。**

- 范围界定正确：仅改动桌面端 MaxKey 登录流程，EE 侧独立 SSO、Google Workspace、Lark/GSC 技能等独立实现不动。
- 技术方向正确：PKCE-only 公共客户端与参考 demo 一致，且当前 `exchangeCodeForToken` 的 `client_secret` 分支确实可以安全移除。
- 刷新能力补齐合理：session 已存储 `refreshToken`，依赖图无环，可安全接入 `store.saveOidcSession` 持久化。

## 优点

1. **改动范围小**：核心改动集中在 `oidc.mjs`，其余为调用点适配与配置/文档同步。
2. **与现有代码结构兼容**：`exchangeCodeForToken` 已返回 `{ ok, token, error }`，`refreshOidcToken` 可复用同一形状。
3. **安全设计符合现有约定**：token 仍留在主进程，刷新后仍通过 `store.saveOidcSession` 走 safeStorage 加密，并同步重写 `report-token.json`。
4. **CI 无需改代码**：`build-desktop-release.yml` 仅校验 `OIDC_BASE_URL` + `OIDC_CLIENT_ID`，移除 secret 不会导致构建失败。

## 需要关注的风险与问题

### 1. 并发刷新竞争（建议升级为**必须**）

当前方案把 in-flight refresh guard 标为“可选”。

- 如果 MaxKey 在刷新时返回新的 `refresh_token` 并废弃旧的，两个并发刷新（例如 `auth:current` 与 `assets:fetch` 同时触发）会导致第二个请求用已失效的 refresh token 失败，进而触发强制登出。
- 桌面端场景下，启动时 `auth:current` 与资产请求并发出现是合理的。

**建议**：在 `oidc.mjs` 增加模块级 `pendingRefresh` Promise 守卫，确保同一时段只发一次刷新请求，所有并发调用者共享结果。

### 2. `assets-proxy.mjs` 引入 `oidc.mjs` 的测试/环境兼容性

方案要求 `assets-proxy.mjs` 新增 `import * as oidc from "./oidc.mjs"`。`oidc.mjs` 顶层 import `electron`（`shell`），会污染原本只依赖 `store.mjs` 的 `assets-proxy.mjs`。

- 经检查：`assets-proxy.test.mjs` 已经通过 `store.mjs` → `safe-storage.mjs` → `electron` 间接依赖 Electron，因此当前测试环境已能承受 Electron 模块；新增 `oidc.mjs` import 不会引入新的环境失败点。
- **但仍建议在 review 时确认**：CI 或本地运行 `assets-proxy.test.mjs` 时确实能正确加载 Electron 模块（`ELECTRON_RUN_AS_NODE` 等）。

### 3. 刷新失败后的降级行为必须对齐原有 UX

- `ipc.mjs` 原行为：token 过期 → `store.logout()` → 返回 `{ account: null }`。
- `assets-proxy.mjs` 原行为：token 过期 → `store.logout()` → `throw new Error("登录已过期，请重新登录")`。

方案中 `ensureValidOidcSession` 返回 `{ account: null }` 让调用方登出，这能覆盖 `ipc.mjs`，但 `assets-proxy.mjs` 需要额外抛错，否则调用方只会得到 `undefined` 或空 token。建议实现时保持原有错误文案，避免 UI 出现不友好的“请先通过统一身份认证登录”等降级提示。

### 4. `report-token.json` 写失败不应导致刷新失败

`store.saveOidcSession` 内部调用 `saveReportToken(oidcSession.accessToken)` 时已是 `catch warn`（best-effort）。方案中“通过 `store.saveOidcSession` 持久化”会继承这一行为，但实现时建议明确：

- 刷新 endpoint 成功即视为登录态有效；
- `saveReportToken` 写失败只打印 warning，不应让 `ensureValidOidcSession` 返回失败。

### 5. 单测不应是“可选”

当前方案把 `refreshOidcToken` / `isOidcTokenExpired` 单测标为“可选”。

- 建议改为**必须**：至少覆盖：
  1. 未过期时 `ensureValidOidcSession` 不调用刷新、不持久化；
  2. 过期且有 `refreshToken` 时成功刷新并更新 `accessToken`、`accessTokenExpiresAt`、`refreshToken`（若服务端返回新 refresh_token）、`updatedAt`；
  3. 刷新 endpoint 返回错误时返回 `{ account: null }`，并触发登出；
  4. 无 `refreshToken` 时直接返回 `{ account: null }`；
  5. `exchangeCodeForToken` 不再发送 `client_secret` / `clientAuthMethod` 相关参数。

### 6. `ENV_DEMO_LOCAL_B64` 是 PR 合并前的阻塞项

方案中已正确指出需要重新生成 GitHub secret。这一点必须作为 PR 描述中的显式 checklist，并在仓库管理员完成前不能进行 release 构建。可由仓库管理员在本地执行：

```bash
base64 -w0 apps/desktop/.env.demo.local
```

然后在 GitHub 仓库 Settings → Secrets and variables → Actions 中更新 `ENV_DEMO_LOCAL_B64`。

### 7. 本地开发者环境需要清理

`.env.demo.local` 文件会从当前 worktree 删除 `OIDC_CLIENT_SECRET`，但开发者本地的打包/历史环境变量或旧 secret 文件可能仍残留。建议在 PR 描述中提示：

- 删除或注释本地 `apps/desktop/.env.demo.local` 中的 `OIDC_CLIENT_SECRET` / `OIDC_CLIENT_AUTH_METHOD`；
- 如果通过 `ENV_DEMO_LOCAL_B64` 注入，重新生成并更新。

### 8. `ensureValidOidcSession` 的 API 契约建议细化

方案中说明“接收 `{ account, oidc }` … 成功返回刷新后的 `{ account, oidc }`；刷新失败 / 无 `refreshToken` 时返回 `{ account: null }`”。

- 建议明确是否允许突变入参。若函数内部直接修改 `session.oidc` 并返回原对象，调用方需依赖返回值；若返回新对象，则更安全。
- 建议统一：返回 `{ account: null }` 时，同时调用 `store.logout()` 还是仅由调用方决定？方案说“交由调用方登出”，但 `ensureValidOidcSession` 为了内部一致性，可能也应在失败时自行调用 `store.logout()`，避免 `ipc.mjs` 和 `assets-proxy.mjs` 重复实现登出逻辑。需要权衡：若 `ensureValidOidcSession` 负责登出，则 `assets-proxy.mjs` 只需抛错，逻辑更集中；但 `oidc.mjs` 会承担更多副作用。

**推荐做法**：`ensureValidOidcSession` 内部刷新失败时调用 `store.logout()` 并返回 `{ account: null }`，调用方只需根据返回值处理即可。这样 `ipc.mjs` 和 `assets-proxy.mjs` 的过期处理代码都能简化。

### 9. `refreshToken` 参数校验

`refreshOidcToken(refreshToken)` 应校验 `refreshToken` 存在且非空。虽然调用方 `ensureValidOidcSession` 会检查，但纯函数本身增加防御性校验可避免空请求发到 MaxKey。

### 10. `isOidcTokenExpired` 纯函数建议必做

把 `isOidcTokenExpired` 从“可选”改为“必做”。

- 它可复用 demo 的 leeway 逻辑；
- 可独立单测；
- 使 `ensureValidOidcSession` 的过期判断更简洁，避免直接比较 `Date.now()` 的魔法数字。

## 修改建议摘要

| 原方案表述 | 评审建议 |
| --- | --- |
| in-flight refresh guard 为“可选” | 改为**必须** |
| `refreshOidcToken` / `isOidcTokenExpired` 单测为“可选” | 改为**必须** |
| `ensureValidOidcSession` 失败时“交由调用方登出” | 建议改为**函数内部调用 `store.logout()`** 后返回 `{ account: null }`，调用方更简洁 |
| `isOidcTokenExpired` 纯函数为“可选” | 改为**必做** |
| 对 `assets-proxy.mjs` 引入 `oidc.mjs` 未提及测试风险 | 评审中说明：测试已通过 store 间接依赖 Electron，风险可控；但 review 时应确认 CI 环境 |

## 执行前 Checklist（建议加入 PR 描述）

- [ ] `oidc.mjs` 中移除 `clientSecret` / `clientAuthMethod` 读取与使用；
- [ ] `exchangeCodeForToken` 改为 PKCE-only，请求体仅含 `client_id` + `code_verifier` + `code` + `redirect_uri`；
- [ ] 新增 `refreshOidcToken` + `isOidcTokenExpired` + `ensureValidOidcSession`（含 in-flight guard）；
- [ ] `ipc.mjs` / `assets-proxy.mjs` 过期处理改为刷新；
- [ ] 刷新失败时内部调用 `store.logout()` 并返回登出态；
- [ ] `assets-proxy.mjs` 保持原有错误文案；
- [ ] 删除 `.env.demo.local` 与 `.env.demo.local.example` 中的 `OIDC_CLIENT_SECRET` / `OIDC_CLIENT_AUTH_METHOD`；
- [ ] 更新 `mobilework-oidc-integration.md` / `mobilework-oidc-integration-tasks.md`；
- [ ] 为 `refreshOidcToken` / `isOidcTokenExpired` / `ensureValidOidcSession` 添加单测；
- [ ] 运行 `node --test apps/desktop/electron/mobilework/*.test.mjs` 通过；
- [ ] `pnpm dev` 桌面端验证 OIDC 登录与 token 刷新；
- [ ] 仓库管理员重新生成并更新 `ENV_DEMO_LOCAL_B64` secret；
- [ ] 更新 PR 描述，附视频或截图证据（依据 `AGENTS.md`）。

## 最终意见

**方案通过，按上述风险点与修改建议细化后执行。** 若接受“`ensureValidOidcSession` 内部负责登出”与“in-flight guard 必须实现”两条建议，可直接进入编码阶段；如希望保持调用方控制登出，也需在 `assets-proxy.mjs` 和 `ipc.mjs` 中确保错误文案和登出行为一致。
