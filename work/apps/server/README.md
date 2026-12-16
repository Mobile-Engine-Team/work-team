# OpenWork Server

> **UNSUPPORTED（2026-10-27 起）**：`openwork-server` 独立进程 / CLI / Docker 部署不再是产品支持形态；
> 产品只交付 Electron 打包客户端（内嵌 server）。此入口暂时保留观察，后续单独任务删除。
> 观察期与删除条件见 `docs/designs/unsupported-standalone-entrypoints.md`。

Filesystem-backed API for OpenWork remote clients. This package provides the OpenWork server layer described in `apps/app/pr/openwork-server.md` and is intentionally independent from the desktop app.

## Quick start

```bash
npm install -g openwork-server
openwork-server --workspace /path/to/workspace
```

`openwork-server` ships as a compiled binary, so Bun is not required at runtime.

Or from source:

```bash
pnpm --filter openwork-server dev -- \
  --workspace /path/to/workspace
```

The server logs the client token and host token on boot when they are auto-generated.

Add `--verbose` to print resolved config details on startup. Use `--version` to print the server version and exit.

## Config file

Defaults to `~/.config/openwork/server.json` (override with `MOBILEWORK_SERVER_CONFIG` or `--config`).

```json
{
  "host": "127.0.0.1",
  "port": 8787,
  "workspaces": [
    {
      "path": "/Users/susan/Finance",
      "name": "Finance",
      "workspaceType": "local",
      "baseUrl": "http://127.0.0.1:4096",
      "directory": "/Users/susan/Finance"
    }
  ],
  "corsOrigins": ["http://localhost:5173"]
}
```

## Environment variables

### 阶段一技能目录优化

`MW_PROMPT_POLICY=dedup|off` 是引擎进程的策略开关，缺省为 `dedup`；更改后重启引擎进程生效。当前仅启用经过真实引擎验证的 `v1.16.2`、显式配置的 `@ai-sdk/openai-compatible` 与 Chat Completions 路径。`deferred` 尚未实现，其他值按关闭去重处理并记录原因。

服务端在链尾合成处仅定位引擎基础段内的标准生成块，在 SDK 发送前核对最终 skill 工具的完整目录。未知引擎、其他适配器、边界歧义、skill 不可用、目录不一致或接管步骤均保留原文；技能正文、参数、启用状态与执行链路沿用原实现。日志只记录原因、目录哈希、数量与移除字节数。

目录优化不承担容量准入：`off` 与 `dedup` 均不按请求长度、模型容量声明或媒体输入提前拒绝请求；无法解析或不支持的请求体原样交回发送函数。`dedup` 仍只在目录核对通过时移除 system 副本，用户消息、媒体内容和其他请求参数保留。容量处理继续由引擎、既有模型代理与上游模型负责，响应及错误原样传回；模型代理对容量未知或尚无 usage 校准的请求不做预拦截，因此这里不承诺所有超限请求都能在出站前被识别。

复现命令：`node scripts/verify-skill-catalog-dedup.mjs`。脚本使用隔离技能、虚构凭据和本地假模型网关，验证最终请求、权限回退、技能加载、相对资源路径及小窗口请求转发，并保存请求字节收益。其网关 usage 是虚构值，真实 token 降幅仍须由固定真实模型的响应 usage 核验。引擎提供结构化单份目录开关后删除本兼容层。

- `MOBILEWORK_SERVER_CONFIG` path to config JSON
- `MOBILEWORK_HOST` / `MOBILEWORK_PORT`
- `MOBILEWORK_TOKEN` client bearer token
- `MOBILEWORK_HOST_TOKEN` host privileged token
- `MOBILEWORK_WORKSPACES` (JSON array or comma-separated list of paths)
- `MOBILEWORK_CORS_ORIGINS` (comma-separated list or `*`)
- `MOBILEWORK_OPENCODE_BASE_URL`
- `MOBILEWORK_OPENCODE_DIRECTORY`
- `MOBILEWORK_OPENCODE_USERNAME`
- `MOBILEWORK_OPENCODE_PASSWORD`

Token management (scoped tokens):

- `MOBILEWORK_TOKEN_STORE` path to token store JSON (default: alongside `server.json`)

File injection / artifacts:

- `MOBILEWORK_INBOX_ENABLED` (`1` | `0`)
- `MOBILEWORK_INBOX_MAX_BYTES` (default: 200MB, capped at 250MB)
- `MOBILEWORK_OUTBOX_ENABLED` (`1` | `0`)

