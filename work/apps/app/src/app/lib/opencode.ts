import { createSandboxClient } from "./engine-sandbox";
import { qualifyClient } from "./qualified-client";
import { getIdentitySnapshot } from "./execution-identity";
import { createExecutionRequestScope } from "./execution-request";
import { ExecutionIdentityStaleError } from "@openwork/types/execution-identity";
import { createOpencodeClient, type Message, type Part, type Session, type Todo } from "@opencode-ai/sdk/v2/client";

import { t } from "@/i18n";
import { sleep } from "./backoff";
import { desktopFetch } from "./desktop";
import { createOpenworkServerClient, OpenworkServerError } from "./openwork-server";
import {
  engineEndpointKey,
  recordRuntimeRequestOutcome,
  runtimePhaseForHttpStatus,
} from "./runtime-availability";
import {
  PROVIDER_SLICE_CONNECTED,
  PROVIDER_SLICE_HEADER,
} from "@openwork/types/provider-slice";
import { encodeOpencodeDirectoryHeader } from "@openwork/mobilework-paths/directory-identity";
import { isDesktopRuntime } from "../utils";

type FieldsResult<T> =
  | ({ data: T; error?: undefined } & { request: Request; response: Response })
  | ({ data?: undefined; error: unknown } & { request: Request; response: Response | undefined });

type PromptAsyncParameters = {
  sessionID: string;
  directory?: string;
  messageID?: string;
  model?: { providerID: string; modelID: string };
  agent?: string;
  noReply?: boolean;
  tools?: { [key: string]: boolean };
  system?: string;
  variant?: string;
  parts?: unknown[];
  reasoning_effort?: string;
};

type CommandParameters = {
  sessionID: string;
  directory?: string;
  messageID?: string;
  agent?: string;
  model?: string;
  arguments?: string;
  command?: string;
  variant?: string;
  parts?: unknown[];
  reasoning_effort?: string;
};

type SessionListParameters = {
  directory?: string;
  roots?: boolean;
  start?: number;
  search?: string;
  limit?: number;
};

type SessionLookupParameters = {
  sessionID: string;
  directory?: string;
};

type SessionMessagesParameters = {
  sessionID: string;
  directory?: string;
  limit?: number;
};

export type OpencodeAuth = {
  username?: string;
  password?: string;
  token?: string;
  mode?: "basic" | "openwork";
};

/**
 * 引擎 / 服务端返回的稳定错误身份字段。必须在 SDK 边界保真：`unwrap` 早期会把
 * 整个 error 对象 JSON 化进 message，`mobilework-error` 注册表读不到 causeCode，
 * 只能退回笼统兜底文案（例如工作空间未登记被显示成通用的专家管理失败）。
 */
const STRUCTURED_ERROR_FIELDS = [
  "errorId",
  "code",
  "causeCode",
  "errorCode",
  "diagnosticMessage",
] as const;

type OpencodeErrorMetadata = Partial<Record<(typeof STRUCTURED_ERROR_FIELDS)[number], string>>;

