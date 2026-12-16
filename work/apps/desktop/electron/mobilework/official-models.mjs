// Runtime catalog for official models managed by the MobileWork cloud service.
//
// The catalog is deliberately process-local: AppID/AppKey are needed by the
// loopback signing proxy, but are never returned to the renderer or written to
// models.json/providers.jsonc. The server is the source of truth; a failed
// refresh leaves the current process snapshot untouched.

import { randomUUID } from "node:crypto";
import { llmGatewayBaseUrl, officialModelCatalogUrl } from "./endpoints.mjs";
import { logger } from "./logger.mjs";
import { catalogExceptionDiagnostic, catalogResponseDiagnostic } from "./catalog-request-diagnostics.mjs";
import { loadDemoEnvFile } from "../demo-env.mjs";
import { DEFAULT_OFFICIAL_MODEL_LIMIT, LEGACY_OFFICIAL_OUTPUT_LIMIT } from "./model-token-defaults.mjs";
import { AUTO_TARGET_MODEL_ID } from "@openwork/mobilework-paths/constants";

const FETCH_TIMEOUT_MS = 10_000;

// Compatibility identities only: these entries never supply models or credentials.
// Keep existing session references and labels when the cloud supplies these models.
export const LEGACY_OFFICIAL_MODEL_IDENTITIES = Object.freeze({
  moma: Object.freeze({
    'moma/coding-auto': { id: 'moma-coding-auto', label: 'auto' },
    'moma/auto': { id: 'moma-auto', label: 'auto' },
    'jiutian-lan-35b': { id: 'moma-jiutian-lan-35b', label: 'jiutian-lan-35b' },
    'jiutian-lan-236b': { id: 'moma-jiutian-lan-236b', label: 'jiutian-lan-236b' },
    'moma/dsv4': { id: 'moma-dsv4', label: 'deepseek-v4-flash' },
    'moma/glm52-w4a8': { id: 'moma-glm52-w4a8', label: 'glm-5.2-w4a8' },
  }),
  juzhi: Object.freeze({
    'glm-5': { id: 'juzhi-glm5', label: 'GLM-5' },
    dsv4: { id: 'juzhi-dsv4', label: 'DeepSeek V4' },
    'GLM5.2-W4A8': { id: 'juzhi-glm52-w4a8', label: 'GLM-5.2-W4A8' },
  }),
});

/** @type {NonNullable<ReturnType<typeof normalizeModel>>[]} */
let catalog = [];
let catalogEpoch = 0;
let refreshTail = Promise.resolve();
let authResolver = null;

function catalogUrl() {
  const configured = String(process.env.MOBILEWORK_OFFICIAL_MODELS_URL ?? "").trim();
  if (configured) return configured;
  const envConfigured = String(loadDemoEnvFile().MOBILEWORK_OFFICIAL_MODELS_URL ?? "").trim();
  if (envConfigured) return envConfigured;
  return officialModelCatalogUrl();
}

function allocateModelId(value, reservedIds) {
  const base = String(value ?? "").trim();
  if (!base || !reservedIds.has(base)) {
    reservedIds.add(base);
    return base;
  }
  let sequence = 2;
  let candidate = `${base}-${sequence}`;
  while (reservedIds.has(candidate)) {
    sequence += 1;
    candidate = `${base}-${sequence}`;
  }
  reservedIds.add(candidate);
  return candidate;
}

function allocateDisplayName(value, reservedNames) {
  const base = String(value ?? "").trim();
  if (!base || !reservedNames.has(base)) {
    reservedNames.add(base);
    return base;
  }
  let sequence = 2;
  let candidate = `${base}（${sequence}）`;
  while (reservedNames.has(candidate)) {
    sequence += 1;
    candidate = `${base}（${sequence}）`;
  }
  reservedNames.add(candidate);
  return candidate;
}

function slugifyModelId(value) {
  const slug = String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "model";
}

function buildOfficialModelId(providerType, modelId) {
  const slug = slugifyModelId(modelId);
  const prefix = `${providerType}-`;
  return slug.startsWith(prefix) ? slug : `${prefix}${slug}`;
}

function catalogTokenLimit(value) {
  if (value == null || (typeof value === "string" && value.trim() === "")) return undefined;
  return Number(value);
}

/** 云端目录的模型倍率（积分消耗统计用，展示字段）。缺失/非法返回 undefined：
 * 与 tokens 不同，倍率不是模型可用性的判据，坏值只丢字段、绝不丢条目。 */
function catalogModelRatio(value) {
  if (value == null || (typeof value === "string" && value.trim() === "")) return undefined;
  const ratio = Number(value);
  return Number.isFinite(ratio) && ratio > 0 ? ratio : undefined;
}

