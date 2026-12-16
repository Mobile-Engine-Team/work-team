# 灵犀知识库接入（登录 HTTP + 数据 MCP）

## 链路

1. 渲染层（`apps/app/src/react-app/domains/knowledge/lingxi-client.ts`）经
   `window.__MOBILEWORK__.invoke("lingxi:*")` 调主进程，拿不到任何 token / appKey。
2. 主进程授权（`electron/mobilework/lingxi-auth.mjs` + `yunxi-ticket.mjs`），由 `lingxi:authorize` 触发
   （首次需用户在弹窗确认；同一账号后续过期 / 再登录由渲染层闸门静默调用，不再弹「重新授权」）：
   `resolveOidcAccessToken()` → 云犀 `GET {OIDC_BASE_URL}/sso/js/ticket?target={LINGXI_TICKET_TARGET|uni_731_aizsgl}`
   → 灵犀 `POST {LINGXI_LOGIN_BASE}/m/ticket/login`（body `{"ticket":"ST-.."}`）；并发授权共用一次登录。
   - 持久化（`lingxi-token-store.mjs`）：`~/.mobilework/lingxi-session.json`（store `configDir()`，
     与 session.json 分离），原子写；内容 `{v:1, payload}`，payload 为 secret-vault `encryptSecret`
     加密的 `{token, expireAtMs, accountId, authorizedAtMs}`。
   - 首次同意（`lingxi-consent-store.mjs`）：`~/.mobilework/lingxi-consent.json` 记录已同意过的
     `accountId` 列表；**登出 / 换号只清 token，不清同意**。换账号若从未同意仍弹首次窗。
   - 读取：文件缺失 / 损坏（解析或解密失败）/ 账号不符 / 已过期均视为未授权；缺失与损坏分别打
     不含敏感信息的 warn。
   - 清除：登出 / clearSession（`setAfterSessionCleared`）与换号（`setBeforeIdentityChange`）调
     `resetLingxiForIdentityChange()`；MCP 401 也会清除 token（同意保留）。
   - 状态 `lingxi:authStatus`：`authorized` / `expiring`（距过期 ≤ `LINGXI_REAUTH_THRESHOLD_MS` = 5 分钟）/
     `expired` / `unauthorized`，并附带 `expireAtMs` / `authorizedAtMs` / `consented`。
3. 主进程 MCP（`electron/mobilework/lingxi-mcp-client.mjs`，协议 2024-11-05）：
   `GET {LINGXI_MCP_BASE}/aiopenapi/api/mcp/v202609/sl2/sse` → `endpoint` 事件给出 POST 路径
   → `initialize` → `notifications/initialized` → `tools/call`。POST 只回 202，响应经 SSE `message`
   按 JSON-RPC id 匹配。SSE GET 只带 `Accept: text/event-stream`；每个 POST 带 `bizCode / xServerParam / xCurTime / xCheckSum / Token / traceId`，
   `xServerParam = base64({appid, csid: appid + 'semantic0000000000000000' + uuid})`（能力名固定，
   initialize / notifications / tools/call 一致），
   `xCheckSum = md5(appKey + xCurTime + xServerParam)`。
   - 服务端空闲 8 分钟回收：本端 7.5 分钟主动关闭，下次调用懒重连（新 connectionId）。
   - 断线 / 退出：拒绝所有在途请求、清计时器、中止 SSE（`main.mjs` before-quit 调 `shutdownLingxi()`）。
   - POST / SSE 401（或 JSON-RPC error 401）：清除持久化 token，返回 `auth_required`，不重试。
   - 无有效 token 时 list / retrieve / getChatReference 直接返回 `auth_required`。
4. 门面（`electron/mobilework/lingxi-kb.mjs`）IPC 动作：

