# MobileWork OIDC 登录对接方案 — 本次上线版

> 基于 MaxKey IdP 的 Authorization Code + PKCE 流程，通过外部浏览器完成认证，桌面端 Electron 接收 deep-link 回调自动登录。
>
> **上线范围：仅桌面端 Electron OIDC 登录。** Web 支持、GitLab 凭据打通、token 自动刷新、HTTP fallback 回调、RP-Initiated Logout 等均不在本次上线范围，列入后续迭代。

## 一、现状分析

### 1.1 现有认证体系（三层架构）

```
Renderer (apps/app/src/react-app/domains/auth/)
  auth-provider.tsx     React Context: login(username,password,remember) / logout / currentAccount
  mobilework-client.ts  Bridge: Electron->window.__MOBILEWORK__.invoke() / Web->fetch(VITE_AUTH_SERVER)
  login-page.tsx        登录页（一键登录，dev 模式空密码）
  register-page.tsx     注册页（用户名+密码）

Desktop Main (apps/desktop/electron/mobilework/)
  ipc.mjs               mobilework:invoke 分发器: auth:login / auth:register / auth:current / auth:logout
  store.mjs             ~/.mobilework/ 本地存储: accounts.json / session.json, scrypt 密码哈希
                        fallback-> python-auth (VITE_AUTH_SERVER, 默认 http://127.0.0.1:8000)

External: python-auth (FastAPI)
  同时负责 GitLab 账号开通（/api/auth/gitlab-refresh, /api/auth/gitlab-worker-token）
```

关键特征：
- 认证本质是用户名+密码 -> 本地 scrypt 验证 -> 失败则 fallback 到 python-auth 服务
- 会话持久化在 ~/.mobilework/session.json，无 token 过期概念
- GitLab 凭据独立获取（python-auth 用 admin token 建用户+发 token）
- MobileWorkAccount 类型仅含 { id, username, displayName, role }
- 登录页当前是一键登录 dev 模式（auth.login(defaultUsername, "", true)，空密码）

### 1.2 OIDC Demo 分析（mobile-worker-demo.mjs）

Demo 实现了标准 Authorization Code + PKCE (S256) 流程，对接 MaxKey IdP：

| 要素 | 值 |
|---|---|
| IdP Authorize | {OIDC_BASE_URL}/authz/oauth/v20/authorize |
| IdP Token | {OIDC_BASE_URL}/authz/oauth/v20/token |
| IdP UserInfo | {OIDC_BASE_URL}/api/connect/v10/userinfo |
| Client 认证 | PKCE 公共客户端（无 client_secret） |
| PKCE | S256 (code_verifier -> code_challenge) |
| 回调 | 本地 HTTP Server http://127.0.0.1:1456/callback |
| Scope | openid profile email |
| Claims | sub, preferred_username/name, email, phone_number, enterpriseId, deputyAccountNumber |
| Token 刷新 | grant_type=refresh_token |

### 1.3 现有登录回调先例

外部浏览器 -> 回调 -> 应用完成登录的模式由统一身份登录在用：主进程接收 `open-url` / `second-instance` / loopback HTTP 回调，完成令牌交换后把结果缓冲并投递给渲染层（见 `electron/main.mjs` 的 `handleOidcDeepLink` / `queueOidcResult`）。早期另有一套云端登录深链管道，已随云端控制平面下线于 2026-10-25 删除，本文相关历史描述不再适用。

---

## 二、方案选型

### 2.1 回调机制：深度链接 openwork:// 方案

| | 方案 A：本地 HTTP Server | 方案 B：深度链接 openwork:// |
|---|---|---|
| 实现 | 主进程临时起 http://127.0.0.1:{port}/callback | IdP 回调 openwork://oidc/callback?code=...&state=... |
| 优点 | 标准 OIDC redirect_uri，MaxKey 已配置此格式 | 复用现有 deep-link 管道，无端口冲突/防火墙问题 |
| 缺点 | 端口冲突、防火墙弹窗、回调服务器生命周期管理 | 需在 MaxKey 注册自定义 scheme redirect_uri |
| 复用度 | 全新代码 | 复用现有 open-url / second-instance 入口与登录结果缓冲 |
| dev 模式 | 开箱即用 | 未打包时协议注册可能不生效 |

