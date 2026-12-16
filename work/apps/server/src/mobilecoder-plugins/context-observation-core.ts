/**
 * 仅向本机模型代理提供分类元数据、轮次归属与内部会话标记；不改提示词；
 * 代理重建出站头，不向云端透传。
 *
 * 网关轮次归属（x-msg-id）以「用户轮」为单位：主会话取当前请求的用户消息
 * id，子代理会话取**发起委派的父轮用户消息 id**——网关按父 msgId 聚合
 * token，子代理自己的消息 id 不是聚合单位。父子关系来自引擎事件
 * （session.created/updated 的 parentID），委派轮来自 task part 的
 * `state.metadata.sessionId` 链接（父会话排队新消息时不会串到新轮）；
 * 缺失链接才回退父会话最近一条用户消息。全程不依赖上报插件是否开启。
 *
 * 内部会话（如「对话记忆」整理）通过 session.metadata 的
 * `mobilework.internal` 标记识别；整理提示词同时带稳定前缀，作为插件状态
 * 丢失（重载）后的请求级兜底。标记只由本机代理消费（不转发网关）。
 */
import { sessionInternalKind } from "@openwork/maf-shield/internal-session";
import {
  GATEWAY_INTERNAL_KIND_HEADER,
  GATEWAY_OWN_MSG_ID_HEADER,
  GATEWAY_PARENT_MSG_ID_HEADER,
  MEMORY_CURATION_SYSTEM_PROMPT_PREFIX,
} from "@openwork/types/reporting";

/** 会话/消息映射上限：只为防长期运行无界增长，正常会话远低于此。 */
const SESSION_STATE_CAP = 1_000;

export interface ContextObservationHeaderInput {
  sessionID: string;
  agent: unknown;
  message?: { id?: string; system?: string };
}

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as UnknownRecord)
    : null;
}

/**
 * 引擎 `chat.headers` 的 agent 运行时是 Agent.Info 对象（插件声明类型却写成
 * string）；两者都归一成 agent id，否则中文头会变成 `[object Object]`，
 * 代理侧的标题/压缩/摘要内部调用过滤随之失效。
 */
function agentId(value: unknown): string {
  if (typeof value === "string") return value.trim();
  const record = asRecord(value);
  return typeof record?.id === "string" ? record.id.trim() : "";
}

function setBounded<K, V>(map: Map<K, V>, key: K, value: V): void {
  map.delete(key);
  map.set(key, value);
  if (map.size <= SESSION_STATE_CAP) return;
  const oldest = map.keys().next().value;
  if (oldest !== undefined) map.delete(oldest);
}

/** 请求级兜底：整理提示词前缀是稳定契约，插件重载丢掉会话状态时仍能识别。 */
function internalKindFromSystem(system: string | undefined): string {
  return typeof system === "string" && system.includes(MEMORY_CURATION_SYSTEM_PROMPT_PREFIX)
    ? "memory"
    : "";
}

