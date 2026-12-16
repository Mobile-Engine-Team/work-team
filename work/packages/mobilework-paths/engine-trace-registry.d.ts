/** 引擎 run trace registry 的读取/校验（与引擎侧 plugin 共用的唯一实现）。 */
export const ENGINE_TRACE_REGISTRY_ENV: "MW_ENGINE_TRACE_REGISTRY";
/** W3C Trace Context 标准格式（00 版，小写 hex）。 */
export const TRACEPARENT_PATTERN: RegExp;
export function isValidTraceparent(value: unknown): value is string;
export function parseTraceparent(
  value: unknown,
): { traceId: string; spanId: string; traceFlags: number; isRemote: true } | null;
/** 按 (session, run) 精确匹配，缺失时回退同 session 最新一条；无命中返回 null。 */
export function findRunTraceparent(
  raw: string,
  extensions: { session_id?: unknown; run_id?: unknown } | undefined,
): string | null;
