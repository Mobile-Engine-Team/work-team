// mobilework-knowledge 知识百科技能的云端定时同步。
//
// 背景：该技能是必装系统技能（SKILL.md + references/faq-*.md 共 7 个文件），
// 随安装包内置，启动时以字节比对覆盖到 sharedSkillRoot()/mobilework-knowledge/
// （main.mjs ensureRequiredSystemSkillsBootstrap）。本模块让知识百科不发版也能
// 更新：每 KNOWLEDGE_SYNC_INTERVAL_MS（MOBILEWORK_KNOWLEDGE_SYNC_INTERVAL_MS
// 可覆盖，供联调）轮询云端配置接口（endpoints.cloudConfigResolveUrl），用登录
// JWT 鉴权，逐 key 判定，云端更新则用原子写替换本地 md。
//
// 写入门控分三层：
// - 首次无记录：门控是固定纪元基线 FIRST_RUN_BASELINE_UPDATE_TIME
//   （2026-01-01T00:00:00）——云端 updateTime 新于纪元（即发布过）就应用云端
//   内容并转 applied=true，否则只记基线（applied=false）。不依赖任何本地
//   时间源：磁盘 mtime 会被重启对账的整目录 staging+rename 替换刷成重启时刻
//   （云端更新被永久挡住），构建时间戳又挡不住「云端先更新、安装包后构建」
//   的场景——固定纪元保证不落下任何云端已发布的更新。
// - 基线条目（applied=false）：门控是状态文件里记录的基线 updateTime——
//   云端 updateTime 新于基线记录才替换并转 applied=true；否则不写文件，
//   磁盘漂移（用户手改/新版本内置包）只重新基线 contentSha256，updateTime
//   保持基线值不变（跟进云端当前值会让「云端 > 基线记录」永不成立）。
// - 已同步条目（applied=true）：用状态文件里的云端 updateTime 对比（相同但
//   磁盘指纹 contentSha256 不符——即被启动回滚/外部改动——重新下发云端内容
//   自愈）。
//
// 失败语义：任一 key 网络错/非 200/解析错（含 updateTime 解析失败）→ warn
// 记日志、跳过该 key、不动状态，下轮重试；模块自身不抛异常、不阻塞任何
// 启动/退出路径。
//
// 环境变量：
// - MOBILEWORK_KNOWLEDGE_SYNC_ENABLED：=0 完全关闭云同步（start no-op 不建
//   定时器、单轮直接 skipped:"disabled"，不发请求不读写盘）；缺省/其他值
//   开启。每轮判定时现读（readRuntimeEnv：process.env 优先、回落 env 文件），
//   不缓存。
// - MOBILEWORK_KNOWLEDGE_SYNC_INTERVAL_MS：轮询间隔覆盖（毫秒，联调用），
//   缺省 KNOWLEDGE_SYNC_INTERVAL_MS。

import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";

import { writeFileDurable } from "./atomic-write.mjs";
import { cloudConfigResolveUrl, readRuntimeEnv } from "./endpoints.mjs";
import { requestIntranet } from "./intranet-fetch.mjs";
import { resolveOidcAccessToken } from "./oidc.mjs";
import { sharedSkillRoot } from "./skill-filesystem.mjs";
import { configDir, identitySnapshot, assertExecutionIdentityCurrent, withIdentityFileGroup } from "./store.mjs";

/** 轮询间隔默认值：10 分钟。 */
export const KNOWLEDGE_SYNC_INTERVAL_MS = 2*60 * 60 * 1000;

/**
 * 首次无记录时的固定纪元基线（与云端 updateTime 格式一致）：云端 updateTime
 * 新于纪元即视为发布过、应用云端内容——不依赖任何本地时间源（mtime 会被
 * 重启对账整目录替换刷新、构建时间挡不住「云端先更新包后构建」），保证不
 * 落下任何云端已发布的更新。
 */
export const FIRST_RUN_BASELINE_UPDATE_TIME = "2026-01-01T00:00:00";
/** 纪元基线的毫秒形式：所有门控判定统一走解析毫秒比较（见 syncOneKey）。 */
const FIRST_RUN_BASELINE_MS = new Date(FIRST_RUN_BASELINE_UPDATE_TIME).getTime();

