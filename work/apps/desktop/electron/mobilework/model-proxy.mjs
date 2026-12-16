import { ENGINE_INTERNAL_AGENT_NAMES, captureContextUsageOwner, prepareContextRequest, recordContextRequest, clearContextRequests } from "./context-usage.mjs";
import { recordPromptCalibration, clearPromptCalibration } from "./prompt-token-estimator.mjs";
// Local OpenAI-compatible signing proxy for domestic model platforms whose auth
// cannot be expressed as a static API key.
//
// 磐智 (Panzhi) and 聚智 (Juzhi) require a DIFFERENT signature on EVERY request
// (MD5 over appkey+timestamp+params / HMAC-SHA256 over host+date+request-line).
// opencode's `@ai-sdk/openai-compatible` provider can only send a fixed header
// set, so it cannot produce these. Instead, those providers are registered with
// a baseURL pointing at this loopback proxy; per request the proxy looks up the
// provider's stored credentials, computes the signature, and forwards/streams
// (SSE) to the real upstream.
//
// 中移模型网关（type "gateway"，聚智/MoMA 现在的统一入口）同理：MD5 签名头逐请求
// 变化，也走这里。只有 type "bearer"（静态 key 的自定义模型）直连真实 endpoint。
//
// Security: binds 127.0.0.1 only; credentials live in-process and never appear in
// opencode.jsonc. The inbound Authorization from opencode ("Bearer proxy") is
// ignored — the proxy mints its own upstream auth.
//
// Invariant: every proxied request's downstream connection ends with a DEFINITE
// and LOGGED outcome — clean stream end, upstream error, idle timeout, client
// abort, or upstream non-2xx. A request must NEVER hang silently: a silent
// mid-stream cut leaves opencode waiting forever and the turn becomes a zombie.

import http, { createServer } from "node:http";
import https from "node:https";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { PassThrough, Readable } from "node:stream";

import { nodeReadableFromWeb } from "./web-stream.mjs";
import { StringDecoder } from "node:string_decoder";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  AUTO_MODEL_ID,
  AUTO_PROVIDER_ID,
  AUTO_TARGET_MODEL_ID,
  AUTO_TARGET_PROVIDER_ID,
  formatModelRef,
} from "@openwork/mobilework-paths/constants";
import { reportingCurrentTurnDir, reportingModelRawDir } from "@openwork/mobilework-paths";
import { RESPONSE_MODEL_TURN_HEADER, writeResponseModel } from "@openwork/mobilework-paths/response-model";
import {
  GATEWAY_INTERNAL_KIND_HEADER,
  GATEWAY_MEMORY_CURATION_REQ_PROMPT,
  GATEWAY_OWN_MSG_ID_HEADER,
  GATEWAY_PARENT_MSG_ID_HEADER,
  GATEWAY_REQ_PROMPT_HEADER,
  MEMORY_CURATION_SYSTEM_PROMPT_PREFIX,
  truncateGatewayReqPrompt,
} from "@openwork/types/reporting";
import { MOBILEWORK_MODEL_ERROR_DEFINITIONS } from "@openwork/types/model-errors";
import { isReportingEnabled } from "./reporting-io.mjs";
import { recordModelTrace } from "./model-trace-registry.mjs";
import { requestIntranet } from "./intranet-fetch.mjs";

// Two-stage timeout, shared by BOTH forward paths (fetch + node:http):
// 1) CONNECT_TIMEOUT_MS — upstream must return response headers within this
//    window, else the request fails fast (502 + hint, logged). The 172.x
//    corporate hosts hang when off-VPN; never block a task indefinitely.
// 2) STREAM_IDLE_TIMEOUT_MS — after headers arrive, every received chunk
//    resets the timer; the stream is declared dead only after this long with
//    zero bytes. There is NO absolute cap on total stream duration: a healthy
//    long generation (e.g. writing a large file) that keeps producing bytes
//    is never cut.
const DEFAULT_CONNECT_TIMEOUT_MS = 180_000;
const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 180_000;

let connectTimeoutMs = DEFAULT_CONNECT_TIMEOUT_MS;
let streamIdleTimeoutMs = DEFAULT_STREAM_IDLE_TIMEOUT_MS;

/** TEST ONLY — override the two-stage timeouts so tests can use sub-second
 *  windows. Always pair with __resetProxyTimeoutsForTest() (e.g. in afterEach).
 *  Production code never calls this.
 *
 *  @param {{ connectMs?: number, idleMs?: number }} [timeouts]
 */
export function __setProxyTimeoutsForTest({ connectMs, idleMs } = {}) {
  if (Number.isFinite(connectMs) && connectMs > 0) connectTimeoutMs = connectMs;
  if (Number.isFinite(idleMs) && idleMs > 0) streamIdleTimeoutMs = idleMs;
}

/** TEST ONLY — restore production defaults after __setProxyTimeoutsForTest(). */
export function __resetProxyTimeoutsForTest() {
  connectTimeoutMs = DEFAULT_CONNECT_TIMEOUT_MS;
  streamIdleTimeoutMs = DEFAULT_STREAM_IDLE_TIMEOUT_MS;
}

// ---- 流结局记录（渲染层归因的数据源）----
// 每条转发言流在 finish() 的唯一出口登记一条结局，供渲染层经
// modelProxyStreamOutcomes IPC 查询：当引擎陷入无限重试时，渲染层据此分辨
// 死流与普通网络故障，给出带错误码的引导文案。两种死法各有展示身份（见
// mobilework-error 注册表）：`idle-timeout`（网关 180s 零字节被掐流）→
// modelStreamIdleTimeout / MW104032002；`empty-stream`（网关 200 但整条流零
// 字节）→ modelStreamEmpty / MW104032003。reason → 展示身份的映射只有一处，
// 在渲染层 proxy-stream-outcome.ts。
// 内存环形缓冲，上限 50 条——足够覆盖一次 run 的重试窗口，不随进程寿命累积。
const MAX_RECENT_STREAM_OUTCOMES = 50;
const recentStreamOutcomes = [];

function recordStreamOutcome(outcome) {
  recentStreamOutcomes.push(outcome);
  if (recentStreamOutcomes.length > MAX_RECENT_STREAM_OUTCOMES) {
    recentStreamOutcomes.splice(0, recentStreamOutcomes.length - MAX_RECENT_STREAM_OUTCOMES);
  }
}

/** 最近的转发言流结局（浅拷贝，最新在末尾）。渲染层归因的唯一读取入口。 */
export function getRecentModelProxyStreamOutcomes() {
  return recentStreamOutcomes.map((outcome) => ({ ...outcome }));
}

// ---- 每轮最后一次网关模型调用（积分结算的核对锚点）----
// checkMessage 新增 model-call-id：云端用它确认该轮最后一次模型调用是否已经入账，
// 未入账时返回「程序还未执行完成」。本代理是 `x-model-call-id` 的唯一生成方，出站
// `x-msg-id` 就是该轮父消息 id（子代理也归到委派父轮），因此在这里按轮次 id 记住最后
// 一次发往网关的调用即可，结算时由主进程直接取用，不再依赖上报捕获文件（上报开关关闭
// 时捕获不落盘，但该核对仍要工作）。
// 容量有界：按轮次 id 去重，超过上限淘汰最早写入的轮次。
const GATEWAY_MODEL_CALL_CAP = 1_000;
const lastGatewayModelCallByMsgId = new Map();

/** 记录本轮最近一次网关调用（msgId = 出站 x-msg-id，与 checkMessage 的 x-msg-id 同源）。 */
function rememberGatewayModelCall(msgId, modelCallId) {
  const turnId = String(msgId ?? "").trim();
  const callId = String(modelCallId ?? "").trim();
  if (!turnId || !callId) return;
  // 重新插入以保持 Map 的插入顺序 = 最近使用顺序；淘汰时删最旧。
  lastGatewayModelCallByMsgId.delete(turnId);
  lastGatewayModelCallByMsgId.set(turnId, callId);
  while (lastGatewayModelCallByMsgId.size > GATEWAY_MODEL_CALL_CAP) {
    const oldest = lastGatewayModelCallByMsgId.keys().next().value;
    if (oldest === undefined) break;
    lastGatewayModelCallByMsgId.delete(oldest);
  }
}

/** 本轮最近一次网关模型调用 id；没有（非网关轮 / 尚未发生调用）返回空串。 */
export function resolveLastGatewayModelCallId(msgId) {
  const turnId = String(msgId ?? "").trim();
  if (!turnId) return "";
  return lastGatewayModelCallByMsgId.get(turnId) ?? "";
}

/** TEST ONLY — 直接登记一次网关调用，避免用例必须走完整代理链路。 */
export function __rememberGatewayModelCallForTest(msgId, modelCallId) {
  rememberGatewayModelCall(msgId, modelCallId);
}

/** TEST ONLY — 清空每轮最后一次网关调用记录，避免用例间串味。 */
export function __resetLastGatewayModelCallsForTest() {
  lastGatewayModelCallByMsgId.clear();
}

/** Structured log line; Electron main's console output lands in main.log. */
function logProxyEvent(event, fields) {
  console.log("[model-proxy]", event, JSON.stringify(fields));
}

// ---- 网关调用元数据捕获（上报 modelCallId 对账与内部调用身份/usage，§3.8）----
// 引擎事件流看不到网关交互，本代理是本机唯一见证点：每次转发记录 x-model-call-id、
// 上报身份（providerId/modelRef，引擎所见口径）、起止时间与网关 usage，会话流结束时
// 原子落盘到 reportingModelRawDir 的 <sessionId>/ 子目录；上报插件组装轮次时按
// sessionId + 时间窗关联进 ModelCallDetail 并消费（TO C 版接口已移除原始报文
// 上报，不再采集请求/返回报文文本）。门控复用上报总开关 isReportingEnabled
// （fail-closed：开关关闭零捕获、零额外内存）。

/** 每会话到达序号（防同毫秒 startedAt 文件名覆盖）。会话数有界，仍封顶防泄漏。 */
const MODEL_CALL_SEQ_CAP = 1_000;
const modelCallSeqBySession = new Map();

function nextModelCallSeq(sessionId) {
  const next = (modelCallSeqBySession.get(sessionId) ?? 0) + 1;
  modelCallSeqBySession.set(sessionId, next);
  if (modelCallSeqBySession.size > MODEL_CALL_SEQ_CAP) {
    const oldest = modelCallSeqBySession.keys().next().value;
    if (oldest !== undefined) modelCallSeqBySession.delete(oldest);
  }
  return next;
}

/** 会话流终局：把捕获落盘（尽力而为，失败只记日志不影响转发链路）。 */
function captureReportingScope() {
  const env = { ...process.env };
  return { enabled: isReportingEnabled(env), rawDir: reportingModelRawDir(env),
    turnDir: reportingCurrentTurnDir(env), dumpDir: String(env.MOBILEWORK_MODEL_PROXY_DUMP_DIR ?? "").trim() };
}

function writeModelCallCapture(capture, reporting) {
  try {
    if (!capture || !reporting.enabled) return;
    const sessionId = String(capture.sessionId ?? "").trim();
    if (!sessionId) return;
    const dir = path.join(reporting.rawDir, sessionId.replace(/[^a-zA-Z0-9._-]/g, "_"));
    const name = `${capture.startedAt}-${nextModelCallSeq(sessionId)}.json`;
    const tmp = path.join(dir, `${name}.tmp-${randomBytes(4).toString("hex")}`);
    mkdirSync(dir, { recursive: true });
    const payload = { ...capture, sessionId };
    writeFileSync(tmp, JSON.stringify(payload), { encoding: "utf8", mode: 0o600 });
    renameSync(tmp, path.join(dir, name));
  } catch (err) {
    logProxyEvent("capture_write_failed", { error: err?.message || String(err) });
  }
}

