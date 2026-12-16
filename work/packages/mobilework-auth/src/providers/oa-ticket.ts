import type { ProvidedVariableName } from "../constants";
import type { MobileworkEnvironment } from "../environment";
import { MobileworkAuthError } from "../errors";

const OA_TICKET_REQUEST_TIMEOUT_MS = 10_000;

export const OA_TICKET_VARIABLE_NAMES = [
  "MOBILEWORK_MAIL_TICKET",
  "MOBILEWORK_SEARCH_TICKET",
  "MOBILEWORK_ZX_TICKET",
  "TRAVEL_B2B_UNITICKET",
] as const satisfies readonly ProvidedVariableName[];

export type OaTicketVariableName = typeof OA_TICKET_VARIABLE_NAMES[number];
export type OaTicketValues = Partial<Record<OaTicketVariableName, string>>;
export type OaTicketFetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export const OA_TICKET_TARGETS: Readonly<Record<OaTicketVariableName, string>> = {
  MOBILEWORK_MAIL_TICKET: "uni_179_cmmail",
  MOBILEWORK_SEARCH_TICKET: "uni_468_ISO",
  MOBILEWORK_ZX_TICKET: "uni_183_moa",
  TRAVEL_B2B_UNITICKET: "uni_160_b2b_joy",
};

export interface OaTicketExchangeOptions {
  env?: NodeJS.ProcessEnv;
  environment: MobileworkEnvironment;
  token: string;
  variables: readonly OaTicketVariableName[];
  fetch?: OaTicketFetch;
  signal?: AbortSignal;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exchangeFailed(message: string): MobileworkAuthError {
  return new MobileworkAuthError("EXCHANGE_FAILED", message);
}

function ticketEndpoint(
  env: NodeJS.ProcessEnv,
  environment: MobileworkEnvironment,
): URL {
  const raw = String(env.OIDC_BASE_URL ?? "").trim();
  let endpoint: URL;
  try {
    endpoint = new URL(raw);
  } catch {
    throw new MobileworkAuthError(
      "EXCHANGE_NOT_CONFIGURED",
      "当前客户端未配置有效的 OA Ticket 服务地址",
    );
  }
  if (endpoint.protocol !== "http:" && endpoint.protocol !== "https:") {
    throw new MobileworkAuthError(
      "EXCHANGE_NOT_CONFIGURED",
      "当前客户端未配置有效的 OA Ticket 服务地址",
    );
  }
  if (endpoint.origin !== environment.gatewayBase) {
    throw new MobileworkAuthError(
      "EXCHANGE_NOT_CONFIGURED",
      "OA Ticket 服务地址与当前环境网关不一致",
    );
  }
  endpoint.pathname = `${endpoint.pathname.replace(/\/+$/, "")}/sso/js/ticket`;
  endpoint.search = "";
  endpoint.hash = "";
  return endpoint;
}

function responseError(status: number): MobileworkAuthError {
  if (status === 401) {
    return new MobileworkAuthError(
      "TOKEN_EXPIRED",
      "登录态已失效，请在客户端重新登录",
    );
  }
  if (status === 403) {
    return exchangeFailed("目标系统权限未开通，无法获取 OA Ticket");
  }
  if (status === 400 || status === 404 || status === 422) {
    return exchangeFailed("OA Ticket 接口或参数错误");
  }
  if (status >= 500) {
    return exchangeFailed("OA Ticket 服务不可用");
  }
  return exchangeFailed("OA Ticket 获取失败");
}

async function requestTicket(options: {
  endpoint: URL;
  target: string;
  token: string;
  fetch: OaTicketFetch;
  signal?: AbortSignal;
}): Promise<string> {
  // “当前登录用户获取 OA 单点 Ticket”接口：只传 target，取票人由服务端从
  // Bearer token 登录态解析，请求不携带任何其他用户标识。
  const url = new URL(options.endpoint);
  url.searchParams.set("target", options.target);

  let response: Response;
  try {
    response = await options.fetch(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${options.token}`,
        "Content-Type": "application/json",
      },
      signal: options.signal
        ? AbortSignal.any([options.signal, AbortSignal.timeout(OA_TICKET_REQUEST_TIMEOUT_MS)])
        : AbortSignal.timeout(OA_TICKET_REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw exchangeFailed("OA Ticket 服务不可用");
  }

  if (!response.ok) throw responseError(response.status);

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw exchangeFailed("OA Ticket 获取失败");
  }
  const data = isRecord(payload) ? Reflect.get(payload, "data") : undefined;
  if (
    !isRecord(payload)
    || Reflect.get(payload, "code") !== 200
    || typeof data !== "string"
    || !data.trim()
  ) {
    throw exchangeFailed("OA Ticket 获取失败");
  }
  return data;
}

export function isOaTicketVariableName(
  name: ProvidedVariableName,
): name is OaTicketVariableName {
  return OA_TICKET_VARIABLE_NAMES.some((candidate) => candidate === name);
}

export async function exchangeOaTickets(
  options: OaTicketExchangeOptions,
): Promise<OaTicketValues> {
  const endpoint = ticketEndpoint(options.env ?? process.env, options.environment);
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const values: OaTicketValues = {};
  for (const variable of options.variables) {
    if (values[variable] !== undefined) continue;
    values[variable] = await requestTicket({
      endpoint,
      target: OA_TICKET_TARGETS[variable],
      token: options.token,
      fetch: fetchImpl,
      signal: options.signal,
    });
  }
  return values;
}