const KNOWLEDGE_SKILL_ID = "mobilework-knowledge";
/** 状态文件名：经 configDir() 拼路径（desktop-path-context 硬规则）。 */
const KNOWLEDGE_SYNC_STATE_FILE = "knowledge-cloud-sync.json";
const CLOUD_CONFIG_REQUEST_TIMEOUT_MS = 10_000;

/**
 * 云端 configKey → 技能包内相对路径（本模块是唯一事实来源；key 与云端配置
 * 中心的 configKey 一一对应，SKILL.md 的 key 为 SKILL）。
 */
export const KNOWLEDGE_CLOUD_KEY_FILES = Object.freeze({
  SKILL: "SKILL.md",
  "faq-login": "references/faq-login.md",
  "faq-install": "references/faq-install.md",
  "faq-security": "references/faq-security.md",
  "faq-models": "references/faq-models.md",
  "faq-files-logs": "references/faq-files-logs.md",
  "faq-troubleshooting": "references/faq-troubleshooting.md",
});

/**
 * @typedef {{ updateTime: string, contentSha256: string, syncedAt: string, applied?: boolean }} KnowledgeSyncStateEntry
 * @typedef {{ version: 1, keys: Record<string, KnowledgeSyncStateEntry> }} KnowledgeSyncState
 * @typedef {{ skipped: "no-token" | "no-url" | "disabled" | null, written: string[], failed: string[] }} KnowledgeSyncRoundResult
 * @typedef {{ outcome: "written" | "unchanged" | "failed", stateChanged: boolean }} KnowledgeSyncKeyResult
 * @typedef {{
 *   captureScope: () => { assertCurrent: () => void, write: (operation: () => Promise<void>) => Promise<void> } | null,
 *   tokenResolver: () => Promise<string>,
 *   fetchImpl: (url: string, init?: RequestInit) => Promise<Response>,
 *   resolveUrl: () => string | null,
 *   skillDir: () => string,
 *   stateFile: () => string,
 *   writeFile: (file: string, content: string) => Promise<void>,
 *   now: () => number,
 *   log: { info: (...args: unknown[]) => void, warn: (...args: unknown[]) => void },
 * }} KnowledgeSyncDeps
 */

// 依赖全部可注入（默认值取自真实模块），便于 node --test 用桩 + 临时目录覆盖。
// 路径惰性求值：configDir()/sharedSkillRoot() 要等 main.mjs 完成
// configureMobileworkStore / desktopPathHostEnv 注入后才有效，不能在模块加载期捕获。
/** @type {KnowledgeSyncDeps} */
const defaultDeps = {
  captureScope: () => {
    const identity = identitySnapshot().identity;
    if (!identity) return null;
    return {
      assertCurrent: () => assertExecutionIdentityCurrent(identity),
      write: (operation) => withIdentityFileGroup(identity, operation),
    };
  },
  tokenResolver: () => resolveOidcAccessToken(),
  fetchImpl: (url, init) => requestIntranet(url, init),
  resolveUrl: () => cloudConfigResolveUrl(),
  skillDir: () => path.join(sharedSkillRoot(), KNOWLEDGE_SKILL_ID),
  stateFile: () => path.join(configDir(), KNOWLEDGE_SYNC_STATE_FILE),
  writeFile: (file, content) => writeFileDurable(file, content),
  now: () => Date.now(),
  log: console,
};

let syncTimer = null;
/** @type {Promise<KnowledgeSyncRoundResult> | null} */
let syncInFlight = null;

/**
 * 云同步总开关：MOBILEWORK_KNOWLEDGE_SYNC_ENABLED=0 关闭，缺省/其他值开启。
 * 每轮判定时现读（readRuntimeEnv：process.env 优先、回落 env 文件），不缓存。
 */
function knowledgeSyncEnabled() {
  return readRuntimeEnv("MOBILEWORK_KNOWLEDGE_SYNC_ENABLED") !== "0";
}

/** 轮询间隔：MOBILEWORK_KNOWLEDGE_SYNC_INTERVAL_MS 可覆盖（联调），缺省 10 分钟。 */
export function knowledgeSyncIntervalMs() {
  const raw = Number.parseInt(readRuntimeEnv("MOBILEWORK_KNOWLEDGE_SYNC_INTERVAL_MS"), 10);
  return Number.isInteger(raw) && raw > 0 ? raw : KNOWLEDGE_SYNC_INTERVAL_MS;
}

