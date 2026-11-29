import type { MobileWorkErrorAction, MobileWorkErrorRetryability } from "./errors";

export type MobileWorkIpcErrorId = "ipcDesktopUnavailable" | "ipcDesktopFailed";

export type MobileWorkIpcErrorDefinition = {
  code: string;
  retryable: MobileWorkErrorRetryability;
  action: MobileWorkErrorAction;
};

export type MobileWorkIpcErrorBody = {
  type: "mobilework-ipc-error-v1";
  id: string;
  code: string;
  causeCode: string;
  diagnosticMessage: string;
  retryable: MobileWorkErrorRetryability;
  action: MobileWorkErrorAction;
  traceId: string;
};

export const MOBILEWORK_IPC_ERROR_MARKER: "mobilework-ipc-error-v1";
export const MOBILEWORK_IPC_ERROR_DEFINITIONS: Readonly<
  Record<MobileWorkIpcErrorId, Readonly<MobileWorkIpcErrorDefinition>>
>;

export function isMobileWorkIpcErrorBody(value: unknown): value is MobileWorkIpcErrorBody;
export function createMobileWorkIpcErrorBody(
  value: unknown,
  options?: {
    id?: string;
    code?: string;
    causeCode?: string;
    retryable?: MobileWorkErrorRetryability;
    action?: MobileWorkErrorAction;
    traceId?: string;
    unavailable?: boolean;
  },
): MobileWorkIpcErrorBody;
export function normalizeMobileWorkIpcResult(
  value: unknown,
  options?: { causeCode?: string; traceId?: string },
): unknown;