**本次上线采用方案 B（深度链接）。** 理由：

1. MobileWork 已有成熟的 open-url / second-instance 登录回调链路，零新增基础设施
2. 无端口冲突、无防火墙弹窗（企业桌面环境友好）
3. MaxKey 支持自定义 scheme redirect_uri（OIDC 标准）
4. 复用 `app.on("open-url")` / `second-instance` 现有事件处理

> **后续迭代：** 本地 HTTP server 作为 dev/prod 通用兜底（从 demo 移植，非本次范围）。当协议注册在特定环境不可用时启用。

### 2.2 OIDC 执行位置：Electron 主进程

PKCE code_verifier 和 client_secret 属于敏感信息，必须在 Electron 主进程处理，绝不能暴露给渲染进程。渲染进程仅触发登录、接收最终结果。

### 2.3 与现有密码登录的关系

- 本次上线：登录页以 OIDC SSO 为主按钮，现有"立即登录"入口暂保留但降级折叠
- OIDC 登录成功后的 account 持久化与现有 session 机制兼容（同用 `~/.mobilework/session.json`）
- OIDC 用户**不写入** `~/.mobilework/accounts.json`，避免混入本地密码账号列表，也不改变现有密码登录逻辑
- **不在本次范围：** 密码登录完整性改造、OIDC→GitLab 凭据恢复、离线密码登录保底策略
- 后续迭代：按需补充 OIDC + 密码登录的完整共存体验

---

## 三、详细实现计划

### Phase 1：主进程 OIDC 引擎

**新建文件：`apps/desktop/electron/mobilework/oidc.mjs`**

从 demo 移植核心逻辑，适配 Electron 环境（`shell.openExternal` 替代 `execFile`，支持 deep-link 回调）。

核心导出函数：

1. `startOidcLogin()` — 生成 PKCE 参数（state/nonce/code_verifier/code_challenge），构建 authorize URL，`shell.openExternal()` 打开浏览器。回调使用 `openwork://` 深度链接模式。

2. `handleOidcCallback(callbackUrl)` — 处理深度链接回调 `openwork://oidc/callback?code=...&state=...`，验证 state，交换 token，获取 userinfo，返回完整 session。由 main.mjs 的 `open-url` / `second-instance` 事件调用。

3. `exchangeCodeForToken({ code, codeVerifier, redirectUri })` — authorization code -> token 交换（从 demo 移植，PKCE 公共客户端，仅发送 `client_id` + `code_verifier`，无 `client_secret`）。

4. `fetchUserInfo(accessToken)` — 调用 `/api/connect/v10/userinfo` 获取用户信息。

5. `buildSession(token, userinfo)` — 构建标准 session 对象：

> **token 刷新：** `refreshOidcToken(refreshToken)` - 使用 refresh_token 刷新 access_token（PKCE 公共客户端，无 secret）；`ensureValidOidcSession(session)` - 过期时自动刷新并持久化，刷新失败则登出。

```javascript
{
  type: "oidc",
  accessToken: token.access_token,
  refreshToken: token.refresh_token,
  idToken: token.id_token,
  accessTokenExpiresAt: Date.now() + Number(token.expires_in || 0) * 1000,
  claims: {
    sub: userinfo.sub,
    username: userinfo.preferred_username || userinfo.name,
    displayName: userinfo.name || userinfo.preferred_username,
    email: userinfo.email,
    phoneNumber: userinfo.phone_number,
    enterpriseId: userinfo.enterpriseId,
    deputyAccountNumber: userinfo.deputyAccountNumber,
  },
  updatedAt: Date.now(),
}
```

