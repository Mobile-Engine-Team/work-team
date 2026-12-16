// 引擎 run trace registry 的读取/校验（零 import，主进程、引擎插件与测试共用）。
//
// 写入方：二开 OTEL 插件（patches/@devtheops__opencode-plugin-otel@1.5.1.patch）
// 以「任务记录」为 trace 归属的单一事实源（runID = 用户消息 id）：每个任务的首个 run
// 建 root span 后用 W3C propagator 生成 traceparent，追加到 env
// `MW_ENGINE_TRACE_REGISTRY` 指向的 NDJSON：
//   {"s":sessionID,"r":runID,"tp":"00-<traceId>-<spanId>-<flags>","at":毫秒时间戳}
// 子会话（task 工具起的 subagent）不建 run span，另写一条 `r` 为空的别名
//   {"s":子会话ID,"r":"","tp":父任务 traceparent,"at":...}
// 供按 session 回退匹配，使子会话的 MAF 送检也并入父任务 trace。
//
// 读取方：
// - 引擎内 maf-shield 插件（apps/server/src/mobilecoder-plugins/maf-shield.ts）：
//   按送检请求 Extensions.session_id / run_id 取当前 run 的 traceparent，注入
//   宿主桥 `/maf/moderate` 请求头，让主进程 MAF span 挂进引擎 session trace；
// - 桌面主进程（apps/desktop/electron/mobilework/engine-trace-registry.mjs）：
//   渲染层流式输出送检经 IPC 进来时没有 trace 上下文，主进程按同一规则读出
//   session 当前 run 的 traceparent 作为父级，让渲染层发起的 MAF span 也并入
//   会话 trace（ops 要求）。
//
// 匹配规则：优先 (session, run) 精确匹配；tool 类送检的 run_id 可能是 callID，
// 精确匹配不到时退化为「同 session 最新一条」。寄存器用 traceparent 字符串本身
// 作为唯一取值（由 OTel propagator 生成，读侧不重新拼装）。
// 坏行/坏 traceparent/未知 session 一律返回 null（fail-open，调用方保持原行为）。

/** 与桌面端/引擎端注入的 env 键名保持同一事实来源。 */
export const ENGINE_TRACE_REGISTRY_ENV = "MW_ENGINE_TRACE_REGISTRY";

/** W3C Trace Context 标准格式：version-traceid-parentid-flags（00 版，小写 hex）。 */
export const TRACEPARENT_PATTERN = /^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/;

/**
 * @param {unknown} value
 * @returns {value is string}
 */
export function isValidTraceparent(value) {
  return typeof value === "string" && TRACEPARENT_PATTERN.test(value);
}

/**
 * 把合法 W3C traceparent 解析成 OTel SpanContext 形状；不合法返回 null。
 * W3C 头与 SpanContext 的转换收敛在这里，主进程/引擎侧都不再各写一份解析。
 *
 * @param {unknown} value
 * @returns {{ traceId: string, spanId: string, traceFlags: number, isRemote: true } | null}
 */
export function parseTraceparent(value) {
  if (!isValidTraceparent(value)) return null;
  const [, traceId, spanId, flags] = value.split("-");
  return { traceId, spanId, traceFlags: Number.parseInt(flags, 16), isRemote: true };
}

/**
 * 从 registry 原文中找出该送检请求对应的 traceparent。
 *
 * @param {string} raw registry 文件原文（NDJSON）
 * @param {{ session_id?: unknown, run_id?: unknown } | undefined} extensions 送检请求 Extensions
 * @returns {string | null}
 */
export function findRunTraceparent(raw, extensions) {
  const sessionId = typeof extensions?.session_id === "string" ? extensions.session_id.trim() : "";
  if (!sessionId) return null;
  const runId = typeof extensions?.run_id === "string" ? extensions.run_id.trim() : "";
  /** @type {string | null} */
  let exact = null;
  /** @type {string | null} */
  let latest = null;
  let latestAt = -1;
  for (const line of String(raw ?? "").split("\n")) {
    if (!line.trim()) continue;
    /** @type {unknown} */
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const record = /** @type {{ s?: unknown, r?: unknown, tp?: unknown, at?: unknown }} */ (entry);
    if (record.s !== sessionId) continue;
    if (!isValidTraceparent(record.tp)) continue;
    const at = typeof record.at === "number" ? record.at : 0;
    if (at >= latestAt) {
      latestAt = at;
      latest = record.tp;
    }
    if (runId && record.r === runId) exact = record.tp;
  }
  return exact ?? latest;
}
