import { redactMobileWorkDiagnosticText } from "@openwork/types/error-diagnostics";
import { summarizeError } from "./traced-fetch.mjs";

function diagnosticText(value, secrets) {
  if (typeof value !== "string") return undefined;
  let text = value;
  for (const secret of secrets) {
    if (typeof secret === "string" && secret) text = text.replaceAll(secret, "[REDACTED]");
  }
  return redactMobileWorkDiagnosticText(text).replace(/[\r\n\t]+/g, " ").slice(0, 1_024);
}

/** 仅提取服务端错误说明，不输出 data、请求头或完整响应。 */
export function catalogResponseDiagnostic(body, secrets = []) {
  const message = typeof body?.message === "string" ? body.message
    : typeof body?.msg === "string" ? body.msg
      : typeof body?.error_description === "string" ? body.error_description
        : typeof body?.error === "string" ? body.error : body?.error?.message;
  return {
    businessCode: typeof body?.code === "number" && Number.isFinite(body.code) ? body.code : null,
    serverMessage: diagnosticText(message, secrets),
  };
}

/** 沿用共享异常摘要及脱敏规则；解析异常不输出可能包含响应片段的原文。 */
export function catalogExceptionDiagnostic(error, secrets = []) {
  const errorType = error instanceof Error && ["TimeoutError", "AbortError", "SyntaxError", "TypeError"].includes(error.name)
    ? error.name : "Error";
  const chromiumCode = typeof error?.message === "string" ? error.message.match(/\bnet::(ERR_[A-Z_]+)\b/)?.[1] : undefined;
  const networkCode = String(error?.cause?.code ?? error?.code ?? chromiumCode ?? "");
  const errorCode = /^(?:E(?:AI_AGAIN|CONNREFUSED|CONNRESET|TIMEDOUT|NOTFOUND|HOSTUNREACH|NETUNREACH)|UND_ERR_(?:CONNECT_TIMEOUT|HEADERS_TIMEOUT|SOCKET)|ERR_(?:FAILED|ABORTED|TIMED_OUT|NAME_NOT_RESOLVED|NETWORK_CHANGED|INTERNET_DISCONNECTED|CONNECTION_(?:REFUSED|RESET|CLOSED|ABORTED|TIMED_OUT)|CERT_(?:AUTHORITY_INVALID|DATE_INVALID|COMMON_NAME_INVALID)))$/.test(networkCode)
    ? networkCode : undefined;
  return {
    errorType,
    errorCode,
    errorMessage: diagnosticText(error instanceof SyntaxError ? "响应 JSON 解析失败" : summarizeError(error), secrets),
  };
}