配置（环境变量驱动，与 demo 保持一致）：

```javascript
const config = {
  baseUrl: process.env.OIDC_BASE_URL || "https://<maxkey-host>/sign",
  clientId: process.env.OIDC_CLIENT_ID || "<set-in-env>",
  redirectUri: process.env.OIDC_REDIRECT_URI || "openwork://oidc/callback",
  scope: process.env.OIDC_SCOPE || "openid profile email",
};
```

说明：文档默认值只提供 `https://` 占位示例，不提供 HTTP 默认地址。本地隔离开发环境如需使用 HTTP，仅允许通过显式环境变量覆盖，不作为推荐默认配置。

安全设计：
- `pendingLogins` Map 有 TTL（5 分钟过期清理），防内存泄漏
- PKCE `code_verifier` 仅存在于主进程内存中
- state/nonce 防 CSRF
- PKCE 公共客户端无需 `client_secret`，MaxKey app client_secret 配置为 NULL

PKCE 工具函数（从 demo 原样移植）：`base64Url()`, `randomBase64Url()`, `sha256Base64Url()`

---

### Phase 2：IPC 集成

#### 2.1 新增 IPC actions（`apps/desktop/electron/mobilework/ipc.mjs`）

在 `dispatch()` 的 `case "auth:..."` 区域新增 OIDC action：

```javascript
// 在 ipc.mjs 顶部新增导入
import * as oidc from "./oidc.mjs";

// 在 dispatch() switch 中新增：
case "auth:oidc:start":
  // 渲染进程触发 OIDC 登录（打开浏览器）
  return await oidc.startOidcLogin();
```

注意：`auth:oidc:callback` 不走 IPC — 深度链接回调由 main.mjs 直接拦截处理（见 2.2），避免 IPC 时序竞争。

#### 2.2 深度链接路由（`apps/desktop/electron/main.mjs`）

在 `app.on("open-url")` 和 `app.on("second-instance")` 中拦截 OIDC 回调，在推入通用 deep-link 管道之前先处理。

**关键要求：OIDC 结果投递不能依赖裸 `webContents.send()` 一次性事件。**

- 主进程需要维护 `pendingOidcResult` 缓冲区
- 当窗口未完成 `did-finish-load` 时，先缓存结果，待窗口完成加载后再 `flushPendingOidcResult()`
- 这样可以覆盖冷启动 / 首次拉起时，浏览器回调早于渲染进程订阅的场景

示例伪代码：

```javascript
let pendingOidcResult = null;

function queueOidcResult(result) {
  pendingOidcResult = result;
  if (mainWindow?.webContents && !mainWindow.webContents.isLoading()) {
    mainWindow.webContents.send("mobilework:oidc:result", result);
    pendingOidcResult = null;
  }
}

function flushPendingOidcResult() {
  if (!pendingOidcResult || !mainWindow?.webContents) return;
  mainWindow.webContents.send("mobilework:oidc:result", pendingOidcResult);
  pendingOidcResult = null;
}

// main.mjs — 修改 open-url 事件处理（当前在 main.mjs:3128）

app.on("open-url", async (event, url) => {
  event.preventDefault();
  await createMainWindow();

  // OIDC 回调拦截
  if (url.startsWith("openwork://oidc/callback")) {
    try {
      const session = await oidc.handleOidcCallback(url);
      const account = oidcSessionToAccount(session);
      await store.saveOidcSession(account, session);
      queueOidcResult({
        ok: true,
        account,
      });
    } catch (error) {
      queueOidcResult({
        ok: false,
        error: error.message,
      });
    }
    return; // 不推入通用 deep-link 管道
  }

  queueDeepLinks([url]);
});

// 与现有 flushPendingDeepLinks 同位置调用
win.webContents.on("did-finish-load", () => {
  flushPendingDeepLinks();
  flushPendingOidcResult();
});
```

