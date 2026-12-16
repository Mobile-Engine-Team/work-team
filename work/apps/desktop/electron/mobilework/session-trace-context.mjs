/**
 * 主进程「会话 trace 上下文」的唯一提供方。
 *
 * 背景：主进程出站请求（云犀/OTA/MAF/用量等）默认在 ROOT 上下文里建 span，traceparent
 * 是独立 root trace；而渲染层的会话动作（发送前余额预检、资产请求等）在语义上属于某个
 * 引擎会话，ops 需要它们的 trace-id 与会话链路一致。此前按接口各自把
 * parentTraceparent 从 IPC 透传到出站点，属于逐处打补丁；本模块把「会话 trace 从哪来」
 * 收敛成一处：
 *
 * - 来源：引擎二开插件写入 `MW_ENGINE_TRACE_REGISTRY` 的 `(session, run)` 记录
 *   （`readEngineTraceparent` 已有唯一读取/校验实现）；
 * - 作用域：`runWithSessionTraceContext(payload, fn)` 从 IPC payload 的 `sessionId`
 *   派生 AsyncLocalStorage store；`mobilework:invoke` 统一用它包住整次 IPC dispatch，
 *   所以该次 IPC 内任意深度的出站请求都自动继承同一会话上下文；
 * - 消费：`traced-fetch.mjs` 的父级解析链自动读取本 store（显式 options / 流程 span
 *   之后、`api.context.active()` 之前），并把 `session.id` 统一补到出站 span/日志属性；
 *   出站点（oidc/assets/maf 等）不再需要传递 traceparent 或判断会话。
 *
 * fail-open：未初始化 registry / 无该会话记录 / 非法 sessionId 时 store 不含父 context，
 * 出站行为与改造前一致（独立 root trace）。
 */
import { AsyncLocalStorage } from "node:async_hooks";

import { ROOT_CONTEXT, trace } from "@opentelemetry/api";

import { parseTraceparent } from "@openwork/mobilework-paths/engine-trace-registry";

import { readEngineTraceparent } from "./engine-trace-registry.mjs";

/** 引擎会话 id 的格式（`new-task` 等发送前占位不是会话）。 */
export const SESSION_ID_PATTERN = /^ses_[A-Za-z0-9_-]{1,128}$/;

const sessionTraceStorage = new AsyncLocalStorage();

/** @param {unknown} value @returns {string} */
export function normalizeSessionId(value) {
  const sessionId = typeof value === "string" ? value.trim() : "";
  return SESSION_ID_PATTERN.test(sessionId) ? sessionId : "";
}

/**
 * 该会话最近一次 run 的 W3C traceparent；registry 未初始化/无记录返回 null。
 * @param {unknown} sessionId
 * @returns {string | null}
 */
export function resolveSessionTraceparent(sessionId) {
  const normalized = normalizeSessionId(sessionId);
  if (!normalized) return null;
  return readEngineTraceparent({ session_id: normalized });
}

/**
 * 会话 traceparent → OTel 父 context；解析失败返回 null。
 * @param {string | null} traceparent
 */
function contextFromTraceparent(traceparent) {
  if (!traceparent) return null;
  const spanContext = parseTraceparent(traceparent);
  return spanContext ? trace.setSpanContext(ROOT_CONTEXT, spanContext) : null;
}

/**
 * 在「会话 trace 上下文」中执行一次 IPC dispatch。
 *
 * payload 里的 `sessionId` 是唯一输入；非法/缺失时不建立上下文（fail-open）。
 * 返回值原样透传 fn 的结果/异常。
 *
 * @template T
 * @param {unknown} payload IPC payload（形状校验在本函数内，不要求调用方预处理）
 * @param {() => Promise<T> | T} fn
 * @returns {Promise<T>}
 */
export async function runWithSessionTraceContext(payload, fn) {
  const sessionId = normalizeSessionId(
    payload && typeof payload === "object" && !Array.isArray(payload)
      ? Reflect.get(payload, "sessionId")
      : undefined,
  );
  if (!sessionId) return fn();
  const traceparent = resolveSessionTraceparent(sessionId);
  return sessionTraceStorage.run(
    { sessionId, traceparent, parentContext: contextFromTraceparent(traceparent) },
    fn,
  );
}

/**
 * 当前 IPC dispatch 的会话 trace 上下文；不在会话作用域内时为 null。
 * @returns {{ sessionId: string, traceparent: string | null, parentContext: import("@opentelemetry/api").Context | null } | null}
 */
export function currentSessionTraceContext() {
  return sessionTraceStorage.getStore() ?? null;
}
