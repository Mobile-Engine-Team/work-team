import type { MobileWorkErrorAction, MobileWorkErrorRetryability } from "./errors";

export type MobileWorkExtensionErrorId =
  | "skillAlreadyExists"
  | "skillLocked"
  | "skillInvalid"
  | "skillArchiveInvalid"
  | "extensionIoFailed"
  | "expertSlugInvalid"
  | "expertPackageKindInvalid"
  | "expertPackagePathInvalid"
  | "expertRevisionRequired"
  | "expertNotFound"
  | "expertPackageTypeConflict"
  | "expertRevisionConflict"
  | "expertDeleteFailed"
  | "expertRecoveryFailed"
  | "expertRunning"
  | "expertDeleteInProgress"
  | "expertManagerDesktopRequired"
  | "expertManagerPackageMissing"
  | "expertManagerInstallCancelled"
  | "expertManagerRuntimeDisabled"
  | "expertManagerCopyFailed"
  | "expertManagerPreflightFailed"
  | "expertManagerSwapFailed"
  | "expertManagerRegistryFailed"
  | "expertProposalBusy"
  | "expertProposalExpired"
  | "expertProposalInvalid"
  | "expertProposalBlocked"
  | "expertProposalTooLarge"
  | "expertProposalConflict"
  | "expertManagerUnavailable"
  | "expertManagerFailed"
  | "expertSyncFailed"
  | "expertWorkspaceInvalid"
  | "expertAgentMismatch";

export type MobileWorkExtensionErrorDefinition = {
  code: string;
  retryable: MobileWorkErrorRetryability;
  action: MobileWorkErrorAction;
};

export type MobileWorkExtensionFailure = {
  ok: false;
  errorId: MobileWorkExtensionErrorId;
  code: string;
  causeCode: string;
  retryable: MobileWorkErrorRetryability;
  action: MobileWorkErrorAction;
  errorCode?: string;
  error?: unknown;
  [key: string]: unknown;
};

export const MOBILEWORK_EXTENSION_ERROR_DEFINITIONS: Readonly<
  Record<MobileWorkExtensionErrorId, Readonly<MobileWorkExtensionErrorDefinition>>
>;

export function isMobileWorkExtensionErrorId(value: unknown): value is MobileWorkExtensionErrorId;
export function extensionErrorIdFromCauseCode(causeCode: unknown): MobileWorkExtensionErrorId | null;
export function normalizeMobileWorkExtensionFailure<T extends { ok: false }>(
  value: T,
  fallbackCauseCode?: string,
): T & MobileWorkExtensionFailure;
export function normalizeMobileWorkExtensionFailure<T>(
  value: T,
  fallbackCauseCode?: string,
): T | MobileWorkExtensionFailure;