同样在 `second-instance`（main.mjs:3118）中处理 Windows 的命令行参数传递。`forwardedDeepLinks` 已过滤 `openwork://` 前缀，需在 `queueDeepLinks` 调用前加同样的 OIDC 拦截逻辑。

#### 2.3 Preload 桥接（`apps/desktop/electron/preload.mjs`）

在 `__MOBILEWORK__` 桥接对象中（preload.mjs:163）新增 OIDC 回调结果监听。

**关键要求：Preload 需要二次缓冲 / 重放。** 即便主进程已经在窗口加载完成后发出了 `mobilework:oidc:result`，React `AuthProvider` 仍可能晚于该事件订阅，因此 preload 也要先缓存结果，再在 `onOidcResult()` 注册时回放。

```javascript
let pendingOidcResult = null;
const oidcSubscribers = new Set();

ipcRenderer.on("mobilework:oidc:result", (_event, payload) => {
  pendingOidcResult = payload;
  for (const callback of oidcSubscribers) {
    callback(payload);
  }
  if (oidcSubscribers.size > 0) {
    pendingOidcResult = null;
  }
});

contextBridge.exposeInMainWorld("__MOBILEWORK__", {
  invoke(action, payload) {
    return ipcRenderer.invoke("mobilework:invoke", action, payload);
  },
  // 新增：OIDC 回调结果事件（带 pending replay）
  onOidcResult(callback) {
    oidcSubscribers.add(callback);
    if (pendingOidcResult) {
      callback(pendingOidcResult);
      pendingOidcResult = null;
    }
    return () => oidcSubscribers.delete(callback);
  },
  // ...existing seedance channels
});
```

---

### Phase 3：渲染进程适配

#### 3.1 类型扩展（`apps/app/src/react-app/domains/auth/mobilework-client.ts`）

MobileWorkAccount 最小扩展（仅增加非敏感字段，向后兼容）：

```typescript
export type MobileWorkAccount = {
  id: string;
  username: string;
  displayName: string;
  role: string;
  email?: string;       // 新增：OIDC 返回的 email
  authType?: "oidc" | "password";  // 新增：标识认证来源
};
```

**重要：** `MobileWorkAccount` 不携带 `accessToken` / `refreshToken` / `idToken` 等 OIDC token。token 仅保存在 main process 的 `~/.mobilework/session.json` 中。renderer 侧只拿到前端展示/路由所需的最小 account 信息。

Bridge 类型扩展：

```typescript
type OidcResult = {
  ok: boolean;
  account?: MobileWorkAccount;
  error?: string;
};

type Bridge = {
  invoke: (action: string, payload?: unknown) => Promise<unknown>;
  onOidcResult?: (callback: (result: OidcResult) => void) => () => void;  // 新增
};
```

新增 OIDC 登录函数（仅桌面端，Web 暂不支持）：

```typescript
/** 发起 OIDC 登录（桌面端打开外部浏览器） */
export async function loginWithOidc(): Promise<{ ok: boolean; error?: string }> {
  const b = bridge();
  if (!b) {
    return { ok: false, error: "OIDC 登录仅桌面端可用" };
  }
  return (await b.invoke("auth:oidc:start")) as { ok: boolean; error?: string };
}
```

#### 3.2 AuthProvider 改造（`apps/app/src/react-app/domains/auth/auth-provider.tsx`）

AuthContextValue 新增 `loginWithOidc` 和 OIDC 等待状态：

```typescript
type AuthContextValue = {
  status: AuthStatus;
  account: MobileWorkAccount | null;
  login: (username: string, password: string, remember: boolean) =>
    Promise<{ ok: boolean; error?: string }>;
  loginWithOidc: () => Promise<{ ok: boolean; error?: string }>;  // 新增
  oidcWaiting: boolean;  // 新增：浏览器认证进行中
  oidcError: string | null;  // 新增：OIDC 回调错误
  logout: () => Promise<void>;
};
```

在 `MobileWorkAuthProvider` 中新增 OIDC 回调监听和等待状态：

