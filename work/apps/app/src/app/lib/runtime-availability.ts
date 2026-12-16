/**
 * 运行时可用性：传输层瞬态/业务判定的唯一来源（SSOT）+ 请求结果记录器。
 *
 * 设计见 docs/designs/workspace-runtime-availability.md：
 * - `isTransientRequestFailure` / `runtimePhaseForHttpStatus` 是「传输层瞬时故障 vs
 *   业务事实」的唯一判定（INV2）。各域不得再复制文案子串匹配或状态码散表——历史
 *   上 ≥5 份副本正是卡死类缺陷反复出现的土壤。
 * - `recordRuntimeRequestOutcome` 由两个 fetch choke point（openwork-server.ts 的
 *   fetchWithTimeout、opencode.ts 的 createClient fetch 包装）自动上报；kernel 的
 *   可用性状态机（react-app/kernel/workspace-availability）据此迁移并发布恢复事件。
 *   记录器默认未安装（no-op），测试/脚本环境不受影响。
 *
 * 本模块保持零依赖（结构化判定，不 import 错误类，避免传输层 ↔ kernel 循环依赖）；
 * 与 openwork-server.ts 的 MOBILEWORK_REQUEST_TIMEOUT_ERROR_NAME 的一致性由
 * runtime-availability.test.ts 钉住。
 */

export type RuntimeRequestPhase =
  | "success"
  | "transient-failure"
  | "business-failure"
  | "aborted-no-evidence";

export type RuntimeRequestOutcome = {
  endpointKey: string;
  phase: RuntimeRequestPhase;
  at: number;
};

export type RuntimeAvailabilityRecorder = (outcome: RuntimeRequestOutcome) => void;

let recorder: RuntimeAvailabilityRecorder | undefined;

export function setRuntimeAvailabilityRecorder(
  next: RuntimeAvailabilityRecorder | undefined,
): void {
  recorder = next;
}

export function recordRuntimeRequestOutcome(
  endpointKey: string,
  phase: RuntimeRequestPhase,
): void {
  recorder?.({ endpointKey, phase, at: Date.now() });
}

/** 语言无关的超时错误 name（与 openwork-server.ts 的稳定 name 契约一致）。 */
const REQUEST_TIMEOUT_ERROR_NAME = "OpenworkRequestTimeoutError";

/**
 * 传输层瞬态状态码白名单：408/502/503/504。其余 HTTP 状态码（含 4xx 与未知 5xx）
 * 按业务失败处理——宁可漏判瞬态也不把业务错误当成可恢复噪声（设计 §8.2 误分类）。
 */
const TRANSIENT_HTTP_STATUSES = new Set([408, 502, 503, 504]);

/**
 * 判定一个错误是否为传输层瞬时故障（超时/网络/冷启动 5xx）。
 * 语言无关：只看稳定的 error.name 与数值 status，不做文案子串匹配。
 */
export function isTransientRequestFailure(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const name = Reflect.get(error, "name");
  if (name === REQUEST_TIMEOUT_ERROR_NAME) return true;
  if (name === "TimeoutError") return true;
  const status = Reflect.get(error, "status");
  if (typeof status === "number") {
    // status 0：无 HTTP 应答（连接失败被 SDK 规范化为 0），属传输层故障。
    if (status === 0) return true;
    return TRANSIENT_HTTP_STATUSES.has(status);
  }
  return false;
}

/**
 * 把 HTTP 响应状态码映射为可用性证据：
 * - 2xx/3xx → success；
 * - 408/502/503/504 → transient-failure（引擎冷启动 workspace_instances_starting、
 *   网关抖动等）；
 * - 其余 4xx/5xx → business-failure：运行时已应答，失败是业务事实——对可用性而言
 *   这恰恰证明运行时活着（可达），不降级（INV1）。
 */
export function runtimePhaseForHttpStatus(status: number): RuntimeRequestPhase {
  if (status >= 200 && status < 400) return "success";
  return TRANSIENT_HTTP_STATUSES.has(status)
    ? "transient-failure"
    : "business-failure";
}

/**
 * 引擎端点键：baseUrl + directory。引擎按目录路由工作区实例（同一端口的
 * /workspace/<id>/opencode 子目录），键必须含 directory 才能区分工作区实例。
 */
export function engineEndpointKey(input: {
  baseUrl: string;
  directory?: string | null;
}): string {
  return `${input.baseUrl.trim().replace(/\/+$/, "")}|${input.directory?.trim() ?? ""}`;
}

/** 服务端（openwork-server）端点键：取 URL origin——同一服务进程一个键。 */
export function serverEndpointKey(baseUrl: string): string {
  try {
    return new URL(baseUrl).origin;
  } catch {
    return baseUrl.trim().replace(/\/+$/, "");
  }
}