function readNonEmptyString(source: object, key: string): string | undefined {
  const value = Reflect.get(source, key);
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** 只按白名单复制字段，不解析 message 里的 JSON——错误文案不是稳定协议。 */
function opencodeErrorMetadata(source: unknown): OpencodeErrorMetadata {
  if (!source || typeof source !== "object") return {};
  const metadata: OpencodeErrorMetadata = {};
  for (const field of STRUCTURED_ERROR_FIELDS) {
    const value = readNonEmptyString(source, field);
    if (value) metadata[field] = value;
  }
  if (!metadata.diagnosticMessage) {
    const diagnosticMessage = readNonEmptyString(source, "message");
    if (diagnosticMessage) metadata.diagnosticMessage = diagnosticMessage;
  }
  return metadata;
}

export class OpencodeRequestError extends Error {
  readonly status: number;
  readonly errorId: string | undefined;
  readonly code: string | undefined;
  readonly causeCode: string | undefined;
  readonly errorCode: string | undefined;
  readonly diagnosticMessage: string | undefined;

  constructor(message: string, status: number, metadata: OpencodeErrorMetadata = {}) {
    super(message);
    this.name = "OpencodeRequestError";
    this.status = status;
    this.errorId = metadata.errorId;
    this.code = metadata.code;
    this.causeCode = metadata.causeCode;
    this.errorCode = metadata.errorCode;
    this.diagnosticMessage = metadata.diagnosticMessage;
  }
}

const DEFAULT_OPENCODE_REQUEST_TIMEOUT_MS = 10_000;
const OAUTH_OPENCODE_REQUEST_TIMEOUT_MS = 5 * 60_000;
const MCP_AUTH_OPENCODE_REQUEST_TIMEOUT_MS = 90_000;
/**
 * 目录级 catalog 读（`/agent`、`/provider`、`/mcp`、`/skill`、`/command`）在**冷实例首读**时
 * 要现算整份 catalog：1.16.2 sidecar 实测 `/agent` 961KB 首算 ~15s、`/provider`（7249 模型）
 * 首算 ~22s（skills/model catalog 大的机器），都超过默认 10s。而客户端超时会**取消**引擎那侧
 * 的构建 —— 下一次重试又从零算起，「准备任务」于是永久转圈（2026-09-18 桌面实测：同一目录上
 * `/agent` 连续 10s 超时数分钟，用 40s 预算打一次就变 13ms，引擎侧结果被缓存）。
 *
 * 因此这些读给一个更大的预算：首次慢一次，之后命中引擎缓存（实测 `/agent` 13ms、
 * 切片 `/provider` 0.23s）。只放宽**目录级 catalog 读**：会话长跑（command/prompt_async/
 * summarize）仍走自己的无超时/3 分钟规则，OAuth/MCP 授权仍走各自的长预算。
 */
const COLD_CATALOG_URL_RE = /\/(?:agent|provider|mcp|skill|command)(?:[?#]|$)/;
const COLD_CATALOG_TIMEOUT_MS = 60_000;
const SESSION_LONG_RUNNING_URL_RE = /\/session\/[^/?#]+\/(?:command|prompt_async|summarize)(?:[?#]|$)/
const SESSION_MESSAGE_URL_RE = /\/session\/[^/?#]+\/message(?:[?#]|$)/
const SESSION_MESSAGE_TIMEOUT_MS = 3 * 60_000;

function getRequestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  if (typeof Request !== "undefined" && input instanceof Request) return input.url;
  return String(input);
}

/**
 * 单次引擎请求的有效超时预算（按 URL 分流）。导出仅为单测——它是「哪些读可以慢慢来」的
 * 单一事实源，散在调用点会让冷 catalog 读再次被 10s 掐断。
 */
export function resolveRequestTimeoutMs(input: RequestInfo | URL, fallbackMs: number): number {
  const url = getRequestUrl(input);
  if (SESSION_LONG_RUNNING_URL_RE.test(url)) {
    return 0;
  }
  if (SESSION_MESSAGE_URL_RE.test(url)) {
    return Math.max(fallbackMs, SESSION_MESSAGE_TIMEOUT_MS);
  }
  if (/\/provider\/oauth\//.test(url) || /\/mcp\/auth\/callback\b/.test(url)) {
    return Math.max(fallbackMs, OAUTH_OPENCODE_REQUEST_TIMEOUT_MS);
  }
  if (/\/mcp\/.*auth\b/.test(url)) {
    return Math.max(fallbackMs, MCP_AUTH_OPENCODE_REQUEST_TIMEOUT_MS);
  }
  if (COLD_CATALOG_URL_RE.test(url)) {
    return Math.max(fallbackMs, COLD_CATALOG_TIMEOUT_MS);
  }
  return fallbackMs;
}


async function postSessionRequest<T>(
  fetchImpl: typeof globalThis.fetch,
  baseUrl: string,
  path: string,
  body: Record<string, unknown>,
  options?: { headers?: Record<string, string>; directory?: string; throwOnError?: boolean },
): Promise<FieldsResult<T>> {
  const headers = new Headers(options?.headers);
  headers.set("Content-Type", "application/json");
  // 目录头的编码口径与服务端、SDK 一致（非 ASCII 走百分号编码；原样上头会让 fetch 构造
  // Headers 直接抛 ByteString 错），实现只有一份：见
  // `@openwork/mobilework-paths/directory-identity` 的 `encodeOpencodeDirectoryHeader`。
  const directoryHeader = encodeOpencodeDirectoryHeader(options?.directory);
  if (directoryHeader) {
    headers.set("x-opencode-directory", directoryHeader);
  }

  const url = new URL(`${baseUrl}${path}`);
  if (options?.directory) url.searchParams.set("directory", options.directory);
  const response = await fetchImpl(url.toString(), {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });

  const request = new Request(url.toString(), {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });

  if (response.ok) {
    const data = response.status === 204 ? ({} as T) : ((await response.json()) as T);
    return { data, request, response };
  }

  const text = await response.text();
  let error: unknown = text;
  try {
    error = text ? JSON.parse(text) : text;
  } catch {
    // ignore
  }
  if (options?.throwOnError) throw error;
  return { error, request, response };
}

function resolveOpenworkWorkspaceMount(baseUrl: string): { baseUrl: string; workspaceId: string } | null {
  try {
    const url = new URL(baseUrl);
    const match = url.pathname
      .replace(/\/+$/, "")
      .match(/^(.*)\/(?:w|workspace)\/([^/]+)\/opencode$/);
    if (!match || match[1] === undefined || !match[2]) return null;
    url.pathname = match[1] || "/";
    url.search = "";
    return {
      baseUrl: url.toString().replace(/\/+$/, ""),
      workspaceId: decodeURIComponent(match[2]),
    };
  } catch {
    return null;
  }
}

function createSyntheticResult<T>(
  url: string,
  method: string,
  input:
    | { ok: true; data: T; status?: number }
    | { ok: false; error: unknown; status?: number; response?: Response },
): FieldsResult<T> {
  const request = new Request(url, { method });
  const response = (!input.ok ? input.response : undefined) ?? new Response(input.ok ? JSON.stringify(input.data) : null, {
    status: input.status ?? (input.ok ? 200 : 500),
    headers: { "Content-Type": "application/json" },
  });
  if (input.ok) {
    return { data: input.data, request, response };
  }
  return { error: input.error, request, response };
}

async function wrapOpenworkRead<T>(
  url: string,
  read: () => Promise<T>,
  options?: { throwOnError?: boolean },
): Promise<FieldsResult<T>> {
  try {
    return createSyntheticResult(url, "GET", { ok: true, data: await read() });
  } catch (error) {
    if (options?.throwOnError) throw error;
    return createSyntheticResult(url, "GET", {
      ok: false,
      error,
      status: error instanceof OpenworkServerError ? error.status : 500,
      response: error instanceof OpenworkServerError ? error.response : undefined,
    });
  }
}

async function fetchWithTimeout(
  fetchImpl: typeof globalThis.fetch,
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  timeoutMs: number,
  availabilityKey?: string,
) {
  const recordOutcome = (phase: Parameters<typeof recordRuntimeRequestOutcome>[1]) => {
    if (availabilityKey !== undefined) recordRuntimeRequestOutcome(availabilityKey, phase);
  };
  const effectiveTimeoutMs = resolveRequestTimeoutMs(input, timeoutMs);
  if (!Number.isFinite(effectiveTimeoutMs) || effectiveTimeoutMs <= 0) {
    try {
      const response = await fetchImpl(input, init);
      recordOutcome(runtimePhaseForHttpStatus(response.status));
      return response;
    } catch (error) {
      // 无超时路径（SSE 流）：AbortError 是订阅方主动断开，不构成失败证据。
      const name = (error && typeof error === "object" && "name" in error ? (error as { name?: unknown }).name : "") as string;
      recordOutcome(name === "AbortError" ? "aborted-no-evidence" : "transient-failure");
      throw error;
    }
  }

  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const signal = controller?.signal;
  const initWithSignal = signal && !init?.signal ? { ...(init ?? {}), signal } : init;

  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => {
      try {
        controller?.abort();
      } catch {
        // ignore
      }
      reject(new Error(t("mw_settings.common.request_timed_out")));
    }, effectiveTimeoutMs);
  });

  try {
    const response = await Promise.race([fetchImpl(input, initWithSignal), timeoutPromise]);
    recordOutcome(runtimePhaseForHttpStatus(response.status));
    return response;
  } catch (error) {
    const name = (error && typeof error === "object" && "name" in error ? (error as any).name : "") as string;
    if (name === "AbortError") {
      // 调用方 abort（超时竞速由 timeoutPromise 先落定，此处只可能是调用方信号）：
      // 主动取消不是运行时失败，不计入证据。
      recordOutcome("aborted-no-evidence");
      throw new Error(t("mw_settings.common.request_timed_out"));
    }
    recordOutcome("transient-failure");
    throw error;
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

const encodeBasicAuth = (auth?: OpencodeAuth) => {
  if (!auth?.username || !auth?.password) return null;
  const token = `${auth.username}:${auth.password}`;
  if (typeof btoa === "function") return btoa(token);
  const buffer = (globalThis as { Buffer?: { from: (input: string, encoding: string) => { toString: (encoding: string) => string } } })
    .Buffer;
  return buffer ? buffer.from(token, "utf8").toString("base64") : null;
};

const resolveAuthHeader = (auth?: OpencodeAuth) => {
  if (auth?.mode === "openwork" && auth.token) {
    return `Bearer ${auth.token}`;
  }
  const encoded = encodeBasicAuth(auth);
  return encoded ? `Basic ${encoded}` : null;
};

/**
 * URLs whose response body we must stream chunk-by-chunk (SSE, long-running
 * message streams, event subscriptions). The Tauri HTTP plugin's
 * `fetch_read_body` IPC call blocks until the entire body is delivered, so
 * pointing it at an infinite stream freezes the webview's main thread for
 * minutes. For these endpoints we always use the webview's native fetch —
 * CORS is already wide open on the openwork/opencode stack, so there's no
 * reason to route them through the plugin.
 */
const STREAM_URL_RE = /\/(event|stream)(\b|\/|$|\?)/;

function requestIsStreaming(input: RequestInfo | URL, init?: RequestInit): boolean {
  const url = getRequestUrl(input);
  if (STREAM_URL_RE.test(url)) return true;
  const accept =
    input instanceof Request
      ? input.headers.get("accept") ?? input.headers.get("Accept")
      : new Headers(init?.headers).get("accept") ?? new Headers(init?.headers).get("Accept");
  return typeof accept === "string" && accept.toLowerCase().includes("text/event-stream");
}

function nativeFetchRef(): typeof globalThis.fetch {
  if (typeof window !== "undefined" && typeof window.fetch === "function") return window.fetch.bind(window);
  return globalThis.fetch as typeof globalThis.fetch;
}

const createDesktopFetch = (auth?: OpencodeAuth, availabilityKey?: string) => {
  const authHeader = resolveAuthHeader(auth);
  const addAuth = (headers: Headers) => {
    if (!authHeader || headers.has("Authorization")) return;
    headers.set("Authorization", authHeader);
  };

  return (input: RequestInfo | URL, init?: RequestInit) => {
    // Streams must go through the webview's native fetch to avoid the
    // Tauri HTTP plugin's `fetch_read_body` hang on never-closing bodies.
    const shouldStream = requestIsStreaming(input, init);
    const underlyingFetch = shouldStream
      ? nativeFetchRef()
      : desktopFetch;
    // Streams should never be timed out at the transport layer; the caller
    // aborts via AbortSignal when the subscription unmounts.
    const timeoutMs = shouldStream ? 0 : DEFAULT_OPENCODE_REQUEST_TIMEOUT_MS;

    if (input instanceof Request) {
      const headers = new Headers(input.headers);
      addAuth(headers);
      // 必须继承原 Request 的 AbortSignal：`new Request(input, init)` 按规范不复制
      // signal。SDK 的 SSE 订阅（event.subscribe）以 Request.signal 携带终止信号；
      // 丢失它会使工作区切换后的 /event 流永远无法 abort，连接泄漏直至占满
      // Chromium 每 host 6 连接池，饿死该 host 上一切请求（CDP 实测 2026-09-04）。
      const request = new Request(input, { headers, signal: input.signal });
      return fetchWithTimeout(underlyingFetch, request, undefined, timeoutMs, availabilityKey);
    }

    const headers = new Headers(init?.headers);
    addAuth(headers);
    return fetchWithTimeout(
      underlyingFetch,
      input,
      {
        ...init,
        headers,
      },
      timeoutMs,
      availabilityKey,
    );
  };
};

export function unwrap<T>(result: FieldsResult<T>): NonNullable<T> {
  if (result.data !== undefined) {
    return result.data as NonNullable<T>;
  }
  const message =
    result.error instanceof Error
      ? result.error.message
      : typeof result.error === "string"
        ? result.error
        : JSON.stringify(result.error);
  throw new OpencodeRequestError(
    message || "Unknown error",
    result.response?.status ?? 0,
    opencodeErrorMetadata(result.error),
  );
}

export type CreateClientOptions = {
  assertCurrent?: () => void;
  expectedIdentity?: import("./execution-identity").ExecutionIdentity;
  /**
   * /provider 切片契约 opt-in（@/app/types provider-slice 契约）：本 client 的
   * provider.list 请求带 `x-mw-provider-slice: connected`，服务端代理把全量
   * catalog（实测 5.49MB）裁到 connected+custom。仅供模型就绪等热路径使用——
   * 切片数据不得写入全量 catalog 的共享 React Query 缓存键。
   */
  providerListSlice?: boolean;
};

export function createClient(
  baseUrl: string,
  directory?: string,
  auth?: OpencodeAuth,
  options?: CreateClientOptions,
) {
  const headers: Record<string, string> = {};
  if (!isDesktopRuntime()) {
    const authHeader = resolveAuthHeader(auth);
    if (authHeader) {
      headers.Authorization = authHeader;
    }
  }
  if (options?.providerListSlice) {
    headers[PROVIDER_SLICE_HEADER] = PROVIDER_SLICE_CONNECTED;
  }

  // 可用性证据键（baseUrl+directory，见 runtime-availability.ts）：本 client 的
  // 全部请求成败经 fetchWithTimeout 自动上报给 kernel 可用性状态机。
  const availabilityKey = engineEndpointKey({ baseUrl, directory });
  const identity = options?.expectedIdentity ?? (isDesktopRuntime() ? getIdentitySnapshot().identity : null);
  const scope = createExecutionRequestScope(baseUrl, identity ?? undefined, "engine");
  const assertWorkspaceCurrent = options?.assertCurrent;
  const transport = isDesktopRuntime()
    ? createDesktopFetch(auth, availabilityKey)
    : (input: RequestInfo | URL, init?: RequestInit) =>
        fetchWithTimeout(globalThis.fetch, input, init, DEFAULT_OPENCODE_REQUEST_TIMEOUT_MS, availabilityKey);
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit) => {
    assertWorkspaceCurrent?.();
    if (isDesktopRuntime() && !identity) throw new ExecutionIdentityStaleError();
    if (!scope) return transport(input, init);
    const request = new Request(input, init);
    const response = await transport(new Request(request, scope.request({ headers: request.headers, signal: request.signal })));
    assertWorkspaceCurrent?.();
    scope.assertCurrent();
    return response;
  };
  const client = createOpencodeClient({
    baseUrl,
    directory,
    headers: Object.keys(headers).length ? headers : undefined,
    fetch: fetchImpl,
  });

  const sandbox = createSandboxClient(fetchImpl, baseUrl, headers, directory);
  const session = client.session as typeof client.session;
  const openworkMount = auth?.mode === "openwork" ? resolveOpenworkWorkspaceMount(baseUrl) : null;
  const openworkSessionClient =
    openworkMount && auth?.token
      ? createOpenworkServerClient({ baseUrl: openworkMount.baseUrl, token: auth.token, expectedIdentity: identity ?? undefined, assertCurrent: assertWorkspaceCurrent })
      : null;
  const sessionOverrides = session as any as {
    list: (parameters?: SessionListParameters, options?: { throwOnError?: boolean }) => Promise<FieldsResult<Session[]>>;
    get: (parameters: SessionLookupParameters, options?: { throwOnError?: boolean }) => Promise<FieldsResult<Session>>;
    messages: (parameters: SessionMessagesParameters, options?: { throwOnError?: boolean }) => Promise<FieldsResult<Array<{ info: Message; parts: Part[] }>>>;
    todo: (parameters: SessionLookupParameters, options?: { throwOnError?: boolean }) => Promise<FieldsResult<Todo[]>>;
    promptAsync: (parameters: PromptAsyncParameters, options?: { throwOnError?: boolean }) => Promise<FieldsResult<{}>>;
    command: (parameters: CommandParameters, options?: { throwOnError?: boolean }) => Promise<FieldsResult<{}>>;
  };

  const listOriginal = sessionOverrides.list.bind(session);
  sessionOverrides.list = (parameters?: SessionListParameters, options?: { throwOnError?: boolean }) => {
    if (!openworkMount || !openworkSessionClient) {
      return listOriginal(parameters, options);
    }
    const query = new URLSearchParams();
    if (typeof parameters?.roots === "boolean") query.set("roots", String(parameters.roots));
    if (typeof parameters?.start === "number") query.set("start", String(parameters.start));
    if (parameters?.search?.trim()) query.set("search", parameters.search.trim());
    if (typeof parameters?.limit === "number") query.set("limit", String(parameters.limit));
    const url = `${openworkMount.baseUrl}/workspace/${encodeURIComponent(openworkMount.workspaceId)}/sessions${query.size ? `?${query.toString()}` : ""}`;
    return wrapOpenworkRead(
      url,
      async () => (await openworkSessionClient.listSessions(openworkMount.workspaceId, parameters)).items,
      options,
    );
  };

  const getOriginal = sessionOverrides.get.bind(session);
  sessionOverrides.get = (parameters: SessionLookupParameters, options?: { throwOnError?: boolean }) => {
    if (!openworkMount || !openworkSessionClient) {
      return getOriginal(parameters, options);
    }
    const url = `${openworkMount.baseUrl}/workspace/${encodeURIComponent(openworkMount.workspaceId)}/sessions/${encodeURIComponent(parameters.sessionID)}`;
    return wrapOpenworkRead(
      url,
      async () => (await openworkSessionClient.getSession(openworkMount.workspaceId, parameters.sessionID)).item,
      options,
    );
  };

  const messagesOriginal = sessionOverrides.messages.bind(session);
  sessionOverrides.messages = (parameters: SessionMessagesParameters, options?: { throwOnError?: boolean }) => {
    if (!openworkMount || !openworkSessionClient) {
      return messagesOriginal(parameters, options);
    }
    const query = new URLSearchParams();
    if (typeof parameters.limit === "number") query.set("limit", String(parameters.limit));
    const url = `${openworkMount.baseUrl}/workspace/${encodeURIComponent(openworkMount.workspaceId)}/sessions/${encodeURIComponent(parameters.sessionID)}/messages${query.size ? `?${query.toString()}` : ""}`;
    return wrapOpenworkRead(
      url,
      async () =>
        (await openworkSessionClient.getSessionMessages(openworkMount.workspaceId, parameters.sessionID, {
          limit: parameters.limit,
        })).items,
      options,
    );
  };

  const todoOriginal = sessionOverrides.todo.bind(session);
  sessionOverrides.todo = (parameters: SessionLookupParameters, options?: { throwOnError?: boolean }) => {
    if (!openworkMount || !openworkSessionClient) {
      return todoOriginal(parameters, options);
    }
    const url = `${openworkMount.baseUrl}/workspace/${encodeURIComponent(openworkMount.workspaceId)}/sessions/${encodeURIComponent(parameters.sessionID)}/snapshot`;
    return wrapOpenworkRead(
      url,
      async () => (await openworkSessionClient.getSessionSnapshot(openworkMount.workspaceId, parameters.sessionID)).item.todos,
      options,
    );
  };

  const promptAsyncOriginal = sessionOverrides.promptAsync.bind(session);
  sessionOverrides.promptAsync = async (parameters: PromptAsyncParameters, options?: { throwOnError?: boolean }) => {
    const selectedTools = sandbox.tools(parameters.sessionID);
    if (!selectedTools && !("reasoning_effort" in parameters) && !("system" in parameters)) {
      return promptAsyncOriginal(parameters, options);
    }
    const { sessionID, directory: requestDirectory, ...body } = parameters;
    if (selectedTools) body.tools = Object.fromEntries(Object.entries({ ...body.tools, ...selectedTools }).map(([key, value]) => [key, value && body.tools?.[key] !== false]));
    return postSessionRequest(fetchImpl, baseUrl, `/session/${encodeURIComponent(sessionID)}/prompt_async`, body, {
      headers: Object.keys(headers).length ? headers : undefined,
      directory: requestDirectory ?? directory,
      throwOnError: options?.throwOnError,
    });
  };

  const commandOriginal = sessionOverrides.command.bind(session);
  sessionOverrides.command = async (parameters: CommandParameters, options?: { throwOnError?: boolean }) => {
    if (!("reasoning_effort" in parameters)) {
      return commandOriginal(parameters, options);
    }
    const { sessionID, directory: requestDirectory, ...body } = parameters;
    return postSessionRequest(fetchImpl, baseUrl, `/session/${encodeURIComponent(sessionID)}/command`, body, {
      headers: Object.keys(headers).length ? headers : undefined,
      directory: requestDirectory ?? directory,
      throwOnError: options?.throwOnError,
    });
  };

  const extended = Object.assign(client, { sandbox });
  return scope || assertWorkspaceCurrent ? qualifyClient(extended, () => {
    scope?.assertCurrent();
    assertWorkspaceCurrent?.();
  }) : extended;
}

export async function waitForHealthy(
  client: ReturnType<typeof createClient>,
  options?: { timeoutMs?: number; pollMs?: number },
) {
  const timeoutMs = options?.timeoutMs ?? 10_000;
  const pollMs = options?.pollMs ?? 250;

  const start = Date.now();
  let lastError: string | null = null;

  while (Date.now() - start < timeoutMs) {
    try {
      const health = unwrap(await client.global.health());
      if (health.healthy) {
        return health;
      }
      lastError = "Server reported unhealthy";
    } catch (error) {
      lastError = error instanceof Error ? error.message : "Unknown error";
    }
    await sleep(pollMs);
  }

  throw new Error(lastError ?? "Timed out waiting for server health");
}