// ---- 研发用全量报文抓取（默认关闭，与上报捕获相互独立）----
// `MOBILEWORK_MODEL_PROXY_DUMP_DIR=<dir>`：把每次转发给上游的**完整**请求体（auto 改写后
// 的真实网关入参）pretty-print 落盘，并附一个只抽 `role: "system"` 的便捷视图 —— 用来直接
// 核对 system prompt 的形态（几条、什么顺序），不受上报捕获 2000 字符截断的限制。
// 不加密、不截断，仅写入本机显式设置的目录；不设置该变量时零开销、零落盘。
let modelDumpSeq = 0;

function dumpModelRequest({ dir, providerId, target, sessionId, body, at }) {
  try {
    const parsed = JSON.parse(body);
    const messages = Array.isArray(parsed?.messages) ? parsed.messages : [];
    const systemMessages = messages.filter((message) => message?.role === "system");
    const name = `${at}-${String(++modelDumpSeq).padStart(3, "0")}.json`;
    const payload = {
      at: new Date(at).toISOString(),
      providerId,
      target,
      sessionId: sessionId || null,
      systemMessageCount: systemMessages.length,
      systemMessages: systemMessages.map((message, index) => ({
        index,
        content: message?.content,
      })),
      request: parsed,
    };
    mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, `${name}.tmp-${randomBytes(4).toString("hex")}`);
    writeFileSync(tmp, JSON.stringify(payload, null, 2), { encoding: "utf8", mode: 0o600 });
    renameSync(tmp, path.join(dir, name));
    logProxyEvent("request_dump", {
      file: path.join(dir, name),
      systemMessageCount: systemMessages.length,
    });
  } catch (err) {
    logProxyEvent("request_dump_failed", { error: err?.message || String(err) });
  }
}

/** 转发开始时构造捕获对象（门控关闭 / 引擎未带会话头 → null，零开销路径）。
 *  trace（仅网关分支传入）：本次请求发往网关的 x-msg-id / x-model-call-id 与
 *  上报身份（providerId/modelRef，引擎所见口径），随捕获落盘——上报插件复用
 *  modelCallId 使报文与网关头同源；无引擎消息的内部调用合成上报条目时取
 *  requestProviderId/requestModelRef 作模型身份。 */
function buildModelCallCapture(req, providerId, isAutoProvider, rewritten, upstreamBody, startedAt, trace = {}, autoTargetProviderId, cache, reporting) {
  if (!reporting.enabled) return null;
  const inbound = req.headers["x-session-id"] ?? req.headers["x-session-affinity"];
  const sessionId = (Array.isArray(inbound) ? inbound[0] : inbound)?.toString().trim();
  if (!sessionId) return null;
  const modelId = rewritten.effectiveModelId ?? readRequestBodyModelId(upstreamBody, cache) ?? "";
  const resolvedProviderId = isAutoProvider
    ? (autoTargetProviderId || AUTO_TARGET_PROVIDER_ID)
    : providerId;
  return {
    sessionId,
    ...(trace.msgId ? { msgId: trace.msgId } : {}),
    ...(trace.modelCallId ? { modelCallId: trace.modelCallId } : {}),
    ...(trace.providerId ? { requestProviderId: trace.providerId } : {}),
    ...(trace.modelRef ? { requestModelRef: trace.modelRef } : {}),
    providerId: resolvedProviderId,
    modelRef: formatModelRef({ providerID: resolvedProviderId, modelID: modelId }),
    startedAt,
    status: "",
    finishedAt: 0,
  };
}

/**
 * 读会话的当前轮指针（上报插件在用户帧/用户文本到达时写
 * current-turn/<sessionId>.json）。返回 { turnId, prompt, internal }，
 * 文件缺失/损坏返回 null——调用方按缺省处理（fail-closed）。
 * 同步读：每网关请求至多一次小文件读，无缓存（指针随轮更新，缓存会挂旧值）。
 */
function readCurrentTurnPointer(sessionId, reporting) {
  if (!sessionId) return null;
  try {
    const file = path.join(
      reporting.turnDir,
      `${sessionId.replace(/[^a-zA-Z0-9._-]/g, "_")}.json`,
    );
    const data = JSON.parse(readFileSync(file, "utf8"));
    const turnId = typeof data?.turnId === "string" ? data.turnId.trim() : "";
    if (!turnId) return null;
    return {
      turnId,
      prompt: typeof data?.prompt === "string" ? data.prompt : "",
      internal: typeof data?.internal === "string" ? data.internal.trim() : "",
    };
  } catch {
    return null;
  }
}

/** 引擎内部调用（标题/压缩/摘要/引擎记忆）不是用户轮，不参与 x-req-prompt。 */
const NON_USER_TURN_AGENTS = new Set([
  ...ENGINE_INTERNAL_AGENT_NAMES,
  "memory-extractor",
  "session-memory",
  "memory-dreamer",
]);

/** 已带过 x-req-prompt 的轮（网关 x-msg-id）；每轮第一个网关请求只发一次。 */
const REQ_PROMPT_SENT_CAP = 1_000;
const reqPromptSentTurns = new Map();

function markReqPromptSent(turnId) {
  reqPromptSentTurns.delete(turnId);
  reqPromptSentTurns.set(turnId, Date.now());
  while (reqPromptSentTurns.size > REQ_PROMPT_SENT_CAP) {
    reqPromptSentTurns.delete(reqPromptSentTurns.keys().next().value);
  }
}

function hasReqPromptSent(turnId) {
  return reqPromptSentTurns.has(turnId);
}

/** TEST ONLY — 清空「首请求已带 x-req-prompt」的轮记录，避免用例间串味。 */
export function __resetReqPromptTurnsForTest() {
  reqPromptSentTurns.clear();
}

/** 引擎用 encodeURIComponent 写中文头（x-mw-context-agent 同口径）；坏值按原文兜底。 */
function decodeHeaderComponent(value) {
  const text = inboundHeaderString(value).trim();
  if (!text) return "";
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** OpenAI 兼容 content（字符串或 text/input_text part 数组）→ 纯文本。 */
function messageText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const texts = [];
  for (const part of content) {
    if (!part || typeof part !== "object") continue;
    if (typeof part.text !== "string" || part.text.length === 0) continue;
    if (part.type !== undefined && part.type !== "text" && part.type !== "input_text") continue;
    texts.push(part.text);
  }
  return texts.join("\n");
}

/** 请求体里最后一条 user 消息的文本（首个网关请求的用户提示词来源）。
 *  只取最后一条：该条没有文本（图片/附件轮）时宁可不发，也不能回退到更早
 *  的 user 消息，把上一轮提示词当成本轮。 */
function readRequestBodyUserPrompt(body, cache) {
  try {
    const payload = parseRequestPayload(body, cache);
    const messages = Array.isArray(payload?.messages) ? payload.messages : [];
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const message = messages[i];
      if (!message || typeof message !== "object" || message.role !== "user") continue;
      return messageText(message.content).trim();
    }
    return "";
  } catch {
    return "";
  }
}

/** 请求体 system 里是否带记忆整理提示词前缀（引擎插件状态丢失时的兜底）。 */
function readRequestBodyInternalKind(body, cache) {
  try {
    const payload = parseRequestPayload(body, cache);
    const systems = [];
    if (typeof payload?.system === "string") systems.push(payload.system);
    const messages = Array.isArray(payload?.messages) ? payload.messages : [];
    for (const message of messages) {
      if (!message || typeof message !== "object" || message.role !== "system") continue;
      systems.push(messageText(message.content));
    }
    return systems.some((text) => text.includes(MEMORY_CURATION_SYSTEM_PROMPT_PREFIX))
      ? "memory"
      : "";
  } catch {
    return "";
  }
}

/** 内部会话种类：引擎头 > 当前轮指针 > 请求体提示词（从快到慢，均 fail-open）。 */
function resolveInternalKind(req, pointer, body, cache) {
  const fromHeader = inboundHeaderString(req.headers[GATEWAY_INTERNAL_KIND_HEADER]).trim();
  if (fromHeader) return fromHeader;
  if (pointer?.internal) return pointer.internal;
  return readRequestBodyInternalKind(body, cache);
}

/**
 * x-req-prompt 取值：记忆整理固定文案 > 当前轮指针预览 > 用户轮的请求体兜底。
 * 内部调用/子代理/指针命中但 preview 为空（合成续跑轮）一律不发，避免把引擎
 * 续跑指令或委派任务提示词当作用户提示词。
 */
function resolveGatewayReqPrompt({
  internalKind,
  pointerPrompt,
  pointerMatchesTurn,
  parentSessionId,
  agent,
  body,
  cache,
}) {
  if (internalKind === "memory") return GATEWAY_MEMORY_CURATION_REQ_PROMPT;
  if (pointerPrompt) return pointerPrompt;
  if (parentSessionId || NON_USER_TURN_AGENTS.has(agent) || pointerMatchesTurn) return "";
  return readRequestBodyUserPrompt(body, cache);
}

/**
 * 从解析后的 SSE chunk 提取 usage（纯观察，绝不进管道写路径）。
 * 不同底层模型 API 的 usage 字段命名不同，命中任一约定即归一化返回：
 * - DeepSeek：usage.prompt_cache_hit_tokens / prompt_cache_miss_tokens
 * - OpenAI 兼容：usage.prompt_tokens_details.cached_tokens
 *   （Responses 风格的 input_tokens_details.cached_tokens 同样按此计）
 * - Anthropic 风格：usage.cache_read_input_tokens / cache_creation_input_tokens
 * - 普通兼容帧（plain）：GLM 等各类 OpenAI 兼容网关只回 prompt_tokens /
 *   completion_tokens 三件套、无任何缓存明细字段——照实收下，缓存命中记 0。
 *   拒绝这类帧会让仅靠捕获取 token 的内部调用（标题/压缩等）整条报 0，
 *   与网关按 modelCallId 记录的用量对不上（2026-09-09 事故）。
 * 分母取 usage.prompt_tokens ?? usage.input_tokens；completion 取
 * usage.completion_tokens ?? usage.output_tokens。source 记录命中的命名约定，
 * 便于排查网关背后实际生效的是哪种。无 usage / 字段全缺失或全 0（无信息量
 * 且会毒化字节/token 校准）→ null。
 */
export function extractCacheUsage(chunk) {
  try {
    const usage = chunk?.usage;
    if (!usage || typeof usage !== "object") return null;
    const prompt = Number(usage.prompt_tokens ?? usage.input_tokens ?? 0) || 0;
    const completion = Number(usage.completion_tokens ?? usage.output_tokens ?? 0) || 0;
    if (typeof usage.prompt_cache_hit_tokens === "number") {
      return { hit: usage.prompt_cache_hit_tokens, prompt, completion, source: "deepseek" };
    }
    const cached = usage.prompt_tokens_details?.cached_tokens
      ?? usage.input_tokens_details?.cached_tokens;
    if (typeof cached === "number") {
      return { hit: cached, prompt, completion, source: "openai" };
    }
    if (typeof usage.cache_read_input_tokens === "number") {
      return { hit: usage.cache_read_input_tokens, prompt, completion, source: "anthropic" };
    }
    if (prompt > 0 || completion > 0) {
      return { hit: 0, prompt, completion, source: "plain" };
    }
    return null;
  } catch {
    return null;
  }
}

function targetHost(target) {
  try {
    return new URL(target).host;
  } catch {
    return String(target);
  }
}

let modelProxyPortFilePath = null;

function portFile() {
  return modelProxyPortFilePath;
}

// providerId -> { type: "panzhi"|"juzhi"|"gateway", upstreamUrl, ...creds }
const registry = new Map();
let executionBoundary = null;
const activeRequests = new Set();

/** 主进程注入身份检查，避免模型代理反向依赖账号存储。 */
export function setModelProxyExecutionBoundary(boundary) {
  executionBoundary = boundary;
}

/** 同步撤销，不等待可能正在刷新登录态的 token resolver，避免身份队列互等。 */
export function revokeModelProxyRequests() {
  for (const cancel of [...activeRequests]) cancel();
  reqPromptSentTurns.clear();
  modelCallSeqBySession.clear();
  clearPromptCalibration();
  clearContextRequests();
}