```typescript
const [oidcWaiting, setOidcWaiting] = useState(false);
const [oidcError, setOidcError] = useState<string | null>(null);

// 监听 OIDC 回调结果（桌面端，由 main.mjs -> preload 缓冲/重放 -> onOidcResult 推送）
useEffect(() => {
  const b = bridge();
  if (!b?.onOidcResult) return;

  const unsubscribe = b.onOidcResult((result) => {
    setOidcWaiting(false);
    if (result.ok && result.account) {
      setAccount(result.account);
      appendLoginAudit({
        device: resolveDeviceLabel(),
        detail: `用户 ${result.account.username} OIDC 登录成功`,
      });
      setStatus("signed-in");
    } else {
      setOidcError(result.error ?? "OIDC 登录失败");
    }
  });
  return unsubscribe;
}, []);

const loginWithOidc = useCallback(async () => {
  setOidcError(null);
  const res = await loginWithOidcClient();
  if (res.ok) {
    // 浏览器已打开，进入等待回调状态
    setOidcWaiting(true);
    return { ok: true };
  }
  return res;
}, []);
```

#### 3.3 登录页改造（`apps/app/src/react-app/domains/auth/login-page.tsx`）

以 OIDC SSO 为主按钮，点击后进入 "请在浏览器中完成登录" 等待态：

```tsx
const handleOidcLogin = async () => {
  setError(null);
  const res = await auth.loginWithOidc();
  if (!res.ok) {
    setError(res.error ?? "OIDC 登录失败");
  }
  // 成功后浏览器已打开，UI 进入等待态；
  // 登录完成由 auth.onOidcResult 回调驱动跳转（见 3.2）
};

// JSX 中：
<button
  type="button"
  onClick={handleOidcLogin}
  disabled={auth.oidcWaiting}
  className="flex w-full items-center justify-center gap-2 rounded-[172px] py-[18px] text-[22px] ..."
  style={{
    background: oidcWaiting
      ? "var(--mw-gray-4, #D9D9D9)"
      : "linear-gradient(270deg, var(--mw-brand-cyan, #09C1FF) 0%, var(--mw-brand, #1890FF) 100%)",
  }}
>
  {auth.oidcWaiting ? (
    <>
      <Spinner />
      {t("login.oidc_waiting")}
    </>
  ) : (
    t("login.oidc_login")
  )}
</button>

{/* OIDC 回调错误展示 */}
{auth.oidcError ? (
  <div className="mt-4 w-full rounded-lg bg-[#FFF1F0] px-3 py-2 text-center text-[13px] text-[#F53F3F]">
    {auth.oidcError}
  </div>
) : null}

{/* 现有密码登录入口降级折叠（非本次上线验收项） */}
```

**关键交互差异（vs 原密码登录流程）：**

| 步骤 | 原密码登录 | OIDC 登录 |
|---|---|---|
| 1. 点击按钮 | 调用 `auth.login()` → 立即返回 ok/error | 调用 `auth.loginWithOidc()` → 打开浏览器 → 按钮进入等待态 |
| 2. 等待 | 无（同步等待服务器响应） | 浏览器中完成 IdP 认证，按钮持续显示 "请在浏览器中完成登录..." |
| 3. 完成 | setStatus("signed-in") 自动跳转 | 浏览器回调 → `oidc.onOidcResult` → setStatus("signed-in") 自动跳转 |
| 4. 失败 | error 字段显示 | `oidcError` 字段显示（超时/state 不匹配/网络错误等） |

#### 3.4 i18n 新增 key

在 `apps/app/src/i18n/locales/{zh,en,ja,...}.ts` 的平铺翻译表中新增：

| key | zh | en |
|---|---|---|
| `login.oidc_login` | 统一身份认证登录 | Sign in with SSO |
| `login.oidc_waiting` | 请在浏览器中完成登录... | Please complete sign-in in your browser... |
| `login.oidc_error_state` | 登录状态无效，请重试 | Invalid login state, please retry |
| `login.oidc_error_exchange` | 令牌交换失败 | Token exchange failed |
| `login.oidc_error_userinfo` | 获取用户信息失败 | Failed to fetch user info |
| `login.oidc_error_network` | 无法连接认证服务 | Cannot reach identity provider |
| `login.password_login` | 账号密码登录 | Sign in with password |

