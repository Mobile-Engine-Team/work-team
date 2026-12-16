/**
 * v1.16.2 的临时兼容层：合成入口只定位 e[0] 中的生成块，SDK 发送前核对最终 skill 目录。
 * 只优化已核实的目录；请求容量与错误由后续模型链路处理，无法核实时原样发送。
 * TODO(2026-10-12): 引擎提供结构化单份目录开关后整体删除；不扩展为工具选择或模型代理。
 */
import { createHash } from "node:crypto";
import { createEngineSystemDatePolicy, knownPromptModel, PROMPT_ENGINE_VERSION,
  type PromptConfig, type PromptInstance } from "./engine-system-projection-core.js";

const SKILL_GUIDANCE = "Skills provide specialized instructions and workflows for specific tasks.\n"
  + "Use the skill tool to load a skill when a task matches its description.\n";
const MAX_PENDING_REQUESTS = 128;
export const LEGACY_SKILL_DESCRIPTION = "Load a specialized skill when the task at hand matches one of the skills listed in the system prompt.\n\n"
  + "Use this tool to inject the skill's instructions and resources into current conversation. The output may contain detailed workflow guidance as well as references to scripts, files, etc in the same directory as the skill.\n\n"
  + "The skill name must match one of the skills listed in your system prompt.\n";
const SKILL_TOOL_DESCRIPTION = LEGACY_SKILL_DESCRIPTION
  .replace("one of the skills listed in the system prompt.", "one of the available skills listed below in this tool.")
  .replace("one of the skills listed in your system prompt.", "one of the available skills listed below in this tool.");

type Projection = { original: string; optimized: string; toolCatalog: string; skillCount: number };
type Evidence = { reason: string; removedBytes: number; skillCount?: number; catalogHash?: string; dateReason?: string };

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function requestKey(sessionID: string, system: string) {
  return `${sessionID}/${createHash("sha256").update(system).digest("hex")}`;
}

export function locateGeneratedSkillCatalog(base: string) {
  const start = base.indexOf(SKILL_GUIDANCE + "<available_skills>\n");
  if (start < 0) return { reason: "generated_catalog_absent" };
  if (base.split("<available_skills>").length !== 2 || base.split("</available_skills>").length !== 2
    || base.split(SKILL_GUIDANCE).length !== 2 || (start > 0 && base[start - 1] !== "\n")) {
    return { reason: "ambiguous_catalog" };
  }
  const end = base.indexOf("</available_skills>", start) + "</available_skills>".length;
  if (end < base.length && base[end] !== "\n") return { reason: "invalid_catalog_boundary" };
  const xml = base.slice(start + SKILL_GUIDANCE.length, end);
  const entries = [...xml.matchAll(/  <skill>\n    <name>([^<>\n]+)<\/name>\n    <description>([^<>]*)<\/description>\n    <location>([^<>\n]+)<\/location>\n  <\/skill>/g)];
  if (entries.length === 0 || xml !== `<available_skills>\n${entries.map(entry => entry[0]).join("\n")}\n</available_skills>`) {
    return { reason: "invalid_catalog_format" };
  }
  const names = entries.map(entry => entry[1]);
  if (new Set(names).size !== names.length || names.join("\n") !== [...names].sort((a, b) => a.localeCompare(b)).join("\n")) {
    return { reason: "invalid_catalog_order" };
  }
  try {
    if (entries.some(entry => new URL(entry[3]).protocol !== "file:")) return { reason: "invalid_catalog_location" };
  } catch { return { reason: "invalid_catalog_location" }; }
  // 连同固定导语移除；保留前后其他段的全部字节。
  const cut = start > 0 ? start - 1 : start;
  return {
    reason: "candidate",
    withoutCatalog: base.slice(0, cut) + base.slice(end),
    toolCatalog: ["## Available Skills", ...entries.map(entry => `- **${entry[1]}**: ${entry[2]}`)].join("\n"),
    skillCount: entries.length,
  };
}

/** 只替换合成入口记下的整条 system；用户消息、历史、参数及其他工具逐字保留。 */
export function projectSkillCatalogRequest(payload: Record<string, unknown>, projection: Projection) {
  if (!Array.isArray(payload.messages) || !Array.isArray(payload.tools)) return { payload, reason: "unsupported_request" };
  const messages: unknown[] = payload.messages;
  const tools: unknown[] = payload.tools;
  const systems = messages.filter(message => record(message) && message.role === "system");
  if (systems.length !== 1 || !record(systems[0]) || systems[0].content !== projection.original) {
    return { payload, reason: "system_changed" };
  }
  const skills = tools.filter(tool => record(tool) && tool.type === "function"
    && record(tool.function) && tool.function.name === "skill");
  const skill = skills[0];
  if (skills.length !== 1 || !record(skill) || !record(skill.function) || typeof skill.function.description !== "string") {
    return { payload, reason: "skill_tool_unavailable" };
  }
  if (skill.function.description.split("## Available Skills\n").length !== 2
    || !skill.function.description.endsWith(projection.toolCatalog)) {
    return { payload, reason: "tool_catalog_mismatch" };
  }
  const definition = skill.function;
  const description = skill.function.description;
  if (!description.startsWith(LEGACY_SKILL_DESCRIPTION)) return { payload, reason: "skill_instructions_unverified" };
  return {
    payload: { ...payload, messages: messages.map(message => record(message) && message.role === "system"
      ? { ...message, content: projection.optimized } : message),
    tools: tools.map(tool => tool === skill ? { ...skill, function: { ...definition,
      description: SKILL_TOOL_DESCRIPTION + description.slice(LEGACY_SKILL_DESCRIPTION.length) } } : tool) },
    reason: "deduplicated",
  };
}