/**
 * 启动定时轮询。幂等：已在跑时调用是 no-op；开关关闭（=0）时 no-op 不建
 * 定时器。定时器 unref，不阻止进程退出。
 * 停止挂 main.mjs 的登出（setBeforeIdentityChange）与 before-quit 清理链。
 */
export function startKnowledgeCloudSync() {
  if (!knowledgeSyncEnabled()) return;
  if (syncTimer) return;
  syncTimer = setInterval(() => {
    void runKnowledgeCloudSyncOnce();
  }, knowledgeSyncIntervalMs());
  syncTimer.unref?.();
}

export function stopKnowledgeCloudSync() {
  // 旧轮次按原身份自行收尾；新登录无需加入旧网络请求。
  syncInFlight = null;
  if (!syncTimer) return;
  clearInterval(syncTimer);
  syncTimer = null;
}

/**
 * 跑一轮同步。并发重入时复用在途 promise；永不抛出（模块自身兜底，调用方
 * 无需 catch）。开关关闭（=0）时直接 skipped:"disabled"——不发请求、不读
 * 状态、不写盘。
 *
 * @param {Partial<KnowledgeSyncDeps>} [overrides] 依赖覆盖（测试注入用）。
 * @returns {Promise<KnowledgeSyncRoundResult>}
 */
export function runKnowledgeCloudSyncOnce(overrides = {}) {
  if (!knowledgeSyncEnabled()) {
    return Promise.resolve({ skipped: "disabled", written: [], failed: [] });
  }
  if (!syncInFlight) {
    const deps = { ...defaultDeps, ...overrides };
    const pending = runSyncRound(deps)
      .catch((error) => {
        deps.log.warn(
          "[knowledge-sync] round failed",
          error instanceof Error ? error.message : String(error),
        );
        return { skipped: null, written: [], failed: Object.keys(KNOWLEDGE_CLOUD_KEY_FILES) };
      })
      .finally(() => {
        if (syncInFlight === pending) syncInFlight = null;
      });
    syncInFlight = pending;
  }
  return syncInFlight;
}

/** @param {KnowledgeSyncDeps} input @returns {Promise<KnowledgeSyncRoundResult>} */
async function runSyncRound(input) {
  const scope = input.captureScope();
  if (!scope) return { skipped: "no-token", written: [], failed: [] };
  scope.assertCurrent();
  // 取得网络材料前固定路径；写入准入后整组留在这些路径内收尾。
  const skillDir = input.skillDir();
  const stateFile = input.stateFile();
  /** 取数前后各校验一次归属：换号后迟到的响应不得写进新账号的目录。 */
  /** @type {KnowledgeSyncDeps["fetchImpl"]} */
  const guardedFetch = async (...args) => {
    scope.assertCurrent();
    const response = await input.fetchImpl(...args);
    scope.assertCurrent();
    return response;
  };
  const deps = { ...input, fetchImpl: guardedFetch, skillDir: () => skillDir, stateFile: () => stateFile,
    writeFile: (file, content) => scope.write(() => input.writeFile(file, content)) };

  // 未登录（token 空串）整轮跳过，不发请求。
  const token = String((await deps.tokenResolver()) ?? "").trim();
  scope.assertCurrent();
  if (!token) return { skipped: "no-token", written: [], failed: [] };
  const url = deps.resolveUrl();
  if (!url) {
    // URL 派生不出来（CMCC_BASE 未配置）→ 明确降级跳过，绝不回落写死地址。
    deps.log.warn("[knowledge-sync] cloud config resolve url unavailable; round skipped");
    return { skipped: "no-url", written: [], failed: [] };
  }

  const state = await readSyncState(deps);
  const written = [];
  const failed = [];
  let stateDirty = false;
  for (const [key, relativePath] of Object.entries(KNOWLEDGE_CLOUD_KEY_FILES)) {
    scope.assertCurrent();
    const result = await syncOneKey(deps, { key, relativePath, token, url, state });
    if (result.outcome === "failed") {
      failed.push(key);
      continue;
    }
    if (result.stateChanged) stateDirty = true;
    if (result.outcome === "written") written.push(key);
  }
  if (stateDirty) {
    await deps.writeFile(deps.stateFile(), `${JSON.stringify(state, null, 2)}\n`).catch((error) => {
      deps.log.warn(
        "[knowledge-sync] state persist failed",
        error instanceof Error ? error.message : String(error),
      );
    });
  }
  if (written.length > 0) {
    deps.log.info(`[knowledge-sync] applied cloud content: ${written.join(", ")}`);
  }
  return { skipped: null, written, failed };
}