---

### Phase 4：Session 持久化（本次上线必做）

#### 4.1 Session 结构扩展（`apps/desktop/electron/mobilework/store.mjs`）

`~/.mobilework/session.json` 扩展结构（向后兼容）：

```json
{
  "account": { "id": "...", "username": "...", "displayName": "...", "role": "...", "email": "..." },
  "oidc": {
    "type": "oidc",
    "accessToken": "eyJ...",
    "refreshToken": "eyJ...",
    "idToken": "eyJ...",
    "accessTokenExpiresAt": 1719900000000,
    "claims": { "sub": "...", "username": "...", "email": "..." }
  },
  "savedAt": 1719800000000
}
```

> **实现现状（2026-08）：** 上线后 OIDC token 以 SM4 加密写入 `oidcEncrypted` 字段（`mw-sm4:` 信封），不再明文存 `oidc`。登录成功后主进程还会并行拉取**加密用户信息接口**（`POST /gm/user/mw/info`，携带 RSA-2048 公钥，返回 AES-GCM 加密的 user payload），解密后写入独立的 **`skill-userInfo.json`**（与 session.json 同目录，文件名固定）。`userInfo` 在 `store.mjs:persistOidcSession` **加密前从 session 记录剥离**，因此不落入 session.json 的明文 account / `oidcEncrypted` 加密 blob / current-account.json / account，也不经 `auth:current` 透传给渲染层（`session.oidc.userInfo` 恒为 undefined）。登出时随会话一并清除。加密接口或解密失败时不阻塞登录（fail-open），`skill-userInfo.json` 缺省，失败原因按阶段记录在 main.log。

在 store.mjs 新增函数：

```javascript
// 保存 OIDC session（同时保存 account 部分，兼容现有 currentSession 读取）
export async function saveOidcSession(account, oidcSession) {
  await writeJson(sessionPath(), { account, oidc: oidcSession, savedAt: Date.now() });
  return true;
}

// currentSession 已兼容（返回 { account, oidc }），修改读取逻辑：
export async function currentSession() {
  const data = await readJson(sessionPath(), {});
  if (!data?.account) return { account: null };
  return {
    account: data.account,
    oidc: data.oidc ?? null,  // 新增：OIDC session 可选携带
  };
}
```

#### 4.2 OIDC Account 映射（不写入 `accounts.json`）

OIDC userinfo -> MobileWorkAccount 映射（`oidcSessionToAccount` 辅助函数，放在 oidc.mjs 或 store.mjs）：

```javascript
import { accountId } from "./store.mjs";  // 复用现有 accountId() 生成逻辑

function oidcSessionToAccount(session) {
  const username = session.claims.username || session.claims.sub;
  return {
    id: accountId(username),           // 复用现有 SHA1(username) -> 12 位 id
    username: username,
    displayName: session.claims.displayName || username,
    role: "user",                       // OIDC 用户默认 user 角色
    email: session.claims.email,
    authType: "oidc",                   // 标识认证来源
    // 注意：不携带 token，token 仅保存在 main process session.json
  };
}
```

本次方案中，OIDC 用户**仅**通过 `session.json.account` 持久化当前登录态，不写入 `~/.mobilework/accounts.json`。原因：

- 避免将 OIDC-only 用户混入本地密码账号列表
- 不改变现有 `auth:list` / `auth:login` 的密码账号语义
- OIDC MVP 只需要恢复当前登录态，不需要维护"本机见过的全部 OIDC 用户清单"

因此本次 `store.mjs` 只新增 `saveOidcSession()` 并扩展 `currentSession()`，不新增 `ensureOidcAccount()` 一类的账号注册函数。

