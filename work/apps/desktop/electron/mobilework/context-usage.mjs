import { isCompletedAssistantMessage } from "@openwork/types/turn-completion";
import { createHash } from "node:crypto";
import { estimatePromptTokens } from "./prompt-token-estimator.mjs";
import { resolveModelLimit, officialCatalogLimit } from "./model-limits.mjs";

// 仅供展示：云端为压缩保留的 8K，不写回模型配置或预检预算。
const DISPLAY_RESERVES = new Map([
  ["moma-coding-auto", "moma/coding-auto"],
  ["moma-glm52-w4a8", "moma/glm52-w4a8"],
  ["moma-test-sensenova-6-8-flash-lite", "test_sensenova-6.8-flash-lite"],
  ["moma-dsv4", "moma/dsv4"],
  ["moma-jiutian-lan-236b", "jiutian-lan-236b"],
  ["moma-jiutian236b-test", "jiutian236b-test"],
  ["juzhi-glm5-2", "GLM5.2"],
]);

export function contextDisplayCapacity(model) {
  if (!model) return null;
  const official = model.officialRemote === true ? officialCatalogLimit(model.limit) : null;
  const base = official?.context ?? resolveModelLimit(model.modelId, model.limit).context;
  return base + (official && DISPLAY_RESERVES.get(model.id) === model.modelId ? 8192 : 0);
}

const SOURCES = ["system", "tools", "mcp", "skills", "messages", "other"];
const emptyCounts = () => Object.fromEntries(SOURCES.map((source) => [source, 0]));
const serialized = (value) => JSON.stringify(value) ?? "";
const bytes = (value) => Buffer.byteLength(serialized(value), "utf8");
const skillBlocks = /<available_skills>[\s\S]*?<\/available_skills>|<skill_content\b[^>]*>[\s\S]*?<\/skill_content>/g;

function addContent(counts, source, value) {
  const text = typeof value === "string" ? value : serialized(value);
  let skills = 0;
  for (const match of text.matchAll(skillBlocks)) skills += match[0].length;
  counts.skills += skills;
  counts[source] += text.length - skills;
}