/**
 * 单 key 同步：拉取 → 判定 → 落盘 → 记状态。失败（网络/非 200/解析错，含
 * updateTime 解析失败）只告警、不动状态，返回 outcome="failed"。
 *
 * 写入判定：
 * - 已同步条目（previous.applied !== false；旧格式无 applied 字段视为已同步）：
 *   用状态文件里的云端 updateTime 解析毫秒对比（免疫云端时间格式漂移：时区
 *   后缀/补零/毫秒位数变化，同一时刻的不同字符串形式判定为「相同」），不能
 *   用磁盘
 *   mtime——每次重启启动对账会把漂移文件用内置包字节重写并把 mtime 刷成重启
 *   时刻，mtime 当裁判会让重启后的自愈失效。
 *   · updateTime 变旧 → 跳过（不降版）；
 *   · updateTime 变新 → 写云端内容（磁盘字节相同则不写但仍更新状态）；
 *   · 相同：磁盘文件缺失 → 写云端；磁盘哈希 ≠ previous.contentSha256（被启动
 *     回滚/外部改动）→ 重写云端自愈；否则不动。
 * - 首次无记录：门控 = 固定纪元基线 FIRST_RUN_BASELINE_UPDATE_TIME（解析
 *   毫秒比较）——云端 updateTime 新于纪元（发布过）→ 写云端内容（字节相同则不
 *   写但仍记状态），记 applied: true；等于/旧于纪元（从未发布过的占位 key）
 *   → 不写文件，记基线 {updateTime: FIRST_RUN_BASELINE_UPDATE_TIME,
 *   contentSha256: sha256(磁盘内容), applied: false}；磁盘缺失写云端（保持
 *   技能完整）。不依赖任何本地时间源（mtime/构建时间都有边界，见模块头注释）。
 * - 基线条目（previous.applied === false，本地仍是内置/本地内容）：门控改用
 *   状态文件里的基线 updateTime（解析毫秒比较），不再看磁盘 mtime——重启对账是
 *   整目录 staging+rename 替换，全部文件 mtime 被刷成重启时刻，比云端
 *   updateTime 新会把这次更新永久挡住。
 *   · 云端 updateTime > 基线记录 → 写云端内容（字节相同则不写但仍记状态），
 *     记 applied: true；
 *   · 否则不写文件：磁盘缺失 → 写云端记 applied: true（保持技能完整）；磁盘
 *     哈希漂移（用户手改/新版本内置包）→ 只重新基线 contentSha256 为当前磁盘
 *     哈希，updateTime 保持 previous.updateTime 不变（跟进云端当前值会让
 *     「云端 > 基线记录」永不成立）。
 * 写之前先比对磁盘字节，相同则不写（避免无意义触发 server reload watcher）。
 *
 * @param {KnowledgeSyncDeps} deps
 * @param {{ key: string, relativePath: string, token: string, url: string, state: KnowledgeSyncState }} input
 * @returns {Promise<KnowledgeSyncKeyResult>}
 */
