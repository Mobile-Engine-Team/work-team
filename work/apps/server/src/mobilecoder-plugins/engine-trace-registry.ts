/**
 * 引擎 run trace 上下文 registry 的读取侧（引擎进程内，maf-shield 插件用）。
 *
 * 写入方：二开 OTEL 插件的 pnpm patch（以「任务记录」为 trace 归属的单一事实源，
 * runID = 用户消息 id；每个任务的首个 run 建 root span 后追加一行
 * `{s:sessionID,r:runID,tp:W3C traceparent,at}`，tp 由上游 W3C propagator
 * `injectTraceContext` 生成；子会话不建 run span，另写一条 r 为空的别名指向父任务
 * traceparent，供按 session 回退匹配）。读取方：maf-shield 的宿主桥 transport —— 按送检
 * 请求 Extensions 出的 session_id / run_id 找到当前 run 的 W3C 上下文，把
 * traceparent 注入 `/maf/moderate` 请求头，让主进程的 MAF span 挂进引擎
 * session trace。
 *
 * registry 格式解析、traceparent 格式校验与匹配策略的唯一实现是
 * `@openwork/mobilework-paths/engine-trace-registry`（桌面主进程读侧共用同一份，
 * 读侧只做格式校验与透传、不重新拼装 traceparent）。本模块只保留「从 env 指向
 * 的文件读原文 -> 交给共享解析器」这一层 fs 壳：文件路径来自 env
 * MW_ENGINE_TRACE_REGISTRY（桌面主进程注入并负责清空），未配置/坏行/读失败
 * 一律返回 null（fail-open，行为与改造前一致）。
 */
import { readFileSync } from "node:fs";
import {
  ENGINE_TRACE_REGISTRY_ENV,
  findRunTraceparent,
} from "@openwork/mobilework-paths/engine-trace-registry";

/** 与引擎侧（插件写）/桌面侧（runtime.mjs 注入）约定的 env 键名（共享模块是唯一事实来源）。 */
export { ENGINE_TRACE_REGISTRY_ENV, findRunTraceparent };

/** 读 env 指向的 registry 并解析；未配置/读失败返回 null（fail-open）。 */
export function readRunTraceparent(
  env: Record<string, string | undefined>,
  extensions: Record<string, string> | undefined,
): string | null {
  const file = String(env[ENGINE_TRACE_REGISTRY_ENV] ?? "").trim();
  if (!file) return null;
  try {
    return findRunTraceparent(readFileSync(file, "utf8"), extensions);
  } catch {
    return null;
  }
}