Sandbox advertisement (for capability discovery):

- `MOBILEWORK_SANDBOX_ENABLED` (`1` | `0`)
- `MOBILEWORK_SANDBOX_BACKEND` (`docker` | `container` | `none`)

MobileWork telemetry (`mobilework-otel` opencode plugin wrapper, off unless endpoint is set):

- `MW_OTEL_PLUGIN_ENDPOINT` OTLP http/json collector endpoint (desktop ships it per environment via `.env.uat` / `.env.prod`; unset = plugin returns empty hooks, zero overhead)
- `MW_REPORT_APP_VERSION` product version (`MW-V*`) exported as the OTel `service.version` resource attribute (also used as the reporting `appVersion`)
- `MOBILEWORK_ENV_NAME` deployment environment name exported as `deployment.environment`
- `MOBILEWORK_CURRENT_ACCOUNT_PATH` path to `current-account.json`; the plugin reads `account.username` from it lazily on the first engine event (never at boot) for the `user.name` resource attribute

MobileWork vision tool (`mobilework-read-image` opencode plugin, `read-image` tool):

- `MOBILEWORK_MODEL_PROXY_PORT_PATH` path to the desktop model signing-proxy port file (desktop ships it via `desktopPathHostEnv`); the default route — the CMCC gateway requires per-request MD5 signatures, so the tool POSTs to `http://127.0.0.1:<port>/p/<provider>/chat/completions` where `<provider>` is the model id's `/` prefix (`pz/qwen3-vl-235b` → `pz`)
- `MOBILEWORK_VL_BASE_URL` / `MOBILEWORK_VL_API_KEY` optional direct OpenAI-compatible endpoint override (takes precedence over the proxy; for standalone server deployments or local debugging)
- `MOBILEWORK_VL_MODEL` VL model id (default: `pz/qwen3-vl-235b`)

## Endpoints

- `GET /health`
- `GET /status`
- `GET /capabilities`
- `GET /whoami`
- `GET /workspaces`
- `GET /workspace/:id/config`
- `PATCH /workspace/:id/config`
- `GET /workspace/:id/events`
- `POST /workspace/:id/engine/reload`
- `GET /workspace/:id/plugins`
- `POST /workspace/:id/plugins`
- `DELETE /workspace/:id/plugins/:name`
- `GET /workspace/:id/skills`
- `POST /workspace/:id/skills`
- `GET /workspace/:id/mcp`
- `POST /workspace/:id/mcp`
- `DELETE /workspace/:id/mcp/:name`
- `GET /workspace/:id/commands`
- `POST /workspace/:id/commands`
- `DELETE /workspace/:id/commands/:name`
- `GET /workspace/:id/audit`
- `GET /workspace/:id/export`
- `POST /workspace/:id/import/preview`
- `POST /workspace/:id/import`

Token management (host/owner auth):

- `GET /tokens`
- `POST /tokens` (body: `{ "scope": "owner"|"collaborator"|"viewer", "label"?: string }`)
- `DELETE /tokens/:id`

Inbox/outbox:

- `POST /workspace/:id/inbox` (multipart upload into `.mobilework/inbox/`)
- `GET /workspace/:id/artifacts`
- `GET /workspace/:id/artifacts/:artifactId`
- `POST /workspace/:id/files/sessions`
- `POST /files/sessions/:sessionId/renew`
- `DELETE /files/sessions/:sessionId`
- `GET /files/sessions/:sessionId/catalog/snapshot`
- `GET /files/sessions/:sessionId/catalog/events`
- `POST /files/sessions/:sessionId/read-batch`
- `POST /files/sessions/:sessionId/write-batch`
- `POST /files/sessions/:sessionId/ops`

Recording session callbacks:

- `POST /workspace/:id/sessions/:sessionId/recordings`
- `POST /recordings/:recordingId/events`
- `GET /workspace/:id/recordings/:recordingId`

See the [recording HTTP contract](./docs/recording-api-2026-08-06.md) for authentication, idempotency, lifecycle, and error semantics.

Toy UI (static assets served by the server):

- `GET /ui`
- `GET /w/:id/ui`
- `GET /ui/assets/*`

OpenCode proxy:

- `GET|POST|... /opencode/*`
- `GET|POST|... /w/:id/opencode/*`

OpenCode Router proxy:


Auth policy:

## Host APIs

Host APIs accept either:

- `X-OpenWork-Host-Token: <token>` (legacy host token), or
- `Authorization: Bearer <token>` where the token scope is `owner`.
