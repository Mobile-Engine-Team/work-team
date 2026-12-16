import {
  isReportingEnabled,
  readAbortMarkPayload,
  writeAbortMark,
  writeMafInterceptFile,
} from "../mobilework/reporting-io.mjs";
import { NOT_HANDLED } from "./not-handled.mjs";

/**
 * 数据上报簇：三条渲染层 → 主进程通道。
 *
 * IPC 契约：
 * - reportAbortMark(sessionId) —— 用户停止路径先调本命令等回执、再调
 *   session.abort；主进程原子写 abort-marks/<sessionId>.json 并返回 { ok: true }。
 *   写失败抛错，渲染层吞掉并继续停止（该轮归 timeout，丢失窗口为显式接受）。
 * - readAbortMark(sessionId) —— 读同一份中止标记的原始载荷
 *   （{ ok: true, mark: unknown | null }）。渲染层用 @openwork/types/reporting 的
 *   parseAbortMark 判它，与上报插件同一判据：据此把该轮判成「执行停止」而不是
 *   「执行超时」。**只读、不写、不受上报开关门控**——开关关闭时不会有人写标记，
 *   读到的自然是 null（归 timeout，与平台一致）；关闭态读盘不产生「只进不出」。
 * - reportMafIntercept(workspaceDir, msgId, item) —— 拦截轮 EventItem（渲染层
 *   从 @openwork/types/reporting 组装）套上信封原子写进 outbox；主进程不直发，
 *   由上报插件的清扫统一上报。
 *
 * 门禁：MW_REPORT_PLUGIN_ENABLED 关闭时两条**写**通道 no-op 返回
 * { ok: true, skipped: true }，不写任何文件——开关即唯一上报开关，
 * 关闭态写盘会「只进不出」（清扫与 OUTBOX_MAX 都在插件内）。渲染层不改：
 * 它读不到引擎 env，门控必须在主进程。测试注入 deps.env / deps.isReportingEnabled。
 */
export function createReportingCases(deps = {}) {
  const env = deps.env ?? process.env;
  const isEnabled = deps.isReportingEnabled ?? (() => isReportingEnabled(env));
  return async function handleReportingCases(event, command, args) {
    switch (command) {
      case "reportAbortMark": {
        const sessionId = typeof args[0] === "string" ? args[0].trim() : "";
        if (!sessionId) {
          throw new Error("reportAbortMark: sessionId is required");
        }
        if (!isEnabled()) return { ok: true, skipped: true };
        await writeAbortMark(sessionId, env);
        return { ok: true };
      }
      case "readAbortMark": {
        const sessionId = typeof args[0] === "string" ? args[0].trim() : "";
        if (!sessionId) {
          throw new Error("readAbortMark: sessionId is required");
        }
        return { ok: true, mark: await readAbortMarkPayload(sessionId, env) };
      }
      case "reportMafIntercept": {
        const [workspaceDir, msgId, item] = args;
        if (typeof workspaceDir !== "string" || workspaceDir.trim().length === 0) {
          throw new Error("reportMafIntercept: workspaceDir is required");
        }
        if (typeof msgId !== "string" || msgId.trim().length === 0) {
          throw new Error("reportMafIntercept: msgId is required");
        }
        if (typeof item !== "object" || item === null) {
          throw new Error("reportMafIntercept: item (ReportEventItem) is required");
        }
        if (!isEnabled()) return { ok: true, skipped: true };
        await writeMafInterceptFile(msgId.trim(), workspaceDir, item, env);
        return { ok: true };
      }
      default:
        return NOT_HANDLED;
    }
  };
}
