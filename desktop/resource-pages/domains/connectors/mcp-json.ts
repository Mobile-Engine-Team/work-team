import { parse } from "jsonc-parser";

import type { ConnectorPreset } from "../shared/builtin-presets";

/** 引擎侧 MCP 定义（= ConnectorPreset.mcp 非空形态）。 */
export type ConnectorMcp = NonNullable<ConnectorPreset["mcp"]>;

/** 从标准 mcpServers JSON 翻译出的一条草稿：展示名 + 引擎 MCP 定义。 */
export type McpDraft = { name: string; mcp: ConnectorMcp };

export type McpDraftResult = { drafts: McpDraft[]; error?: string };

/**
 * 标准 `mcpServers` 约定（Claude Desktop / Cursor 等通用，可从任意 MCP README 直接粘贴）
 * 单条 server 的形态。stdio 用 command(string)+args(string[])+env；remote 用 url+headers(+type)。
 * 兼容引擎原生形态（command:string[]、environment、transport）。
 */
type RawServer = {
  type?: string;
  command?: string | string[];
  args?: string[];
  env?: Record<string, string>;
  environment?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  transport?: string;
  timeout?: number;
  oauth?: { clientId?: string; clientSecret?: string; scope?: string };
};

/** 取有效的 OAuth 凭据字段（全空则 undefined）。 */
function pickOauth(raw?: { clientId?: string; clientSecret?: string; scope?: string }): ConnectorMcp["oauth"] | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const out: { clientId?: string; clientSecret?: string; scope?: string } = {};
  if (raw.clientId) out.clientId = String(raw.clientId);
  if (raw.clientSecret) out.clientSecret = String(raw.clientSecret);
  if (raw.scope) out.scope = String(raw.scope);
  return Object.keys(out).length ? out : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

/** 从解析后的顶层对象里取出 servers map：优先 `mcpServers`，兼容引擎 `mcp`，否则视整个对象为 map。 */
function extractServersMap(root: Record<string, unknown>): Record<string, unknown> {
  const mcpServers = asRecord(root.mcpServers);
  if (mcpServers) return mcpServers;
  const mcp = asRecord(root.mcp);
  if (mcp) return mcp;
  return root;
}

/** remote 的 transport：标准 `type:"sse"` → sse，其余（http/streamable-http/streamableHttp）→ streamable-http。 */
function normalizeTransport(raw: RawServer): "sse" | "streamable-http" {
  const t = (raw.transport ?? raw.type ?? "").toString().toLowerCase();
  if (t === "sse") return "sse";
  if (t === "streamable-http" || t === "streamablehttp" || t === "http") return "streamable-http";
  return "sse";
}

/** 判定单条是 local(stdio) 还是 remote：显式 type 优先，否则按 command/url 推断。 */
function resolveType(raw: RawServer): "local" | "remote" | null {
  const t = (raw.type ?? "").toString().toLowerCase();
  if (t === "local" || t === "stdio") return "local";
  if (t === "remote" || t === "http" || t === "sse" || t === "streamable-http" || t === "streamablehttp") return "remote";
  if (raw.command != null) return "local";
  if (raw.url != null) return "remote";
  return null;
}

function nonEmptyRecord(rec?: Record<string, string>): Record<string, string> | undefined {
  return rec && Object.keys(rec).length > 0 ? rec : undefined;
}