function ownRequest(req, res) {
  const boundary = executionBoundary;
  const identity = boundary?.capture();
  const controller = new AbortController();
  const cancel = () => {
    controller.abort(new Error("模型请求所属身份已失效"));
    req.destroy();
    res.destroy();
  };
  const release = () => activeRequests.delete(cancel);
  activeRequests.add(cancel);
  res.once("error", cancel);
  res.once("close", () => { controller.abort(new Error("模型请求连接已关闭")); release(); });
  res.once("finish", release);
  return {
    assertCurrent() {
      controller.signal.throwIfAborted();
      boundary?.assertCurrent(identity);
    },
    wait(pending) {
      return new Promise((resolve, reject) => {
        const abort = () => reject(controller.signal.reason);
        controller.signal.addEventListener("abort", abort, { once: true });
        Promise.resolve(pending).then(resolve, reject).finally(() => controller.signal.removeEventListener("abort", abort));
        if (controller.signal.aborted) abort();
      });
    },
  };
}

let server = null;
let port = null;

// 网关的 Bearer 用 OIDC 登录态的 access token（逐请求解析，过期由 resolver 内部
// 刷新），不是固定 token。由 main.mjs 在启动时注入（oidc.resolveOidcAccessToken），
// 这里不直接 import oidc/store——避免 store → engine → model-proxy → store 的环。
let gatewayTokenResolver = null;

/** @param {(() => Promise<string>) | null} resolver 返回当前有效 access token，未登录返回空串。 */
export function setGatewayTokenResolver(resolver) {
  gatewayTokenResolver = typeof resolver === "function" ? resolver : null;
}

export function upsertProxyProvider(providerId, entry) {
  if (!providerId || !entry) return;
  registry.set(providerId, entry);
}

export function removeProxyProvider(providerId) {
  registry.delete(providerId);
}

/** Base URL opencode should use for a proxied provider. opencode appends
 *  "/chat/completions", matching the route below. Null until the proxy is up. */
export function proxyBaseUrl(providerId) {
  return port ? `http://127.0.0.1:${port}/p/${encodeURIComponent(providerId)}` : null;
}

// ---- signing -------------------------------------------------------------

// 磐智: custom MD5 signature headers, computed per request from AppID/AppKey.
// Mirrors the doc's reference implementation.
function panzhiHeaders({ appId, appKey, capability: capabilityName }) {
  const capability = (capabilityName || "longshortmem").padEnd(24, "0"); // capabilityname must be 24 chars
  const csid = `${appId}${capability}${randomUUID().replace(/-/g, "")}`;
  const serverParam = { appid: appId, csid };
  // base64 of the JSON with SORTED keys (matches python json.dumps(sort_keys=True)).
  const xServerParam = Buffer.from(JSON.stringify(serverParam, Object.keys(serverParam).sort())).toString("base64");
  const xCurTime = String(Math.floor(Date.now() / 1000));
  const xCheckSum = createHash("md5").update(appKey + xCurTime + xServerParam).digest("hex");
  return {
    "Content-Type": "application/json",
    "X-Server-Param": xServerParam,
    "X-CurTime": xCurTime,
    "X-CheckSum": xCheckSum,
  };
}

// 聚智: HMAC-SHA256 signature; the whole auth string (base64) is sent as the
// OpenAI api_key (i.e. Authorization: Bearer <base64(authString)>). The `date`
// value MUST be identical in the signing string, the authString, and the Date
// header. `modelId` here is the auth UUID (NOT the OpenAI model name in the body).
function juzhiHeaders({ apiKey, apiSecret, modelId, modelSource }, upstreamUrl) {
  const u = new URL(upstreamUrl);
  const host = u.hostname;
  const requestLine = `POST ${u.pathname} HTTP/1.1`;
  const date = new Date().toUTCString(); // RFC1123 GMT — matches "%a, %d %b %Y %H:%M:%S GMT"
  const signingString = `host: ${host}\ndate: ${date}\n${requestLine}`;
  const signature = createHmac("sha256", apiSecret).update(signingString).digest("base64");
  const traceId = randomUUID();
  const authString =
    `hmac api_key="${apiKey}", algorithm="hmac-sha256", ` +
    `headers="host date request-line", signature="${signature}", ` +
    `modelId="${modelId}", modelSource="${modelSource}", traceId="${traceId}", ` +
    `host="${host}", date="${date}", request-line="${requestLine}"`;
  const bearer = Buffer.from(authString).toString("base64");
  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${bearer}`,
    Date: date,
  };
}

// 中移模型网关（APISIX，聚智/MoMA 统一入口）：PANZHI 请求使用 MD5 签名头，
// MoMA 请求只使用 OIDC 登录态的 Bearer access token；两者都用 Host 头把请求路由
// 到后端（URL 里是网关 IP:端口）。
// MoMA 平台要求的业务标识头（记录进调用明细日志，用于应用归属统计），值为网关
// 接入填报的固定中文。HTTP Header 不允许未编码中文，发送前 URLEncode。仅注入给
// entry 带 moma:true 的 provider（store.defaultModels 的 moma-* 系列内置模型）。
const MOMA_BUSINESS_HEADERS = {
  "X-Ai-Domain": encodeURIComponent("研发设计领域"),
  "X-Ai-Industry": encodeURIComponent("科创管理领域"),
  "X-Ai-Scene-Name": encodeURIComponent("研发需求管理"),
  "X-Ai-App-Name": "MobileWork",
};

function gatewayHeaders({ appId, appKey, capability, host, moma }, upstreamUrl, token) {
  const headers = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${token}`,
    Host: host || new URL(upstreamUrl).hostname,
    ...(moma ? MOMA_BUSINESS_HEADERS : {}),
  };
  if (!moma) Object.assign(headers, panzhiHeaders({ appId, appKey, capability }));
  return headers;
}

/** 网关 Bearer：优先 OIDC 登录态（resolver），无登录态时回退到模型配置里的
 *  静态 token（联调/兜底，默认为空）。两者都没有则返回空串，由调用方报未登录。 */
async function resolveGatewayToken(entry) {
  if (gatewayTokenResolver) {
    const token = String((await gatewayTokenResolver()) || "").trim();
    if (token) return token;
  }
  return String(entry.apiKey || "").trim();
}

/** 网关的真实 POST 地址：已经是 /chat/completions 结尾就原样用，否则当作 base 补上。 */
export function gatewayTarget(upstreamUrl) {
  const base = String(upstreamUrl || "").replace(/\/+$/, "");
  return /\/chat\/completions$/.test(base) ? base : `${base}/chat/completions`;
}

// ---- MOMA GLM5.2 SSE 507 定向重试 -----------------------------------------
//
// 故障形态：GLM5.2 的 HTTP 200 SSE 流在业务输出前出现 `error.code=507`。
// 其前面可以有心跳或仅含角色的元数据帧。引擎对此零重试，
// 因为 HTTP 200 在请求
// 层视为成功，流内错误按消息级收尾——因此代理对白名单模型做有限次静默重发：
// 507 帧零产出，重发不产生重复内容；中途任何一次成功即正常转发，用户无感；
// 穷尽后把最后的错误帧原样透传，由引擎按消息级错误收尾。
// 次数/间隔/预算与白名单依据见 docs/fix-records/2026-10-14-moma-glm52-507-
// overflow-misattribution-revert.md（507 与上下文体积无相关性的监控实证）；
// 本重试只重发，不改写错误语义、不触发压缩。
const DEFAULT_MOMA_507_RETRY_MAX_ATTEMPTS = 10;
const DEFAULT_MOMA_507_RETRY_INTERVAL_MS = 2000;
const DEFAULT_MOMA_507_RETRY_TOTAL_BUDGET_MS = 60_000;

let moma507RetryMaxAttempts = DEFAULT_MOMA_507_RETRY_MAX_ATTEMPTS;
let moma507RetryIntervalMs = DEFAULT_MOMA_507_RETRY_INTERVAL_MS;
let moma507RetryTotalBudgetMs = DEFAULT_MOMA_507_RETRY_TOTAL_BUDGET_MS;
// 响应体 model 字段白名单（网关回显的模型身份，小写）；coding-auto 可能
// 路由到其他模型，因此缺少 model 时无法确认是 GLM5.2，不自动重发。
const MOMA_507_RETRY_RESPONSE_MODELS = new Set(["glm5.2", "glm-5.2", "glm-5.2-w4a8"]);
// 请求模型白名单（引擎可见 modelId，小写）：auto 的改写目标与 W4A8 直选。
const MOMA_507_RETRY_REQUEST_MODELS = new Set([
  String(AUTO_TARGET_MODEL_ID).trim().toLowerCase(),
  "moma/glm52-w4a8",
]);

/** TEST ONLY — override the 507 retry knobs so tests can use sub-second
 *  intervals. Always pair with __resetMoma507RetryForTest() (e.g. in
 *  afterEach). Production code never calls this.
 *
 *  @param {{ maxAttempts?: number, intervalMs?: number, totalBudgetMs?: number }} [overrides]
 */
export function __setMoma507RetryForTest({ maxAttempts, intervalMs, totalBudgetMs } = {}) {
  if (Number.isFinite(maxAttempts) && maxAttempts >= 0) moma507RetryMaxAttempts = maxAttempts;
  if (Number.isFinite(intervalMs) && intervalMs >= 0) moma507RetryIntervalMs = intervalMs;
  if (Number.isFinite(totalBudgetMs) && totalBudgetMs > 0) moma507RetryTotalBudgetMs = totalBudgetMs;
}

/** TEST ONLY — restore production defaults after __setMoma507RetryForTest(). */
export function __resetMoma507RetryForTest() {
  moma507RetryMaxAttempts = DEFAULT_MOMA_507_RETRY_MAX_ATTEMPTS;
  moma507RetryIntervalMs = DEFAULT_MOMA_507_RETRY_INTERVAL_MS;
  moma507RetryTotalBudgetMs = DEFAULT_MOMA_507_RETRY_TOTAL_BUDGET_MS;
}

/** 解析一个完整 SSE 事件的首个 data 行。 */
function parseSseDataPayload(chunk) {
  const text = Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk ?? "");
  const line = text.split("\n").find((candidate) => candidate.startsWith("data:"));
  if (!line) return null;
  try {
    return JSON.parse(line.slice(5).trim());
  } catch {
    return null;
  }
}

function hasBusinessOutput(part) {
  return part && typeof part === "object"
    && Object.entries(part).some(([key, value]) => key !== "role" && value != null && value !== ""
      && (!Array.isArray(value) || value.length > 0)
      && (typeof value !== "object" || Array.isArray(value) || Object.keys(value).length > 0));
}

/** 角色声明、空 delta、usage 等不含业务输出的帧可暂存。 */
function isPreOutputMetadataFrame(payload) {
  if (!payload || payload.error || !Array.isArray(payload.choices)) {
    return false;
  }
  return payload.choices.every((choice) => choice?.finish_reason == null
    && !hasBusinessOutput(choice?.delta) && !hasBusinessOutput(choice?.message));
}

/** 在实际业务帧出现前持续检查 SSE；注释心跳立即透传，507 帧只在重试穷尽时透传。
 *  保留原始字节及分片边界之外的内容，业务帧出现后不再拦截任何错误。 */
