import { createMobileWorkTraceId, redactMobileWorkDiagnosticText } from "./error-diagnostics.mjs";

export const MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS = Object.freeze({
  mcpNameInvalid: Object.freeze({ code: "MW206010900", retryable: false, action: "CHECK_INPUT" }),
  mcpConfigInvalid: Object.freeze({ code: "MW206010901", retryable: false, action: "CHECK_INPUT" }),
  emailNotConfigured: Object.freeze({ code: "MW206011900", retryable: false, action: "OPEN_SETTINGS" }),
  mcpConfigMissing: Object.freeze({ code: "MW106012001", retryable: false, action: "OPEN_SETTINGS" }),
  mcpServiceNotFound: Object.freeze({ code: "MW106012002", retryable: false, action: "REFRESH" }),
  slackIdentityNotFound: Object.freeze({ code: "MW106012003", retryable: false, action: "OPEN_SETTINGS" }),
  telegramIdentityNotFound: Object.freeze({ code: "MW106012004", retryable: false, action: "OPEN_SETTINGS" }),
  connectorDesktopRequired: Object.freeze({ code: "MW106030001", retryable: false, action: "CHECK_ENVIRONMENT" }),
  identityServiceUnavailable: Object.freeze({ code: "MW106030002", retryable: "conditional", action: "CHECK_ENVIRONMENT" }),
  mediaStoreUnavailable: Object.freeze({ code: "MW106030003", retryable: "conditional", action: "CHECK_ENVIRONMENT" }),
  connectorConfigReadOnly: Object.freeze({ code: "MW106030004", retryable: false, action: "CHECK_ENVIRONMENT" }),
  slackServiceUnavailable: Object.freeze({ code: "MW106030005", retryable: "conditional", action: "CHECK_ENVIRONMENT" }),
  telegramServiceUnavailable: Object.freeze({ code: "MW106030006", retryable: "conditional", action: "CHECK_ENVIRONMENT" }),
  mcpServiceOffline: Object.freeze({ code: "MW106031001", retryable: true, action: "RETRY" }),
  messageDeliveryFailed: Object.freeze({ code: "MW106050001", retryable: false, action: "CHECK_INPUT" }),
  slackAuthenticationFailed: Object.freeze({ code: "MW106050002", retryable: false, action: "REAUTHENTICATE" }),
  telegramAuthenticationFailed: Object.freeze({ code: "MW106050003", retryable: false, action: "REAUTHENTICATE" }),
  googleAuthenticationFailed: Object.freeze({ code: "MW106050004", retryable: false, action: "REAUTHENTICATE" }),
  connectorRateLimited: Object.freeze({ code: "MW106050005", retryable: true, action: "RETRY_LATER" }),
  connectorNetworkFailed: Object.freeze({ code: "MW106050006", retryable: true, action: "RETRY" }),
  connectorTimeout: Object.freeze({ code: "MW106050007", retryable: true, action: "RETRY" }),
  mcpLoadFailed: Object.freeze({ code: "MW106050008", retryable: "conditional", action: "RETRY" }),
  mcpConnectFailed: Object.freeze({ code: "MW106050009", retryable: "conditional", action: "RETRY" }),
  mcpRemoveFailed: Object.freeze({ code: "MW106050010", retryable: "conditional", action: "RETRY" }),
  mcpToggleFailed: Object.freeze({ code: "MW106050011", retryable: "conditional", action: "RETRY" }),
  mcpConfigReadFailed: Object.freeze({ code: "MW106050012", retryable: "conditional", action: "RETRY" }),
  mcpConfigWriteFailed: Object.freeze({ code: "MW106050013", retryable: "conditional", action: "RETRY" }),
  identitySaveFailed: Object.freeze({ code: "MW106050014", retryable: "conditional", action: "RETRY" }),
  identityDeleteFailed: Object.freeze({ code: "MW106050015", retryable: "conditional", action: "RETRY" }),
  emailProviderRejected: Object.freeze({ code: "MW106050016", retryable: false, action: "CHECK_ENVIRONMENT" }),
  emailNetworkFailed: Object.freeze({ code: "MW106050017", retryable: true, action: "RETRY" }),
  smtpRejected: Object.freeze({ code: "MW106050018", retryable: false, action: "CHECK_ENVIRONMENT" }),
  mediaTransferFailed: Object.freeze({ code: "MW106050019", retryable: "conditional", action: "RETRY" }),
  connectorFailed: Object.freeze({ code: "MW106050020", retryable: "conditional", action: "CONTACT_SUPPORT" }),
});

