# MCP 工具「基础设置 · 自定义请求头」+ 通用聚智签名代理 变更记录

> 分支：`feat/mobilework-mcp-custom-headers`（基线 `824188aa merge(mobilework): 同步 JoinAISwarm mobilework-rebrand 至 0710`）
> 目标分支：`0710`
> 记录时间：2026-07-06
> 状态：**已完成**（静态头直写、动态头逐请求签名已打通、知识问答已迁移、kb-bridge 下线）

---

## 1. 背景与目标

为**每个 MCP 类型工具**的设置页新增「基础设置 · 自定义请求头」，支持两类头：

1. **静态请求头**：用户自填的键值对，连接时原样写入 MCP 配置，opencode 每次请求都带上。
2. **动态请求头**：需**逐请求重新签名**的头（opencode 写死的静态头做不到）。参考「知识问答」的方式，由用户提供 `appId` / `appKey` / `capabilityName` 逐次生成签名头（`X-Server-Param` / `X-CurTime` / `X-CheckSum`），标注**仅支持聚智协议**，并做成**协议可扩展**。

顺带把「知识问答」从专用 stdio 桥 `kb-bridge.mjs` **统一迁移**到通用签名代理，下线 kb-bridge。

---

## 2. 架构

### 2.1 通用 MCP 签名代理（新增，`apps/desktop/electron/mobilework/mcp-proxy.mjs`）

完全对标既有的模型签名代理 `model-proxy.mjs`：一个 **127.0.0.1 环回反向代理**。

- 每个启用动态头的连接器分配一个**独立端口**；opencode 的 remote MCP `url` 指向 `http://127.0.0.1:<port><上游路径>`。
- **透明转发**：opencode 发什么（`initialize`/`tools/list`/`tools/call`… 任意方法、任意传输），代理就原样转发到真实上游，响应字节流原样回传（SSE 逐帧保真）。
- **逐请求注入**：每次转发时叠加「上游预置头 + 用户静态头 + 动态签名头（实时重算）」。
- 「每连接器独立端口」使上游返回的**相对** SSE `endpoint` 路径能解析回代理并映射到同一上游 —— 无需解析/改写 SSE 流，风险最低。
- **协议可扩展**：`SIGNERS = { juzhi }` 签名器注册表 + `isSupportedProtocol()`；新增协议 = 加一个同名 signer。
- 生命周期：随桌面启动 `startMcpProxy`（恢复持久化监听）、退出 `stopMcpProxy`；注册表持久化到 `~/.mobilework/mcp-proxy-registry.json`，重启后仍有效。

聚智签名算法（`signJuzhi`）与原 kb-bridge / 磐智参考实现一致：
`csid = appId + capabilityName(补齐24位) + uuid` → base64（键字典序）得 `X-Server-Param`；`X-CurTime = 秒级时间戳`；`X-CheckSum = md5(appKey + curTime + serverParam)`。`bizCode` 归为**静态请求头**由用户提供，不写死在签名器里。

### 2.2 渲染层 ↔ 桌面层契约

- 渲染层 `resolveMcpServer`：
  - **静态头**：与预置头合并后直接写入 opencode 配置（旧行为不变）。
  - **动态头**：给 remote MCP 打上 `signing` 标记 `{ protocol, config, staticHeaders }`（`EngineMcpServer.signing`，永不落盘）。
- 桌面层 `engine.registerConnectorMcp` → `resolveSignedMcpServer`：识别 `signing` → 注册上游+凭据进代理 → 把 `url` 改写成环回地址、剥离 `signing`/`headers` 后写入 opencode.jsonc。协议不支持则优雅回落原样写。
- `removeConnectorMcp` 会拆掉对应代理监听。

### 2.3 协议注册表（可扩展）

- 桌面端：`mcp-proxy.mjs` 的 `SIGNERS`（签名实现）。
- 渲染端：`connectors/dynamic-header-protocols.ts` 的 `DYNAMIC_HEADER_PROTOCOLS`（表单**字段定义**）。
- 存储类型协议无关：`McpDynamicHeaderConfig = { enabled, protocol, values }`。
- **加一个新协议 = 两处各加一条**（渲染端字段 + 桌面端 signer），UI/存储/注入链路零改动。弹窗在协议 >1 时自动出现下拉选择，=1 时标注「仅支持聚智协议」。

---

## 3. UI

- 「设置」齿轮的展示条件放宽：`hasMcpSettings = 有 mcp 服务定义 || 有 secrets`，即**每个 MCP 类型工具**都有设置页（不再仅限有密钥的）。
- `McpKeyModal` 新增「基础设置」区块：
  - **自定义请求头（静态）**：可增删的「名称—值」行。
  - **自定义请求头（动态）**：开关 + 协议（当前仅聚智）+ 按协议注册表渲染的字段（appId/appKey/capabilityName）。
  - 本地（stdio）MCP 显示提示：请求头仅对远程 HTTP/SSE 服务生效。

