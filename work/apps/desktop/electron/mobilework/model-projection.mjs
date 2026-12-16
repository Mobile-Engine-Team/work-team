import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, readFile, rm } from "node:fs/promises";
import path from "node:path";
import {
  applyEdits,
  modify,
  parse as parseJsonc,
  printParseErrorCode,
  visit,
} from "jsonc-parser";
import { createMobileWorkModelFailure } from "@openwork/types/model-errors";
import { writeFileDurable } from "./atomic-write.mjs";
import { PRIVATE_FILE_MODE } from "./private-fs.mjs";

/**
 * 模型投影：models.json（唯一 source of truth）→ providers.jsonc（受管投影）。
 *
 * 背景：opencode 直接读 providers.jsonc，因此它必须是明文、且只表达 opencode
 * 认识的字段。这让它成为一个**有损**投影——聚智/磐智的签名凭据被换成本地代理
 * 占位符、`enabled` 无处表达、密钥无法按 #233 加密落盘。有损的东西不能当事实源，
 * 所以这里沿用 #309 专家包的形状：源保持权威，投影由台账托管，可对账、可回滚。
 *
 * 台账（与 providers.jsonc 同目录）记录「哪些 provider 由本应用写入」及其内容
 * 摘要，从而能够区分三种状态：
 *  - 受管且一致        → 可安全改写/ 删除
 *  - 受管但被外部修改  → projection-modified，不静默覆盖
 *  - 未登记但已存在    → projection-conflict（他人所有）或孤儿（可收养）
 */

const LEDGER_NAME = ".mobilework-model-projections.json";
const LEDGER_VERSION = 1;
const OPENAI_COMPATIBLE_NPM = "@ai-sdk/openai-compatible";
/** 签名代理投影的 apiKey 占位符；此类条目的真实凭据不在 providers.jsonc 里。 */
const PROXY_API_KEY = "proxy";
const NAME_SEP = " · ";

/** 投影写入串行化：多次保存并发时不得交错改写同一个 providers.jsonc。 */
let projectionQueue = Promise.resolve();

