/**
 * v1.16.2 生成日期的发送副本投影；不增加任何时间提示或工具调用。
 * TODO(2026-10-19): 引擎提供关闭环境日期的结构化配置后删除此模板兼容层。
 */
import { createHash, randomUUID } from "node:crypto";

export const PROMPT_ENGINE_VERSION = "1.16.2";
const CONTEXT_HEADER = "x-mobilework-system-projection";
const MAX_PENDING = 128;
const DATE_VALUE = /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (0[1-9]|[12][0-9]|3[01]) [0-9]{4}$/;

export type PromptModel = { providerID: string; api: { id: string; npm: string } };
export type PromptConfig = {
  provider?: Record<string, { npm?: string; options?: Record<string, unknown> }>;
  agent?: Record<string, { prompt?: string; mode?: string; disable?: boolean }>;
};
export type PromptInstance = { directory?: string; worktree?: string; project?: { vcs?: string } };
type CallContext = { sessionID: string; messageID: string; model: PromptModel; prompt: string; userSystem?: string };
type PreparedSystem = { base: string; merged: string; providerID: string; modelID: string };

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function knownPromptModel(value: unknown): value is PromptModel {
  return record(value) && typeof value.providerID === "string" && record(value.api)
    && typeof value.api.id === "string" && typeof value.api.npm === "string";
}

function key(sessionID: string, system: string) {
  return `${sessionID}/${createHash("sha256").update(system).digest("hex")}`;
}

function boundedSet<T>(map: Map<string, T>, id: string, value: T) {
  map.set(id, value);
  if (map.size <= MAX_PENDING) return;
  const oldest = map.keys().next().value;
  if (oldest !== undefined) map.delete(oldest);
}

/** 固定前缀、完整环境字段和可信实例共同定位；不搜索任意正文中的日期。 */
export function locateEngineDate(base: string, context: Pick<CallContext, "model" | "prompt" | "userSystem">,
  instance: PromptInstance, platform = process.platform) {
  if (!instance.directory || !instance.worktree || !instance.project
    || !["win32", "linux", "darwin"].includes(platform)
    || [instance.directory, instance.worktree, context.model.providerID, context.model.api.id].some(value => /[\r\n]/.test(value))) {
    return { reason: "unverified_instance" };
  }
  const prefix = `${context.prompt}\nYou are powered by the model named ${context.model.api.id}. The exact model ID is ${context.model.providerID}/${context.model.api.id}\n`
    + "Here is some useful information about the environment you are running in:\n<env>\n"
    + `  Working directory: ${instance.directory}\n  Workspace root folder: ${instance.worktree}\n`
    + `  Is directory a git repo: ${instance.project.vcs === "git" ? "yes" : "no"}\n  Platform: ${platform}\n`;
  if (!context.prompt || !base.startsWith(prefix)) return { reason: "environment_template_mismatch" };
  if (base.split("<env>").length !== 2 || base.split("</env>").length !== 2) return { reason: "ambiguous_environment" };
  const start = prefix.length;
  const end = base.indexOf("\n", start);
  const date = base.slice(start, end);
  if (!date.startsWith("  Today's date: ") || !DATE_VALUE.test(date.slice("  Today's date: ".length))
    || !base.startsWith("\n</env>", end)) return { reason: "environment_template_mismatch" };
  const after = end + "\n</env>".length;
  if (after < base.length && base[after] !== "\n") return { reason: "environment_template_mismatch" };
  if (context.userSystem && !base.endsWith(`\n${context.userSystem}`)) return { reason: "user_system_changed" };
  return { reason: "candidate", start, end: end + 1 };
}