/** 把标准单条 server 翻译成引擎 ConnectorMcp；失败抛错（信息用于就地提示）。 */
function translateOne(name: string, raw: RawServer): ConnectorMcp {
  const kind = resolveType(raw);
  if (kind === "local") {
    const head = raw.command == null ? [] : Array.isArray(raw.command) ? raw.command : [raw.command];
    const command = [...head, ...(raw.args ?? [])].map((s) => String(s)).filter((s) => s.length > 0);
    if (command.length === 0) throw new Error(`「${name}」缺少 command`);
    const environment = nonEmptyRecord(raw.env ?? raw.environment);
    return {
      type: "local",
      command,
      ...(environment ? { environment } : {}),
      ...(typeof raw.timeout === "number" ? { timeout: raw.timeout } : {}),
    };
  }
  if (kind === "remote") {
    const url = (raw.url ?? "").toString().trim();
    if (!url) throw new Error(`「${name}」缺少 url`);
    const headers = nonEmptyRecord(raw.headers);
    const oauth = pickOauth(raw.oauth);
    return {
      type: "remote",
      url,
      transport: normalizeTransport(raw),
      ...(headers ? { headers } : {}),
      ...(typeof raw.timeout === "number" ? { timeout: raw.timeout } : {}),
      ...(oauth ? { oauth } : {}),
    };
  }
  throw new Error(`「${name}」无法识别接入方式（缺少 command 或 url）`);
}

/**
 * 解析标准 `mcpServers` JSON 文本 → 草稿数组（支持一次定义多个 server = 批量导入）。
 * 返回 { drafts, error }：JSON 非法或任一条翻译失败时 error 非空，drafts 仅含成功条目。
 */
export function mcpServersToDrafts(jsonText: string): McpDraftResult {
  const text = jsonText.trim();
  if (!text) return { drafts: [], error: "配置为空" };

  const errors: Array<{ error: number; offset: number; length: number }> = [];
  const root = asRecord(parse(text, errors, { allowTrailingComma: true }));
  if (errors.length > 0 || !root) {
    return { drafts: [], error: "JSON 格式有误" };
  }

  const servers = extractServersMap(root);
  const drafts: McpDraft[] = [];
  const failures: string[] = [];
  for (const [name, value] of Object.entries(servers)) {
    const raw = asRecord(value);
    const trimmedName = name.trim();
    if (!trimmedName) {
      failures.push("存在空的 server 名称");
      continue;
    }
    if (!raw) {
      failures.push(`「${trimmedName}」配置无效`);
      continue;
    }
    try {
      drafts.push({ name: trimmedName, mcp: translateOne(trimmedName, raw as RawServer) });
    } catch (e) {
      failures.push(e instanceof Error ? e.message : `「${trimmedName}」配置无效`);
    }
  }

  if (drafts.length === 0 && failures.length === 0) {
    return { drafts: [], error: "未找到任何 MCP server（mcpServers 为空）" };
  }
  return { drafts, ...(failures.length > 0 ? { error: failures.join("；") } : {}) };
}

/**
 * 反向：草稿 → 标准 `mcpServers` JSON 文本（编辑态回填、表单→JSON 同步用）。
 * local 拆回 command(string)+args(string[])+env；remote 出 url+headers+type(sse/http)。
 */
export function draftsToMcpServersJson(drafts: McpDraft[]): string {
  const servers: Record<string, Record<string, unknown>> = {};
  for (const { name, mcp } of drafts) {
    if (mcp.type === "local") {
      const cmd = mcp.command ?? [];
      const entry: Record<string, unknown> = { type: "stdio", command: cmd[0] ?? "" };
      if (cmd.length > 1) entry.args = cmd.slice(1);
      if (mcp.environment && Object.keys(mcp.environment).length) entry.env = mcp.environment;
      if (typeof mcp.timeout === "number") entry.timeout = mcp.timeout;
      servers[name] = entry;
    } else {
      const entry: Record<string, unknown> = {
        type: mcp.transport === "streamable-http" ? "http" : "sse",
        url: mcp.url ?? "",
      };
      if (mcp.headers && Object.keys(mcp.headers).length) entry.headers = mcp.headers;
      if (typeof mcp.timeout === "number") entry.timeout = mcp.timeout;
      if (mcp.oauth && Object.keys(mcp.oauth).length) entry.oauth = mcp.oauth;
      servers[name] = entry;
    }
  }
  return JSON.stringify({ mcpServers: servers }, null, 2);
}