export function enqueueModelProjection(run) {
  const current = projectionQueue.then(run, run);
  projectionQueue = current.catch(() => undefined);
  return current;
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

export function digestValue(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function modelLedgerPath(providersPath) {
  return path.join(path.dirname(providersPath), LEDGER_NAME);
}

/**
 * @typedef {{ version: number, revision: string, entries: Record<string, { digest: string, source: "builtin" | "user" | "remote-official" }> }} ModelLedger
 */

/** @returns {ModelLedger} */
function emptyLedger() {
  return { version: LEDGER_VERSION, revision: "", entries: {} };
}

/** @param {unknown} raw @returns {ModelLedger} */
function normalizeLedger(raw) {
  if (!isRecord(raw)) return emptyLedger();
  /** @type {ModelLedger["entries"]} */
  const entries = {};
  if (isRecord(raw.entries)) {
    for (const [id, value] of Object.entries(raw.entries)) {
      if (!isRecord(value) || typeof value.digest !== "string") continue;
      entries[id] = {
        digest: value.digest,
        source: value.source === "builtin"
          ? "builtin"
          : value.source === "remote-official"
            ? "remote-official"
            : "user",
      };
    }
  }
  return {
    version: LEDGER_VERSION,
    revision: typeof raw.revision === "string" ? raw.revision : "",
    entries,
  };
}

export async function readModelLedger(providersPath) {
  const file = modelLedgerPath(providersPath);
  if (!existsSync(file)) return emptyLedger();
  try {
    return normalizeLedger(JSON.parse(await readFile(file, "utf8")));
  } catch {
    // 台账损坏时退回空台账：所有条目降级为「未登记」，由对账重新认领，
    // 而不是让整个模型设置不可用。
    return emptyLedger();
  }
}

/**
 * 原子写（落盘安全）：委托 writeFileDurable——写同目录 .tmp → fsync → rename。
 * models.json / 台账过去用裸 writeFile，中途崩溃会留下截断文件，而读取端
 * catch-all 会把它静默当成空列表——「我的模型」整组消失的根因。
 */
export async function writeFileAtomic(file, content) {
  await writeFileDurable(file, content, { mode: PRIVATE_FILE_MODE });
}

async function writeModelLedger(providersPath, ledger) {
  await writeFileAtomic(
    modelLedgerPath(providersPath),
    `${JSON.stringify({ ...ledger, version: LEDGER_VERSION }, null, 2)}\n`,
  );
}

/**
 * 源 revision：只覆盖会影响投影的字段，且按 id 排序，保证与字段书写顺序无关。
 * 保存时用它做乐观锁——源在读出后被改过就拒绝提交（#309 的 locked revision check）。
 */
export function computeModelsRevision(models) {
  const normalized = (Array.isArray(models) ? models : [])
    .map((m) => ({
      id: String(m?.id ?? ""),
      name: String(m?.name ?? ""),
      baseUrl: String(m?.baseUrl ?? ""),
      apiKey: String(m?.apiKey ?? ""),
      modelId: String(m?.modelId ?? ""),
      enabled: m?.enabled !== false,
      auth: isRecord(m?.auth) ? m.auth : null,
      limit: isRecord(m?.limit)
        ? { input: m.limit.input, output: m.limit.output }
        : null,
    }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return digestValue(normalized);
}

function readProvidersText(providersPath) {
  if (!existsSync(providersPath)) return "";
  return readFile(providersPath, "utf8");
}

function hasDuplicateObjectProperties(text) {
  const properties = new Set();
  let duplicate = false;
  visit(text, {
    onObjectProperty(property, _offset, _length, _line, _character, pathSupplier) {
      const key = JSON.stringify([...pathSupplier(), property]);
      if (properties.has(key)) duplicate = true;
      properties.add(key);
    },
  }, { allowTrailingComma: true });
  return duplicate;
}

export function parseProviderSectionResult(text) {
  if (!text.trim()) return { ok: true, providers: {} };

  const errors = [];
  const parsed = parseJsonc(text, errors, { allowTrailingComma: true });
  if (errors.length > 0) {
    const detail = errors
      .map((error) => `${printParseErrorCode(error.error)}@${error.offset}`)
      .join(", ");
    return {
      ok: false,
      reason: "malformed",
      error: `providers.jsonc 解析失败：${detail}`,
    };
  }
  if (!isRecord(parsed)) {
    return {
      ok: false,
      reason: "invalid-root",
      error: "providers.jsonc 顶层必须是对象",
    };
  }
  if (parsed.provider !== undefined && !isRecord(parsed.provider)) {
    return {
      ok: false,
      reason: "invalid-provider",
      error: "providers.jsonc 的 provider 必须是对象",
    };
  }
  if (hasDuplicateObjectProperties(text)) {
    return {
      ok: false,
      reason: "duplicate-keys",
      error: "providers.jsonc 包含重复键",
    };
  }
  return { ok: true, providers: parsed.provider ?? {} };
}

export function parseProviderSection(text) {
  const result = parseProviderSectionResult(text);
  if (result.ok) return result.providers;
  throw Object.assign(new Error(result.error), {
    code: "invalid-providers-file",
    reason: result.reason,
  });
}

function parseWorkspaceConfig(text) {
  const errors = [];
  const parsed = parseJsonc(text, errors, { allowTrailingComma: true });
  if (errors.length > 0 || !isRecord(parsed)) return { ok: false, reason: "malformed" };
  if (hasDuplicateObjectProperties(text)) return { ok: false, reason: "duplicate-keys" };
  return { ok: true, config: parsed };
}

/**
 * Move a provider that collides with a newly reserved id to a unique user id.
 * The source is copied as-is semantically, and the file is written only after
 * both the add and remove edits have been prepared.
 *
 * 归属判据（顺序即优先级）：
 *  1. 台账登记为受管 → 是本应用自己的投影，直接放行由后续 upsert 覆盖。投影里
 *     嵌着运行时派生值（签名代理端口），受管条目的内容**本来就会**跨启动漂移，
 *     拿内容当归属证据会把自己的上一轮产物误判成他人抢占（#mw-auto-user 事故）。
 *  2. 台账无登记但内容等于期望 → 首次运行 / 台账丢失时的自有产物，认领。
 *  3. 其余 → 他人占用，改名让位，并把改名产物登记进台账（否则成为永久孤儿，
 *     既不会被后续投影认领也不会被回收）。
 *
 * 工作区 `.opencode/opencode.jsonc` 走同一函数但那侧恒无台账（台账只在全局
 * providers.jsonc 同目录），因此判据 1 恒不命中、行为与本次修复前逐字一致。
 *
 * @param {{ configPath: string, id: string, targetPrefix: string, reservedIds?: Iterable<string>, expectedEntry?: unknown }} input
 */
export async function renameProviderCollision({
  configPath,
  id,
  targetPrefix,
  reservedIds = [],
  expectedEntry,
}) {
  const sourceId = String(id ?? "").trim();
  const prefix = String(targetPrefix ?? "").trim();
  if (!sourceId || !prefix || sourceId === prefix) {
    return { ok: false, changed: false, renamed: null, reason: "invalid-id" };
  }

  let fileStat;
  try {
    fileStat = await lstat(configPath);
  } catch (error) {
    if (error?.code === "ENOENT") {
      return { ok: true, changed: false, renamed: null, reason: "missing" };
    }
    return {
      ok: false,
      changed: false,
      renamed: null,
      error: error?.message ?? String(error),
    };
  }
  if (!fileStat.isFile() || fileStat.isSymbolicLink()) {
    return { ok: false, changed: false, renamed: null, reason: "unsafe-file" };
  }

  let originalText;
  try {
    originalText = await readFile(configPath, "utf8");
  } catch (error) {
    return {
      ok: false,
      changed: false,
      renamed: null,
      error: error?.message ?? String(error),
    };
  }
  if (!originalText.trim()) {
    return { ok: true, changed: false, renamed: null, reason: "missing-source" };
  }

  const parsed = parseWorkspaceConfig(originalText);
  if (!parsed.ok) {
    return { ok: false, changed: false, renamed: null, reason: parsed.reason };
  }
  const providers = parsed.config.provider;
  if (providers === undefined || (isRecord(providers) && !(sourceId in providers))) {
    return { ok: true, changed: false, renamed: null, reason: "missing-source" };
  }
  if (!isRecord(providers)) {
    return { ok: false, changed: false, renamed: null, reason: "invalid-provider" };
  }

  const sourceEntry = providers[sourceId];
  const ledger = await readModelLedger(configPath);
  if (ledger.entries[sourceId]) {
    return { ok: true, changed: false, renamed: null, reason: "managed" };
  }
  if (expectedEntry !== undefined && digestValue(sourceEntry) === digestValue(expectedEntry)) {
    return { ok: true, changed: false, renamed: null, reason: "expected-entry" };
  }

  const used = new Set([
    ...Object.keys(providers),
    ...Array.from(reservedIds ?? [], (value) => String(value ?? "").trim()),
  ].filter(Boolean));
  let suffix = 1;
  let targetId;
  do {
    targetId = `${prefix}${suffix === 1 ? "" : `-${suffix}`}`;
    suffix += 1;
  } while (used.has(targetId));

  let nextText;
  try {
    const formattingOptions = { insertSpaces: true, tabSize: 2 };
    nextText = applyEdits(
      originalText,
      modify(originalText, ["provider", targetId], sourceEntry, { formattingOptions }),
    );
    nextText = applyEdits(
      nextText,
      modify(nextText, ["provider", sourceId], undefined, { formattingOptions }),
    );
  } catch (error) {
    return {
      ok: false,
      changed: false,
      renamed: null,
      error: error?.message ?? String(error),
    };
  }

  const renamed = { from: sourceId, to: targetId };
  const ledgerFile = modelLedgerPath(configPath);
  let previousLedgerText = null;
  try {
    if (existsSync(ledgerFile)) previousLedgerText = await readFile(ledgerFile, "utf8");
  } catch (error) {
    return {
      ok: false,
      changed: false,
      renamed: null,
      reason: "ledger-read-failed",
      error: error?.message ?? String(error),
    };
  }
  let wrote = false;
  let wroteLedger = false;
  const rollback = async (failure) => {
    try {
      await writeFileAtomic(configPath, originalText);
      // 台账与 config 必须一起回退，否则会留下一个指向不存在 provider 的登记。
      // wroteLedger 只在原本就有台账时为真，故这里必然是「恢复旧内容」。
      if (wroteLedger) await writeFileAtomic(ledgerFile, previousLedgerText);
      return { ok: false, changed: false, renamed: null, ...failure };
    } catch (rollbackError) {
      return {
        ok: false,
        changed: true,
        renamed,
        reason: "rollback-failed",
        error: failure.error,
        failureReason: failure.reason,
        rollbackError: rollbackError?.message ?? String(rollbackError),
      };
    }
  };

  try {
    await writeFileAtomic(configPath, nextText);
    wrote = true;
    const readback = parseWorkspaceConfig(await readFile(configPath, "utf8"));
    const readbackProviders = readback.ok && isRecord(readback.config.provider)
      ? readback.config.provider
      : {};
    const expectedNeighbors = Object.fromEntries(
      Object.entries(providers).filter(([providerId]) => providerId !== sourceId),
    );
    const actualNeighbors = Object.fromEntries(
      Object.entries(readbackProviders).filter(([providerId]) => providerId !== targetId),
    );
    const changedOutsideProvider = readback.ok && digestValue({
      ...parsed.config,
      provider: undefined,
    }) !== digestValue({
      ...readback.config,
      provider: undefined,
    });
    const mismatch = !readback.ok
      || sourceId in readbackProviders
      || !(targetId in readbackProviders)
      || digestValue(readbackProviders[targetId]) !== digestValue(sourceEntry)
      || digestValue(actualNeighbors) !== digestValue(expectedNeighbors)
      || changedOutsideProvider;
    if (mismatch) return rollback({ reason: "readback-mismatch" });

    // 改名产物必须登记：不登记就既不属于本应用、也不被任何后续投影对账，
    // 会永久沉淀在 providers.jsonc 里（引擎照样加载，用户照样在模型列表看见）。
    // 仅在本就有台账的配置（全局 providers.jsonc）上登记——工作区 .opencode 侧
    // 从来没有台账，不能因为一次改名就在用户项目里凭空造一份。
    if (previousLedgerText !== null) {
      await writeModelLedger(configPath, {
        ...ledger,
        entries: { ...ledger.entries, [targetId]: { digest: digestValue(sourceEntry), source: "user" } },
      });
      wroteLedger = true;
    }
  } catch (error) {
    const failure = { error: error?.message ?? String(error) };
    if (wrote) return rollback(failure);
    return { ok: false, changed: false, renamed: null, ...failure };
  }

  return { ok: true, changed: true, renamed };
}

/**
 * Remove only provider entries that were shipped as MobileWork built-ins in
 * older workspace configs. Other top-level config and user provider entries
 * are preserved. When every provider entry is legacy, remove the top-level
 * provider block instead of leaving an empty object.
 */
export async function cleanupLegacyWorkspaceProviders({ configPath, legacyProviderIds }) {
  let fileStat;
  try {
    fileStat = await lstat(configPath);
  } catch (error) {
    if (error?.code === "ENOENT") return { ok: true, changed: false, removed: [], reason: "missing" };
    return { ok: false, changed: false, removed: [], error: error?.message ?? String(error) };
  }
  if (!fileStat.isFile() || fileStat.isSymbolicLink()) {
    return { ok: false, changed: false, removed: [], reason: "unsafe-file" };
  }

  let originalText;
  try {
    originalText = await readFile(configPath, "utf8");
  } catch (error) {
    return { ok: false, changed: false, removed: [], error: error?.message ?? String(error) };
  }
  const parsed = parseWorkspaceConfig(originalText);
  if (!parsed.ok) {
    return { ok: false, changed: false, removed: [], reason: parsed.reason };
  }
  const providers = parsed.config.provider;
  if (providers === undefined) return { ok: true, changed: false, removed: [] };
  if (!isRecord(providers)) {
    return { ok: false, changed: false, removed: [], reason: "invalid-provider" };
  }

  const legacy = new Set(legacyProviderIds ?? []);
  const removed = Object.keys(providers).filter((id) => legacy.has(id));
  if (removed.length === 0) return { ok: true, changed: false, removed: [] };

  const remaining = Object.keys(providers).filter((id) => !legacy.has(id));
  let nextText;
  try {
    const formattingOptions = { insertSpaces: true, tabSize: 2 };
    nextText = originalText;
    if (remaining.length === 0) {
      nextText = applyEdits(nextText, modify(nextText, ["provider"], undefined, { formattingOptions }));
    } else {
      for (const id of removed) {
        nextText = applyEdits(nextText, modify(nextText, ["provider", id], undefined, { formattingOptions }));
      }
    }
  } catch (error) {
    return { ok: false, changed: false, removed: [], error: error?.message ?? String(error) };
  }

  let wrote = false;
  const rollback = async (failure) => {
    try {
      await writeFileAtomic(configPath, originalText);
      return { ok: false, changed: false, removed: [], ...failure };
    } catch (rollbackError) {
      return {
        ok: false,
        changed: true,
        removed,
        reason: "rollback-failed",
        error: failure.error,
        failureReason: failure.reason,
        rollbackError: rollbackError?.message ?? String(rollbackError),
      };
    }
  };
  try {
    await writeFileAtomic(configPath, nextText);
    wrote = true;
    const readback = parseWorkspaceConfig(await readFile(configPath, "utf8"));
    const readbackProviders = readback.ok && isRecord(readback.config.provider)
      ? readback.config.provider
      : {};
    const changedOutsideProvider = readback.ok && digestValue({
      ...parsed.config,
      provider: undefined,
    }) !== digestValue({
      ...readback.config,
      provider: undefined,
    });
    const changedRemainingProvider = remaining.some(
      (id) => !(id in readbackProviders) || digestValue(readbackProviders[id]) !== digestValue(providers[id]),
    );
    const lingering = removed.some((id) => id in readbackProviders);
    if (!readback.ok || changedOutsideProvider || changedRemainingProvider || lingering) {
      return rollback({ reason: "readback-mismatch" });
    }
  } catch (error) {
    const failure = { error: error?.message ?? String(error) };
    if (wrote) return rollback(failure);
    return { ok: false, changed: false, removed: [], ...failure };
  }

  return {
    ok: true,
    changed: true,
    removed,
    removedProviderBlock: remaining.length === 0,
  };
}

/**
 * providers.jsonc 条目 → 可收养的用户模型。仅在无损可逆时返回值：
 *  - 必须是 openai-compatible（其它 npm 适配器的字段这里表达不了）
 *  - apiKey 为签名代理占位符时，真实凭据不在文件里 → 不可收养
 *  - 多模型 provider 的展示名映射不可逆 → 不可收养
 * `name` 按 buildProviderEntry 的 "供应商 · 模型" 约定重建，确保来回投影稳定。
 */
export function adoptableUserModel(id, entry) {
  if (!isRecord(entry) || entry.npm !== OPENAI_COMPATIBLE_NPM) return null;
  const baseUrl = isRecord(entry.options) ? entry.options.baseURL : undefined;
  const apiKey = isRecord(entry.options) ? entry.options.apiKey : undefined;
  if (typeof baseUrl !== "string" || !baseUrl.trim()) return null;
  if (typeof apiKey !== "string" || !apiKey.trim()) return null;
  if (apiKey === PROXY_API_KEY) return null;
  if (!isRecord(entry.models)) return null;
  const modelIds = Object.keys(entry.models);
  if (modelIds.length !== 1) return null;
  const modelId = modelIds[0];
  const modelEntry = entry.models[modelId];
  const modelLabel = (isRecord(modelEntry) && typeof modelEntry.name === "string" && modelEntry.name)
    || modelId;
  const providerLabel = typeof entry.name === "string" && entry.name ? entry.name : id;
  const projectedLimit = isRecord(modelEntry) && isRecord(modelEntry.limit) ? modelEntry.limit : null;
  const input = projectedLimit && typeof projectedLimit.input === "number" && Number.isSafeInteger(projectedLimit.input) && projectedLimit.input > 0
    ? projectedLimit.input
    : undefined;
  const output = projectedLimit && typeof projectedLimit.output === "number" && Number.isSafeInteger(projectedLimit.output) && projectedLimit.output > 0
    ? projectedLimit.output
    : undefined;
  const limit = input === undefined && output === undefined ? undefined : { input, output };
  // 逆向映射图片输入声明（inputModality:"image" 投影为 modalities.input 含 "image"）。
  // 与 limit 同理：漏逆向会让孤儿条目收养后的重新投影把声明静默剥回纯文本。
  const imageInput = isRecord(modelEntry) && isRecord(modelEntry.modalities)
    && Array.isArray(modelEntry.modalities.input)
    && modelEntry.modalities.input.includes("image");
  return {
    id,
    name: providerLabel === modelLabel ? providerLabel : `${providerLabel}${NAME_SEP}${modelLabel}`,
    baseUrl,
    apiKey,
    modelId,
    enabled: true,
    auth: { type: "bearer" },
    builtin: false,
    ...(limit ? { limit } : {}),
    ...(imageInput ? { inputModality: "image" } : {}),
  };
}

/**
 * 对账：把 providers.jsonc 的实际内容与「源 + 台账」比对，分出四类。
 * `builtinIds` 的条目永远不收养——它们由 DEFAULT_MODELS 代码持有，
 * 收养会把内置模型复制成一份「我的模型」。
 */
export async function reconcileModelProjection({ providersPath, knownIds, builtinIds, retiredIds }) {
  const text = await readProvidersText(providersPath);
  const providers = parseProviderSection(text);
  const ledger = await readModelLedger(providersPath);
  const known = new Set(knownIds ?? []);
  const builtins = new Set(builtinIds ?? []);
  // 已下线的历史内置 id：残留条目一律不收养（否则内置模型会被复制成「我的模型」
  // 并永久留在模型选择器里），交给 purgeModelProjections 清除。
  const retired = new Set(retiredIds ?? []);

  const orphans = [];
  const unrecoverable = [];
  const modified = [];
  const missing = [];

  for (const [id, entry] of Object.entries(providers)) {
    if (retired.has(id)) continue;
    const owner = ledger.entries[id];
    if (owner) {
      if (digestValue(entry) !== owner.digest) modified.push(id);
      continue;
    }
    // 未登记：源里已有同 id 的，视为旧版本写的同一条，交给下次投影认领即可。
    if (known.has(id) || builtins.has(id)) continue;
    const adopted = adoptableUserModel(id, entry);
    if (adopted) orphans.push(adopted);
    else unrecoverable.push(id);
  }

  for (const id of Object.keys(ledger.entries)) {
    if (!(id in providers)) missing.push(id);
  }

  return { orphans, unrecoverable, modified, missing };
}

/**
 * 无条件删除一批 provider（并从台账摘除），无视是否登记、是否被外部改过。
 *
 * 用于「曾经是内置、现在下线了」的 id：它们由代码持有，providers.jsonc 里的残留
 * 既不该继续出现在模型选择器里，也不该被对账收养成「我的模型」。整份投影只会删
 * 台账里登记过的条目，所以老版本写下（或台账丢失后）的残留必须由这里清掉。
 */
export async function purgeModelProjections({ providersPath, ids }) {
  const purge = new Set(ids ?? []);
  if (purge.size === 0) return { removed: [] };

  const originalText = await readProvidersText(providersPath);
  const providers = parseProviderSection(originalText);
  const ledger = await readModelLedger(providersPath);

  const removals = [...purge].filter((id) => id in providers).map((id) => ({ id, applied: true }));
  const ledgerHits = [...purge].filter((id) => id in ledger.entries);
  if (removals.length === 0 && ledgerHits.length === 0) return { removed: [] };

  const nextText = applyProviderEdits(originalText, [], removals);
  const nextLedger = { version: LEDGER_VERSION, revision: ledger.revision, entries: {} };
  for (const [id, owner] of Object.entries(ledger.entries)) {
    if (!purge.has(id)) nextLedger.entries[id] = owner;
  }
  await writeFileAtomic(providersPath, nextText);
  await writeModelLedger(providersPath, nextLedger);
  return { removed: removals.map((r) => r.id) };
}

/** 签名代理 baseURL 形状；端口是运行时派生值，比较归属时必须归一化掉。 */
const PROXY_BASE_URL_PATTERN = /^http:\/\/127\.0\.0\.1:\d+(\/.*)?$/;

/** 去掉每个 model 的 limit，保留其余字段的书写顺序（digest 是顺序敏感的）。 */
function stripModelLimits(models) {
  return Object.fromEntries(Object.entries(models).map(([id, model]) => [
    id,
    isRecord(model)
      ? Object.fromEntries(Object.entries(model).filter(([key]) => key !== "limit"))
      : model,
  ]));
}

/**
 * 把 provider 条目摘要成「忽略派生字段」的 digest；非代理形状返回 null。
 *
 * 归一化掉的两类字段共用同一条判据：**由本应用按当前运行时状态或当前版本生成、
 * 用户从不手写**，因此不能拿来当「这条投影是不是我们自己的产物」的证据。
 *  - `options.baseURL` 的端口：签名代理每次启动都可能换端口；
 *  - `models[*].limit`：窗口/触发线三元组随本应用版本变化（如内置 auto 的窗口已随
 *    dsv4 网关规格从 65536 兜底修正到 132000）。存量僵尸带的是**产生它那个版本**的 limit，
 *    不归一化就永远匹配不上当前期望条目，本函数会静默退化成空操作。
 */
function proxyEntryDigestIgnoringDerived(entry) {
  if (!isRecord(entry) || !isRecord(entry.options)) return null;
  const baseURL = entry.options.baseURL;
  if (typeof baseURL !== "string" || !PROXY_BASE_URL_PATTERN.test(baseURL)) return null;
  return digestValue({
    ...entry,
    options: {
      ...entry.options,
      baseURL: baseURL.replace(/^http:\/\/127\.0\.0\.1:\d+/, "http://127.0.0.1:<proxy-port>"),
    },
    ...(isRecord(entry.models) ? { models: stripModelLimits(entry.models) } : {}),
  });
}

/**
 * 找出「签名代理端口漂移」缺陷遗留的僵尸投影。
 *
 * 修复前 renameProviderCollision 用内容逐字相等判断归属，而 baseURL 里嵌着每次
 * 启动都可能变的代理端口，于是每重启一次就把上一轮的 `mw-auto` 误判成他人抢占、
 * 克隆成 `mw-auto-user[-N]`。这些克隆体既不在台账、也不在 models.json，没有任何
 * 后续流程会回收它们，但引擎照常加载 —— 用户在模型列表里看到多个同名「智能推荐」，
 * 选中即连不上（端口已死）。
 *
 * 判定必须四条同时成立，任一不满足即保留（宁可留垃圾，不可删用户数据）：
 *  1. id 形如 `<targetPrefix>` 或 `<targetPrefix>-N`；
 *  2. 台账无登记（修复后真正的改名产物一定有登记）；
 *  3. 忽略派生字段（代理端口、模型 limit，见 {@link proxyEntryDigestIgnoringDerived}）
 *     后条目形状与当前内置 auto 投影完全一致；
 *  4. 不在 protectedIds 内（models.json 的用户模型与既有迁移目标）。
 *
 * @param {{ providers: Record<string, unknown>, ledger: { entries: Record<string, unknown> }, expectedEntry: unknown, targetPrefix: string, protectedIds?: Iterable<string> }} input
 * @returns {string[]} 可安全删除的 provider id
 */
export function findProxyPortDriftOrphans({
  providers,
  ledger,
  expectedEntry,
  targetPrefix,
  protectedIds = [],
}) {
  const expectedDigest = proxyEntryDigestIgnoringDerived(expectedEntry);
  const prefix = String(targetPrefix ?? "").trim();
  if (!expectedDigest || !prefix) return [];
  const pattern = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(-\\d+)?$`);
  const protectedSet = new Set(Array.from(protectedIds, (value) => String(value ?? "").trim()));
  const orphans = [];
  for (const [id, entry] of Object.entries(isRecord(providers) ? providers : {})) {
    if (!pattern.test(id) || protectedSet.has(id)) continue;
    if (isRecord(ledger?.entries) && ledger.entries[id]) continue;
    if (proxyEntryDigestIgnoringDerived(entry) !== expectedDigest) continue;
    orphans.push(id);
  }
  return orphans;
}

/**
 * 删除 {@link findProxyPortDriftOrphans} 判定出的僵尸投影（幂等；无命中时不写盘）。
 *
 * TODO(2026-11-30): 端口漂移根因已修（renameProviderCollision 改以台账为归属权威），
 * 不再产生新的僵尸投影。确认线上存量已清空（removed 计数连续两个发版为 0）后删除
 * 本函数、findProxyPortDriftOrphans 及其调用点与测试。
 */
export async function purgeProxyPortDriftOrphans({
  providersPath,
  expectedEntry,
  targetPrefix,
  protectedIds = [],
}) {
  const providers = parseProviderSection(await readProvidersText(providersPath));
  const ledger = await readModelLedger(providersPath);
  const orphans = findProxyPortDriftOrphans({
    providers,
    ledger,
    expectedEntry,
    targetPrefix,
    protectedIds,
  });
  if (orphans.length === 0) return { removed: [] };
  return await purgeModelProjections({ providersPath, ids: orphans });
}

function planEntries({ desired, retain, providers, ledger, force }) {
  const upserts = [];
  const removals = [];
  const conflicts = [];
  const externallyModified = [];
  const retained = [];

  for (const [id, item] of desired) {
    const owner = ledger.entries[id];
    const exists = id in providers;
    const digest = digestValue(item.entry);
    const currentDigest = exists ? digestValue(providers[id]) : null;

    // 未登记却已存在。内容与我方期望完全一致时直接认领——台账是后加的，
    // 首次运行时 providers.jsonc 里本来就躺着我们自己早先写的条目，
    // 把它们判成冲突会让所有人的第一次保存都失败。内容不同才是他人所有。
    if (!owner && exists && currentDigest !== digest && !force) {
      conflicts.push(id);
      continue;
    }
    // 受管但被外部改过：不静默覆盖用户的改动。
    if (owner && exists && currentDigest !== owner.digest && !force) {
      externallyModified.push(id);
      continue;
    }
    // 内容一致就不重写，避免无谓地改动 providers.jsonc（仍登记进台账）。
    upserts.push({ id, entry: item.entry, digest, source: item.source, changed: currentDigest !== digest });
  }

  for (const [id, owner] of Object.entries(ledger.entries)) {
    if (desired.has(id)) continue;
    // retain：源里仍然要它，只是这次构建不出投影（例如签名代理未就绪）。
    // 既不改写也不删除，并原样承接台账，否则下次保存会把它当孤儿。
    if (retain.has(id)) {
      retained.push({ id, owner });
      continue;
    }
    const exists = id in providers;
    if (!exists) {
      removals.push({ id, applied: false });
      continue;
    }
    if (digestValue(providers[id]) !== owner.digest && !force) {
      // 受管条目被外部改过：不静默删掉用户的改动。
      externallyModified.push(id);
      continue;
    }
    removals.push({ id, applied: true });
  }

  return { upserts, removals, retained, conflicts, externallyModified };
}

function applyProviderEdits(text, upserts, removals) {
  let next = text.trim() ? text : "{}";
  const formattingOptions = { insertSpaces: true, tabSize: 2 };
  for (const { id, entry, changed } of upserts) {
    if (!changed) continue;
    next = applyEdits(next, modify(next, ["provider", id], entry, { formattingOptions }));
  }
  for (const { id, applied } of removals) {
    if (!applied) continue;
    next = applyEdits(next, modify(next, ["provider", id], undefined, { formattingOptions }));
  }
  return next;
}

/**
 * 批量 upsert：只增改给定的 provider，绝不删除其它条目，并把它们登记进台账。
 *
 * 给 #310 的 workspace readiness（registerConfiguredModel）和自动化用。它们注册的
 * 内容本就派生自同一份 models.json，因此登记进台账后与设置页的整份投影天然一致；
 * 若不登记，它们写的条目在整份投影看来就成了「未登记」，下次保存必报冲突。
 *
 * 一次事务写全部条目，而不是逐条循环：逐条会把 N 个模型放大成 N 次「读台账 → 全量
 * 读改写 → 换 revision」，中间任何一次都可能与设置页的保存交错，让乐观锁校验落空。
 *
 * force=true 保持既有语义（这条路径一贯是无条件 upsert）。
 */
export async function upsertModelProjections({ providersPath, entries, source = "user" }) {
  const ledger = await readModelLedger(providersPath);
  const desired = new Map(entries.map(({ id, entry }) => [id, { entry, source }]));
  const retain = new Set(Object.keys(ledger.entries).filter((key) => !desired.has(key)));
  return applyModelProjectionTransaction({
    providersPath,
    desired,
    retain,
    revision: ledger.revision,
    force: true,
  });
}

/** 单条 upsert —— 批量的特例。走同一条事务路径,不要另写一份。 */
export async function upsertModelProjection({ providersPath, id, entry, source = "user", force = true }) {
  const ledger = await readModelLedger(providersPath);
  const desired = new Map([[id, { entry, source }]]);
  const retain = new Set(Object.keys(ledger.entries).filter((key) => key !== id));
  return applyModelProjectionTransaction({
    providersPath,
    desired,
    retain,
    revision: ledger.revision,
    force,
  });
}

/**
 * 把期望的 provider 集合投影到 providers.jsonc，并更新台账——一个可回滚的事务。
 *
 * desired: Map<id, { entry, source }>，由调用方用 buildProviderEntry 构造。
 * retain: Set<id>，源里仍需要但本次构建不出投影的条目，原样保留。
 * 返回 { ok, changed, applied, removed, conflicts, externallyModified }；ok=false 时
 * providers.jsonc 与台账都保持原样，调用方据此报「已保存但尚未生效」。
 *
 * @param {{ providersPath: string, desired: Map<string, { entry: unknown, source: string }>, retain?: Set<string>, revision: string, force?: boolean }} input
 * @returns {Promise<{ ok: true, changed: boolean, applied: string[], removed: string[], conflicts: string[], externallyModified: string[], error?: undefined } | import("@openwork/types/model-errors").MobileWorkModelFailure>}
 */
export async function applyModelProjectionTransaction({
  providersPath,
  desired,
  retain = new Set(),
  revision,
  force = false,
}) {
  let originalText;
  try {
    originalText = await readProvidersText(providersPath);
  } catch (error) {
    return createMobileWorkModelFailure(
      "modelConfigReadbackFailed",
      `模型配置读取失败：${error?.message ?? String(error)}`,
      {
        applied: [],
        removed: [],
        conflicts: [],
        externallyModified: [],
        causeCode: "provider-projection-read-failed",
      },
    );
  }
  const parsedProviders = parseProviderSectionResult(originalText);
  if (!parsedProviders.ok) {
    return createMobileWorkModelFailure(
      "modelConfigReadbackFailed",
      parsedProviders.error,
      {
        applied: [],
        removed: [],
        conflicts: [],
        externallyModified: [],
        causeCode: parsedProviders.reason,
      },
    );
  }
  const providers = parsedProviders.providers;
  const ledger = await readModelLedger(providersPath);
  const plan = planEntries({ desired, retain, providers, ledger, force });

  if (plan.conflicts.length > 0 || plan.externallyModified.length > 0) {
    const causeCode = plan.conflicts.length > 0
      ? "provider-projection-conflict"
      : "provider-projection-modified";
    return createMobileWorkModelFailure(
      "modelConfigReadbackFailed",
      plan.conflicts.length > 0
        ? `providers.jsonc 中存在未由 MobileWork 登记的同名 provider：${plan.conflicts.join("、")}`
        : `受管 provider 已在 MobileWork 外部被修改：${plan.externallyModified.join("、")}`,
      {
        applied: [],
        removed: [],
        conflicts: plan.conflicts,
        externallyModified: plan.externallyModified,
        causeCode,
      },
    );
  }

  const nextText = applyProviderEdits(originalText, plan.upserts, plan.removals);
  const nextLedger = { version: LEDGER_VERSION, revision, entries: {} };
  for (const { id, digest, source } of plan.upserts) {
    nextLedger.entries[id] = { digest, source };
  }
  for (const { id, owner } of plan.retained) {
    nextLedger.entries[id] = owner;
  }

  const ledgerFile = modelLedgerPath(providersPath);
  let previousLedgerText = null;
  try {
    if (existsSync(ledgerFile)) previousLedgerText = await readFile(ledgerFile, "utf8");
  } catch (error) {
    return createMobileWorkModelFailure(
      "modelConfigReadbackFailed",
      `模型配置台账读取失败：${error?.message ?? String(error)}`,
      {
        applied: [],
        removed: [],
        conflicts: [],
        externallyModified: [],
        causeCode: "provider-ledger-read-failed",
      },
    );
  }

  try {
    await writeFileAtomic(providersPath, nextText);
    await writeModelLedger(providersPath, nextLedger);
  } catch (error) {
    // 回滚：投影与台账必须同进同退，否则台账会声称拥有并不存在的条目。
    try {
      if (originalText) await writeFileAtomic(providersPath, originalText);
      if (previousLedgerText !== null) await writeFileAtomic(ledgerFile, previousLedgerText);
      else await rm(ledgerFile, { force: true });
    } catch {
      return createMobileWorkModelFailure(
        "modelConfigRollbackFailed",
        `模型配置写入失败且回滚未完成，请检查 ${providersPath}`,
        {
          applied: [],
          removed: [],
          conflicts: [],
          externallyModified: [],
          causeCode: "provider-projection-rollback-failed",
        },
      );
    }
    return createMobileWorkModelFailure(
      "modelConfigWriteFailed",
      `模型配置写入失败：${error?.message ?? String(error)}`,
      {
        applied: [],
        removed: [],
        conflicts: [],
        externallyModified: [],
        causeCode: "provider-projection-write-failed",
      },
    );
  }

  // 读回校验：确认落盘内容与期望摘要一致，再宣布成功。
  let readbackText;
  try {
    readbackText = await readProvidersText(providersPath);
  } catch (error) {
    return createMobileWorkModelFailure(
      "modelConfigReadbackFailed",
      `模型配置读回失败：${error?.message ?? String(error)}`,
      {
        applied: [],
        removed: [],
        conflicts: [],
        externallyModified: [],
        causeCode: "provider-projection-readback-failed",
      },
    );
  }
  const parsedReadback = parseProviderSectionResult(readbackText);
  if (!parsedReadback.ok) {
    return createMobileWorkModelFailure(
      "modelConfigReadbackFailed",
      `模型配置读回校验失败：${parsedReadback.error}`,
      {
        applied: [],
        removed: [],
        conflicts: [],
        externallyModified: [],
        causeCode: "provider-projection-readback-invalid",
      },
    );
  }
  const readback = parsedReadback.providers;
  const mismatched = plan.upserts
    .filter(({ id, digest }) => !(id in readback) || digestValue(readback[id]) !== digest)
    .map(({ id }) => id);
  const lingering = plan.removals
    .filter(({ id, applied }) => applied && id in readback)
    .map(({ id }) => id);

  if (mismatched.length > 0 || lingering.length > 0) {
    return createMobileWorkModelFailure(
      "modelConfigReadbackFailed",
      `模型配置读回校验失败：${[...mismatched, ...lingering].join("、")}`,
      {
        applied: [],
        removed: [],
        conflicts: [],
        externallyModified: [],
        causeCode: "provider-projection-readback-mismatch",
      },
    );
  }

  return {
    ok: true,
    changed: plan.upserts.some(({ changed }) => changed)
      || plan.removals.some(({ applied }) => applied),
    applied: plan.upserts.map(({ id }) => id),
    removed: plan.removals.filter(({ applied }) => applied).map(({ id }) => id),
    conflicts: [],
    externallyModified: [],
  };
}