export function createContextObservation() {
  let mcpNames: string[] = [];
  /** 子会话 id → 父会话 id（Session.parentID）。 */
  const parentBySession = new Map<string, string>();
  /** 会话 id → 最近一条用户消息 id（委派链接缺失时的回退轮锚）。 */
  const latestUserMessageBySession = new Map<string, string>();
  /** 父会话 assistant 消息 id → 该消息所属轮的用户消息 id（assistant.parentID）。 */
  const assistantTurnByMessage = new Map<string, string>();
  /** 子会话 id → 发起委派轮的用户消息 id（task part 的 metadata.sessionId 链接）。 */
  const delegatedTurnByChildSession = new Map<string, string>();
  /** 会话 id → 内部会话种类（memory / knowledge-ingest）。 */
  const internalKindBySession = new Map<string, string>();

  /** task part 帧 → 委派链接：子会话 id ↔ task 所属 assistant 消息的轮锚。 */
  function observeTaskPart(value: unknown): void {
    const part = asRecord(value);
    if (part?.type !== "tool" || part.tool !== "task") return;
    const state = asRecord(part.state);
    if (state?.status !== "running" && state?.status !== "completed") return;
    const metadata = asRecord(state.metadata);
    const childId = typeof metadata?.sessionId === "string" ? metadata.sessionId : "";
    const messageID = typeof part.messageID === "string" ? part.messageID : "";
    if (!childId || !messageID) return;
    const turnId = assistantTurnByMessage.get(messageID);
    if (turnId) setBounded(delegatedTurnByChildSession, childId, turnId);
  }

  function observeEvent(input: { event: unknown }): void {
    try {
      const event = asRecord(input?.event);
      if (!event) return;
      const type = event.type;
      if (typeof type !== "string") return;
      if (type !== "session.created" && type !== "session.updated"
        && type !== "session.deleted" && type !== "message.updated"
        && type !== "message.part.updated") return;
      const properties = asRecord(event.properties);
      if (type === "message.part.updated") {
        observeTaskPart(properties?.part);
        return;
      }
      const info = asRecord(properties?.info);
      if (!info) return;
      if (type === "message.updated") {
        if (info.role === "assistant") {
          const messageID = typeof info.id === "string" ? info.id : "";
          const parentID = typeof info.parentID === "string" ? info.parentID : "";
          if (messageID && parentID) setBounded(assistantTurnByMessage, messageID, parentID);
          return;
        }
        if (info.role !== "user") return;
        if (typeof info.id !== "string" || info.id.length === 0) return;
        if (typeof info.sessionID !== "string" || info.sessionID.length === 0) return;
        setBounded(latestUserMessageBySession, info.sessionID, info.id);
        return;
      }
      if (typeof info.id !== "string" || info.id.length === 0) return;
      if (type === "session.deleted") {
        parentBySession.delete(info.id);
        latestUserMessageBySession.delete(info.id);
        delegatedTurnByChildSession.delete(info.id);
        internalKindBySession.delete(info.id);
        return;
      }
      const parentID = typeof info.parentID === "string" ? info.parentID.trim() : "";
      if (parentID) setBounded(parentBySession, info.id, parentID);
      // 会话更新可能不带 metadata（引擎只更新标题等）：拿到标记才写，
      // 不做「缺省即清除」——否则一次普通 updated 就会抹掉内部会话身份。
      const internalKind = sessionInternalKind("metadata" in info ? info.metadata : undefined);
      if (internalKind) setBounded(internalKindBySession, info.id, internalKind);
    } catch {
      // 观测失败绝不影响模型请求。
    }
  }

  return {
    config(config: { mcp?: Record<string, unknown> }) {
      mcpNames = Object.keys(config.mcp ?? {});
    },
    event: observeEvent,
    headers(input: ContextObservationHeaderInput, output: { headers: Record<string, string> }) {
      const agent = agentId(input.agent);
      if (agent) output.headers["x-mw-context-agent"] = encodeURIComponent(agent);
      output.headers["x-mw-context-mcp"] = encodeURIComponent(JSON.stringify(mcpNames));
      output.headers["x-session-id"] = input.sessionID;
      const parentSessionId = parentBySession.get(input.sessionID);
      // 委派轮优先（task part 链接）：父会话排队了新用户消息也不会把子代理
      // token 串到新轮；链接缺失才回退父会话最近一条用户消息。
      const delegatedTurnMsgId = parentSessionId
        ? delegatedTurnByChildSession.get(input.sessionID) ?? ""
        : "";
      const parentTurnMsgId = delegatedTurnMsgId
        || (parentSessionId ? latestUserMessageBySession.get(parentSessionId) ?? "" : "");
      const ownMsgId = typeof input.message?.id === "string" ? input.message.id : "";
      if (ownMsgId) output.headers[GATEWAY_OWN_MSG_ID_HEADER] = ownMsgId;
      if (parentSessionId && parentTurnMsgId) {
        output.headers[GATEWAY_PARENT_MSG_ID_HEADER] = parentTurnMsgId;
      }
      const msgId = parentTurnMsgId || ownMsgId;
      if (msgId) output.headers["x-msg-id"] = msgId;
      const internalKind =
        internalKindBySession.get(input.sessionID) ?? internalKindFromSystem(input.message?.system);
      if (internalKind) output.headers[GATEWAY_INTERNAL_KIND_HEADER] = internalKind;
    },
  };
}
