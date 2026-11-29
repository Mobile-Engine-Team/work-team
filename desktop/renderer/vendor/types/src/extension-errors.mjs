export const MOBILEWORK_EXTENSION_ERROR_DEFINITIONS = Object.freeze({
  skillAlreadyExists: Object.freeze({ code: "MW105013903", retryable: false, action: "RESOLVE_BLOCKER" }),
  skillLocked: Object.freeze({ code: "MW105013906", retryable: "conditional", action: "RETRY" }),
  skillInvalid: Object.freeze({ code: "MW205010906", retryable: false, action: "CHECK_INPUT" }),
  skillArchiveInvalid: Object.freeze({ code: "MW202110001", retryable: false, action: "CHECK_INPUT" }),
  extensionIoFailed: Object.freeze({ code: "MW105050909", retryable: "conditional", action: "RETRY" }),
  expertSlugInvalid: Object.freeze({ code: "MW205010909", retryable: false, action: "CHECK_INPUT" }),
  expertPackageKindInvalid: Object.freeze({ code: "MW205010903", retryable: false, action: "CHECK_INPUT" }),
  expertPackagePathInvalid: Object.freeze({ code: "MW202110902", retryable: false, action: "CHECK_INPUT" }),
  expertRevisionRequired: Object.freeze({ code: "MW205011901", retryable: false, action: "REFRESH" }),
  expertNotFound: Object.freeze({ code: "MW105012900", retryable: false, action: "REFRESH" }),
  expertPackageTypeConflict: Object.freeze({ code: "MW105013900", retryable: false, action: "REFRESH" }),
  expertRevisionConflict: Object.freeze({ code: "MW105013902", retryable: false, action: "REFRESH" }),
  expertDeleteFailed: Object.freeze({ code: "MW105050012", retryable: true, action: "RETRY" }),
  expertRecoveryFailed: Object.freeze({ code: "MW105041900", retryable: false, action: "RECOVER_OR_SUPPORT" }),
  expertRunning: Object.freeze({ code: "MW105050906", retryable: false, action: "RESOLVE_BLOCKER" }),
  expertDeleteInProgress: Object.freeze({ code: "MW105050905", retryable: false, action: "RESOLVE_BLOCKER" }),
  expertManagerDesktopRequired: Object.freeze({ code: "MW205011900", retryable: false, action: "CHECK_ENVIRONMENT" }),
  expertManagerPackageMissing: Object.freeze({ code: "MW205011904", retryable: false, action: "OPEN_SETTINGS" }),
  expertManagerInstallCancelled: Object.freeze({ code: "MW205040900", retryable: false, action: "NONE" }),
  expertManagerRuntimeDisabled: Object.freeze({ code: "MW109050909", retryable: false, action: "OPEN_SETTINGS" }),
  expertManagerCopyFailed: Object.freeze({ code: "MW105050904", retryable: "conditional", action: "RETRY" }),
  expertManagerPreflightFailed: Object.freeze({ code: "MW109050907", retryable: false, action: "CHECK_ENVIRONMENT" }),
  expertManagerSwapFailed: Object.freeze({ code: "MW105050914", retryable: "conditional", action: "RETRY" }),
  expertManagerRegistryFailed: Object.freeze({ code: "MW105050915", retryable: "conditional", action: "RETRY" }),
  expertProposalBusy: Object.freeze({ code: "MW105013901", retryable: "conditional", action: "RETRY" }),
  expertProposalExpired: Object.freeze({ code: "MW105050912", retryable: true, action: "RETRY" }),
  expertProposalInvalid: Object.freeze({ code: "MW205010910", retryable: false, action: "CHECK_INPUT" }),
  expertProposalBlocked: Object.freeze({ code: "MW205015900", retryable: false, action: "RESOLVE_BLOCKER" }),
  expertProposalTooLarge: Object.freeze({ code: "MW205015901", retryable: false, action: "CHECK_INPUT" }),
  expertProposalConflict: Object.freeze({ code: "MW105013904", retryable: false, action: "REFRESH" }),
  expertManagerUnavailable: Object.freeze({ code: "MW109030900", retryable: "conditional", action: "CHECK_ENVIRONMENT" }),
  expertManagerFailed: Object.freeze({ code: "MW105050913", retryable: "conditional", action: "RETRY" }),
  expertSyncFailed: Object.freeze({ code: "MW105050916", retryable: "conditional", action: "RETRY" }),
  expertWorkspaceInvalid: Object.freeze({ code: "MW205015902", retryable: false, action: "RESOLVE_BLOCKER" }),
  expertAgentMismatch: Object.freeze({ code: "MW105050900", retryable: false, action: "REFRESH" }),
});