function createMoma507RetryStream({ initialUpstream, requestRetry, res, providerId, modelId, target }) {
  const relay = new PassThrough();
  const state = { current: initialUpstream };
  let activeBody = initialUpstream.body;
  relay.on("close", () => activeBody?.destroy());

  void (async () => {
    let failures = 0;
    let first507At = null;
    let last507Event = null;
    try {
      while (!relay.destroyed) {
        let pending = Buffer.alloc(0);
        const metadata = [];
        let metadataBytes = 0;
        let forwarding = false;
        let retry = false;
        for await (const chunk of activeBody) {
          if (relay.destroyed) return;
          if (forwarding) {
            relay.write(chunk);
            continue;
          }
          pending = Buffer.concat([pending, chunk]);
          if (pending.length >= 5
            && !/^\s*(data:|event:|id:|retry:|:)/.test(pending.toString("utf8", 0, Math.min(pending.length, 64)))) {
            for (const event of metadata) relay.write(event);
            metadata.length = 0;
            relay.write(pending);
            pending = Buffer.alloc(0);
            forwarding = true;
            continue;
          }
          // 限制探测缓存；超大或非标准前导内容保守透传，不重发。
          if (pending.length > 64 * 1024) {
            for (const event of metadata) relay.write(event);
            metadata.length = 0;
            relay.write(pending);
            pending = Buffer.alloc(0);
            forwarding = true;
            continue;
          }
          while (pending.length > 0) {
            const lf = pending.indexOf("\n\n");
            const crlf = pending.indexOf("\r\n\r\n");
            const at = lf < 0 ? crlf : crlf < 0 ? lf : Math.min(lf, crlf);
            if (at < 0) break;
            const size = at === crlf ? 4 : 2;
            const event = pending.subarray(0, at + size);
            pending = pending.subarray(at + size);
            const lines = event.toString("utf8").split(/\r?\n/).filter((line) => line.trim());
            if (lines.every((line) => line.startsWith(":"))) {
              relay.write(event);
              continue;
            }
            if (isMoma507ErrorFrame(parseSseDataPayload(event))) {
              last507Event = event;
              failures += 1;
              first507At ??= Date.now();
              const elapsedMs = Date.now() - first507At;
              const canRetry = failures <= moma507RetryMaxAttempts
                && elapsedMs + moma507RetryIntervalMs <= moma507RetryTotalBudgetMs;
              if (canRetry && !res.destroyed) {
                logProxyEvent("moma_507_retry", { providerId, modelId, attempt: failures, elapsedMs });
                retry = true;
              } else {
                logProxyEvent("moma_507_retry_exhausted", {
                  providerId, modelId, attempts: failures, totalMs: elapsedMs,
                  "x-trace-id": state.current.traceId,
                  "api-trace-id": state.current.apiTraceId,
                });
                for (const previous of metadata) relay.write(previous);
                metadata.length = 0;
                relay.write(event);
                relay.write(pending);
                pending = Buffer.alloc(0);
                forwarding = true;
              }
              break;
            }
            if (isPreOutputMetadataFrame(parseSseDataPayload(event))) {
              metadata.push(event);
              metadataBytes += event.length;
              if (metadataBytes > 64 * 1024) {
                for (const previous of metadata) relay.write(previous);
                metadata.length = 0;
                relay.write(pending);
                pending = Buffer.alloc(0);
                forwarding = true;
                break;
              }
              continue;
            }
            for (const previous of metadata) relay.write(previous);
            metadata.length = 0;
            relay.write(event);
            relay.write(pending);
            pending = Buffer.alloc(0);
            forwarding = true;
            break;
          }
          if (retry) break;
        }
        if (!retry) {
          for (const event of metadata) relay.write(event);
          if (pending.length > 0) relay.write(pending);
          relay.end();
          return;
        }
        activeBody.destroy();
        if (!(await waitMoma507RetryInterval(res)) || relay.destroyed) return;
        let next;
        try {
          next = await requestRetry();
        } catch (err) {
          if (relay.destroyed || res.destroyed) return;
          logProxyEvent("moma_507_retry_failed", { providerId, error: err?.message || String(err) });
        }
        if (relay.destroyed || res.destroyed) { next?.body?.destroy(); return; }
        if (!next || next.status !== 200 || !next.body) {
          next?.body?.destroy();
          if (!relay.destroyed) {
            relay.write(last507Event);
            relay.end();
          }
          return;
        }
        state.current = next;
        activeBody = next.body;
        logProxyEvent("upstream_response", {
          providerId, host: targetHost(target), status: next.status,
          "x-trace-id": next.traceId, "api-trace-id": next.apiTraceId,
        });
      }
    } catch (err) {
      if (!relay.destroyed) relay.destroy(err);
    }
  })();
  return { body: relay, state };
}

/** GLM5.2 507 错误帧判定：回显模型必须是 GLM5.2，同帧不能已有业务输出；
 *  不依赖 finish_reason 或 choices 的具体形状。 */
function isMoma507ErrorFrame(payload) {
  const code = payload?.error?.code;
  if (code !== 507 && code !== "507") return false;
  const responseModel = String(payload?.model ?? "").trim().toLowerCase();
  if (!MOMA_507_RETRY_RESPONSE_MODELS.has(responseModel)) {
    return false;
  }
  const choices = Array.isArray(payload?.choices) ? payload.choices : [];
  return choices.every((choice) => !hasBusinessOutput(choice?.delta)
    && !hasBusinessOutput(choice?.message));
}

/** 重试间隔等待，分片轮询以便客户端断连时尽早返回；断连返回 false。 */
async function waitMoma507RetryInterval(res) {
  const deadline = Date.now() + moma507RetryIntervalMs;
  while (Date.now() < deadline) {
    if (res.destroyed) return false;
    await new Promise((resolve) => setTimeout(resolve, Math.min(200, deadline - Date.now())));
  }
  return !res.destroyed;
}

// ---- W3C Trace Context 透传 ----------------------------------------------
// 引擎 otel 插件（OPENCODE_TRACE_PROPAGATION_PROVIDERS=*，otel-core.ts）给入站
// 请求注入 traceparent/tracestate，网关（APISIX）靠它把模型调用挂进同一条 trace。
// 本代理三个签名分支都重建全套出站请求头，2026-10-09 抓包确认 traceparent 在此跳
// 丢失、可观测链路断在网关前——透传是逐跳义务，这里必须抄给出站 headers。

/** W3C traceparent 标准格式：version-traceid-parentid-flags（小写 hex，无扩展段；
 *  00 版带扩展段按规范视为无效）。 */
const TRACEPARENT_HEADER_PATTERN = /^[0-9a-f]{2}-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/;

/** 读取并校验入站 W3C traceparent 头（唯一解析入口）：缺省/格式非法返回 null。 */
function readInboundTraceparent(req) {
  const inbound = req.headers["traceparent"];
  const traceparent = (Array.isArray(inbound) ? inbound[0] : inbound)?.toString().trim() ?? "";
  return TRACEPARENT_HEADER_PATTERN.test(traceparent) ? traceparent : null;
}

/** 从已校验的 traceparent 拆出 traceId/spanId（本代理只拆分，不生成/改写 traceparent）。 */
function traceIdsFromTraceparent(traceparent) {
  const [, traceId, spanId] = traceparent.split("-");
  return { traceId, spanId };
}

/** 把入站 W3C Trace Context 头（traceparent/tracestate）透传到出站 headers。
 *  traceparent 缺省或格式非法时整组不透传（孤立/垃圾 tracestate 无意义），头
 *  不存在时零改动。 */
function forwardTraceContextHeaders(req, headers) {
  const traceparent = readInboundTraceparent(req);
  if (!traceparent) return;
  headers["traceparent"] = traceparent;
  const inboundState = req.headers["tracestate"];
  const tracestate = (Array.isArray(inboundState) ? inboundState[0] : inboundState)?.toString().trim() ?? "";
  if (tracestate) headers["tracestate"] = tracestate;
}

// ---- request handling ----------------------------------------------------

/** 入站单值头归一：重复头取第一个，缺失/非字符串归一为空串（不做 trim）。 */
function inboundHeaderString(value) {
  const first = Array.isArray(value) ? value[0] : value;
  return typeof first === "string" ? first : "";
}