const MOBILEWORK_CONNECTOR_CAUSE_ALIASES = Object.freeze({
  invalid_mcp_name: "mcpNameInvalid",
  invalid_mcp_config: "mcpConfigInvalid",
  email_not_configured: "emailNotConfigured",
  mcp_config_missing: "mcpConfigMissing",
  mcp_not_found: "mcpServiceNotFound",
  slack_identity_not_found: "slackIdentityNotFound",
  telegram_identity_not_found: "telegramIdentityNotFound",
  connector_desktop_required: "connectorDesktopRequired",
  identity_service_unavailable: "identityServiceUnavailable",
  media_store_unavailable: "mediaStoreUnavailable",
  connector_config_read_only: "connectorConfigReadOnly",
  slack_service_unavailable: "slackServiceUnavailable",
  telegram_service_unavailable: "telegramServiceUnavailable",
  mcp_service_offline: "mcpServiceOffline",
  message_delivery_failed: "messageDeliveryFailed",
  slack_auth_failed: "slackAuthenticationFailed",
  telegram_auth_failed: "telegramAuthenticationFailed",
  google_auth_failed: "googleAuthenticationFailed",
  rate_limited: "connectorRateLimited",
  network: "connectorNetworkFailed",
  timeout: "connectorTimeout",
  mcp_load_failed: "mcpLoadFailed",
  mcp_connect_failed: "mcpConnectFailed",
  mcp_remove_failed: "mcpRemoveFailed",
  mcp_toggle_failed: "mcpToggleFailed",
  mcp_config_read_failed: "mcpConfigReadFailed",
  mcp_config_write_failed: "mcpConfigWriteFailed",
  identity_save_failed: "identitySaveFailed",
  identity_delete_failed: "identityDeleteFailed",
  resend_rejected: "emailProviderRejected",
  resend_network: "emailNetworkFailed",
  nodemailer_rejected: "smtpRejected",
  media_transfer_failed: "mediaTransferFailed",
  connector_failed: "connectorFailed",
});

function stringField(value, key) {
  if (!value || typeof value !== "object") return null;
  const field = Reflect.get(value, key);
  return typeof field === "string" && field.trim() ? field.trim() : null;
}

export function isMobileWorkConnectorErrorId(value) {
  return typeof value === "string" && Object.hasOwn(MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS, value);
}

export function connectorErrorIdFromCauseCode(causeCode) {
  if (typeof causeCode !== "string" || !causeCode.trim()) return null;
  const normalized = causeCode.trim();
  if (isMobileWorkConnectorErrorId(normalized)) return normalized;
  return MOBILEWORK_CONNECTOR_CAUSE_ALIASES[normalized] ?? null;
}

export function connectorErrorIdFromCode(code) {
  if (typeof code !== "string") return null;
  for (const [id, definition] of Object.entries(MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS)) {
    if (definition.code === code) return id;
  }
  return null;
}

export function createMobileWorkConnectorError(id, diagnosticMessage, options = {}) {
  const definition = MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS[id];
  if (!definition) throw new TypeError(`Unknown MobileWork connector error id: ${id}`);

  const error = new Error(id);
  error.name = "MobileWorkConnectorError";
  error.errorId = id;
  error.code = definition.code;
  error.causeCode = options.causeCode ?? id;
  error.diagnosticMessage = redactMobileWorkDiagnosticText(diagnosticMessage || id);
  error.retryable = definition.retryable;
  error.action = definition.action;
  error.traceId = options.traceId ?? createMobileWorkTraceId("connector");
  if (options.cause !== undefined) error.cause = options.cause;
  return error;
}

export function normalizeMobileWorkConnectorFailure(value, fallbackId = "connectorFailed") {
  if (!value || typeof value !== "object" || Reflect.get(value, "ok") !== false) return value;
  const causeCode = stringField(value, "causeCode") ?? stringField(value, "errorCode") ?? fallbackId;
  const errorId = connectorErrorIdFromCauseCode(stringField(value, "errorId") ?? causeCode)
    ?? connectorErrorIdFromCode(stringField(value, "code"))
    ?? fallbackId;
  const definition = MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS[errorId];
  return {
    ...value,
    errorId,
    code: definition.code,
    causeCode,
    retryable: definition.retryable,
    action: definition.action,
    traceId: stringField(value, "traceId") ?? createMobileWorkTraceId("connector"),
    diagnosticMessage: redactMobileWorkDiagnosticText(
      stringField(value, "diagnosticMessage") ?? stringField(value, "message") ?? causeCode,
    ),
  };
}
