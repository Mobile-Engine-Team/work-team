import { randomUUID } from "node:crypto";
import { SEARCH_LIMITS, SEARCH_POLICY, searchApiKeySchema, searchEnvelopeSchema, searchPolicySchema, type SearchPolicy, type SearchResult } from "@openwork/types/search-contract";
import { search360 } from "./search-360-adapter.js";
import { SearchError } from "./search-errors.js";
import { searchCandidateRequest } from "./search-time-core.js";

export type SearchService = ReturnType<typeof createSearchService>;
export function createSearchService(options: { policy?: SearchPolicy; resolveApiKey?: () => string | undefined | Promise<string | undefined>; fetcher?: typeof fetch; now?: () => number; timeoutMs?: number; diagnostic?: (value: Record<string, unknown>) => void } = {}) {
  const now = options.now ?? Date.now;
  // 固定协议参数与部署环境无关；每次请求通过宿主的云端凭据解析器取当前密钥。
  const parsed = searchPolicySchema.safeParse(options.policy ?? SEARCH_POLICY);
  const config = parsed.success ? parsed.data : null;
  async function resolveApiKey(signal: AbortSignal) {
    const abort = () => rejectAbort(signal.reason);
    let rejectAbort: (reason: unknown) => void = () => {};
    const aborted = new Promise<never>((_resolve, reject) => { rejectAbort = reject; });
    signal.addEventListener("abort", abort, { once: true });
    try {
      signal.throwIfAborted();
      return await Promise.race([
        Promise.resolve().then(() => options.resolveApiKey?.()),
        aborted,
      ]);
    } finally { signal.removeEventListener("abort", abort); }
  }
  return {
    async search(raw: unknown, callerSignal: AbortSignal): Promise<SearchResult> {
      const requestId = randomUUID();
      const started = now();
      const timeout = new AbortController();
      const timer = setTimeout(() => timeout.abort(), options.timeoutMs ?? SEARCH_LIMITS.timeoutMs);
      const signal = AbortSignal.any([callerSignal, timeout.signal]);
      let diagnostics: Record<string, unknown> = { requestId, provider: "360", configState: config ? "ready" : "invalid" };
      try {
        signal.throwIfAborted();
        const envelope = searchEnvelopeSchema.safeParse(raw);
        if (!envelope.success) throw new SearchError("SEARCH_INVALID_REQUEST");
        diagnostics = { ...diagnostics, ...envelope.data.context };
        if (!config) throw new SearchError("SEARCH_CONFIG_INVALID");
        diagnostics = { ...diagnostics, enabled: config.enabled, newsTimePolicy: config.newsTimePolicy, refProm: envelope.data.input.scope === "news" ? config.newsRefProm : config.webRefProm };
        if (!config.enabled) throw new SearchError("SEARCH_DISABLED");
        // Reject unsupported/future ranges before resolving credentials; recompute candidate days after that wait.
        searchCandidateRequest(envelope.data.input, config, now());
        const credentialsStarted = now();
        let key: string | undefined;
        try { key = await resolveApiKey(signal); }
        finally { diagnostics.credentialWaitMs = now() - credentialsStarted; }
        signal.throwIfAborted();
        if (!key) throw new SearchError("SEARCH_NOT_CONFIGURED");
        const credential = searchApiKeySchema.safeParse(key);
        if (!credential.success) throw new SearchError("SEARCH_CONFIG_INVALID");
        diagnostics.hasKey = true;
        const requestStartedAt = now();
        const candidate = searchCandidateRequest(envelope.data.input, config, requestStartedAt);
        diagnostics.candidateRequest = candidate;
        const response = await search360(envelope.data.input, { ...config, apiKey: credential.data }, candidate, requestId, requestStartedAt, signal, options.fetcher, now);
        signal.throwIfAborted();
        const result = response.result;
        diagnostics = { ...diagnostics, ...response.diagnostics, outcome: "success", candidateCount: result.candidateCount, matchedCount: result.matchedCount, returnedCount: result.returnedCount, excludedCounts: result.excludedCounts };
        return result;
      } catch (error) {
        const safe = callerSignal.aborted ? new SearchError("SEARCH_CANCELLED") : timeout.signal.aborted ? new SearchError("SEARCH_TIMEOUT")
          : error instanceof SearchError ? error : new SearchError("SEARCH_UPSTREAM_FAILED");
        const details = safe.details && typeof safe.details === "object" ? safe.details : {};
        const safeDetails = { ...details, requestId, retryable: false };
        safe.details = safeDetails;
        diagnostics = { ...diagnostics, ...safeDetails, outcome: "error", code: safe.code };
        throw safe;
      } finally {
        clearTimeout(timer);
        options.diagnostic?.({ ...diagnostics, durationMs: now() - started });
      }
    },
  };
}
