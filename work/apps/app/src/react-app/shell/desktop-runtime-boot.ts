import { normalizeMobileWorkIpcResult, isMobileWorkIpcErrorBody } from "@openwork/types/ipc-errors";
import type { BootRecoveryActionId } from "./boot-state-model";
import { MobileWorkIpcError } from "../../app/lib/ipc-error";
import { formatMobileWorkErrorTitle, isMobileWorkErrorId, resolveMobileWorkError } from "../domains/shared/errors/mobilework-error";

function describeBootError(error: unknown): string {
  return error instanceof Error ? error.message : "MobileWork 启动时遇到未知错误。";
}

/**
 * boot 引擎失败展示(统一错误码体系):主进程 engineStart/boot 抛出的错误经
 * ensureRuntimeBootstrap 携带 errorId 透传(见 main.mjs),命中 registry 时用对应
 * 细分错误码(如工作区不可达 MW109030901),否则走引擎启动兜底码 MW109050910。
 * 原始诊断(含真实路径)保留在第三行,供一线支撑定位。
 */
export function resolveBootEngineErrorPresentation(result: {
  error?: string;
  errorId?: string;
}): { title: string; message: string } {
  const detail = result.error?.trim() || "MobileWork 运行时未能启动。";
  const id = result.errorId && isMobileWorkErrorId(result.errorId)
    ? result.errorId
    : "engineStartFailed";
  const presentation = resolveMobileWorkError(id);
  return {
    title: presentation.title,
    message: `${formatMobileWorkErrorTitle(presentation)}\n${presentation.description}\n${detail}`,
  };
}

export function resolveBootServerRestartErrorPresentation(error: unknown) {
  if (error instanceof MobileWorkIpcError) {
    return resolveBootEngineErrorPresentation({
      error: error.diagnosticMessage,
      errorId: error.id,
    });
  }
  return resolveBootEngineErrorPresentation({ error: describeBootError(error) });
}

/** 保留主进程的错误身份，不能将规范失败压成普通 Error。 */
export function assertRuntimeBootstrapResult(result: unknown): void {
  if (result && typeof result === "object" && Reflect.get(result, "ok") === true) return;
  const normalized = normalizeMobileWorkIpcResult(result);
  const error = normalized && typeof normalized === "object" ? Reflect.get(normalized, "error") : undefined;
  if (isMobileWorkIpcErrorBody(error)) throw new MobileWorkIpcError(error);
  throw new Error("运行时未能启动");
}

export function bootRecoveryActions(error: unknown): BootRecoveryActionId[] {
  return error instanceof MobileWorkIpcError && error.id === "runtimeRestartRequired"
    ? ["restart-engine", "restart-app"] : ["retry", "restart-app"];
}
