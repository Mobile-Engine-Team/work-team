import {
  createMobileWorkIpcErrorBody,
  isMobileWorkIpcErrorBody,
  type MobileWorkIpcErrorBody,
} from "@openwork/types/ipc-errors";
import {
  formatMobileWorkError,
  isMobileWorkErrorId,
  resolveMobileWorkError,
  type MobileWorkErrorId,
} from "@/react-app/domains/shared/errors/mobilework-error";

function stringField(value: unknown, key: string): string | null {
  if (!value || typeof value !== "object") return null;
  const field = Reflect.get(value, key);
  return typeof field === "string" && field.trim() ? field.trim() : null;
}

export class MobileWorkIpcError extends Error {
  readonly id: MobileWorkErrorId;
  readonly code: string;
  readonly causeCode: string;
  readonly diagnosticMessage: string;
  readonly retryable: MobileWorkIpcErrorBody["retryable"];
  readonly action: MobileWorkIpcErrorBody["action"];
  readonly traceId: string;

  constructor(body: MobileWorkIpcErrorBody, preferredId?: string | null) {
    const bodyId = isMobileWorkErrorId(body.id) ? body.id : "ipcDesktopFailed";
    const id = preferredId && isMobileWorkErrorId(preferredId) ? preferredId : bodyId;
    const presentation = { ...resolveMobileWorkError(id), code: body.code };
    super(formatMobileWorkError(presentation));
    this.name = "MobileWorkIpcError";
    this.id = id;
    this.code = body.code;
    this.causeCode = body.causeCode;
    this.diagnosticMessage = body.diagnosticMessage;
    this.retryable = body.retryable;
    this.action = body.action;
    this.traceId = body.traceId;
  }
}

export function toMobileWorkIpcError(
  value: unknown,
  options: { preferredId?: string | null; causeCode?: string; unavailable?: boolean } = {},
): MobileWorkIpcError {
  if (value instanceof MobileWorkIpcError) return value;
  const body = isMobileWorkIpcErrorBody(value)
    ? value
    : createMobileWorkIpcErrorBody(value, {
        id: options.unavailable ? "ipcDesktopUnavailable" : "ipcDesktopFailed",
        causeCode: options.causeCode,
      });
  return new MobileWorkIpcError(body, options.preferredId);
}

export function localizeMobileWorkIpcResult(value: unknown): unknown {
  if (!value || typeof value !== "object" || Reflect.get(value, "ok") !== false) return value;
  const rawError = Reflect.get(value, "error");
  if (!isMobileWorkIpcErrorBody(rawError)) return value;

  const error = new MobileWorkIpcError(rawError, stringField(value, "errorId"));
  return {
    ...value,
    error: error.message,
    ipcError: {
      id: error.id,
      code: error.code,
      causeCode: error.causeCode,
      diagnosticMessage: error.diagnosticMessage,
      retryable: error.retryable,
      action: error.action,
      traceId: error.traceId,
    },
  };
}
