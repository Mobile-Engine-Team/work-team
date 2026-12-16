import { SEARCH_ERRORS, type SearchErrorCode } from "@openwork/types/search-contract";
import { ApiError } from "./errors.js";

export class SearchError extends ApiError {
  constructor(code: SearchErrorCode, details: Record<string, unknown> = {}) {
    const [status, message] = SEARCH_ERRORS[code];
    super(status, code, message, { ...details, retryable: false });
  }
}

export function upstreamSearchError(status: number, errno: number | undefined, details: Record<string, unknown>): SearchError {
  const codes: Record<number, SearchErrorCode> = {
    1001: "SEARCH_INVALID_REQUEST", 10102: "SEARCH_INVALID_REQUEST", 20201: "SEARCH_INVALID_REQUEST", 20205: "SEARCH_INVALID_REQUEST",
    1002: "SEARCH_AUTH_FAILED", 1004: "SEARCH_QUOTA_EXCEEDED", 1006: "SEARCH_QUOTA_EXCEEDED",
    20202: "SEARCH_ACCESS_DENIED", 20207: "SEARCH_ACCESS_DENIED", 10104: "SEARCH_ACCESS_DENIED", 20206: "SEARCH_ENTITLEMENT_EXPIRED",
    1005: "SEARCH_RATE_LIMITED", 10203: "SEARCH_RATE_LIMITED", 10201: "SEARCH_TIMEOUT",
    1003: "SEARCH_UPSTREAM_FAILED", 10101: "SEARCH_UPSTREAM_FAILED", 10103: "SEARCH_UPSTREAM_FAILED",
    20208: "SEARCH_UPSTREAM_LIMITED", 10301: "SEARCH_BLOCKED",
  };
  const httpCodes: Record<number, SearchErrorCode> = { 400: "SEARCH_INVALID_REQUEST", 401: "SEARCH_AUTH_FAILED", 403: "SEARCH_ACCESS_DENIED", 429: "SEARCH_RATE_LIMITED" };
  return new SearchError((errno === undefined ? undefined : codes[errno]) ?? httpCodes[status] ?? "SEARCH_UPSTREAM_FAILED", { ...details, httpStatus: status, ...(errno === undefined ? {} : { errno }) });
}
