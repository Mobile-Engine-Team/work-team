export const MOBILEWORK_IPC_ERROR_MARKER = "mobilework-ipc-error-v1";

export const MOBILEWORK_IPC_ERROR_DEFINITIONS = Object.freeze({
  ipcDesktopUnavailable: Object.freeze({
    code: "MW100030005",
    retryable: "conditional",
    action: "CHECK_ENVIRONMENT",
  }),
  ipcDesktopFailed: Object.freeze({
    code: "MW109000001",
    retryable: "conditional",
    action: "CONTACT_SUPPORT",
  }),
});

function stringField(value, key) {
  if (!value || typeof value !== "object") return null;
  const field = Reflect.get(value, key);
  return typeof field === "string" && field.trim() ? field.trim() : null;
}

function fieldValue(value, key) {
  return value && typeof value === "object" ? Reflect.get(value, key) : undefined;
}

function diagnosticMessage(value) {
  if (value instanceof Error && value.message.trim()) return value.message.trim();
  const message = stringField(value, "diagnosticMessage") ?? stringField(value, "message");
  if (message) return message;
  if (typeof value === "string" && value.trim()) return value.trim();
  return "Unknown IPC failure";
}

function randomTraceId() {
  try {
    const value = globalThis.crypto?.randomUUID?.();
    if (typeof value === "string" && value) return value;
  } catch {
    // The caller may be running in an older Node/Electron context.
  }
  return `ipc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export function isMobileWorkIpcErrorBody(value) {
  if (!value || typeof value !== "object") return false;
  return (
    Reflect.get(value, "type") === MOBILEWORK_IPC_ERROR_MARKER &&
    typeof Reflect.get(value, "id") === "string" &&
    typeof Reflect.get(value, "code") === "string" &&
    typeof Reflect.get(value, "causeCode") === "string" &&
    typeof Reflect.get(value, "diagnosticMessage") === "string" &&
    typeof Reflect.get(value, "traceId") === "string"
  );
}

export function createMobileWorkIpcErrorBody(value, options = {}) {
  if (isMobileWorkIpcErrorBody(value)) return value;

  const fallbackId = options.unavailable || options.id === "ipcDesktopUnavailable"
    ? "ipcDesktopUnavailable"
    : "ipcDesktopFailed";
  const fallbackDefinition = MOBILEWORK_IPC_ERROR_DEFINITIONS[fallbackId];
  const id = options.id ?? stringField(value, "errorId") ?? fallbackId;
  const valueCode = stringField(value, "code");
  const valueErrorCode = stringField(value, "errorCode");
  const numericCode = /^MW\d{9}$/.test(valueCode ?? "")
    ? valueCode
    : /^MW\d{9}$/.test(valueErrorCode ?? "")
      ? valueErrorCode
      : options.code;
  const semanticCode =
    stringField(value, "causeCode") ??
    (valueErrorCode && !/^MW\d{9}$/.test(valueErrorCode) ? valueErrorCode : null) ??
    (valueCode && !/^MW\d{9}$/.test(valueCode) ? valueCode : null);

  return Object.freeze({
    type: MOBILEWORK_IPC_ERROR_MARKER,
    id,
    code: numericCode && /^MW\d{9}$/.test(numericCode) ? numericCode : fallbackDefinition.code,
    causeCode: semanticCode ?? options.causeCode ?? "IPC_HANDLER_FAILED",
    diagnosticMessage: diagnosticMessage(value),
    retryable: options.retryable ?? fieldValue(value, "retryable") ?? fallbackDefinition.retryable,
    action: options.action ?? stringField(value, "action") ?? fallbackDefinition.action,
    traceId: options.traceId ?? randomTraceId(),
  });
}

export function normalizeMobileWorkIpcResult(value, options = {}) {
  if (!value || typeof value !== "object" || Reflect.get(value, "ok") !== false) return value;
  const rawError = Reflect.get(value, "error");
  if (isMobileWorkIpcErrorBody(rawError)) return value;

  const result = { ...value };
  result.error = createMobileWorkIpcErrorBody(rawError, {
    id: stringField(value, "errorId") ?? undefined,
    code: stringField(value, "code") ?? stringField(value, "errorCode") ?? undefined,
    causeCode:
      stringField(value, "causeCode") ??
      stringField(value, "errorCode") ??
      options.causeCode,
    retryable: fieldValue(value, "retryable"),
    action: stringField(value, "action") ?? undefined,
    traceId: options.traceId,
  });
  return result;
}