#### 4.3 Token 过期后的处理策略（本次最小实现）

**本次上线不做自动刷新。** 策略如下：

- `auth:current` 恢复 session 时，如果 OIDC session 中 `accessTokenExpiresAt` 已过期，直接清除本地 session，返回 `{ account: null }`，前端回到登录页
- 用户重新点击 OIDC 登录即可完成 re-auth（浏览器中 MaxKey session 通常有效，无需重输密码）

```javascript
// ipc.mjs — 修改 auth:current case（新增 OIDC 过期检查）
case "auth:current": {
  const session = await store.currentSession();
  if (session?.account?.id) {
    setActiveGitlabCreds(await store.readGitlabCreds(session.account.id));
    void wasteland.ensureDoltIdentity(session.account.username).catch(() => undefined);

    // OIDC session 过期 → 清除并返回 signed-out
    if (session.oidc?.accessTokenExpiresAt) {
      if (Date.now() >= session.oidc.accessTokenExpiresAt) {
        await store.logout();
        return { account: null };
      }
    }
  }
  return session;
}
```

> **后续迭代：** token 自动 refresh 机制（提前 5 分钟刷新，refresh_token 过期提示重登）。当前只做过期即要求重新登录的最简实现。

---

## 四、后续迭代（不在本次上线范围）

以下内容已经完成方案设计，将在后续版本按优先级逐步交付：

| 迭代项 | 说明 | 依赖 |
|---|---|---|
| **HTTP fallback 回调** | 本地临时 HTTP server 兜底，当 deep-link 协议注册不可用时启用 | Phase 1 基础已可移植 demo |
| **Token 自动刷新** | `auth:current` 自动检测过期并 refresh，refresh_token 失效提示重登 | 需 Phase 4 session 结构就绪 |
| **GitLab 凭据打通** | OIDC access_token → python-auth `POST /api/auth/oidc-gitlab-provision`，后续逐步替换密码依赖的 `/api/auth/gitlab-refresh` | python-auth 需新增端点 |
| **Web 模式 OIDC** | 浏览器 redirect 回调 + 后端 BFF `/api/auth/oidc/exchange` | 需后端支持 |
| **RP-Initiated Logout** | 退出时通知 MaxKey `/authz/oauth/v20/logout` | 属于 Phase 8 设计 |
| **密码登录完整性** | OIDC 用户首次登录后引导设置本地密码、离线密码登录保底 | 产品决策 |

---

## 五、受影响文件清单

| 文件 | 改动类型 | 说明 |
|---|---|---|
| `apps/desktop/electron/mobilework/oidc.mjs` | **新建** | OIDC 引擎：PKCE、token 交换、userinfo、session 构建 |
| `apps/desktop/electron/mobilework/ipc.mjs` | 修改 | 新增 `auth:oidc:start`；`auth:current` 加 OIDC 过期检测 |
| `apps/desktop/electron/mobilework/store.mjs` | 修改 | 新增 `saveOidcSession`；修改 `currentSession` 返回 oidc 字段 |
| `apps/desktop/electron/main.mjs` | 修改 | `open-url`/`second-instance` 拦截 `openwork://oidc/callback`；新增 OIDC 结果缓存/flush |
| `apps/desktop/electron/preload.mjs` | 修改 | `__MOBILEWORK__` 新增 `onOidcResult` 监听器，并做 pending replay |
| `apps/app/src/react-app/domains/auth/mobilework-client.ts` | 修改 | 新增 `loginWithOidc()` 函数；Bridge 类型扩展；MobileWorkAccount 加 email/authType |
| `apps/app/src/react-app/domains/auth/auth-provider.tsx` | 修改 | 新增 `loginWithOidc` / `oidcWaiting` / `oidcError` context |
| `apps/app/src/react-app/domains/auth/login-page.tsx` | 修改 | 新增 OIDC SSO 按钮 + 等待态 |
| `apps/app/src/i18n/locales/*.ts` | 修改 | 10 语言新增 OIDC 相关 i18n key |