function normalizeModel(value, gatewayBase, reservedIds, reservedNames, isVipUser, requestId) {
  if (!value || typeof value !== "object") return null;
  const providerType = value.authType === "PANZHI" ? "juzhi"
    : value.authType === "BEARER_TOKEN" ? "moma" : null;
  const modelId = String(value.modelName ?? "").trim();
  if (!providerType || !modelId || value.status !== 1) return null;
  // The cloud catalog does not own the client/provider identity. Derive it
  // from the stable gateway model identity so a missing or changed remote
  // `id` cannot alter the model selected by existing sessions.
  const identities = LEGACY_OFFICIAL_MODEL_IDENTITIES[providerType];
  const legacy = Object.hasOwn(identities, modelId) ? identities[modelId] : undefined;
  const id = allocateModelId(legacy?.id ?? buildOfficialModelId(providerType, modelId), reservedIds);
  const contextWindow = catalogTokenLimit(value.inputTokens) ?? DEFAULT_OFFICIAL_MODEL_LIMIT.input;
  const defaultOutput = DEFAULT_OFFICIAL_MODEL_LIMIT.output >= contextWindow
    ? LEGACY_OFFICIAL_OUTPUT_LIMIT
    : DEFAULT_OFFICIAL_MODEL_LIMIT.output;
  const maxOutputTokens = catalogTokenLimit(value.outputTokens) ?? defaultOutput;
  if (!Number.isSafeInteger(contextWindow) || contextWindow <= 0
    || !Number.isSafeInteger(maxOutputTokens) || maxOutputTokens <= 0
    || maxOutputTokens >= contextWindow
    || !Number.isSafeInteger(contextWindow + maxOutputTokens)) {
    logger.warn("[models] catalog model skipped", {
      requestId, modelId, reason: "invalid-token-limits",
      inputTokens: contextWindow, outputTokens: maxOutputTokens,
    });
    return null;
  }
  if (typeof value.supportImageInput !== "boolean") return null;
  const inputModality = value.supportImageInput ? "image" : "text";
  const namePrefix = String(value.providerName ?? "").trim() || (providerType === "juzhi" ? "聚智" : "MoMA");
  const remoteDisplayName = String(value.clientModelName ?? "").trim()
    || String(value.displayName ?? "").trim();
  const featureDesc = String(value.featureDesc ?? "").trim();
  const displayName = allocateDisplayName(
    `${namePrefix} · ${remoteDisplayName || legacy?.label || modelId}`,
    reservedNames,
  );
  const auth = providerType === "juzhi"
    ? {
        type: "gateway",
        appId: String(value.appId ?? "").trim(),
        appKey: String(value.appKey ?? "").trim(),
        capability: "longshortmem",
        apiKey: "",
        host: "moma.hq.cmcc",
      }
    : {
        type: "gateway",
        apiKey: "",
        host: "moma.hq.cmcc",
        moma: true,
      };
  // Only PANZHI requires application credentials. MoMA authenticates with the
  // logged-in OIDC bearer token and its business headers.
  if (providerType === "juzhi" && (!auth.appKey || !auth.appId)) return null;
  const baseUrl = providerType === "moma" ? `${gatewayBase}/chat/completions` : gatewayBase;
  const modelRatio = catalogModelRatio(value.modelRatio);
  return {
    id,
    name: displayName,
    baseUrl,
    apiKey: "",
    modelId,
    enabled: true,
    auth,
    limit: { input: contextWindow, output: maxOutputTokens },
    inputModality,
    ...(modelRatio !== undefined ? { modelRatio } : {}),
    // Keep the remote facts on the process-local catalog. The full-list policy
    // in store.mjs decides which candidate becomes the Auto target.
    isFallback: value.isFallback === true,
    isVipModel: value.isVip === true,
    redFlagModel: value.redFlag === true,
    isVipAccount: isVipUser,
    preferredForAuto: isVipUser && value.isVip === true,
    ...(featureDesc ? { featureDesc } : {}),
    hiddenFromPicker: isVipUser && modelId === AUTO_TARGET_MODEL_ID,
    builtin: true,
    officialRemote: true,
  };
}

