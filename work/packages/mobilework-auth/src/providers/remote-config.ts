import { randomUUID } from "node:crypto";

import { builtinAuthVariable, skillAuthEnvNameError } from "../constants";
import { decryptConfig } from "../config-crypto";
import type { MobileworkEnvironment } from "../environment";
import { isMobileworkAuthError, MobileworkAuthError } from "../errors";
import type { OaTicketFetch } from "./oa-ticket";

export type RemoteConfigVariableName = string;
export type RemoteConfigValues = Partial<Record<RemoteConfigVariableName, string>>;
export const CONFIG_REQUEST_TIMEOUT_MS = 10_000;
export const MAX_CONFIG_RESPONSE_BYTES = 3 * 1024 * 1024;

export function isRemoteConfigVariableName(name: string): boolean {
  return skillAuthEnvNameError(name) === null && builtinAuthVariable(name) === undefined;
}

export function configEndpoint(environment: MobileworkEnvironment): URL {
  try {
    const endpoint = new URL(environment.gatewayBase);
    if ((endpoint.protocol !== "http:" && endpoint.protocol !== "https:") || endpoint.username || endpoint.password
      || endpoint.origin !== environment.gatewayBase) throw new Error();
    // The trusted host context already derives the origin from CMCC_BASE; append the gateway route once.
    return new URL("/ota/management/api/v1/api/mobilework/client-config/v1/resolve", endpoint);
  } catch {
    throw new MobileworkAuthError("CONFIG_ENDPOINT_INVALID", "当前环境未配置可信的 HTTP/HTTPS 配置服务网关");
  }
}

function responseError(code: number): MobileworkAuthError {
  if (code === 401) return new MobileworkAuthError("TOKEN_EXPIRED", "登录态已失效，请在客户端重新登录");
  if (code === 403) return new MobileworkAuthError("CONFIG_FORBIDDEN", "当前账号无权获取所请求的配置");
  if (code === 404) return new MobileworkAuthError("CONFIG_NOT_CONFIGURED", "当前环境或模块尚未配置所需参数");
  if (code === 400 || code === 422) return new MobileworkAuthError("CONFIG_REQUEST_INVALID", "配置请求参数不符合服务要求");
  if (code === 429) return new MobileworkAuthError("CONFIG_RATE_LIMITED", "配置服务请求过于频繁，请稍后重试");
  if (code >= 500) return new MobileworkAuthError("CONFIG_SERVICE_UNAVAILABLE", "配置服务暂不可用");
  return new MobileworkAuthError("CONFIG_RESPONSE_INVALID", "配置服务响应格式无效");
}

function invalidResponse(): MobileworkAuthError {
  return new MobileworkAuthError("CONFIG_RESPONSE_INVALID", "配置服务响应格式无效");
}

async function readResponse(response: Response, signal: AbortSignal): Promise<unknown> {
  const length = response.headers.get("content-length");
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_CONFIG_RESPONSE_BYTES)) {
    void response.body?.cancel().catch(() => {});
    throw invalidResponse();
  }
  if (!response.body) throw invalidResponse();
  const reader = response.body.getReader();
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", abort, { once: true });
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_CONFIG_RESPONSE_BYTES) throw invalidResponse();
      chunks.push(value);
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size)));
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    if (isMobileworkAuthError(error)) throw error;
    throw invalidResponse();
  } finally {
    signal.removeEventListener("abort", abort);
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** Returns only the requested public values. */
export async function resolveRemoteConfig(options: {
  environment: MobileworkEnvironment;
  token: string;
  skillId: string;
  variables: readonly RemoteConfigVariableName[];
  signal: AbortSignal;
  fetch?: OaTicketFetch;
}): Promise<{ values: RemoteConfigValues }> {
  if (options.variables.some((name) => !isRemoteConfigVariableName(name))) {
    throw new MobileworkAuthError("ENV_NOT_ALLOWED", "云端业务配置请求不能覆盖客户端内部变量");
  }
  const endpoint = configEndpoint(options.environment);
  const configKey = [...new Set<string>(options.variables)].sort();
  if (configKey.length === 0) return { values: {} };
  const requestId = randomUUID();
  const body = JSON.stringify({ token: options.token, requestId, configType: "skill", moduleName: options.skillId, configKey });
  if (Buffer.byteLength(body, "utf8") > 32 * 1024) {
    throw new MobileworkAuthError("CONFIG_REQUEST_INVALID", "配置请求超过大小限制");
  }
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), CONFIG_REQUEST_TIMEOUT_MS);
  const signal = AbortSignal.any([options.signal, timeout.signal]);
  let config: Record<string, unknown> | undefined;
  try {
    signal.throwIfAborted();
    const response = await (options.fetch ?? globalThis.fetch)(endpoint, {
      method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" },
      body, signal, redirect: "error", cache: "no-store", credentials: "omit",
    });
    if (signal.aborted) {
      void response.body?.cancel().catch(() => {});
      signal.throwIfAborted();
    }
    if (response.status !== 200 || response.redirected) {
      void response.body?.cancel().catch(() => {});
      throw responseError(response.redirected ? 302 : response.status);
    }
    const payload = await readResponse(response, signal);
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw invalidResponse();
    const code: unknown = Reflect.get(payload, "code");
    if (typeof code !== "number") throw invalidResponse();
    if (code !== 200) throw responseError(code);
    config = decryptConfig(options.token, requestId, Reflect.get(payload, "data"));
    const actual = Object.keys(config).sort();
    if (actual.length !== configKey.length || actual.some((key, index) => key !== configKey[index])) throw invalidResponse();
    for (const value of Object.values(config)) {
      if (typeof value !== "string" || !value || value !== value.trim()
        || value.includes("\0") || Buffer.byteLength(value, "utf8") > 64 * 1024) throw invalidResponse();
    }
    const values: RemoteConfigValues = {};
    for (const name of options.variables) {
      const value = config[name];
      if (typeof value !== "string") throw invalidResponse();
      values[name] = value;
    }
    signal.throwIfAborted();
    return { values };
  } catch (error) {
    if (options.signal.aborted) throw new MobileworkAuthError("AUTH_REQUEST_SUPERSEDED", "授权请求已取消或被新请求替代，请重新授权");
    if (timeout.signal.aborted) throw new MobileworkAuthError("CONFIG_REQUEST_TIMEOUT", "配置请求超时，请稍后重试");
    if (isMobileworkAuthError(error)) throw error;
    throw new MobileworkAuthError("CONFIG_SERVICE_UNAVAILABLE", "配置服务暂不可用");
  } finally {
    clearTimeout(timer);
    // Strings cannot be securely wiped in JS; remove references immediately.
    if (config) for (const name of Object.keys(config)) delete config[name];
  }
}