function readRawBody(req) {
  // 多模态请求会内联 Base64 图片（约膨胀 4/3），32 MB 仅作请求缓存的内存护栏。
  const MAX_REQUEST_BODY_BYTES = 32_000_000;
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_REQUEST_BODY_BYTES) {
        reject(new Error("request body too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(body);
}

function monitorClientDisconnect(req, res) {
  const controller = new AbortController();
  const abort = () => {
    if (!controller.signal.aborted) {
      controller.abort(new Error("downstream client disconnected"));
    }
  };
  req.once("aborted", abort);
  res.once("close", abort);
  if (req.aborted || res.destroyed) abort();
  return {
    signal: controller.signal,
    dispose() {
      req.off("aborted", abort);
      res.off("close", abort);
    },
  };
}

// 每次请求独享解析缓存；改写后同步替换缓存，始终对应最终出站报文。
function parseRequestPayload(body, cache) {
  if (cache?.body === body) return cache.payload;
  const payload = JSON.parse(body.toString("utf8"));
  if (cache) { cache.body = body; cache.payload = payload; }
  return payload;
}
function encodeRequestPayload(payload, cache) {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  if (cache) { cache.body = body; cache.payload = payload; }
  return body;
}

/**
 * Rewrite a real Auto request at the final local hop. Providers without an
 * Auto target return the original Buffer unchanged, so their payload remains
 * byte-for-byte identical to the request received from OpenCode.
 */
export function rewriteAutoRequestBody(body, autoTargetModelId, cache) {
  const targetModelId = String(autoTargetModelId ?? "").trim();
  if (!targetModelId) return { ok: true, body };

  let payload;
  try {
    payload = parseRequestPayload(body, cache);
  } catch {
    return {
      ok: false,
      error: "auto model request body must be valid JSON",
      errorCode: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelAutoRequestInvalid.code,
    };
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return {
      ok: false,
      error: "auto model request body must be a JSON object",
      errorCode: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelAutoRequestInvalid.code,
    };
  }
  if (payload.model !== AUTO_MODEL_ID) {
    return {
      ok: false,
      error: `auto model request must use model '${AUTO_MODEL_ID}'`,
      errorCode: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelAutoRequestInvalid.code,
    };
  }

  return {
    ok: true,
    body: encodeRequestPayload({ ...payload, model: targetModelId }, cache),
    requestedModelId: AUTO_MODEL_ID,
    effectiveModelId: targetModelId,
  };
}

// MoMA auto moderation policy is specific to this gateway route.
function isMomaAutoModelId(modelId) {
  const normalized = String(modelId ?? "").trim().toLowerCase();
  return normalized === AUTO_TARGET_MODEL_ID || normalized === "moma/auto";
}

// 目录 authType=BEARER_TOKEN（moma/九天平台模型）注册代理时透传的 moma 标志；
// 聚智（PANZHI，appId/appKey 签名）与用户自建模型都不带。auto 条目继承目标
// 模型的 auth（store.defaultModels），因此 auto 路由到 moma 目标时同样为 true。
function isMomaGatewayEntry(entry) {
  return entry?.type === "gateway" && entry.moma === true;
}

/**
 * 出站 moma 网关模型请求体补上网关字段 `enable_moderation: false`：
 * 目录 authType=BEARER_TOKEN 的模型（entry.moma 标志，含 auto 改写后的
 * moma 目标），以及 auto 字面目标（`moma/coding-auto`/旧 `moma/auto`，
 * 兜住未带标志的历史 models.json）。本端已有 MAF，网关侧再审会重复拦截；
 * 聚智与其它模型原样返回同一 Buffer。
 */
export function injectMomaModerationFlag(body, modelId, entry, cache) {
  if (!isMomaAutoModelId(modelId) && !isMomaGatewayEntry(entry)) return body;
  let payload;
  try {
    payload = parseRequestPayload(body, cache);
  } catch {
    return body;
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return body;
  if (payload.enable_moderation === false) return body;
  return encodeRequestPayload({ ...payload, enable_moderation: false }, cache);
}

// 网关 auto-router 的内置候选清单：云端策略未命中/拉取失败时的回退值，属于与网关
// 的部署契约。只有 auto 目标模型的请求会收到该插件，其他模型路由不注入。
export const MOMA_AUTO_ROUTER_PLUGIN = Object.freeze({
  id: "auto-router",
  allowed_models: Object.freeze([
    "jiutian/jiutian-lan-236b",
    "deepseek/deepseek-v4-flash",
    "z.ai/glm-5.2",
  ]),
});

// auto-router 候选清单解析器注入点（由 main.mjs 装配）：按会话/父会话查云端策略
// 缓存并返回 allowed_models；返回 null/空数组表示未命中 → 回退内置清单。代理不直接
// import 云策略模块（避免 model-proxy → 策略缓存 → ... 的环），只保留这个可测试的
// 纯注入点。
let autoRouterAllowedModelsResolver = null;

/**
 * 装配 auto-router 候选清单解析器；传非函数即清除。
 *
 * @param {((context: {
 *   providerId: string,
 *   modelId: string,
 *   sessionId: string,
 *   parentSessionId: string,
 * }) => readonly string[] | null | undefined) | null} resolver
 */
export function setAutoRouterAllowedModelsResolver(resolver) {
  autoRouterAllowedModelsResolver = typeof resolver === "function" ? resolver : null;
}

/** 调用注入的解析器；未装配或抛异常一律返回 null（回退内置清单，绝不影响转发）。 */
function resolveAutoRouterAllowedModels(context) {
  if (!autoRouterAllowedModelsResolver) return null;
  try {
    return autoRouterAllowedModelsResolver(context);
  } catch (err) {
    // 云端策略解析失败只降级回退，不得让模型请求 500；留一行日志便于定位。
    logProxyEvent("auto_router_resolver_failed", {
      providerId: context.providerId,
      modelId: context.modelId,
      sessionId: context.sessionId || null,
      parentSessionId: context.parentSessionId || null,
      error: err?.message || String(err),
    });
    return null;
  }
}

/** 云端候选清单只接受非空字符串数组（元素不能是空串）；其余一律回退内置清单。 */
function normalizeAutoRouterAllowedModels(allowedModels) {
  if (
    Array.isArray(allowedModels)
    && allowedModels.length > 0
    && allowedModels.every((model) => typeof model === "string" && model.trim())
  ) {
    return allowedModels;
  }
  return MOMA_AUTO_ROUTER_PLUGIN.allowed_models;
}

/**
 * 向 auto 目标模型的请求体注入网关 auto-router 插件。
 * allowedModels 是调用方按会话/父会话解析出的云端候选清单；非法/缺省时回退
 * MOMA_AUTO_ROUTER_PLUGIN.allowed_models。前两参沿用本文件既有约定不做 JSDoc 标注。
 *
 * @param {unknown} [allowedModels]
 * @param {object} [cache]
 */
export function injectMomaAutoRouterPlugin(body, modelId, allowedModels, cache) {
  if (modelId !== AUTO_TARGET_MODEL_ID) return body;
  let payload;
  try {
    payload = parseRequestPayload(body, cache);
  } catch {
    return body;
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return body;
  const plugins = Array.isArray(payload.plugins) ? payload.plugins : [];
  return encodeRequestPayload({
    ...payload,
    plugins: [
      ...plugins.filter((plugin) => plugin?.id !== "auto-router"),
      {
        id: MOMA_AUTO_ROUTER_PLUGIN.id,
        allowed_models: normalizeAutoRouterAllowedModels(allowedModels),
      },
    ],
  }, cache);
}

/** 只读解析请求体里的 model 字段，仅用于计算 x-model-name 追踪头。
 *  解析失败（非 JSON / 无 model）返回 null —— 不影响原样转发，不拒绝请求。 */
function readRequestBodyModelId(body, cache) {
  try {
    const payload = parseRequestPayload(body, cache);
    return typeof payload?.model === "string" ? payload.model : null;
  } catch {
    return null;
  }
}

/** 统一的转发结果：{ status, contentType, body: Readable | null }。
 *  Connect-stage abort only: the timer is cleared as soon as response headers
 *  arrive; after that the shared pipe's idle timeout owns the stream (no
 *  absolute duration cap). */
function abortReason(signal) {
  return signal?.reason instanceof Error
    ? signal.reason
    : new Error("downstream client disconnected");
}

async function forwardWithFetch(target, headers, body, signal) {
  const controller = new AbortController();
  const abortFromDownstream = () => controller.abort(abortReason(signal));
  if (signal?.aborted) abortFromDownstream();
  else signal?.addEventListener("abort", abortFromDownstream, { once: true });
  const connectTimer = setTimeout(
    () => controller.abort(new Error(`upstream connect timeout after ${connectTimeoutMs}ms`)),
    connectTimeoutMs,
  );
  if (connectTimer.unref) connectTimer.unref();
  try {
    // 上游转发经统一内网入口(Chromium 网络栈,遵循系统代理;省侧「仅系统代理
    // 可达」的办公网上 undici 直连会失败,见 intranet-fetch.mjs)。net.fetch 的
    // response.body 是标准 WHATWG ReadableStream,Readable.fromWeb 增量消费
    // 已实测可行。
    const upstream = await requestIntranet(target, {
      method: "POST",
      headers,
      body,
      signal: controller.signal,
    });
    return {
      status: upstream.status,
      contentType: upstream.headers.get("content-type") || "application/json",
      traceId: upstream.headers.get("x-trace-id") || null,
      apiTraceId: upstream.headers.get("api-trace-id") || null,
      body: upstream.body ? nodeReadableFromWeb(upstream.body) : null,
    };
  } finally {
    clearTimeout(connectTimer);
    signal?.removeEventListener("abort", abortFromDownstream);
  }
}

/** 需要自定义 Host 头时改用 node:http —— fetch(undici) 会把 Host 当作 forbidden
 *  header 丢掉，而网关（APISIX）正是靠 Host 把请求路由到后端模型服务的。
 *  Same two-stage semantics as forwardWithFetch: connect-stage timer here,
 *  idle-stage in pipeUpstreamToClient. */
function forwardWithHostHeader(target, headers, body, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortReason(signal));
      return;
    }

    const u = new URL(target);
    const mod = u.protocol === "https:" ? https : http;
    let settled = false;
    let connectTimer = null;
    let request;
    const cleanup = () => {
      if (connectTimer) {
        clearTimeout(connectTimer);
        connectTimer = null;
      }
      signal?.removeEventListener("abort", abortFromDownstream);
    };
    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };
    const abortFromDownstream = () => {
      const err = abortReason(signal);
      request.destroy(err);
      fail(err);
    };
    // HTTPS: Node 默认会拿出站 Host 头做证书校验。网关走公网域名 TLS 时仍要带
    // 内网路由 Host（如 moma.hq.cmcc），必须显式 servername=URL 主机名，否则报
    // ERR_TLS_CERT_ALTNAME_INVALID（Host not found; altnames: DNS:…）。
    request = mod.request(
      {
        protocol: u.protocol,
        hostname: u.hostname,
        port: u.port,
        path: `${u.pathname}${u.search}`,
        method: "POST",
        headers: { ...headers, "Content-Length": Buffer.byteLength(body) },
        ...(u.protocol === "https:" ? { servername: u.hostname } : {}),
      },
      (upstream) => {
        if (settled) {
          upstream.destroy();
          return;
        }
        settled = true;
        cleanup(); // headers arrived — connect stage over
        resolve({
          status: upstream.statusCode ?? 502,
          contentType: upstream.headers["content-type"] || "application/json",
          traceId: upstream.headers["x-trace-id"] || null,
          apiTraceId: upstream.headers["api-trace-id"] || null,
          body: upstream,
        });
      },
    );
    connectTimer = setTimeout(() => {
      const err = new Error(`upstream connect timeout after ${connectTimeoutMs}ms`);
      request.destroy(err);
      fail(err);
    }, connectTimeoutMs);
    if (connectTimer.unref) connectTimer.unref();
    request.on("error", fail);
    signal?.addEventListener("abort", abortFromDownstream, { once: true });
    request.end(body);
  });
}

// ---- <think> → reasoning_content SSE rewriting ----------------------------
// 聚智 glm-5 等模型把思考过程以 <think>…</think> 内联在 content 文本里下发，
// 而不是 OpenAI 约定的 delta.reasoning_content 字段。opencode 的
// @ai-sdk/openai-compatible 只认 reasoning_content，内联思考会混进正文，
// 页面上看不到独立的思考区块。这里在透传 SSE 时把 <think> 段实时改写成
// reasoning_content delta；上游不下发标签时帧原样透传。
//
// 注意网关（APISIX）会给聚智路由返回 text/event-stream 正文但标成
// application/json，所以是否改写靠嗅探正文（首帧非空白字节是不是 SSE 字段行），
// 不信任 Content-Type。

const THINK_OPEN = "<think>";
const THINK_CLOSE = "</think>";

/** buf 尾部与 tag 前缀重叠的最长长度（标签可能被拆到下一个 delta）。 */
function partialTagSuffix(buf, tag) {
  const max = Math.min(buf.length, tag.length - 1);
  for (let len = max; len > 0; len--) {
    if (buf.endsWith(tag.slice(0, len))) return len;
  }
  return 0;
}

/**
 * 单 choice 的 <think> 状态机：pre → think → post。
 * feed(text) 返回 [{ field: "content" | "reasoning_content", text }]，可能是
 * 空数组（文本被暂扣，等待跨 delta 边界的标签补齐）。flush() 在流结束时吐出
 * 暂扣的尾巴，保证一个字符都不丢。
 */
export function createThinkRewriter() {
  let mode = "pre";
  let carry = "";
  let out = [];
  const emit = (field, text) => {
    if (text) out.push({ field, text });
  };

  function feed(text) {
    out = [];
    let buf = carry + text;
    carry = "";
    for (;;) {
      if (mode === "post") {
        emit("content", buf);
        return out;
      }
      const tag = mode === "pre" ? THINK_OPEN : THINK_CLOSE;
      const field = mode === "pre" ? "content" : "reasoning_content";
      const idx = buf.indexOf(tag);
      if (idx === -1) {
        const keep = partialTagSuffix(buf, tag);
        emit(field, buf.slice(0, buf.length - keep));
        carry = buf.slice(buf.length - keep);
        return out;
      }
      emit(field, buf.slice(0, idx));
      buf = buf.slice(idx + tag.length);
      mode = mode === "pre" ? "think" : "post";
    }
  }

  function flush() {
    out = [];
    if (carry) {
      emit(mode === "think" ? "reasoning_content" : "content", carry);
      carry = "";
    }
    return out;
  }

  return { feed, flush };
}

/**
 * 改写一个 chat.completion.chunk：把 delta.content 里的 <think> 段搬进
 * reasoning_content。返回要下发的 chunk 数组（0 个 = 整帧文本被暂扣；
 * 2 个 = 一帧内跨了 </think> 边界，思考段与正文段拆成两帧）。
 * rewriters/templates 按 choice.index 各持一份，跨帧保持状态。
 */
export function rewriteSseChunk(chunk, rewriters, templates) {
  if (!chunk || !Array.isArray(chunk.choices) || chunk.choices.length === 0) {
    return [chunk];
  }
  const frames = [];
  for (const choice of chunk.choices) {
    const delta = choice?.delta;
    if (!delta || typeof delta.content !== "string" || delta.content.length === 0) {
      frames.push({ ...chunk, choices: [choice] });
      continue;
    }
    const key = choice.index ?? 0;
    let rewriter = rewriters.get(key);
    if (!rewriter) {
      rewriter = createThinkRewriter();
      rewriters.set(key, rewriter);
    }
    templates.set(key, chunk);
    const segments = rewriter.feed(delta.content);
    if (segments.length === 0) {
      // 文本全被暂扣（疑似半个标签）；其余字段（role/finish_reason 等）仍要下发
      const rest = { ...delta };
      delete rest.content;
      if (Object.keys(rest).length > 0) {
        frames.push({ ...chunk, choices: [{ ...choice, delta: rest }] });
      }
      continue;
    }
    for (const segment of segments) {
      const nextDelta = { ...delta };
      delete nextDelta.content;
      delete nextDelta.reasoning_content;
      nextDelta[segment.field] = segment.text;
      frames.push({ ...chunk, choices: [{ ...choice, delta: nextDelta }] });
    }
  }
  return frames;
}

/**
 * 改写一个 SSE 事件（不含结尾空行）。返回要下发的事件字符串数组。
 * 只有「单个 data: 行且是可解析的 JSON chunk」才改写；其余（注释、event:/id:
 * 行、[DONE]、多 data 行、非 JSON）原样返回。改写后一帧可能扩成两帧——必须
 * 作为独立事件下发，同一个事件里放两个 data: 行会被客户端按 SSE 规范拼成
 * 一条消息，JSON 就坏了。
 * onChunk 是可选的纯观察回调：每个成功解析的 chunk 都会先传给它（usage 观测用），
 * 回调异常被吞掉，绝不影响改写与下发。
 */