| 动作 | MCP 工具 | 成功结果 |
| --- | --- | --- |
| `lingxi:config` | — | `{ ok, configured, enabled }` |
| `lingxi:authStatus` | — | `{ ok, status, expireAtMs, authorizedAtMs }` |
| `lingxi:authorize` | — | `{ ok, status, expireAtMs, authorizedAtMs }`（失败 `ticket_failed` / `login_failed` / `storage_failed` …） |
| `lingxi:listKnowledge` | `list_knowledge_bases {page,limit}` | `{ ok, items, total }` |
| `lingxi:retrieve` | `send_get_chat_message {content, knowledgeBaseList?, modelName:'JiuTian-35B', retrievalOnly}` | `{ ok, sessionId, slices }` |
| `lingxi:getChatReference` | `get_chat_reference {sessionId}` | `{ ok, references }`（暂无 UI） |

   失败统一为 `{ ok: false, error: { code, message, isRetryable } }`；渲染层按 code 走 i18n
   （`knowledge.lingxi.error.*`）。工具 `isError: true` → `tool_error`，原因取 `content[0].text`。
5. 会话注入：选择器为左右双栏（左：第三方入口 + 本地可多选；右：灵犀分类多选；无「知识库设置」），
   本地与灵犀互斥；发送时 `session-route-draft.ts` 对全部 `lx:` 前缀 id 调 `lingxi:retrieve`
   （`knowledgeBaseIds` → MCP `knowledgeBaseList`），`lingxi-reference-prompt.ts` 把切片（≤12 条、
   每条 ≤400 字）注入 system，由会话模型润色。
   - `LINGXI_RETRIEVAL_ONLY=true`：只注入 recalls（`chunk` 为内容、`doc_name` 为来源）。
   - 缺省 false：灵犀完整 `answer` 按 400 字分块（来源「灵犀原始回答」）+ recalls。
   - 检索失败不阻塞发送，注入「检索失败」提示让模型如实告知用户。
   - 主进程日志：`[lingxi] retrieve ok retrievalOnly=<bool> kbCount=<n> slices=<n> sessionId=<id>`（sessionId
     供 `get_chat_reference` 复查实际引用来源）；当 `slices=0` 时
     额外打印一行原始结果形状（字段名 / answer / think 长度 / recalls 条数，**不含正文**），用于区分
     「服务端确实返回空」与「字段口径不一致」。

6. 渲染层授权确认（`lingxi-auth-gate.ts` + 专用 `LingxiAuthDialog` / `lingxi-auth-confirm-host.tsx`，
   文案 `knowledge.lingxi.auth.*`）。无后台定时器；**每个账号只弹一次首次授权**，之后静默
   `authorize`（失败 toast，不弹重新授权窗）：
   - token 为 `authorized` / `expiring`：直接放行。
   - 本账号 `consented=false`：弹首次 `authorize`；确认后 Host 内完成 authorize。
   - 本账号已同意且 token 失效：静默 authorize；失败 toast / 右栏可重试。
   - 发送 / 开会话 / 检索中途 `auth_required`：同上规则；用户取消首次窗或静默失败则中止发送
     （`LingxiSendAbortedError`）或清会话 `lx:` 引用。
   - 本地与灵犀互斥：开启跨来源开关前弹 `KnowledgeSourceSwitchDialog`（设计稿 1279:41029），
     确认后清空另一侧并选中目标。

## 配置（`apps/desktop/.env.uat` / `.env.prod`，打包后为 `resources/.env.demo.local`）

`LINGXI_LOGIN_BASE`、`LINGXI_MCP_BASE`、`LINGXI_APP_ID`、`LINGXI_APP_KEY`、`LINGXI_BIZ_CODE`（缺省 4）、
`LINGXI_RETRIEVAL_ONLY`（缺省 false）、可选 `LINGXI_TICKET_TARGET`。前四项齐全才视为已配置。
UAT 已填 APP_ID / APP_KEY，生产留空待分配。appKey / token / ticket / checksum 一律不进日志。
渲染层入口开关：`apps/app/.env.*` 的 `VITE_MOBILEWORK_LINGXI_KB_ENABLED`。

## 不再支持（相对旧 HTTP 接入）

检索设置（hybrid/vector、扩展、内网检索、scopes）、知识库文件列表 / 文件状态、HTTP aiChat/sendMessage
与 SSE 取流、opencode 插件工具 `mobilework_yunxi_ticket` / `mobilework_lingxi_auth_ticket` 及 `/yunxi/ticket`
UI-bridge 路由均未迁移。
