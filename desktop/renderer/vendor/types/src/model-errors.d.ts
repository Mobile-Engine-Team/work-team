import type { MobileWorkErrorAction, MobileWorkErrorRetryability } from "./errors";

export type MobileWorkModelErrorId =
  | "modelAutoRequestInvalid"
  | "modelAutoTargetMissing"
  | "modelConfigReadbackFailed"
  | "modelConfigWriteFailed"
  | "modelConfigRollbackFailed"
  | "modelProviderMigrationFailed"
  | "modelUnavailable"
  | "modelGrayUnreleased"
  | "modelPresetUnavailable"
  | "modelResourceMissing"
  | "composerModelUnavailable"
  | "modelStreamIdleTimeout"
  | "modelStreamEmpty"
  | "modelRequestInvalid"
  | "contentRejected"
  | "accountBalanceInsufficient"
  | "apiKeyQuotaExceeded"
  | "modelResponseTimeout"
  | "modelTpmLimited"
  | "modelRpmLimited"
  | "modelProviderUnavailable"
  | "modelApiStatusFailed";

export type MobileWorkModelErrorDefinition = {
  code: string;
  retryable: MobileWorkErrorRetryability;
  action: MobileWorkErrorAction;
};

export type MobileWorkModelFailure = {
  ok: false;
  errorId: MobileWorkModelErrorId;
  errorCode: string;
  causeCode: string;
  retryable: MobileWorkErrorRetryability;
  action: MobileWorkErrorAction;
  error: string;
  [key: string]: unknown;
};

export const MOBILEWORK_MODEL_ERROR_DEFINITIONS: Readonly<
  Record<MobileWorkModelErrorId, Readonly<MobileWorkModelErrorDefinition>>
>;

export function createMobileWorkModelError(
  id: MobileWorkModelErrorId,
  diagnosticMessage: string,
  options?: { causeCode?: string; cause?: unknown },
): Error & {
  errorId: MobileWorkModelErrorId;
  code: string;
  causeCode: string;
  retryable: MobileWorkErrorRetryability;
  action: MobileWorkErrorAction;
};

export function createMobileWorkModelFailure(
  id: MobileWorkModelErrorId,
  diagnosticMessage: string,
  details?: Record<string, unknown>,
): MobileWorkModelFailure;

export function modelErrorIdFromCode(code: string): MobileWorkModelErrorId | null;

export function isUpstreamTokenQuotaExhaustedMessage(message: string | null | undefined): boolean;