function parseSseEventChunk(event) {
  const lines = event.split(/\r?\n/);
  const dataLines = lines.filter((line) => line.startsWith("data:"));
  if (dataLines.length !== 1) return null;
  const payload = dataLines[0].slice(5).trim();
  if (!payload || payload === "[DONE]") return null;
  try {
    return JSON.parse(payload);
  } catch {
    return null;
  }
}

function transformSseEvent(event, rewriters, templates, onChunk) {
  const lines = event.split(/\r?\n/);
  const dataLines = lines.filter((line) => line.startsWith("data:"));
  if (dataLines.length !== 1) return [event];
  const chunk = parseSseEventChunk(event);
  if (!chunk) return [event];
  if (onChunk) {
    try {
      onChunk(chunk);
    } catch {
      // 观察回调的异常不进管道。
    }
  }
  const prefix = lines.filter((line) => !line.startsWith("data:") && line.trim() !== "");
  return rewriteSseChunk(chunk, rewriters, templates).map((rewritten) =>
    [...prefix, `data: ${JSON.stringify(rewritten)}`].join("\n"),
  );
}

/**
 * 增量变换 sink：把上游字节流转成发往客户端的写盘——嗅探 SSE，逐事件做
 * <think> 改写，非 SSE 正文原样写回。pipeUpstream（测试入口）与
 * pipeUpstreamToClient（生产管道）共用这同一份实现，改写行为不存在第二份。
 * options.onChunk：每个成功解析的 SSE chunk 的观察回调（见 transformSseEvent）。
 */
function createUpstreamBodyWriter(res, options = {}) {
  const { onChunk } = options;
  const decoder = new StringDecoder("utf8");
  const rewriters = new Map();
  const templates = new Map();
  let pending = "";
  let mode = null; // null = 嗅探中, "sse", "raw"

  const write = (chunk) => {
    if (mode === "raw") {
      res.write(chunk);
      return;
    }
    pending += decoder.write(chunk);
    if (mode === null) {
      // 等够非空白字节再判定，避免首 chunk 只有一两个字节时误判
      if (pending.trimStart().length < 5) return;
      mode = /^\s*(data:|event:|id:|retry:|:)/.test(pending) ? "sse" : "raw";
      if (mode === "raw") {
        res.write(pending);
        pending = "";
        return;
      }
    }
    let match;
    while ((match = pending.match(/\r?\n\r?\n/)) !== null) {
      const event = pending.slice(0, match.index);
      pending = pending.slice(match.index + match[0].length);
      if (!event.trim()) continue;
      for (const out of transformSseEvent(event, rewriters, templates, onChunk)) {
        res.write(`${out}\n\n`);
      }
    }
  };

  const end = () => {
    pending += decoder.end();
    if (mode === "raw") {
      if (pending) res.write(pending);
      return;
    }
    if (pending.trim()) {
      for (const out of transformSseEvent(pending, rewriters, templates, onChunk)) {
        res.write(`${out}\n\n`);
      }
    }
    // 流结束：把暂扣的半截标签/思考尾巴吐出去，一个字符都不丢
    for (const [key, rewriter] of rewriters) {
      const template = templates.get(key);
      if (!template) continue;
      for (const segment of rewriter.flush()) {
        const out = {
          ...template,
          choices: [{ index: key, delta: { [segment.field]: segment.text } }],
        };
        res.write(`data: ${JSON.stringify(out)}\n\n`);
      }
    }
  };

  return { write, end };
}

/** 把上游正文 pipe 给客户端；正文嗅探为 SSE 时逐事件做 <think> 改写。
 *  Exported for testing (model-proxy.test.mjs drives it with a mock res). */
export async function pipeUpstream(nodeStream, res, options = {}) {
  const writer = createUpstreamBodyWriter(res, options);
  for await (const chunk of nodeStream) {
    writer.write(chunk);
  }
  writer.end();
  res.end();
}

/** 只接受正常任务专用归属头，不能用追踪轮次或 current-turn 兜底。 */
export function createResponseModelRecorder(sessionId, requestHeaders, writeModel = writeResponseModel) {
  const turnId = requestHeaders[RESPONSE_MODEL_TURN_HEADER];
  let recorded = null;
  return (chunk) => {
    if (!sessionId || typeof turnId !== "string" || !turnId.trim() || typeof chunk.model !== "string" || chunk.model === recorded) return;
    try {
      writeModel(sessionId, turnId, chunk.model);
      recorded = chunk.model;
    } catch (error) {
      logProxyEvent("response_model_write_failed", { error: error?.code ?? error?.name });
    }
  };
}

/**
 * The single streaming pipe production requests funnel into. Enforces the
 * module invariant: the downstream connection always ends with a definite,
 * logged outcome — `completed` | `empty-stream` | `upstream-error` |
 * `idle-timeout` | `client-abort` — never a silent hang, and never a
 * zero-byte body dressed up as success. Bytes reach the client through the
 * same createUpstreamBodyWriter transform as pipeUpstream (SSE <think>
 * rewriting included); only the lifecycle (idle watchdog, byte counting,
 * termination logging) is added here.
 */
function pipeUpstreamToClient({
  providerId,
  target,
  modelCallId = null,
  traceId = null,
  apiTraceId = null,
  upstreamState = null,
  registrySessionId = "",
  registryMsgId = "",
  registryTraceId = "",
  registrySpanId = "",
  requestHeaders = {},
  upstreamStream,
  res,
  startedAt,
  callCapture,
  requestBytes,
  modelId,
  upstreamBody,
  upstreamStatus,
  upstreamContentType,
  contextObservation,
  reporting,
}) {
  let bytes = 0;
  let settled = false;
  let idleTimer = null;
  // 记录最后一个带 usage 的 SSE 帧里的前缀缓存命中数（纯观察；raw 非 SSE 正文
  // 不解析——引擎 chat/completions 恒为 SSE，raw 路径没有观测意义）。
  let lastCacheUsage = null;
  // moma 响应体身份（纯观察）：OpenAI 兼容帧自带 model 字段（网关实际服务的
  // 模型，auto 改写后可能与请求体不同），moma 网关帧另带 provider 字段；各取
  // 最后一个非空值，随 trace registry 落盘供二开 OTEL 插件上报 ops tempo。
  // 507 重试换新上游流时后写覆盖前值，自然取最终响应；raw 非 SSE 正文与
  // extractCacheUsage 同口径不解析，取不到就不带字段。
  let lastResponseModel = "";
  let lastResponseProvider = "";
  const recordResponseModel = createResponseModelRecorder(registrySessionId, requestHeaders);
  const writer = createUpstreamBodyWriter(res, {
    onChunk: (chunk) => {
      recordResponseModel(chunk);
      if (typeof chunk?.model === "string" && chunk.model.trim()) lastResponseModel = chunk.model.trim();
      if (typeof chunk?.provider === "string" && chunk.provider.trim()) lastResponseProvider = chunk.provider.trim();
      const usage = extractCacheUsage(chunk);
      if (usage) lastCacheUsage = usage;
    },
  });

  // 基线行为：收到上游响应头后立即透传，流原样转发给客户端。
  res.writeHead(upstreamStatus, { "Content-Type": upstreamContentType });

  // 调用方约定：completed 收尾必须先 finish() 再 writer.end()/res.end()——finish
  // 里同步落盘 trace registry，引擎见到流尾（[DONE]/响应 end）即标记消息完成、
  // OTEL 插件随即 resolve registry；若 res.end() 先行，回环下引擎可能先于落盘
  // 完成消息，moma trace 字段丢失（2026-09-24 实机复现：并发会话偶发挂不上）。
  const finish = (reason, extra) => {
    if (settled) return;
    settled = true;
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    if (callCapture) {
      callCapture.status = reason;
      callCapture.finishedAt = Date.now();
      // 网关 usage（最后一个带 usage 的 SSE 帧）：内部调用合成上报条目的
      // token 来源。input 拆掉缓存读、与引擎五桶口径一致；流被中止等拿不到
      // usage 帧时不带字段，插件按 0 上报。
      if (lastCacheUsage) {
        callCapture.inputTokens = Math.max(lastCacheUsage.prompt - lastCacheUsage.hit, 0);
        callCapture.outputTokens = lastCacheUsage.completion;
        callCapture.cacheReadTokens = lastCacheUsage.hit;
      }
      writeModelCallCapture(callCapture, reporting);
    }
    recordStreamOutcome({
      providerId,
      host: targetHost(target),
      reason,
      bytes,
      durationMs: Date.now() - startedAt,
      finishedAt: Date.now(),
    });
    // moma trace id registry：每次模型调用恰好一条（成功/失败/中止都写，trace id 缺
    // 记 null），供二开 OTEL 插件按 sessionID:msgId 键的追加顺序对齐进 api_request /
    // api_error 属性。recordModelTrace 自身全路径 fail-silent，绝不影响转发链路；
    // 无 sessionId / 路径未配置时静默跳过（与 buildModelCallCapture 同口径）。
    const finalTraceId = upstreamState ? upstreamState.current.traceId : traceId;
    const finalApiTraceId = upstreamState ? upstreamState.current.apiTraceId : apiTraceId;
    const finalResponseProvider = lastResponseProvider || providerId;
    if (!lastResponseProvider && providerId) {
      // 响应体缺 provider 字段（网关未回显 / 非 SSE / 解析失败），兜底用请求侧 providerId；
      // 打一条独立事件方便在主日志里按 modelCallId 关联排查。
      logProxyEvent("response_provider_fallback", {
        providerId,
        modelCallId,
        sessionId: registrySessionId,
        msgId: registryMsgId,
        reason,
      });
    }
    recordModelTrace({
      sessionId: registrySessionId,
      msgId: registryMsgId,
      // 入站 traceparent 拆出的 W3C 上下文（引擎 otel 插件按本次 llm span 注入）：
      // 二开插件据此按 traceId/spanId 精确匹配模型调用，标题生成等内部调用插队
      // 时不再按序错位；缺失记空串 → 插件退回按序消费。
      traceId: registryTraceId,
      spanId: registrySpanId,
      modelCallId,
      xTraceId: finalTraceId,
      apiTraceId: finalApiTraceId,
      providerId,
      model: modelId,
      // moma 响应体身份（SSE 帧观察值；provider 兜底到请求侧 providerId，model 无兜底）。
      responseModel: lastResponseModel,
      responseProvider: finalResponseProvider,
      reason,
    });
    logProxyEvent("stream_end", {
      providerId,
      host: targetHost(target),
      modelCallId,
      "x-trace-id": finalTraceId,
      "api-trace-id": finalApiTraceId,
      reason,
      bytes,
      durationMs: Date.now() - startedAt,
      ...(lastCacheUsage
        ? {
            cache: {
              hit: lastCacheUsage.hit,
              prompt: lastCacheUsage.prompt,
              hitRatio: lastCacheUsage.prompt > 0
                ? Math.round((lastCacheUsage.hit / lastCacheUsage.prompt) * 1000) / 1000
                : null,
              source: lastCacheUsage.source,
            },
          }
        : {}),
      ...extra,
    });
    // 保留压缩后用量展示所需的校准与分类，不参与发送或压缩决策。
    if (reason === "completed") {
      recordPromptCalibration(modelId, requestBytes, lastCacheUsage?.prompt);
      if (lastCacheUsage && contextObservation) {
        try { recordContextRequest(contextObservation); } catch (error) { console.warn("[context-usage] observation failed", error); }
      }
    }
  };

  // Idle (not absolute) timeout: every received chunk re-arms the timer, so a
  // stream that keeps producing bytes lives as long as it needs to.
  const armIdleTimer = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      finish("idle-timeout");
      upstreamStream.destroy();
      res.destroy();
    }, streamIdleTimeoutMs);
    if (idleTimer.unref) idleTimer.unref();
  };
  armIdleTimer();

  upstreamStream.on("data", (chunk) => {
    bytes += chunk.length;
    armIdleTimer();
    writer.write(chunk);
  });
  upstreamStream.on("end", () => {
    // 零字节响应在任何形态下都不是合法的 chat/completions 结果：SSE 至少有一帧
    // data + [DONE]，非流式至少有 JSON body。空流按既有约定断开（引擎按可重试
    // 传输错误处理），不伪装成 completed。
    //
    // 此前这里无条件 finish("completed") + res.end()：引擎因此收到一条零产出却
    // 「正常收尾」的 assistant 消息，本步没有 tool call，session.prompt 直接
    // exiting loop，29 分钟的任务被渲染成「已完成」而待办还剩 4 项未做。
    if (bytes === 0) {
      finish("empty-stream");
      res.destroy();
      return;
    }
    // 先 finish（落盘 trace registry）再 flush 流尾，见 finish 定义处约定。
    finish("completed");
    writer.end();
    res.end();
  });
  upstreamStream.on("error", (err) => {
    finish("upstream-error", { error: err?.message || String(err) });
    res.destroy();
  });
  // 'close' fires on ANY downstream teardown; only the first outcome counts,
  // so a close racing in before 'end'/'error' means the client went away.
  res.on("close", () => {
    if (settled) return;
    finish("client-abort");
    upstreamStream.destroy();
  });
}

