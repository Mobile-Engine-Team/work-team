export const MOBILEWORK_RUNTIME_ERROR_DEFINITIONS = Object.freeze({
  engineWorkspaceUnreachable: Object.freeze({ code: "MW109030901", retryable: "conditional", action: "CHECK_ENVIRONMENT" }),
  engineProcessExited: Object.freeze({ code: "MW109050903", retryable: "conditional", action: "CONTACT_SUPPORT" }),
  engineStartTerminated: Object.freeze({ code: "MW109050904", retryable: "conditional", action: "CHECK_ENVIRONMENT" }),
  engineStartTimeout: Object.freeze({ code: "MW109050905", retryable: "conditional", action: "CHECK_ENVIRONMENT" }),
  enginePermissionDenied: Object.freeze({ code: "MW109050906", retryable: "conditional", action: "CHECK_ENVIRONMENT" }),
  engineOutOfMemory: Object.freeze({ code: "MW109050908", retryable: "conditional", action: "CHECK_ENVIRONMENT" }),
  runtimeRecovering: Object.freeze({ code: "MW109030911", retryable: "conditional", action: "RETRY_LATER" }),
  runtimeRestartRequired: Object.freeze({ code: "MW109013912", retryable: "conditional", action: "OPEN_SETTINGS" }),
  engineStartFailed: Object.freeze({ code: "MW109050910", retryable: "conditional", action: "CONTACT_SUPPORT" }),
});

export function isMobileWorkRuntimeErrorId(value) {
  return typeof value === "string" && Object.hasOwn(MOBILEWORK_RUNTIME_ERROR_DEFINITIONS, value);
}

const OUT_OF_MEMORY_DIAGNOSTIC_PATTERNS = [
  /\bENOMEM\b/,
  /\bout of memory\b/i,
  /\bOutOfMemory\b/,
  /Reached heap limit/i,
  /Cannot allocate memory/i,
  /Ineffective mark-compacts near heap limit/i,
  /\bSTATUS_NO_MEMORY\b/,
];
const PERMISSION_DENIED_DIAGNOSTIC_PATTERN = /\bEACCES\b|\bEPERM\b|permission denied|access is denied/i;

function runtimeErrorProperty(error, key) {
  return typeof error === "object" && error !== null ? Reflect.get(error, key) : undefined;
}

function runtimeErrorClassification(error, platform) {
  const candidates = [error, runtimeErrorProperty(error, "cause")];
  const diagnostic = candidates
    .map((candidate) => {
      if (candidate instanceof Error) return candidate.message;
      return typeof candidate === "string" ? candidate : "";
    })
    .filter(Boolean)
    .join("\n");

  for (const candidate of candidates) {
    const code = runtimeErrorProperty(candidate, "code") ?? runtimeErrorProperty(candidate, "causeCode");
    if (code === "ENOMEM") return { errorId: "engineOutOfMemory", causeCode: "ENOMEM" };
    if (code === "EACCES" || code === "EPERM") return { errorId: "enginePermissionDenied", causeCode: code };
  }
  if (OUT_OF_MEMORY_DIAGNOSTIC_PATTERNS.some((pattern) => pattern.test(diagnostic))) {
    return { errorId: "engineOutOfMemory", causeCode: "OUT_OF_MEMORY" };
  }
  if (
    platform === "win32" &&
    /(?:^|\D)(?:0xC0000017|3221225495|-1073741801)(?:\D|$)/i.test(diagnostic)
  ) {
    return { errorId: "engineOutOfMemory", causeCode: "STATUS_NO_MEMORY" };
  }
  if (PERMISSION_DENIED_DIAGNOSTIC_PATTERN.test(diagnostic)) {
    return { errorId: "enginePermissionDenied", causeCode: "PERMISSION_DENIED" };
  }
  if (runtimeErrorProperty(error, "startupTimeout") === true) {
    return { errorId: "engineStartTimeout", causeCode: "STARTUP_TIMEOUT" };
  }
  const exitCode = runtimeErrorProperty(error, "exitCode");
  if (exitCode === 137) return { errorId: "engineStartTerminated", causeCode: "PROCESS_EXIT_137" };
  if (typeof exitCode === "number" && exitCode !== 0) {
    return { errorId: "engineProcessExited", causeCode: "PROCESS_EXIT" };
  }
  return null;
}

export function tagMobileWorkRuntimeError(error, options = {}) {
  if (typeof error !== "object" || error === null) return error;
  const classification = runtimeErrorClassification(error, options.platform ?? process.platform);
  if (!classification) return error;
  const existingErrorId = runtimeErrorProperty(error, "errorId");
  const reclassifiedWorkspaceCause =
    existingErrorId === "engineWorkspaceUnreachable" &&
    (classification.errorId === "engineOutOfMemory" || classification.errorId === "enginePermissionDenied");
  if (isMobileWorkRuntimeErrorId(existingErrorId) && !reclassifiedWorkspaceCause) return error;
  const definition = MOBILEWORK_RUNTIME_ERROR_DEFINITIONS[classification.errorId];
  return Object.assign(error, {
    errorId: classification.errorId,
    errorCode: definition.code,
    causeCode: classification.causeCode,
  });
}