---

## 六、安全注意事项

1. **client_secret 永不暴露给渲染进程**：仅存在于 Electron 主进程内存中，通过环境变量注入，不落盘
2. **PKCE code_verifier 仅存在于主进程内存**：pendingLogins Map 有 TTL 自动清理
3. **state/nonce 防 CSRF**：每次登录生成随机 state+nonce，回调时严格校验
4. **access_token 不传给渲染进程**：主进程返回给渲染进程的仅是 account 信息（username/displayName/email），token 留在主进程 session.json 中。**受控例外（2026-08-15）**：新增 `auth:oidc:token` IPC 通道，向渲染层提供 access token——仅返回 access token（不含 refresh/id token），每次调用都经主进程 `resolveOidcAccessToken` 强制在线校验（过期/失效立即登出），并约定渲染层 token 仅内存中使用、禁止持久化。需要带 OIDC 身份调外部接口时仍优先走主进程代理通道（如 `assets:fetch`）。
5. **当前已知安全限制**：`session.json` 中的 OIDC token 目前以明文落盘。本次上线接受该限制，但必须明确其为已知风险；后续迭代优先接入系统密钥链或 Electron `safeStorage`
6. **HTTPS**：生产环境 OIDC_BASE_URL 必须使用 HTTPS；文档默认配置也不得给出 HTTP 推荐值
7. **Token 过期策略**：本次不做自动刷新，过期后 `auth:current` 返回 signed-out，用户需重新 OIDC 登录

---

## 七、测试策略

### 7.1 单元测试

- `oidc.mjs`：PKCE 生成、authorize URL 构建、token 交换（mock fetch）、userinfo 获取、session 构建
- `store.mjs`：`saveOidcSession`/`currentSession` 读写
- `main.mjs` / `preload.mjs`：OIDC 结果缓存、flush、replay 行为（避免冷启动丢结果）
- `mobilework-client.ts`：`loginWithOidc` 桌面端分支

### 7.2 集成测试

1. **桌面端 OIDC 全流程**：`pnpm dev` → 登录页 → 点击 OIDC 登录 → 浏览器打开 MaxKey → 登录 → deep-link 回调 → 桌面端自动登录成功
2. **浏览器等待态**：点击 OIDC 登录 → 验证按钮进入 "请在浏览器中完成登录..." 等待态 → deep-link 回调 → 验证自动跳转
3. **冷启动回调不丢失**：应用尚未完成加载时触发 `openwork://oidc/callback` → 验证窗口完成加载后仍能自动进入已登录状态
4. **Token 过期重新登录**：设置 `accessTokenExpiresAt` 为过去时间 → 重启应用 → `auth:current` → 验证返回 signed-out → 重新 OIDC 登录成功
5. **回调失败处理**：模拟无效 state / 网络错误 → 验证 `oidcError` 字段正确展示

### 7.3 验证命令

```bash
pnpm typecheck          # 类型检查
pnpm test:health        # 健康检查
pnpm test:sessions      # session 相关测试
pnpm dev                # 桌面端手动验证（CDP port 9823）
```

---

## 八、实施顺序

```
本次上线：
 Phase 1 (oidc.mjs)     ──→ Phase 2 (IPC + main.mjs + preload)
                                      │
                                      ├──→ Phase 3 (渲染进程)
                                      │
                                      └──→ Phase 4 (session 持久化 + 过期检测)

后续迭代（按优先级）：
 ⬜ HTTP fallback 回调
 ⬜ Token 自动刷新
 ⬜ GitLab 凭据打通
 ⬜ Web 模式 OIDC 适配
 ⬜ RP-Initiated Logout
 ⬜ 密码登录完整性
```

本次上线 MVP 范围：**Phase 1-4，桌面端可完整走通"点击 OIDC 登录 → 外部浏览器认证 → deep-link 回调 → 自动进入已登录状态"。**