async function handle(req, res) {
  const contextOwner = captureContextUsageOwner();
  try {
    const url = new URL(req.url, "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/p/health") {
      return sendJson(res, 200, { ok: true, providers: [...registry.keys()] });
    }
    // Route: POST /p/<providerId>/chat/completions
    const m = url.pathname.match(/^\/p\/([^/]+)\/chat\/completions\/?$/);
    if (!m || req.method !== "POST") {
      return sendJson(res, 404, { error: "not found" });
    }
    const providerId = decodeURIComponent(m[1]);
    const entry = registry.get(providerId);
    if (!entry) {
      return sendJson(res, 502, { error: `model provider '${providerId}' not registered in signing proxy` });
    }

    const owner = ownRequest(req, res);
    const reporting = captureReportingScope();
    owner.assertCurrent();
    const body = await owner.wait(readRawBody(req));
    owner.assertCurrent();
    const isAutoProvider = providerId === AUTO_PROVIDER_ID;
    if (isAutoProvider && !String(entry.autoTargetModelId ?? "").trim()) {
      return sendJson(res, 502, {
        error: "auto model target is not configured",
        code: MOBILEWORK_MODEL_ERROR_DEFINITIONS.modelAutoTargetMissing.code,
      });
    }
    // 请求体改写：mw-auto 按条目目标强制改写；其余 provider 原样透传。
    const requestBodyCache = {};
    const rewritten = rewriteAutoRequestBody(
      body,
      isAutoProvider ? entry.autoTargetModelId : undefined,
      requestBodyCache,
    );
    if (!rewritten.ok) {
      return sendJson(res, 400, { error: rewritten.error, code: rewritten.errorCode });
    }
    if (rewritten.effectiveModelId) {
      logProxyEvent("model_rewrite", {
        providerId,
        requestedModelId: rewritten.requestedModelId,
        effectiveModelId: rewritten.effectiveModelId,
      });
    }
    // auto 请求已改写为 target 模型,校准与判窗都按改写后的模型身份走。
    const effectiveModelId = rewritten.effectiveModelId ?? readRequestBodyModelId(rewritten.body, requestBodyCache);
    // 入站会话头在请求体注入前统一读取，网关出站头与 auto-router 云端清单解析共用：
    // 引擎 v1.16.2 对非 opencode provider 发 x-session-affinity（当前会话 id）与
    // x-parent-session-id（仅子代理会话有，指向父会话）；更高版本改带 X-Session-Id。
    // 会话 id 取 x-session-id ?? x-session-affinity（重复头取第一个），缺失为空串。
    const sessionId = inboundHeaderString(
      req.headers["x-session-id"] ?? req.headers["x-session-affinity"],
    ).trim();
    const parentSessionId = inboundHeaderString(req.headers["x-parent-session-id"]).trim();
    // 只有 auto 目标模型的请求会注入 auto-router 插件；也只在这时按会话/父会话解析
    // 云端候选清单，其他模型/provider 一律不调用解析器（避免副作用）。未命中/解析
    // 失败 → null → injectMomaAutoRouterPlugin 回退内置清单。
    const autoRouterAllowedModels = effectiveModelId === AUTO_TARGET_MODEL_ID
      ? resolveAutoRouterAllowedModels({
        providerId,
        modelId: effectiveModelId,
        sessionId,
        parentSessionId,
      })
      : null;
    const upstreamBody = injectMomaAutoRouterPlugin(
      injectMomaModerationFlag(rewritten.body, effectiveModelId, entry, requestBodyCache),
      effectiveModelId,
      autoRouterAllowedModels,
      requestBodyCache,
    );

    const startedAt = Date.now();
    let contextObservation;
    try {
      contextObservation = prepareContextRequest({
        sessionId: req.headers["x-session-id"] ?? req.headers["x-session-affinity"],
        messageId: req.headers["x-msg-id"],
        agent: decodeURIComponent(String(req.headers["x-mw-context-agent"] ?? "")),
        mcpNames: JSON.parse(decodeURIComponent(String(req.headers["x-mw-context-mcp"] ?? "%5B%5D"))),
        providerId: isAutoProvider ? entry.autoTargetProviderId : providerId,
        modelId: effectiveModelId, payload: parseRequestPayload(upstreamBody, requestBodyCache), startedAt,
      }, contextOwner);
    } catch { /* 观察失败不影响模型请求。 */ }

    /** @type {Record<string, string>} */
    let headers;
    let target;
    // 网关分支发往网关的追踪 id（x-msg-id/x-model-call-id），随调用捕获
    // 落盘供上报插件复用；非网关分支为空对象（捕获不带这两个字段）。
    let gatewayTrace = {};
    // 本轮刚带上 x-req-prompt：等上游真正收到请求（拿到响应头）再记账，
    // 连接失败重试时仍能补上首请求提示词。
    let reqPromptTurnToMark = "";
    // moma trace id registry 的关联键（二开 OTEL 插件按 sessionID:msgId 消费）：
    // 只有网关分支能拿到引擎注入的会话亲和头，非网关分支恒为空串 → 不写 registry。
    let registrySessionId = "";
    let registryMsgId = "";
    // 入站 W3C 上下文（traceparent 的 traceId/spanId）：随 registry 落盘供插件按
    // llm span 精确匹配。
    let registryTraceId = "";
    let registrySpanId = "";
    if (entry.type === "panzhi") {
      headers = panzhiHeaders(entry);
      target = entry.upstreamUrl; // full endpoint, POST directly
    } else if (entry.type === "gateway") {
      const token = await owner.wait(resolveGatewayToken(entry));
      owner.assertCurrent();
      if (!token) {
        return sendJson(res, 401, {
          error: "模型网关需要统一身份认证：请先登录后再使用该模型",
        });
      }
      headers = gatewayHeaders(entry, entry.upstreamUrl, token);
      // 网关两种地址形态都要支持：MoMA 给的是完整 endpoint（.../v1/chat/completions），
      // 聚智给的是 base（.../v1），按 OpenAI 约定由客户端补 /chat/completions。
      target = gatewayTarget(entry.upstreamUrl);
      // 会话/模型追踪头（网关侧与上报对账用）。x-model-name = <providerID>/<modelID>，
      // 与上报载荷同口径：auto 报智能推荐身份 mw-auto/auto（2026-09-06 CMCC 口径，
      // 不再映射实际目标）。请求体改写为目录选定的自动目标——网关按 body 路由，
      // 头记录用户选择的模型身份。
      // 会话 id 已在请求体注入前从引擎会话头归一（见上方 sessionId），这里只补出站头。
      if (sessionId) headers["x-session-id"] = sessionId;
      // 轮次/调用追踪头（网关联动上报三头）：x-msg-id=轮锚（主会话当前轮用户
      // 消息 id；子代理会话取父会话当前轮 id，见下方）；x-model-call-id=代理
      // 生成的 mcall_<UUID>（与上报插件同格式），随捕获落盘供插件复用，网关
      // 收到的即上报最终值。x-req-prompt 只在每轮第一个网关请求带一次。
      const modelCallId = `mcall_${randomUUID()}`;
      headers["x-model-call-id"] = modelCallId;
      // 新旧网关追踪头共享同一身份，兼容既有上报关联。
      headers["x-step-id"] = modelCallId;
      const headerMsgId = inboundHeaderString(req.headers["x-msg-id"]).trim();
      const headerOwnMsgId = inboundHeaderString(req.headers[GATEWAY_OWN_MSG_ID_HEADER]).trim();
      const headerParentMsgId = inboundHeaderString(req.headers[GATEWAY_PARENT_MSG_ID_HEADER]).trim();
      const ownPointer = sessionId ? readCurrentTurnPointer(sessionId, reporting) : null;
      const parentPointer = parentSessionId ? readCurrentTurnPointer(parentSessionId, reporting) : null;
      // 本机 trace registry / OTEL 关联仍用本会话自己的轮锚（子会话的消息 id）；
      // 网关 x-msg-id 在子代理场景改用**发起委派的父轮**用户消息 id——网关按
      // 父 msgId 聚合 token，子代理自己的消息 id 不是聚合单位。引擎插件的
      // x-mw-parent-msg-id（task part 链接）优先于父会话 current-turn 指针：
      // 父会话排队新消息时指针已前移，不能让子代理串到新轮。
      const localTurnMsgId = headerOwnMsgId || ownPointer?.turnId || headerMsgId;
      const traceMsgId = parentSessionId
        ? (headerParentMsgId || parentPointer?.turnId || headerMsgId || localTurnMsgId)
        : (headerMsgId || ownPointer?.turnId || "");
      if (traceMsgId) {
        headers["x-msg-id"] = traceMsgId;
        headers["x-turn-id"] = traceMsgId;
        // 记下本轮最后一次网关调用：结算时 checkMessage 带 x-model-call-id 让云端
        // 校验这次调用是否已经入账（见上方 lastGatewayModelCallByMsgId）。
        rememberGatewayModelCall(traceMsgId, modelCallId);
      }
      registrySessionId = sessionId;
      registryMsgId = localTurnMsgId;
      // 每轮第一个网关 API 请求带用户提示词（x-req-prompt）：子代理若恰好是
      // 该轮第一个网关请求，用父会话指针的提示词补位（指针已前移时宁可不带）；
      // 随后同轮调用不再重复。标题/压缩/摘要/引擎记忆等内部调用不算用户轮。
      // 提示词优先取上报插件的当前轮指针（含记忆整理固定文案），关上报时从
      // 请求体最后一条 user 消息兜底；非 ASCII 用 encodeURIComponent。
      const inboundAgent = decodeHeaderComponent(req.headers["x-mw-context-agent"]);
      const promptPointer = parentSessionId ? parentPointer : ownPointer;
      if (traceMsgId && !hasReqPromptSent(traceMsgId)) {
        const internalKind = resolveInternalKind(req, ownPointer, upstreamBody, requestBodyCache);
        const pointerMatchesTurn = promptPointer?.turnId === traceMsgId;
        const pointerPrompt = pointerMatchesTurn ? promptPointer?.prompt ?? "" : "";
        const prompt = resolveGatewayReqPrompt({
          internalKind,
          pointerPrompt,
          pointerMatchesTurn,
          parentSessionId,
          agent: inboundAgent,
          body: upstreamBody,
          cache: requestBodyCache,
        });
        const preview = truncateGatewayReqPrompt(prompt);
        if (preview) {
          headers[GATEWAY_REQ_PROMPT_HEADER] = encodeURIComponent(preview);
          reqPromptTurnToMark = traceMsgId;
        }
      }
      // 入站 traceparent = 引擎 otel 插件按本次 llm span 注入的 W3C 上下文：拆出
      // traceId/spanId 写进 registry，插件侧用 msgSpan.spanContext() 精确匹配本次
      // 模型调用（标题生成等内部调用插队导致按序消费错位的修复）。只拆分，不生成/
      // 改写 traceparent；缺失（trace 未开启）记空串 → 插件退回按序消费。
      const inboundTraceparent = readInboundTraceparent(req);
      if (inboundTraceparent) {
        const traceIds = traceIdsFromTraceparent(inboundTraceparent);
        registryTraceId = traceIds.traceId;
        registrySpanId = traceIds.spanId;
      }
      const traceModelId = effectiveModelId;
      headers["x-model-name"] = formatModelRef({
        providerID: isAutoProvider ? AUTO_PROVIDER_ID : providerId,
        modelID: isAutoProvider ? AUTO_MODEL_ID : traceModelId ?? "",
      });
      gatewayTrace = {
        msgId: traceMsgId,
        modelCallId,
        // 上报身份口径（引擎所见，与 x-model-name 同值同源）：捕获随盘带给
        // 上报插件，供无引擎消息的内部调用（标题生成等）合成上报条目时取
        // 与常规条目一致的模型身份。
        providerId: isAutoProvider ? AUTO_PROVIDER_ID : providerId,
        modelRef: headers["x-model-name"],
      };
      // MW_TRACE_GATEWAY_HEADERS 的日志块在下方三分支汇合、W3C 透传之后统一
      // 记录（发往网关的最终出站头）。
    } else if (entry.type === "juzhi") {
      headers = juzhiHeaders(entry, entry.upstreamUrl);
      target = `${entry.upstreamUrl}/chat/completions`; // OpenAI SDK convention
    } else {
      return sendJson(res, 502, { error: `unsupported proxy auth type '${entry.type}'` });
    }

    // W3C Trace Context 逐跳透传（panzhi/gateway/juzhi 三条转发路径统一）：
    // 三个分支都重建了全套出站头，这里把入站 traceparent/tracestate 抄过去。
    forwardTraceContextHeaders(req, headers);

    // MW_TRACE_GATEWAY_HEADERS=1 时把发往网关的追踪头落 main.log，供内网发版前
    // 核对网关实收三头、x-model-name 与 W3C traceparent 透传结果（默认关闭，
    // 零开销）。放在透传之后：记录的是发往网关的最终出站头，traceparent 为
    // null 即引擎侧未注入（或格式非法被丢弃）。
    if (entry.type === "gateway" && process.env.MW_TRACE_GATEWAY_HEADERS === "1") {
      logProxyEvent("gateway_trace_headers", {
        url: target,
        "x-session-id": headers["x-session-id"],
        "x-msg-id": headers["x-msg-id"],
        "x-turn-id": headers["x-turn-id"] ?? null,
        "x-model-call-id": headers["x-model-call-id"],
        "x-step-id": headers["x-step-id"] ?? null,
        "x-req-prompt": headers[GATEWAY_REQ_PROMPT_HEADER] ? "set" : null,
        "x-model-name": headers["x-model-name"],
        traceparent: headers["traceparent"] ?? null,
        tracestate: headers["tracestate"] ?? null,
      });
    }

    // 研发用全量抓取（默认关闭）：见 dumpModelRequest 的说明。
    const dumpDir = reporting.dumpDir;
    if (dumpDir) {
      const inboundSession = req.headers["x-session-id"] ?? req.headers["x-session-affinity"];
      dumpModelRequest({
        dir: dumpDir,
        providerId,
        target,
        sessionId: (Array.isArray(inboundSession) ? inboundSession[0] : inboundSession)?.toString().trim() ?? "",
        body: upstreamBody,
        at: startedAt,
      });
    }
    const callCapture = buildModelCallCapture(
      req,
      providerId,
      isAutoProvider,
      rewritten,
      upstreamBody,
      startedAt,
      gatewayTrace,
      entry.autoTargetProviderId,
      requestBodyCache,
      reporting,
    );
    // 流式转发与重试只持有出站 Buffer、数值统计，不持有完整解析对象。
    requestBodyCache.body = undefined;
    requestBodyCache.payload = undefined;
    logProxyEvent("request_start", {
      providerId,
      host: targetHost(target),
      modelCallId: gatewayTrace.modelCallId ?? null,
    });

    const logConnectClientAbort = () => logProxyEvent("stream_end", {
      providerId,
      host: targetHost(target),
      modelCallId: gatewayTrace.modelCallId ?? null,
      "x-trace-id": null,
      "api-trace-id": null,
      reason: "client-abort",
      stage: "connect",
      bytes: 0,
      durationMs: Date.now() - startedAt,
    });
    // MOMA GLM5.2 SSE 507 定向重试：只在业务输出前识别错误帧，心跳照常透传。
    const moma507Eligible = entry.type === "gateway" && entry.moma === true
      && MOMA_507_RETRY_REQUEST_MODELS.has(String(effectiveModelId ?? "").trim().toLowerCase());
    const forward = async (signal) => {
      owner.assertCurrent();
      const response = headers.Host
        ? await forwardWithHostHeader(target, headers, upstreamBody, signal)
        : await forwardWithFetch(target, headers, upstreamBody, signal);
      try { owner.assertCurrent(); return response; }
      catch (error) { response.body?.destroy(); throw error; }
    };
    const downstream = monitorClientDisconnect(req, res);
    let upstream;
    try {
      upstream = await forward(downstream.signal);
    } catch (err) {
      if (downstream.signal.aborted || res.destroyed) {
        logConnectClientAbort();
        return;
      }
      logProxyEvent("request_failed", {
        providerId,
        host: targetHost(target),
        stage: "connect",
        error: err?.message || String(err),
        durationMs: Date.now() - startedAt,
      });
      return sendJson(res, 502, {
        error: `upstream request failed: ${err?.message || err}`,
        hint: "检查是否在内网/VPN 环境，以及鉴权信息是否填写正确",
      });
    } finally {
      downstream.dispose();
    }
    // 上游已收到本次请求（无论成败/下游是否已断）：首请求提示词记到该轮名下，
    // 同轮后续调用（含引擎重试）不再重复带。
    if (reqPromptTurnToMark) {
      markReqPromptSent(reqPromptTurnToMark);
      reqPromptTurnToMark = "";
    }

    if (downstream.signal.aborted || res.destroyed) {
      upstream.body?.destroy();
      logConnectClientAbort();
      return;
    }

    logProxyEvent("upstream_response", {
      providerId,
      host: targetHost(target),
      status: upstream.status,
      "x-trace-id": upstream.traceId,
      "api-trace-id": upstream.apiTraceId,
      durationMs: Date.now() - startedAt, // time to response headers
    });
    if (upstream.status < 200 || upstream.status >= 300) {
      logProxyEvent("upstream_non2xx", { providerId, host: targetHost(target), status: upstream.status });
    }

    const retryStream = moma507Eligible && upstream.status === 200 && upstream.body
      ? createMoma507RetryStream({
        initialUpstream: upstream,
        requestRetry: async () => {
          const retryDownstream = monitorClientDisconnect(req, res);
          try {
            return await forward(retryDownstream.signal);
          } finally {
            retryDownstream.dispose();
          }
        },
        res, providerId, modelId: effectiveModelId ?? null, target,
      })
      : null;
    const upstreamStream = retryStream?.body ?? upstream.body ?? Readable.from([]);
    pipeUpstreamToClient({
      requestHeaders: req.headers,
      providerId,
      target,
      modelCallId: gatewayTrace.modelCallId ?? null,
      traceId: upstream.traceId,
      apiTraceId: upstream.apiTraceId,
      upstreamState: retryStream?.state ?? null,
      registrySessionId,
      registryMsgId,
      registryTraceId,
      registrySpanId,
      upstreamStream,
      res,
      startedAt: Date.now(),
      callCapture,
      requestBytes: upstreamBody.length,
      modelId: effectiveModelId,
      upstreamBody,
      upstreamStatus: upstream.status,
      upstreamContentType: upstream.contentType,
      contextObservation,
      reporting,
    });
  } catch (err) {
    logProxyEvent("request_failed", { stage: "handler", error: String(err?.message || err) });
    if (res.destroyed) return;
    if (!res.headersSent) sendJson(res, 500, { error: String(err?.message || err) });
    else res.destroy();
  }
}