export function createEngineSystemDatePolicy(instance: PromptInstance = {}, mode = process.env.MW_SYSTEM_DATE_POLICY ?? "remove") {
  let verified = false;
  let config: PromptConfig = {};
  const prepared = new Map<string, PreparedSystem>();
  const calls = new Map<string, CallContext>();
  return {
    configure(next: PromptConfig, version: string | undefined) {
      config = next;
      verified = mode === "remove" && version === PROMPT_ENGINE_VERSION;
      prepared.clear();
      calls.clear();
    },
    remember(input: { sessionID?: string; model?: unknown }, base: string | undefined, merged: string | undefined, withheld: boolean) {
      if (input.sessionID && merged) prepared.delete(key(input.sessionID, merged));
      if (!verified || !input.sessionID || !knownPromptModel(input.model) || !base || !merged || withheld
        || input.model.api.npm !== "@ai-sdk/openai-compatible" || !merged.startsWith(base)) return;
      boundedSet(prepared, key(input.sessionID, merged), { base, merged,
        providerID: input.model.providerID, modelID: input.model.api.id });
    },
    headers(input: { sessionID: string; agent: string; model: unknown; message: { id: string; system?: string } },
      output: { headers: Record<string, string> }) {
      const agent = config.agent?.[input.agent];
      if (!verified || !agent?.prompt || agent.disable || !["primary", "all"].includes(agent.mode ?? "")
        || ["compaction", "title", "summary"].includes(input.agent) || !knownPromptModel(input.model)
        || input.model.api.npm !== "@ai-sdk/openai-compatible"
        || config.provider?.[input.model.providerID]?.npm !== "@ai-sdk/openai-compatible") return;
      // 请求内私有标记，发送包装剥离；重试复用不可变记录，不用 message ID 猜并发调用。
      const token = randomUUID();
      boundedSet(calls, token, { sessionID: input.sessionID, messageID: input.message.id,
        model: { providerID: input.model.providerID, api: { ...input.model.api } },
        prompt: agent.prompt, userSystem: input.message.system });
      output.headers[CONTEXT_HEADER] = token;
    },
    takeHeader(init?: RequestInit) {
      const headers = new Headers(init?.headers);
      const token = headers.get(CONTEXT_HEADER);
      if (!token) return { init, token: undefined };
      headers.delete(CONTEXT_HEADER);
      return { init: { ...init, headers }, token };
    },
    project(original: Record<string, unknown>, current: Record<string, unknown>, token: string | undefined,
      providerID: string, headers: Headers) {
      const context = token ? calls.get(token) : undefined;
      if (!context || context.model.providerID !== providerID || context.model.api.id !== original.model
        || headers.get("x-session-affinity") !== context.sessionID
        || headers.get("x-msg-id") !== context.messageID) return { payload: current, reason: "unverified_date_call" };
      const originals: unknown[] = Array.isArray(original.messages) ? original.messages : [];
      const systems = originals.filter(message => record(message) && message.role === "system");
      const system = systems[0];
      if (systems.length !== 1 || !record(system) || typeof system.content !== "string") return { payload: current, reason: "date_system_changed" };
      const snapshot = prepared.get(key(context.sessionID, system.content));
      if (!snapshot || snapshot.providerID !== providerID || snapshot.modelID !== original.model) return { payload: current, reason: "unverified_date_system" };
      const date = locateEngineDate(snapshot.base, context, instance);
      if (date.start === undefined || date.end === undefined) return { payload: current, reason: date.reason };
      const messages: unknown[] = Array.isArray(current.messages) ? current.messages : [];
      const currentSystems = messages.filter(message => record(message) && message.role === "system");
      const target = currentSystems[0];
      // K 的目录切除应在环境后方；冲突时保留完整 K(P)，不覆盖它的工具说明。
      if (currentSystems.length !== 1 || !record(target) || typeof target.content !== "string"
        || !target.content.startsWith(snapshot.merged.slice(0, date.end))) return { payload: current, reason: "date_projection_conflict" };
      const content = target.content.slice(0, date.start) + target.content.slice(date.end);
      return { payload: { ...current, messages: messages.map(message => message === target ? { ...target, content } : message) },
        reason: "date_removed" };
    },
    dispose() { prepared.clear(); calls.clear(); },
  };
}
