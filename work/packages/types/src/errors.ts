export type MobileWorkErrorAction =
  | "CHECK_INPUT"
  | "REAUTHENTICATE"
  | "REQUEST_PERMISSION"
  | "REFRESH"
  | "CHECK_ENVIRONMENT"
  | "OPEN_SETTINGS"
  | "RESOLVE_BLOCKER"
  | "COMPLETE_PREREQUISITE"
  | "REVIEW_RESULT"
  | "RECOVER_OR_SUPPORT"
  | "RETRY"
  | "RETRY_LATER"
  | "CONTACT_SUPPORT"
  | "NONE";

export type MobileWorkErrorRetryability = boolean | "conditional";

export type MobileWorkHttpErrorId =
  | "httpInvalidRequest"
  | "httpUnauthenticated"
  | "httpDenied"
  | "httpNotFound"
  | "httpConflict"
  | "rateLimit"
  | "httpTimeout"
  | "httpUnavailable"
  | "httpRequestFailed";

export type MobileWorkHttpErrorDefinition = {
  code: string;
  retryable: MobileWorkErrorRetryability;
  action: MobileWorkErrorAction;
};

export const MOBILEWORK_HTTP_ERROR_DEFINITIONS: Record<
  MobileWorkHttpErrorId,
  MobileWorkHttpErrorDefinition
> = {
  httpInvalidRequest: { code: "MW209110040", retryable: false, action: "CHECK_INPUT" },
  httpUnauthenticated: { code: "MW101020003", retryable: false, action: "REAUTHENTICATE" },
  httpDenied: { code: "MW100021001", retryable: false, action: "REQUEST_PERMISSION" },
  httpNotFound: { code: "MW100012011", retryable: false, action: "REFRESH" },
  httpConflict: { code: "MW100013001", retryable: false, action: "REFRESH" },
  rateLimit: { code: "MW100033001", retryable: true, action: "RETRY_LATER" },
  httpTimeout: { code: "MW108032003", retryable: true, action: "RETRY" },
  httpUnavailable: { code: "MW109030010", retryable: "conditional", action: "CHECK_ENVIRONMENT" },
  httpRequestFailed: { code: "MW100050064", retryable: "conditional", action: "RETRY" },
};

export function classifyMobileWorkHttpStatus(status: number): MobileWorkHttpErrorId {
  if (status === 400 || status === 422) return "httpInvalidRequest";
  if (status === 401) return "httpUnauthenticated";
  if (status === 403) return "httpDenied";
  if (status === 404) return "httpNotFound";
  if (status === 409) return "httpConflict";
  if (status === 429) return "rateLimit";
  if (status === 408 || status === 504) return "httpTimeout";
  if (status === 501 || status === 502 || status === 503) return "httpUnavailable";
  return "httpRequestFailed";
}

export function isMobileWorkErrorCode(value: string): boolean {
  return /^MW\d{9}$/.test(value);
}

export type MobileWorkHttpErrorBody = {
  errorId?: string;
  code: string;
  causeCode: string;
  message: string;
  diagnosticMessage: string;
  details?: unknown;
  retryable: MobileWorkErrorRetryability;
  action: MobileWorkErrorAction;
  traceId: string;
};