export function createSkillCatalogDedupPolicy(
  readVersion: () => Promise<string | undefined>,
  mode = process.env.MW_PROMPT_POLICY ?? "dedup",
  emit: (evidence: Evidence) => void = evidence => console.info(`[mobilework-prompt-policy] ${JSON.stringify(evidence)}`),
  instance?: PromptInstance,
) {
  let version: string | undefined;
  const providers = new Set<string>();
  const pending = new Map<string, Projection>();
  const enabled = mode === "dedup";
  const datePolicy = createEngineSystemDatePolicy(instance);
  return {
    config: async (config: PromptConfig) => {
      providers.clear();
      pending.clear();
      try { version = await readVersion(); } catch { version = undefined; }
      datePolicy.configure(config, version);
      if (mode !== "off" && mode !== "dedup") emit({ reason: "unsupported_policy", removedBytes: 0 });
      for (const [providerID, provider] of Object.entries(config.provider ?? {})) {
        // 仅对真引擎探针验证过的适配器启用，其他适配器保留原请求。
        if (provider.npm !== "@ai-sdk/openai-compatible") continue;
        const options = provider.options ?? {};
        const original = options.fetch;
        if (original !== undefined && typeof original !== "function") continue;
        const send = original ?? globalThis.fetch;
        providers.add(providerID);
        provider.options = { ...options, fetch: async (url: RequestInfo | URL, init?: RequestInit) => {
          const dateHeader = datePolicy.takeHeader(init);
          init = dateHeader.init;
          if (!String(url).split("?")[0].endsWith("/chat/completions")) return send(url, init);
          if (typeof init?.body !== "string") return send(url, init);
          let payload: unknown;
          try { payload = JSON.parse(init.body); } catch { return send(url, init); }
          if (!record(payload) || typeof payload.model !== "string") return send(url, init);
          const sessionID = new Headers(init.headers).get("x-session-affinity");
          const messages: unknown[] = Array.isArray(payload.messages) ? payload.messages : [];
          const system = messages.find(message => record(message) && message.role === "system");
          const projection = sessionID && record(system) && typeof system.content === "string"
            ? pending.get(requestKey(sessionID, system.content)) : undefined;
          const result = projection ? projectSkillCatalogRequest(payload, projection)
            : { payload, reason: enabled ? "no_verified_catalog" : "policy_off" };
          const dated = datePolicy.project(payload, result.payload, dateHeader.token, providerID, new Headers(init.headers));
          const body = dated.payload === payload ? init.body : JSON.stringify(dated.payload);
          emit({ reason: result.reason, dateReason: dated.reason, removedBytes: Buffer.byteLength(init.body) - Buffer.byteLength(body),
            ...(projection ? { skillCount: projection.skillCount,
              catalogHash: createHash("sha256").update(projection.toolCatalog).digest("hex") } : {}) });
          return send(url, { ...init, body });
        } };
      }
    },
    remember: (input: { sessionID?: string; model?: unknown }, base: string | undefined, merged: string | undefined, withheld: boolean) => {
      datePolicy.remember(input, base, merged, withheld);
      // 同一会话的标题/压缩请求可能与主请求并行；按 system 指纹隔离，不能互相覆盖。
      if (input.sessionID && merged) pending.delete(requestKey(input.sessionID, merged));
      if (!enabled || !input.sessionID || !knownPromptModel(input.model) || !base || !merged || withheld) return;
      if (version !== PROMPT_ENGINE_VERSION) { emit({ reason: "unverified_engine_version", removedBytes: 0 }); return; }
      if (!providers.has(input.model.providerID) || input.model.api.npm !== "@ai-sdk/openai-compatible") {
        emit({ reason: "unverified_adapter", removedBytes: 0 }); return;
      }
      const candidate = locateGeneratedSkillCatalog(base);
      if (candidate.withoutCatalog === undefined || candidate.toolCatalog === undefined || candidate.skillCount === undefined) {
        emit({ reason: candidate.reason, removedBytes: 0 }); return;
      }
      if (!merged.startsWith(base)) { emit({ reason: "engine_base_changed", removedBytes: 0 }); return; }
      pending.set(requestKey(input.sessionID, merged), { original: merged, optimized: candidate.withoutCatalog + merged.slice(base.length),
        toolCatalog: candidate.toolCatalog, skillCount: candidate.skillCount });
      if (pending.size > MAX_PENDING_REQUESTS) {
        const oldest = pending.keys().next().value;
        if (oldest !== undefined) pending.delete(oldest);
      }
    },
    headers: (input: Parameters<typeof datePolicy.headers>[0], output: Parameters<typeof datePolicy.headers>[1]) => {
      if (knownPromptModel(input.model) && providers.has(input.model.providerID)) datePolicy.headers(input, output);
    },
    dispose: () => { pending.clear(); providers.clear(); datePolicy.dispose(); },
  };
}

/** 旧插件 SDK 没有 global.health；只读无目录依赖的版本端点，不初始化第二个实例。 */
export async function readPromptEngineVersion(serverUrl: URL | undefined) {
  if (!serverUrl) return undefined;
  const password = process.env.MOBILE_CODER_SERVER_PASSWORD;
  const headers = password ? { Authorization: `Basic ${Buffer.from(`${process.env.MOBILE_CODER_SERVER_USERNAME ?? "opencode"}:${password}`).toString("base64")}` } : undefined;
  const response = await fetch(new URL("/global/health", serverUrl), { headers, signal: AbortSignal.timeout(2000) });
  if (!response.ok) return undefined;
  const health: unknown = await response.json();
  return record(health) && health.healthy === true && typeof health.version === "string" ? health.version : undefined;
}