async function syncOneKey(deps, { key, relativePath, token, url, state }) {
  const remote = await fetchCloudConfig(deps, { key, token, url });
  if (!remote) return { outcome: "failed", stateChanged: false };
  const { updateTime, content } = remote;
  // 云端 updateTime 需是可解析的时间字符串（无时区本地时间格式，如
  // 2026-09-23T20:21:12.436658）；垃圾值按该 key 失败处理。所有门控判定统一走
  // 解析毫秒比较——免疫云端时间格式漂移（时区后缀/补零/毫秒位数变化）：同一
  // 时刻的不同字符串形式（如 ...12.000 与 ...12）判定为「相同」而非「变旧」。
  const cloudMs = new Date(updateTime).getTime();
  if (!Number.isFinite(cloudMs)) {
    deps.log.warn(`[knowledge-sync] unparsable updateTime key=${key} updateTime=${updateTime}`);
    return { outcome: "failed", stateChanged: false };
  }
  const target = path.join(deps.skillDir(), relativePath);
  const diskContent = await readFile(target, "utf8").catch(() => null);
  const previous = state.keys[key];
  // 状态里存了垃圾 updateTime（解析不出毫秒）→ 按无记录处理（走首次分支，
  // 下轮重新基线收敛）。状态文件继续存原始字符串，不改存储格式。
  const prevMs = previous ? new Date(previous.updateTime).getTime() : NaN;
  const hasPrevious = Boolean(previous) && Number.isFinite(prevMs);
  const syncedAt = new Date(deps.now()).toISOString();

  if (hasPrevious && previous.applied !== false) {
    // ── 已同步条目：状态 updateTime 毫秒对比（见 JSDoc，不能用 mtime）。──
    if (cloudMs < prevMs) return { outcome: "unchanged", stateChanged: false };
    const diskDrifted = diskContent === null || sha256Hex(diskContent) !== previous.contentSha256;
    if (cloudMs === prevMs && !diskDrifted) return { outcome: "unchanged", stateChanged: false };
    if (diskContent !== content && !(await writeCloudContent(deps, { key, target, content }))) {
      return { outcome: "failed", stateChanged: false };
    }
    state.keys[key] = { updateTime, contentSha256: sha256Hex(content), syncedAt, applied: true };
    return { outcome: diskContent !== content ? "written" : "unchanged", stateChanged: true };
  }

  if (!hasPrevious) {
    // ── 首次无记录（含状态垃圾条目）：固定纪元基线门控，不看任何本地时间源。──
    if (diskContent === null) {
      // 磁盘文件缺失 → 写云端，保持技能完整。
      if (!(await writeCloudContent(deps, { key, target, content }))) {
        return { outcome: "failed", stateChanged: false };
      }
      state.keys[key] = { updateTime, contentSha256: sha256Hex(content), syncedAt, applied: true };
      return { outcome: "written", stateChanged: true };
    }
    if (cloudMs > FIRST_RUN_BASELINE_MS) {
      // 云端发布过 → 应用云端内容，转为已同步。
      if (diskContent !== content && !(await writeCloudContent(deps, { key, target, content }))) {
        return { outcome: "failed", stateChanged: false };
      }
      state.keys[key] = { updateTime, contentSha256: sha256Hex(content), syncedAt, applied: true };
      return { outcome: diskContent !== content ? "written" : "unchanged", stateChanged: true };
    }
    // 云端 updateTime 等于/旧于纪元（从未发布过的占位 key）→ 不写文件，记纪元基线。
    state.keys[key] = {
      updateTime: FIRST_RUN_BASELINE_UPDATE_TIME,
      contentSha256: sha256Hex(diskContent),
      syncedAt,
      applied: false,
    };
    return { outcome: "unchanged", stateChanged: true };
  }

  // ── 基线条目（applied === false）：门控是状态文件里的基线 updateTime，
  // 不是磁盘 mtime（重启对账整目录替换会把 mtime 刷成重启时刻）。──
  if (cloudMs > prevMs) {
    // 云端发布更新 → 写云端内容并转为已同步。
    if (diskContent !== content && !(await writeCloudContent(deps, { key, target, content }))) {
      return { outcome: "failed", stateChanged: false };
    }
    state.keys[key] = { updateTime, contentSha256: sha256Hex(content), syncedAt, applied: true };
    return { outcome: diskContent !== content ? "written" : "unchanged", stateChanged: true };
  }
  // 云端未更新：不写文件。
  if (diskContent === null) {
    // 磁盘文件缺失 → 写云端，保持技能完整。
    if (!(await writeCloudContent(deps, { key, target, content }))) {
      return { outcome: "failed", stateChanged: false };
    }
    state.keys[key] = { updateTime, contentSha256: sha256Hex(content), syncedAt, applied: true };
    return { outcome: "written", stateChanged: true };
  }
  // 磁盘哈希漂移（用户手改/新版本内置包覆盖）→ 只重新基线 contentSha256；
  // updateTime 保持基线值不变，applied 保持 false。
  const diskSha = sha256Hex(diskContent);
  if (diskSha === previous.contentSha256) return { outcome: "unchanged", stateChanged: false };
  state.keys[key] = { updateTime: previous.updateTime, contentSha256: diskSha, syncedAt, applied: false };
  return { outcome: "unchanged", stateChanged: true };
}

/**
 * 写云端内容到目标文件。失败只告警、返回 false（该 key 按失败处理，不动状态）。
 * @param {KnowledgeSyncDeps} deps
 * @param {{ key: string, target: string, content: string }} input
 * @returns {Promise<boolean>}
 */