/** 引擎的 skill 工具把技能名称与简介放在末尾目录，调用说明和参数仍属于工具。 */
function addToolContent(counts, source, tool) {
  const definition = tool.function ?? tool;
  const description = definition.description;
  const catalog = definition.name === "skill" && typeof description === "string"
    ? description.match(/^## Available Skills\r?\n- \*\*[^\r\n]+?\*\*: [\s\S]*$/m)?.[0]
    : undefined;
  if (!catalog) {
    addContent(counts, source, tool);
    return;
  }
  const withoutCatalog = { ...definition, description: description.slice(0, -catalog.length) };
  const remaining = tool.function ? { ...tool, function: withoutCatalog } : withoutCatalog;
  // 用序列化长度差保留换行、引号等转义开销，避免与工具说明重复计数。
  counts.skills += serialized(tool).length - serialized(remaining).length;
  addContent(counts, source, remaining);
}

/** 只保留字节数与字符数，不缓存提示词、工具参数、附件或鉴权信息。 */
export function measureContextRequest(payload, mcpNames = []) {
  const counts = emptyCounts();
  const system = [];
  const overheadCounts = emptyCounts();
  const skillCalls = new Set();
  for (const message of payload.messages ?? []) {
    for (const call of message.tool_calls ?? []) {
      if (call.function?.name === "skill") skillCalls.add(call.id);
    }
    if (message.role === "system" || message.role === "developer") {
      system.push(message);
      addContent(counts, "system", message);
      addContent(overheadCounts, "system", message);
    } else if (message.role === "tool" && skillCalls.has(message.tool_call_id)) {
      counts.skills += serialized(message).length;
    } else {
      addContent(counts, "messages", message);
    }
  }
  for (const tool of payload.tools ?? []) {
    const name = tool.function?.name ?? tool.name ?? "";
    const mcp = mcpNames.some((prefix) => name.startsWith(prefix.replace(/[^a-zA-Z0-9_-]/g, "_") + "_"));
    addToolContent(counts, mcp ? "mcp" : "tools", tool);
    addToolContent(overheadCounts, mcp ? "mcp" : "tools", tool);
  }
  return { counts, overheadCounts, baseBytes: bytes({ ...payload, messages: system }), systemMessageCount: system.length };
}

export function contextBreakdown(counts) {
  const entries = SOURCES.map((source) => ({ source, chars: counts[source] ?? 0 })).filter((x) => x.chars > 0);
  const total = entries.reduce((sum, x) => sum + x.chars, 0);
  // 最大余数分配到 0.1%，确保浮层可见的占比之和恰好 100%。
  const allocated = entries.map((x) => ({ ...x, units: Math.floor(x.chars / total * 1000), remainder: x.chars / total * 1000 % 1 }));
  let remaining = 1000 - allocated.reduce((sum, x) => sum + x.units, 0);
  for (const x of [...allocated].sort((a, b) => b.remainder - a.remainder)) {
    if (remaining-- > 0) x.units++;
  }
  return allocated.map(({ source, chars, units }) => ({ source, chars, percent: units / 10 }));
}

export function isFinishedSummary(message) {
  const info = message.info;
  return info?.summary === true && isCompletedAssistantMessage(info);
}

/** 与引擎 filterCompacted 的边界一致：摘要 + tail_start_id 之后保留的轮次 + 后续消息。
 * 仅用于显示估算，不修改消息、不参与压缩决策。 */
export function effectiveContextMessages(messages) {
  const summaryIndex = messages.findLastIndex(isFinishedSummary);
  if (summaryIndex < 0) return messages;
  const summary = messages[summaryIndex];
  const markerIndex = messages.findIndex((message) => message.info.id === summary.info.parentID);
  const marker = messages[markerIndex]?.parts.find((part) => part.type === "compaction");
  const tailIndex = marker?.tail_start_id ? messages.findIndex((message) => message.info.id === marker.tail_start_id) : -1;
  return [summary, ...(tailIndex >= 0 && tailIndex < markerIndex ? messages.slice(tailIndex, markerIndex) : []), ...messages.slice(summaryIndex + 1)];
}

/** 压缩后的本地消息投影。工具只保留引擎仍有效的输出，忽略展示用状态字段。 */
export function projectContextMessages(messages) {
  return messages.flatMap(({ info, parts }) => {
    const result = [];
    const content = [];
    const calls = [];
    for (const part of parts) {
      if ((part.type === "text" || part.type === "reasoning") && !part.ignored) content.push({ type: "text", text: part.text });
      // 与引擎 MessageV2.toModelMessages 一致：文本和目录附件已转换为 text，
      // 原 file 字段不再发送；不能重复计入其中的 Base64 内容或目录地址。
      if (part.type === "file" && part.mime !== "text/plain" && part.mime !== "application/x-directory") {
        content.push({ type: "file", mimeType: part.mime, url: part.url });
      }
      if (part.type !== "tool") continue;
      calls.push({ id: part.callID, type: "function", function: { name: part.tool, arguments: serialized(part.state?.input ?? {}) } });
      const state = part.state;
      if (state?.status === "completed" || state?.status === "error") {
        result.push({ role: "tool", tool_call_id: part.callID, content: state.time?.compacted ? "[Old tool result content cleared]" : state.output ?? state.error ?? "" });
      }
    }
    if (!content.length && !calls.length) return result;
    return [{ role: info.role, content, ...(calls.length ? { tool_calls: calls } : {}) }, ...result];
  });
}

// 数据库由嵌入服务端管理；缓存只加速本进程，重启后按需读取统计。
const requests = new Map();
let persistence = null;
let persistenceGeneration = 0;
const observationOwners = new WeakMap();
export const captureContextUsageOwner = () => persistenceGeneration;
export function setContextUsagePersistence(store) {
  persistenceGeneration++;
  persistence = store;
  requests.clear();
}
function persisted(action) {
  try {
    const result = persistence ? action(persistence) : null;
    return result && typeof result.then === "function"
      ? result.catch((error) => { console.warn("[context-usage] 分类持久化操作失败", error); return null; })
      : result;
  }
  catch (error) { console.warn("[context-usage] 分类持久化操作失败", error); return null; }
}
/** 引擎内部调用 agent（标题/压缩/摘要）：不算用户轮，也不纳入上下文观测。 */
export const ENGINE_INTERNAL_AGENT_NAMES = ["compaction", "title", "summary"];
/** 转发前生成纯数值观测，流式期间不保留提示词或解析对象。 */
export function prepareContextRequest({ sessionId, messageId, agent, modelId, providerId, payload, mcpNames, startedAt }, owner = captureContextUsageOwner()) {
  if (typeof sessionId !== "string" || !sessionId.trim() || typeof messageId !== "string" || !messageId.trim()
    || typeof agent !== "string" || !agent || ENGINE_INTERNAL_AGENT_NAMES.includes(agent)) return null;
  const observation = { ...measureContextRequest(payload, mcpNames), sessionId, messageId, modelId, providerId, startedAt };
  observationOwners.set(observation, owner);
  return observation;
}

export function recordContextRequest(observation) {
  if (!observation || observationOwners.get(observation) !== persistenceGeneration) return;
  const { sessionId, ...measured } = observation;
  const { startedAt } = measured;
  if (persisted((store) => store.isDeleted(sessionId))) return;
  const previous = requests.get(sessionId) ?? persisted((store) => store.read(sessionId))?.observation;
  if (previous && previous.startedAt > startedAt) return;
  requests.delete(sessionId);
  requests.set(sessionId, measured);
  persisted((store) => store.saveObservation(sessionId, requests.get(sessionId)));
  while (requests.size > 500) requests.delete(requests.keys().next().value);
}
export function clearContextRequests() { requests.clear(); }

export function assertContextUsageRequest(payload) {
  const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
  if (!isObject(payload) || typeof payload.sessionId !== "string" || !payload.sessionId.trim()
    || !Array.isArray(payload.messages) || !payload.messages.every(message =>
      isObject(message) && isObject(message.info) && typeof message.info.id === "string" && message.info.id.length > 0
      && ["user", "assistant"].includes(message.info.role) && Array.isArray(message.parts)
      && message.parts.every(part => isObject(part) && typeof part.type === "string"))) {
    throw new Error("Invalid context usage request: expected sessionId and messages with info.id, role and parts");
  }
}

/** 最新主会话 usage；压缩摘要的 usage 是压缩成本，绝不能当作压缩后的上下文。 */
export function readContextUsage({ sessionId, messages, models }) {
  if (persisted((store) => store.isDeleted(sessionId))) { requests.delete(sessionId); return null; }
  const ordered = [...messages].sort((a, b) => a.info.id.localeCompare(b.info.id));
  const last = ordered.findLast((m) => m.info.role === "assistant" && m.info.time?.completed && !m.info.error
    && (isFinishedSummary(m) || m.info.tokens && Object.values(m.info.tokens).some((value) => typeof value === "number" && value > 0)));
  const saved = persisted((store) => store.read(sessionId));
  const request = requests.get(sessionId) ?? saved?.observation;
  if (!last) return null;
  const info = last.info;
  // 只保存摘要有效消息的哈希；正文不落统计表。正常 usage 的身份包含 token 和模型。
  const fingerprint = createHash("sha256").update(serialized({
    info,
    ...(isFinishedSummary(last) ? { projection: projectContextMessages(effectiveContextMessages(ordered)) } : {}),
  })).digest("hex");

  const auto = models.find((m) => m.id === "mw-auto");
  const providerId = info.providerID;
  const modelId = info.modelID;
  const actualProvider = providerId === "mw-auto" ? request?.providerId ?? auto?.auth?.autoTargetProviderId : providerId;
  const actualModel = providerId === "mw-auto" ? request?.modelId ?? auto?.auth?.autoTargetModelId : modelId;
  const model = models.find((m) => m.id === actualProvider && m.modelId === actualModel)
    ?? (providerId === "mw-auto" ? models.find((m) => m.id === "mw-auto") : undefined);
  const capacity = contextDisplayCapacity(model);
  if (!capacity) return null;
  // 相同摘要在重启后直接恢复已展示估算，避免校准缓存清空造成读数跳变。
  if (saved?.snapshot?.fingerprint === fingerprint) {
    return { ...saved.snapshot.usage, capacity };
  }
  const matchingRequest = request && request.modelId === (actualModel ?? model.modelId)
    && request.providerId === actualProvider
    && (isFinishedSummary(last ?? {}) || !info?.time?.completed || request.startedAt <= info.time.completed)
    && (requests.has(sessionId) || isFinishedSummary(last ?? {}) || info?.parentID === request.messageId)
    ? request : null;
  const finish = (usage) => {
    // 没有真实分类的旧历史不伪造持久化记录；后续有观测时自然补齐。
    if (usage.breakdown.length || usage.source === "compaction") persisted((store) => store.saveSnapshot(sessionId, { fingerprint, usage }));
    return usage;
  };
  if (isFinishedSummary(last)) {
    const projection = projectContextMessages(effectiveContextMessages(ordered));
    const measured = measureContextRequest({ messages: projection });
    const counts = { ...measured.counts };
    if (matchingRequest) {
      for (const source of SOURCES) counts[source] += matchingRequest.overheadCounts[source];
      // 请求中的技能目录属于静态开销；已加载技能正文由保留消息重新统计。
    }
    const requestBytes = (matchingRequest?.baseBytes ?? 0) + bytes(projection) - 2;
    const estimate = estimatePromptTokens(actualModel ?? model.modelId, requestBytes);
    const used = estimate?.tokens ?? Math.ceil(Math.max(requestBytes, 0) / 3);
    return finish({ used, capacity, source: "compaction", breakdown: matchingRequest ? contextBreakdown(counts) : [], messageId: info.id });
  }
  const tokens = info.tokens;
  const used = (tokens.input ?? 0) + (tokens.output ?? 0) + (tokens.reasoning ?? 0)
    + (tokens.cache?.read ?? 0) + (tokens.cache?.write ?? 0);
  return finish({ used, capacity, source: "usage", breakdown: matchingRequest ? contextBreakdown(matchingRequest.counts) : [], messageId: info.id });
}
