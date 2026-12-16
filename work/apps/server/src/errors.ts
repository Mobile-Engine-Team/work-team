import { EXECUTION_IDENTITY_ERROR } from "@openwork/types/execution-identity";
import {
  classifyMobileWorkHttpStatus,
  isMobileWorkErrorCode,
  MOBILEWORK_HTTP_ERROR_DEFINITIONS,
  type MobileWorkHttpErrorBody,
} from "@openwork/types/errors";
import { SEARCH_ERRORS } from "@openwork/types/search-contract";
import {
  connectorErrorIdFromCauseCode,
  connectorErrorIdFromCode,
  MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS,
} from "@openwork/types/connector-errors";
import {
  createMobileWorkTraceId,
  redactMobileWorkDiagnosticText,
  redactMobileWorkDiagnosticValue,
} from "@openwork/types/error-diagnostics";

export class ApiError extends Error {
  status: number;
  code: string;
  details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function formatError(err: ApiError): MobileWorkHttpErrorBody {
  if (err.code === EXECUTION_IDENTITY_ERROR.causeCode) {
    return {
      errorId: EXECUTION_IDENTITY_ERROR.id, code: EXECUTION_IDENTITY_ERROR.code,
      causeCode: EXECUTION_IDENTITY_ERROR.causeCode, message: err.message,
      diagnosticMessage: redactMobileWorkDiagnosticText(err.message),
      retryable: EXECUTION_IDENTITY_ERROR.retryable, action: EXECUTION_IDENTITY_ERROR.action,
      traceId: createMobileWorkTraceId("server"),
    };
  }
  const connectorErrorId = connectorErrorIdFromCauseCode(err.code)
    ?? connectorErrorIdFromCode(err.code);
  if (connectorErrorId) {
    const definition = MOBILEWORK_CONNECTOR_ERROR_DEFINITIONS[connectorErrorId];
    const detailCause = err.details && typeof err.details === "object" ? Reflect.get(err.details, "cause") : undefined;
    const diagnosticMessage = redactMobileWorkDiagnosticText(
      typeof detailCause === "string" ? detailCause : err.message,
    );
    return {
      errorId: connectorErrorId,
      code: definition.code,
      causeCode: err.code,
      message: err.message,
      diagnosticMessage,
      details: redactMobileWorkDiagnosticValue(err.details),
      retryable: definition.retryable,
      action: definition.action,
      traceId: createMobileWorkTraceId("server"),
    };
  }

  const definition = MOBILEWORK_HTTP_ERROR_DEFINITIONS[classifyMobileWorkHttpStatus(err.status)];
  return {
    code: isMobileWorkErrorCode(err.code) ? err.code : definition.code,
    causeCode: err.code,
    message: err.message,
    diagnosticMessage: redactMobileWorkDiagnosticText(err.message),
    details: err.details,
    retryable: Object.hasOwn(SEARCH_ERRORS, err.code) ? false : definition.retryable,
    action: definition.action,
    traceId: createMobileWorkTraceId("server"),
  };
}