/** @returns {Promise<{ ok: boolean, skipped?: boolean, error?: string, models: typeof catalog, requestId: string }>} */
function refreshOnce(reservedIds = new Set(), reservedNames = new Set(), assertCurrent = () => {}) {
  assertCurrent();
  const requestId = randomUUID();
  const startedAt = Date.now();
  let stage = "identity";
  let httpStatus;
  let businessCode;
  let responseDiagnostic = {};
  let token;
  const url = catalogUrl();
  if (!url) {
    logger.info("[models] catalog skipped", { requestId, reason: "missing-endpoint" });
    return Promise.resolve({ ok: true, skipped: true, models: catalog, requestId });
  }
  let parsedUrl;
  try {
    parsedUrl = new URL(url);
    if (!/^https?:$/.test(parsedUrl.protocol)) throw new Error("官方模型目录地址必须使用 HTTP(S)");
  } catch (error) {
    logger.warn("[models] catalog failed", { requestId, stage: "configuration", reason: "invalid-endpoint", requestSent: false, errorMessage: "模型目录地址配置无效", retainedCount: catalog.length });
    return Promise.resolve({ ok: false, error: error?.message ?? String(error), models: catalog, requestId });
  }
  return (async () => {
    const context = authResolver ? await authResolver({ requestId }) : null;
    assertCurrent();
    token = context?.accessToken;
    if (!token) throw new Error("请先登录后再获取官方模型目录");
    if (typeof context.isVip !== "boolean") throw new Error("用户信息缺少 isVip，无法获取官方模型目录");
    if (typeof context.redFlag !== "boolean") throw new Error("用户信息缺少红名单标记，无法获取官方模型目录");
    const headers = {
      Accept: "application/json",
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    };
    // 目录服务对 isVip 缺省回退 token 身份、对 redFlag 缺省一律按非红名单处理，
    // 因此两个维度都显式传入，不依赖服务端缺省行为。
    stage = "request";
    logger.info("[models] catalog request", { requestId, isVip: context.isVip, redFlag: context.redFlag });
    const response = await fetch(parsedUrl, {
      method: "POST",
      headers,
      body: JSON.stringify({ isVip: context.isVip, redFlag: context.redFlag }),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    httpStatus = response.status;
    if (!response.ok) {
      const body = response.headers.get("content-type")?.includes("json") ? await response.json().catch(() => null) : null;
      responseDiagnostic = catalogResponseDiagnostic(body, [token]);
      throw new Error(`官方模型目录请求失败（HTTP ${response.status}）`);
    }
    stage = "response-json";
    const body = await response.json();
    stage = "response-data";
    businessCode = typeof body?.code === "number" && Number.isFinite(body.code) ? body.code : null;
    if (!body || body.code !== 0 || !Array.isArray(body.data)) {
      responseDiagnostic = catalogResponseDiagnostic(body, [token]);
      throw new Error("官方模型目录响应格式无效或服务端返回失败");
    }
    const gatewayBase = llmGatewayBaseUrl();
    if (!gatewayBase) throw new Error("未配置统一模型网关地址");
    const next = [];
    for (const item of body.data) {
      const model = normalizeModel(item, gatewayBase, reservedIds, reservedNames, context.isVip, requestId);
      if (model) {
        reservedIds.add(model.id);
        next.push(model);
      }
    }
    assertCurrent();
    catalog = next;
    logger.info("[models] catalog received", {
      requestId, httpStatus, businessCode, receivedCount: body.data.length,
      count: catalog.length, durationMs: Date.now() - startedAt,
    });
    return { ok: true, models: catalog, requestId };
  })().catch((error) => {
    assertCurrent();
    logger.warn("[models] catalog failed", {
      requestId, stage, httpStatus, businessCode,
      requestSent: stage !== "identity",
      ...responseDiagnostic,
      ...catalogExceptionDiagnostic(error, [token]),
      retainedCount: catalog.length, durationMs: Date.now() - startedAt,
    });
    return { ok: false, error: error?.message ?? String(error), models: catalog, requestId };
  });
}

export function setOfficialModelsAuthResolver(resolver) {
  authResolver = typeof resolver === "function" ? resolver : null;
}

export function getOfficialModels() {
  return catalog.map((model) => ({ ...model, auth: model.auth ? { ...model.auth } : undefined }));
}

/**
 * @param {{ reservedIds?: Iterable<string>, reservedNames?: Iterable<string>, assertCurrent?: () => void }} [options]
 */
export function refreshOfficialModels(options = {}) {
  const epoch = catalogEpoch;
  const assertCurrent = () => {
    options.assertCurrent?.();
    if (epoch !== catalogEpoch) throw new Error("登录状态已变化，旧模型目录响应已作废");
  };
  const reservedIds = new Set(
    Array.from(options.reservedIds ?? [], (value) => String(value ?? "").trim()).filter(Boolean),
  );
  const reservedNames = new Set(
    Array.from(options.reservedNames ?? [], (value) => String(value ?? "").trim()).filter(Boolean),
  );
  const run = refreshTail.then(
    () => refreshOnce(reservedIds, reservedNames, assertCurrent),
    () => refreshOnce(reservedIds, reservedNames, assertCurrent),
  );
  refreshTail = run.then(() => undefined, () => undefined);
  return run;
}

export function invalidateOfficialModels() {
  catalog = [];
  catalogEpoch += 1;
}

export function clearOfficialModelsForTest() {
  invalidateOfficialModels();
  authResolver = null;
  refreshTail = Promise.resolve();
}