// ---- lifecycle -----------------------------------------------------------

function listenOn(desiredPort) {
  return new Promise((resolve) => {
    const s = createServer(handle);
    s.once("error", () => resolve(null));
    s.listen(desiredPort, "127.0.0.1", () => resolve(s));
  });
}

/** Start the proxy on a persisted port if free (so opencode.jsonc's baseURL stays
 *  valid across restarts), else an OS-assigned port. Idempotent. */
export async function startModelProxy(options = {}) {
  const configuredPortFile = String(options.portFilePath ?? "").trim();
  if (configuredPortFile) modelProxyPortFilePath = configuredPortFile;
  if (server) return { ok: true, port };
  let desired = 0;
  try {
    const f = portFile();
    if (f && existsSync(f)) {
      const n = Number.parseInt(readFileSync(f, "utf8").trim(), 10);
      if (Number.isInteger(n) && n > 0 && n < 65536) desired = n;
    }
  } catch {
    /* ignore */
  }
  server = desired ? await listenOn(desired) : null;
  if (!server) server = await listenOn(0); // desired taken or none → ephemeral
  if (!server) return { ok: false, error: "failed to bind model signing proxy" };
  port = server.address().port;
  const persistTarget = portFile();
  if (persistTarget) {
    try {
      // 目录归属在 runtime 层（ensureRuntimeDirectories 已 ensure 数据根），这里
      // 再 mkdir 一次只为兜住竞态；缺了它写入会 ENOENT。
      mkdirSync(path.dirname(persistTarget), { recursive: true });
      writeFileSync(persistTarget, String(port), "utf8");
    } catch (err) {
      // 不是 non-fatal：端口没落盘 → 下次启动换端口 → providers.jsonc 里全部
      // 内置模型的 baseURL 一起失效。必须发声，不能静默降级。
      console.warn(
        `[model-proxy] failed to persist port to ${persistTarget}: ${err?.message || err}`,
      );
    }
  }
  console.log(`[model-proxy] signing proxy listening on 127.0.0.1:${port}`);
  return { ok: true, port };
}

export async function stopModelProxy() {
  revokeModelProxyRequests();
  const s = server;
  server = null;
  port = null;
  // 校准比值是进程内观测状态,随代理一起清零(重启后 fail-open,由引擎与网关兜底)。
  clearPromptCalibration();
  clearContextRequests();
  if (!s) return;
  await new Promise((resolve) => s.close(() => resolve()));
}

/** Seed the credential registry from persisted models so proxied providers work
 *  immediately after a restart, before any save round-trip re-registers them.
 *  `listModels` is store.listModels (async → ModelConfig[]). */
export async function hydrateFromStore(listModels) {
  try {
    const models = await listModels();
    for (const m of Array.isArray(models) ? models : []) {
      const type = m?.auth?.type;
      if (type !== "panzhi" && type !== "juzhi" && type !== "gateway") continue;
      upsertProxyProvider(m.id, {
        type,
        upstreamUrl: m.baseUrl,
        ...(m.officialRemote === true && m.limit ? { officialLimit: m.limit } : {}),
        ...(type === "panzhi"
          ? { appId: m.auth.appId || "", appKey: m.auth.appKey || "" }
          : type === "gateway"
          ? {
              appId: m.auth.appId || "",
              appKey: m.auth.appKey || "",
              capability: m.auth.capability || "",
              apiKey: m.auth.apiKey || "",
              host: m.auth.host || "",
              moma: m.auth.moma === true,
              ...(m.id === AUTO_PROVIDER_ID && m.auth.autoTargetModelId
                ? { autoTargetModelId: m.auth.autoTargetModelId, autoTargetProviderId: m.auth.autoTargetProviderId }
                : {}),
            }
          : {
              apiKey: m.auth.apiKey || "",
              apiSecret: m.auth.apiSecret || "",
              modelId: m.auth.modelId || "",
              modelSource: m.auth.modelSource || "private",
            }),
      });
    }
  } catch (err) {
    console.warn(`[model-proxy] hydrateFromStore failed: ${err?.message || err}`);
  }
}
