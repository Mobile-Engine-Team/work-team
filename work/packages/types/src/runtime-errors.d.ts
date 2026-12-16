import type { MobileWorkErrorAction, MobileWorkErrorRetryability } from "./errors";

export type MobileWorkRuntimeErrorId =
  | "engineWorkspaceUnreachable"
  | "engineProcessExited"
  | "engineStartTerminated"
  | "engineStartTimeout"
  | "enginePermissionDenied"
  | "engineOutOfMemory"
  | "engineStartFailed"
  | "runtimeRecovering"
  | "runtimeRestartRequired";

export type MobileWorkRuntimeErrorDefinition = {
  code: string;
  retryable: MobileWorkErrorRetryability;
  action: MobileWorkErrorAction;
};

export const MOBILEWORK_RUNTIME_ERROR_DEFINITIONS: Readonly<
  Record<MobileWorkRuntimeErrorId, Readonly<MobileWorkRuntimeErrorDefinition>>
>;

export function isMobileWorkRuntimeErrorId(value: unknown): value is MobileWorkRuntimeErrorId;

export function tagMobileWorkRuntimeError<T extends object>(
  error: T,
  options?: { platform?: string },
): T;
