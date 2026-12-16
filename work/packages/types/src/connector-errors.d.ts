import type { MobileWorkErrorAction, MobileWorkErrorRetryability } from "./errors";

export type MobileWorkConnectorErrorId =
  | "mcpNameInvalid"
  | "mcpConfigInvalid"
  | "emailNotConfigured"
  | "mcpConfigMissing"
  | "mcpServiceNotFound"
  | "slackIdentityNotFound"
  | "telegramIdentityNotFound"
  | "connectorDesktopRequired"
  | "identityServiceUnavailable"
  | "mediaStoreUnavailable"
  | "connectorConfigReadOnly"
  | "slackServiceUnavailable"
  | "telegramServiceUnavailable"
  | "mcpServiceOffline"
  | "messageDeliveryFailed"
  | "slackAuthenticationFailed"
  | "telegramAuthenticationFailed"
  | "googleAuthenticationFailed"
  | "connectorRateLimited"
  | "connectorNetworkFailed"
  | "connectorTimeout"
  | "mcpLoadFailed"
  | "mcpConnectFailed"
  | "mcpRemoveFailed"
  | "mcpToggleFailed"
  | "mcpConfigReadFailed"
  | "mcpConfigWriteFailed"
  | "identitySaveFailed"
  | "identityDeleteFailed"
  | "emailProviderRejected"
  | "emailNetworkFailed"
  | "smtpRejected"
  | "mediaTransferFailed"
  | "connectorFailed";

export type MobileWorkConnectorErrorDefinition = {
  code: string;
  retryable: MobileWorkErrorRetryability;
  action: MobileWorkErrorAction;
};

export const MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS: Readonly<
  Record<MobileWorkConnectorErrorId, Readonly<MobileWorkConnectorErrorDefinition>>
>;

export function isMobileWorkConnectorErrorId(value: unknown): value is MobileWorkConnectorErrorId;
export function connectorErrorIdFromCauseCode(causeCode: unknown): MobileWorkConnectorErrorId | null;
export function connectorErrorIdFromCode(code: unknown): MobileWorkConnectorErrorId | null;
export function createMobileWorkConnectorError(
  id: MobileWorkConnectorErrorId,
  diagnosticMessage: string,
  options?: { causeCode?: string; cause?: unknown; traceId?: string },
): Error & {
  errorId: MobileWorkConnectorErrorId;
  code: string;
  causeCode: string;
  diagnosticMessage: string;
  retryable: MobileWorkErrorRetryability;
  action: MobileWorkErrorAction;
  traceId: string;
};
export function normalizeMobileWorkConnectorFailure(value: unknown, fallbackId?: MobileWorkConnectorErrorId): unknown;