---

## 4. 知识问答（kb-qa）迁移 + kb-bridge 下线

- `mcp-presets.json` 的 kb-qa：`type: local`+`nodeScript` → `type: remote`，`url: {{baseUrl}}/aiopenapi/api/mcp/sse`；secrets 精简为只剩 `baseUrl`（服务地址，可编辑）。
- 新增 `defaultBaseSettings` 作为开箱默认（用户未自定义前回落）：
  - 静态头 `bizCode: 4`
  - 动态头 `protocol: juzhi` + `values: { appId, appKey, capabilityName }`，`enabled: true`
- `defaultBaseSettings` 全链路：`PresetMcp` / `ConnectorPreset` 加字段 → `presetMcpToConnector` 透传 → `resolveMcpServer` 回落 → 弹窗预填。
- 删除 `apps/desktop/resources/presets/bin/kb-bridge/`，重新生成 `manifest.json`（`node apps/desktop/scripts/build-mcp-presets.mjs`）。`presets.mjs` 的通用 `nodeScript` 解析保留备用。

---

## 5. 涉及文件

新增
- `apps/desktop/electron/mobilework/mcp-proxy.mjs` —— 通用 MCP 签名代理 + 签名器注册表 + 生命周期/持久化。
- `apps/app/src/react-app/domains/connectors/dynamic-header-protocols.ts` —— 动态头协议字段注册表。
- `apps/app/pr/mobilework-mcp-custom-headers.md` —— 本文。

修改
- `apps/app/src/react-app/domains/shared/builtin-presets.ts` —— `McpStaticHeader` / `McpDynamicHeaderConfig` / `McpBaseSettings`；`ConnectorOverride.baseSettings`；`ConnectorPreset.defaultBaseSettings`。
- `apps/app/src/react-app/domains/connectors/use-connector-registry.ts` —— `resolveMcpServer` 静态头直写 + 动态头 `signing` 标记 + `defaultBaseSettings` 回落；`presetMcpToConnector` 透传。
- `apps/app/src/react-app/domains/experts/tabs-connectors.tsx` —— `hasMcpSettings`；`McpKeyModal` 基础设置区块（按协议注册表渲染）。
- `apps/app/src/react-app/domains/auth/mobilework-client.ts` —— `EngineMcpServer.signing`；`PresetMcp.defaultBaseSettings`。
- `apps/desktop/electron/mobilework/engine.mjs` —— `resolveSignedMcpServer`；`removeConnectorMcp` 清理代理监听。
- `apps/desktop/electron/main.mjs` —— 启动/退出接入 `startMcpProxy` / `stopMcpProxy`。
- `apps/desktop/resources/presets/mcp-presets.json` + `manifest.json` —— kb-qa 迁移。

删除
- `apps/desktop/resources/presets/bin/kb-bridge/kb-bridge.mjs`。

---

## 6. 测试

- `pnpm typecheck` → **通过**；`mcp-proxy.mjs` / `engine.mjs` / `main.mjs` `node --check` → **通过**。
- **MD5 算法**：对照 `node:crypto` 校验（`""`/`"a"`/`"abc"`/`"message digest"`/真实 appKey）→ 全通过。
- **代理端到端**（mock 上游，SSE 握手 + 签名 POST）：签名头齐全、`X-CheckSum` 与 `md5(appKey+curTime+serverParam)` 一致、csid 用 24 位能力名、静态头转发、`Mcp-Session-Id` 透传、SSE 逐帧保真、路径路由正确，且 **GET 与 POST 签名不同 → 证明逐请求**。
- **契约集成测**：渲染层 `signing` 标记 → 桌面注册 → opencode.jsonc 只剩 `{type, url:环回, enabled}`（signing/headers 已剥离），不支持的协议优雅回落。
- **kb-qa 迁移形态**（mock KB，SSE）：命中 `/aiopenapi/api/mcp/message` 路径、`bizCode` 静态头转发、签名头一致 → 全通过。

---

## 7. 已知边界 / 后续

1. **老用户需重连一次**：已连过 kb-qa 的用户其 opencode.jsonc 仍是旧 local/nodeScript 条目（脚本已删）；断开再连一次即写入新的 remote+代理条目（默认 appKey 不变，无需重填）。未做 opencode.jsonc 自动迁移。
2. **真机 SSE 联调未在开发环境覆盖**：代理机制/签名已用真实代码测过，但「opencode 远程 MCP 客户端 ↔ 真实 KB SSE 服务器」的握手需真机验证。
3. **绝对 URL endpoint 边界**：若某上游在 SSE `endpoint` 事件返回指向自身域名的**绝对 URL**（而非相对路径），opencode 会直接 POST 上游、绕过代理导致该次不签名。主流 MCP SSE 服务返回相对路径，不受影响；已在代码注释标注。
