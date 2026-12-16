// 模型 trace id registry（桌面主进程持有）—— moma 遥测属性链路的事实源。
//
// 背景：moma 模型流量 = opencode 引擎 → 本机 model-proxy（127.0.0.1 回环）→ 中移网关。
// 上游响应头 x-trace-id / api-trace-id 只有 model-proxy 能拿到（引擎与插件都拿不到，
// 已实测）。于是由 model-proxy 在每次模型调用收尾时把 trace id 追加进本 registry，
// 二开 OTEL 插件（@devtheops/opencode-plugin-otel 的 pnpm patch，读 env
// MW_MODEL_TRACE_REGISTRY 指向的本文件）用当前 assistant 消息 llm span 的
// traceId/spanId 精确匹配对应 entry（entry 的 traceId/spanId 来自 model-proxy
// 解析的入站 W3C traceparent），给 api_request / api_error 日志记录与 llm span
// 完成属性补 moma-trace-id / moma-api-trace-id / moma-model-call-id 属性——
// 标题生成等内部调用插队时不会错位；trace 未开启（无 traceparent）时插件退回
// 按 sessionID:msgId 键的追加顺序消费。
//
// 生命周期语义（与 maf-session-degrade.mjs 同构）：
//   - **本模块在应用启动时清空共享文件**（initModelTraceRegistry），并由 runtime.mjs
//     把绝对路径经 MW_MODEL_TRACE_REGISTRY 注入引擎。插件只读写不清；重启即重置。
//   - 引擎单独 reload 不丢状态（文件不属于引擎进程）；引擎进程内用 at < 进程启动时间
//     过滤旧条目（防引擎重启后游标错位，见插件侧实现）。
//   - standalone server 没有桌面主进程，env 未注入 → 插件 fail-open 不启用该字段。
//
// 写入口径（与 buildModelCallCapture 对齐）：
//   - 每次模型调用恰好写一条：成功 / 失败 / 中止都在 model-proxy finish() 统一出口写，
//     trace id 缺失记 null —— 插件侧按序对齐才不错位。
//   - traceId/spanId 取自入站 W3C traceparent（引擎 otel 插件按 llm span 注入；
//     缺失记空串）。写侧只做拆分，不生成/改写 traceparent。
//   - 无 sessionId（引擎未带会话亲和头）不写；文件路径未配置不写。
//
// 其它取舍：
//   - 全路径 fail-silent：任何落盘失败只记日志，绝不影响代理转发主流程。
//   - 容量兜底：文件超过 MODEL_TRACE_REGISTRY_MAX_BYTES 时截断重建（只保留尾部
//     一半行），防止长时间运行膨胀；主进程内同步写，无并发竞争。

import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

/** 与插件侧（MW_MODEL_TRACE_REGISTRY 消费方）约定的 env 键名。 */
export const MODEL_TRACE_REGISTRY_ENV = "MW_MODEL_TRACE_REGISTRY";

/** registry 文件超过该阈值时截断重建（只保留尾部一半行）。 */
export const MODEL_TRACE_REGISTRY_MAX_BYTES = 2 * 1024 * 1024;

let registryFilePath = null;

/**
 * 启用 registry（应用启动时调用一次）：清空上一次运行留下的条目并锁定路径。
 * `filePath` 为空时返回 false（本轮不写 registry，插件侧也不加字段）。
 *
 * @param {string} [filePath]
 */
export function initModelTraceRegistry(filePath) {
  const target = String(filePath ?? "").trim();
  if (!target) {
    registryFilePath = null;
    return false;
  }
  // 此刻引擎还没 spawn（main.mjs 在 runtimeBootstrap 之前初始化），不存在并发写。
  try {
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, "", "utf8");
  } catch {
    // 落盘失败：本轮只是拿不到 trace id 共享，遥测照常工作（不加 moma 字段）。
  }
  registryFilePath = target;
  return true;
}

/** registry 文件的绝对路径（runtime.mjs 经 MW_MODEL_TRACE_REGISTRY 注入引擎，两侧必须同一份）。 */
export function getModelTraceRegistryPath() {
  return registryFilePath;
}

/** 容量兜底：超过阈值时只保留尾部一半行后重写。失败静默，由调用方继续追加。 */
function compactIfNeeded(filePath) {
  let size;
  try {
    size = statSync(filePath).size;
  } catch {
    return;
  }
  if (size <= MODEL_TRACE_REGISTRY_MAX_BYTES) return;
  try {
    const lines = readFileSync(filePath, "utf8").split("\n").filter((line) => line.length > 0);
    const tail = lines.slice(Math.max(1, Math.floor(lines.length / 2)));
    writeFileSync(filePath, `${tail.join("\n")}\n`, "utf8");
  } catch {
    // 截断失败：继续追加，下一次写再兜。
  }
}

/**
 * 追加一条模型调用 trace 记录。fail-silent：无 sessionId、路径未配置、
 * 任何 IO 失败都直接返回 false，绝不影响代理转发主流程。
 *
 * @param {object} entry
 * @param {string} [entry.sessionId]
 * @param {string} [entry.msgId]
 * @param {string} [entry.traceId] 入站 W3C traceparent 的 traceId（= 本次模型调用所属 llm span）
 * @param {string} [entry.spanId] 入站 W3C traceparent 的 spanId
 * @param {string} [entry.modelCallId]
 * @param {string|null} [entry.xTraceId]
 * @param {string|null} [entry.apiTraceId]
 * @param {string} [entry.providerId]
 * @param {string} [entry.model]
 * @param {string} [entry.responseModel] moma 响应体 model 字段（SSE 帧观察值，插件上报 llm.moma.model）
 * @param {string} [entry.responseProvider] moma 响应体 provider 字段（SSE 帧观察值，插件上报 llm.moma.provider_id）
 * @param {string} [entry.reason]
 */
export function recordModelTrace(entry = {}) {
  const filePath = registryFilePath;
  if (!filePath) return false;
  const sessionId = String(entry.sessionId ?? "").trim();
  if (!sessionId) return false;
  const record = {
    v: 1,
    sessionId,
    msgId: String(entry.msgId ?? "").trim(),
    traceId: String(entry.traceId ?? "").trim(),
    spanId: String(entry.spanId ?? "").trim(),
    modelCallId: String(entry.modelCallId ?? "").trim(),
    xTraceId: entry.xTraceId == null ? null : String(entry.xTraceId),
    apiTraceId: entry.apiTraceId == null ? null : String(entry.apiTraceId),
    providerId: String(entry.providerId ?? ""),
    model: String(entry.model ?? ""),
    responseModel: String(entry.responseModel ?? ""),
    responseProvider: String(entry.responseProvider ?? ""),
    reason: String(entry.reason ?? ""),
    at: Date.now(),
  };
  try {
    compactIfNeeded(filePath);
    mkdirSync(path.dirname(filePath), { recursive: true });
    appendFileSync(filePath, `${JSON.stringify(record)}\n`, "utf8");
    return true;
  } catch {
    return false;
  }
}