const MOBILEWORK_EXTENSION_CAUSE_ALIASES = Object.freeze({
  skill_already_exists: "skillAlreadyExists",
  skill_locked: "skillLocked",
  locked: "skillLocked",
  invalid_skill: "skillInvalid",
  invalid_skill_content: "skillInvalid",
  invalid_skill_file: "skillInvalid",
  invalid_skill_name: "skillInvalid",
  invalid_skill_payload: "skillInvalid",
  invalid_zip: "skillArchiveInvalid",
  io_error: "extensionIoFailed",
  "invalid-slug": "expertSlugInvalid",
  "invalid-package-kind": "expertPackageKindInvalid",
  "invalid-package-path": "expertPackagePathInvalid",
  "invalid-resource-path": "expertPackagePathInvalid",
  "expected-revision-required": "expertRevisionRequired",
  "not-found": "expertNotFound",
  "package-type-conflict": "expertPackageTypeConflict",
  "revision-conflict": "expertRevisionConflict",
  "delete-failed": "expertDeleteFailed",
  "recovery-failed": "expertRecoveryFailed",
  "commit-readback-failed": "expertRecoveryFailed",
  "expert-running": "expertRunning",
  "delete-in-progress": "expertDeleteInProgress",
  "desktop-required": "expertManagerDesktopRequired",
  "package-missing": "expertManagerPackageMissing",
  "installation-cancelled": "expertManagerInstallCancelled",
  "runtime-disabled": "expertManagerRuntimeDisabled",
  "copy-failed": "expertManagerCopyFailed",
  "preflight-failed": "expertManagerPreflightFailed",
  "swap-failed": "expertManagerSwapFailed",
  "registry-failed": "expertManagerRegistryFailed",
  "proposal-busy": "expertProposalBusy",
  "proposal-expired": "expertProposalExpired",
  "invalid-proposal": "expertProposalInvalid",
  "invalid-revision": "expertProposalInvalid",
  "invalid-manifest": "expertProposalInvalid",
  "invalid-resources": "expertProposalInvalid",
  "invalid-resource": "expertProposalInvalid",
  "missing-resource-content": "expertProposalInvalid",
  "non-portable-source": "expertProposalBlocked",
  "unsupported-conversation-change": "expertProposalBlocked",
  "binary-resource-change": "expertProposalBlocked",
  "identity-change": "expertProposalBlocked",
  "empty-proposal": "expertProposalBlocked",
  "source-too-large": "expertProposalTooLarge",
  "proposal-too-large": "expertProposalTooLarge",
  "diff-too-large": "expertProposalTooLarge",
  "too-many-proposals": "expertProposalBusy",
  "proposal-tampered": "expertProposalConflict",
  "identity-mismatch": "expertProposalConflict",
  "manager-runtime-missing": "expertManagerUnavailable",
  "expert-manager-failed": "expertManagerFailed",
  unknown: "expertManagerFailed",
  "sync-failed": "expertSyncFailed",
  "invalid-workspace": "expertWorkspaceInvalid",
  workspace_not_found: "expertWorkspaceInvalid",
  "agent-mismatch": "expertAgentMismatch",
});

function stringField(value, key) {
  if (!value || typeof value !== "object") return null;
  const field = Reflect.get(value, key);
  return typeof field === "string" && field.trim() ? field.trim() : null;
}

export function isMobileWorkExtensionErrorId(value) {
  return typeof value === "string" && Object.hasOwn(MOBILEWORK_EXTENSION_ERROR_DEFINITIONS, value);
}

export function extensionErrorIdFromCauseCode(causeCode) {
  if (typeof causeCode !== "string" || !causeCode.trim()) return null;
  const normalized = causeCode.trim();
  if (isMobileWorkExtensionErrorId(normalized)) return normalized;
  return MOBILEWORK_EXTENSION_CAUSE_ALIASES[normalized] ?? null;
}

export function normalizeMobileWorkExtensionFailure(value, fallbackCauseCode = "expert-manager-failed") {
  if (!value || typeof value !== "object" || Reflect.get(value, "ok") !== false) return value;
  const causeCode = stringField(value, "causeCode")
    ?? stringField(value, "errorCode")
    ?? fallbackCauseCode;
  const errorId = extensionErrorIdFromCauseCode(stringField(value, "errorId") ?? causeCode)
    ?? "expertManagerFailed";
  const definition = MOBILEWORK_EXTENSION_ERROR_DEFINITIONS[errorId];
  return {
    ...value,
    errorId,
    code: definition.code,
    causeCode,
    retryable: definition.retryable,
    action: definition.action,
  };
}