async function writeCloudContent(deps, { key, target, content }) {
  try {
    await deps.writeFile(target, content);
    return true;
  } catch (error) {
    deps.log.warn(
      `[knowledge-sync] write failed key=${key}`,
      error instanceof Error ? error.message : String(error),
    );
    return false;
  }
}

/**
 * 拉取单个 key 的云端配置。响应的 data.encryptedConfig.ciphertext 实为 JSON
 * 字符串（示例中 iv/salt/tag 均 null，无实际加密），按 key 取 md 文本；
 * data.updateTime 为该 key 的云端更新时间。若未来云端真加密，解析失败按
 * 失败路径跳过（返回 null），不做臆测解密。
 *
 * @param {KnowledgeSyncDeps} deps
 * @param {{ key: string, token: string, url: string }} input
 * @returns {Promise<{ updateTime: string, content: string } | null>}
 */
async function fetchCloudConfig(deps, { key, token, url }) {
  let res;
  try {
    res = await deps.fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token,
        requestId: randomUUID(),
        configType: "text",
        configKey: [key],
      }),
      signal: AbortSignal.timeout(CLOUD_CONFIG_REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    deps.log.warn(
      `[knowledge-sync] request failed key=${key}`,
      error instanceof Error ? error.message : String(error),
    );
    return null;
  }
  if (!res.ok) {
    // 带上响应体摘要：网关/服务对错误请求的直接提示（如「moduleName不能为空」）
    // 只能靠它定位，状态码本身信息量不足。
    const snippet = await res.text().catch(() => "");
    deps.log.warn(`[knowledge-sync] HTTP ${res.status} key=${key} body=${snippet.slice(0, 200)}`);
    return null;
  }
  let body;
  try {
    body = await res.json();
  } catch {
    deps.log.warn(`[knowledge-sync] response is not JSON key=${key}`);
    return null;
  }
  if (Number(body?.code) !== 200) {
    deps.log.warn(
      `[knowledge-sync] code=${String(body?.code ?? "")} key=${key} message=${String(body?.message ?? "")}`,
    );
    return null;
  }
  const updateTime = typeof body?.data?.updateTime === "string" ? body.data.updateTime.trim() : "";
  const ciphertext = body?.data?.encryptedConfig?.ciphertext;
  if (!updateTime || typeof ciphertext !== "string") {
    deps.log.warn(`[knowledge-sync] missing updateTime/ciphertext key=${key}`);
    return null;
  }
  let parsed;
  try {
    parsed = JSON.parse(ciphertext);
  } catch {
    deps.log.warn(`[knowledge-sync] ciphertext is not JSON key=${key}`);
    return null;
  }
  const content = parsed && typeof parsed === "object" ? Reflect.get(parsed, key) : undefined;
  if (typeof content !== "string") {
    deps.log.warn(`[knowledge-sync] ciphertext missing text for key=${key}`);
    return null;
  }
  // 空内容防线：云端误配置不能清空本地 md——按该 key 失败处理，不动本地、不动状态。
  if (!content.trim()) {
    deps.log.warn(`[knowledge-sync] empty content key=${key}`);
    return null;
  }
  return { updateTime, content };
}

/** @param {KnowledgeSyncDeps} deps @returns {Promise<KnowledgeSyncState>} */
async function readSyncState(deps) {
  try {
    const parsed = JSON.parse(await readFile(deps.stateFile(), "utf8"));
    const keys = parsed && typeof parsed === "object" && parsed.keys && typeof parsed.keys === "object"
      ? parsed.keys
      : {};
    // 字段损坏的条目直接丢弃（按无记录处理，下轮重新基线收敛）。
    /** @type {Record<string, KnowledgeSyncStateEntry>} */
    const clean = {};
    for (const [key, entry] of Object.entries(keys)) {
      if (!entry || typeof entry !== "object") continue;
      if (typeof Reflect.get(entry, "updateTime") !== "string") continue;
      if (typeof Reflect.get(entry, "contentSha256") !== "string") continue;
      if ("applied" in entry && typeof Reflect.get(entry, "applied") !== "boolean") continue;
      Reflect.set(clean, key, entry);
    }
    return { version: 1, keys: clean };
  } catch {
    // 无状态文件 / 损坏 → 视为首次同步（云端即权威基线）。
    return { version: 1, keys: {} };
  }
}

/** @param {string} content */
function sha256Hex(content) {
  return createHash("sha256").update(content, "utf8").digest("hex");
}
