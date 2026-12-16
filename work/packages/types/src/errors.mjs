export const MOBILEWORK_HTTP_ERROR_DEFINITIONS = Object.freeze({
  httpInvalidRequest: Object.freeze({ code: "MW209110040", retryable: false, action: "CHECK_INPUT" }),
  httpUnauthenticated: Object.freeze({ code: "MW101020003", retryable: false, action: "REAUTHENTICATE" }),
  httpDenied: Object.freeze({ code: "MW100021001", retryable: false, action: "REQUEST_PERMISSION" }),
  httpNotFound: Object.freeze({ code: "MW100012011", retryable: false, action: "REFRESH" }),
  httpConflict: Object.freeze({ code: "MW100013001", retryable: false, action: "REFRESH" }),
  rateLimit: Object.freeze({ code: "MW100033001", retryable: true, action: "RETRY_LATER" }),
  httpTimeout: Object.freeze({ code: "MW108032003", retryable: true, action: "RETRY" }),
  httpUnavailable: Object.freeze({ code: "MW109030010", retryable: "conditional", action: "CHECK_ENVIRONMENT" }),
  httpRequestFailed: Object.freeze({ code: "MW100050064", retryable: "conditional", action: "RETRY" }),
});

export function classifyMobileWorkHttpStatus(status) {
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

export function isMobileWorkErrorCode(value) {
  return /^MW\d{9}$/.test(value);
}
