// MCP connector 全局注册表 —— 单一事实源(SSOT)。
//
// 历史形态:registerConnectorMcp 把每个工具写进**当前工作区**的
// `.opencode/opencode.jsonc` mcp 段,工具被工作区作用域锁死(在 A 区连接、
// B 区不可见不可用)。本模块把工具定义收敛为机器级注册表
// `~/.mobilework/mcp-servers.json`(与 experts/skills/models.json 同级),
// 生效走引擎运行时注入(server 链 openwork-runtime-config / direct 链
// prepareFallbackManagedOpencodeEnv),不做逐工作区文件投影——引擎每次
// 启动/reload 现读注册表,永远与事实源一致,不存在副本漂移。
//
// 三层正交状态:
//   servers[name].server.enabled  全局连接态(true=连接;false=断开,定义保留)
//   workspaceOverrides[ws].disabled  每工作区禁用(与全局连接正交)
//   条目存在性  全局删除(所有工作区同步消失)
//
// 模式全部复刻 models.json 先例(store.mjs / model-projection.mjs):
// writeFileAtomic 原子写、secrets SM4 加密落盘、revision 乐观锁、
// 损坏抛错不静默(readPersistedModels 教训)、串行队列防并发交错。
// 引擎体保持明文:注入发生在 server 进程(无 Electron safeStorage),
// 与 providers.jsonc「必须是明文」同理;现状 jsonc 本就明文,是收敛非退化。

import { existsSync } from "node:fs";
import { readFile, readdir, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { applyEdits, modify, parse as parseJsonc } from "jsonc-parser";
import { mobileworkConfigPath, mobileworkRoot } from "@openwork/mobilework-paths";
import { ensureMobileworkConfig } from "@openwork/mobilework-paths/config";
import { createMobileWorkConnectorError } from "@openwork/types/connector-errors";
import { stableWorkspaceId } from "../workspace-registry.mjs";
import { decryptSecret, encryptSecret } from "./secret-vault.mjs";
import { digestValue, writeFileAtomic } from "./model-projection.mjs";

const REGISTRY_SCHEMA = 1;
const REGISTRY_BASENAME = "mcp-servers.json";
/** 收编删除工作区 jsonc mcp 段前的一次性恢复件(与注册表同目录)。 */
const ABSORB_BACKUP_BASENAME = "mcp-servers.absorb-backup.json";

/** 注册表读-改-写串行化:与模型投影同款,防止并发保存交错改写。 */
/** @type {Promise<unknown>} */
let registryQueue = Promise.resolve();

/**
 * @template T
 * @param {() => Promise<T>} run
 * @returns {Promise<T>}
 */
export function enqueueMcpRegistryMutation(run) {
  const current = registryQueue.then(run, run);
  registryQueue = current.catch(() => undefined);
  return current;
}

// 注册表路径:main.mjs 启动时注入 desktopPaths.persistent.mcpServersRegistryPath;
// 未注入时(独立调用/旧路径)按 store.mjs 同款默认派生。
let injectedRegistryPath = null;

export function setMcpServersRegistryPath(filePath) {
  injectedRegistryPath = String(filePath ?? "").trim() || null;
}

export function _resetMcpServersRegistryPath() {
  injectedRegistryPath = null;
}

export function mcpServersRegistryPath() {
  if (injectedRegistryPath) return injectedRegistryPath;
  return path.join(mobileworkRoot(os.homedir()), REGISTRY_BASENAME);
}

export function mcpServersAbsorbBackupPath() {
  return path.join(path.dirname(mcpServersRegistryPath()), ABSORB_BACKUP_BASENAME);
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function stringSet(value) {
  return Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];
}

// ---------------------------------------------------------------------------
// Secrets 映射:只加密 secrets 记录的每个 value(mapModelSecrets 同款)。
// 引擎体与 custom 定义不加密(见文件头注释)。
// ---------------------------------------------------------------------------

function mapMcpServerSecrets(entry, fn) {
  if (!isRecord(entry?.secrets)) return entry;
  const secrets = {};
  for (const [key, value] of Object.entries(entry.secrets)) {
    secrets[key] = typeof value === "string" ? fn(value) : value;
  }
  return { ...entry, secrets };
}

// ---------------------------------------------------------------------------
// 读取/规范化
// ---------------------------------------------------------------------------

/**
 * @typedef {{
 *   _schema?: number,
 *   servers: Record<string, { updatedAt?: number, server?: Record<string, unknown>, secrets?: Record<string, unknown>, custom?: Record<string, unknown>, baseSettings?: Record<string, unknown>, sourceWorkspaceId?: string }>,
 *   workspaceOverrides: Record<string, { disabled: string[] }>,
 *   projectionLedger: Record<string, { keys: string[] }>,
 * }} McpRegistry
 */

/** @returns {McpRegistry} */
function emptyRegistry() {
  return { _schema: REGISTRY_SCHEMA, servers: {}, workspaceOverrides: {}, projectionLedger: {} };
}

/** @param {unknown} raw @returns {McpRegistry | null} */
function normalizeRegistry(raw) {
  if (!isRecord(raw)) return null;
  /** @type {McpRegistry["servers"]} */
  const servers = {};
  if (isRecord(raw.servers)) {
    for (const [name, value] of Object.entries(raw.servers)) {
      if (!isRecord(value)) continue;
      const entry = { updatedAt: typeof value.updatedAt === "number" ? value.updatedAt : 0 };
      if (isRecord(value.server)) entry.server = value.server;
      if (isRecord(value.secrets)) entry.secrets = value.secrets;
      if (isRecord(value.custom)) entry.custom = value.custom;
      if (isRecord(value.baseSettings)) entry.baseSettings = value.baseSettings;
      if (typeof value.sourceWorkspaceId === "string" && value.sourceWorkspaceId) {
        entry.sourceWorkspaceId = value.sourceWorkspaceId;
      }
      // 无 server 体的纯 meta 条目合法(hook 先落 meta、注册随后),但注入时跳过。
      servers[name] = entry;
    }
  }
  /** @type {McpRegistry["workspaceOverrides"]} */
  const workspaceOverrides = {};
  if (isRecord(raw.workspaceOverrides)) {
    for (const [workspaceId, value] of Object.entries(raw.workspaceOverrides)) {
      const disabled = stringSet(isRecord(value) ? value.disabled : undefined);
      if (disabled.length > 0) workspaceOverrides[workspaceId] = { disabled };
    }
  }
  // 投影台账:每个工作区上一轮投影写入的 mcp 键(所有权判据,防止删除后
  // 残留与用户手工条目混淆)。
  /** @type {McpRegistry["projectionLedger"]} */
  const projectionLedger = {};
  if (isRecord(raw.projectionLedger)) {
    for (const [workspaceId, value] of Object.entries(raw.projectionLedger)) {
      const keys = stringSet(isRecord(value) ? value.keys : undefined);
      if (keys.length > 0) projectionLedger[workspaceId] = { keys };
    }
  }
  return { _schema: REGISTRY_SCHEMA, servers, workspaceOverrides, projectionLedger };
}

/**
 * 权威读取:文件损坏(JSON 解析失败/结构不合法)必须抛错,绝不静默当空——
 * 否则下一次保存会把损坏文件固化成空注册表,用户工具整组消失
 * (readPersistedModels 同款教训,store.mjs)。
 */
export async function readMcpServersRegistry() {
  const file = mcpServersRegistryPath();
  if (!existsSync(file)) return emptyRegistry();
  let parsed;
  try {
    parsed = JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    throw createMobileWorkConnectorError("mcpConfigReadFailed", `注册表解析失败:${file}`, {
      causeCode: "mcp-registry-corrupt",
      cause: error,
    });
  }
  const normalized = normalizeRegistry(parsed);
  if (!normalized) {
    throw createMobileWorkConnectorError("mcpConfigReadFailed", `注册表结构不合法:${file}`, {
      causeCode: "mcp-registry-corrupt",
    });
  }
  return normalized;
}

/**
 * @typedef {{ log?: (message: string) => void, warn?: (message: string) => void }} McpLogger
 */

/**
 * fail-open 读取:仅供注入/收编侧使用——注册表损坏不应阻断引擎启动或下次
 * 启动的收编重试;修复路径走设置页(store 读侧会如实报 MW106050012)。
 */
/** @param {McpLogger} [logger] */
export async function readMcpServersRegistrySafe(logger = console) {
  try {
    return await readMcpServersRegistry();
  } catch (error) {
    logger?.warn?.(`[mcp-servers] registry unreadable, proceeding empty: ${error?.message}`);
    return emptyRegistry();
  }
}

async function writeMcpServersRegistry(registry) {
  const file = mcpServersRegistryPath();
  const payload = { _schema: REGISTRY_SCHEMA, ...registry };
  delete payload.revision;
  await writeFileAtomic(file, `${JSON.stringify(payload, null, 2)}\n`);
}

/** revision:对逻辑内容(servers 体 + overrides)规范化排序后取摘要,
 * 与 secrets 明文无关(密钥轮换不动版本)、与字段书写顺序无关。 */
export function computeMcpServersRevision(registry) {
  const normalized = {
    servers: Object.entries(registry?.servers ?? {})
      .map(([name, entry]) => [name, {
        server: isRecord(entry?.server) ? entry.server : null,
        enabled: isRecord(entry?.server) ? entry.server.enabled !== false : null,
        custom: isRecord(entry?.custom) ? entry.custom : null,
        baseSettings: isRecord(entry?.baseSettings) ? entry.baseSettings : null,
      }])
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    workspaceOverrides: Object.entries(registry?.workspaceOverrides ?? {})
      .map(([id, value]) => [id, { disabled: stringSet(value?.disabled).slice().sort() }])
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  };
  return digestValue(normalized);
}

/** 解密态列表(mcp:list)。secrets 解密供渲染层回显/重连插值。 */
export async function listMcpServers() {
  const registry = await readMcpServersRegistry();
  const servers = {};
  for (const [name, entry] of Object.entries(registry.servers)) {
    servers[name] = mapMcpServerSecrets(entry, decryptSecret);
  }
  return {
    servers,
    workspaceOverrides: registry.workspaceOverrides,
    revision: computeMcpServersRevision(registry),
  };
}

/**
 * 注入视图(纯函数):给定注册表与工作区 id,产出引擎 mcp 段形状
 * `{ [name]: {...server, enabled: effective} }`。条目**保留**而不按开关过滤——
 * opencode 对 `enabled:false` 的处理路径与今天 jsonc 写 false 完全一致。
 * 禁用语义 = 注入 `enabled:false`,让引擎侧行为可预测、可随时翻回。
 */
export function injectableMcpServers(registry, workspaceId) {
  const disabled = new Set(
    stringSet(registry?.workspaceOverrides?.[String(workspaceId ?? "")]?.disabled),
  );
  const out = {};
  for (const [name, entry] of Object.entries(registry?.servers ?? {})) {
    if (!isRecord(entry?.server)) continue; // 纯 meta 条目不注入
    const effective = entry.server.enabled !== false && !disabled.has(name);
    out[name] = { ...entry.server, enabled: effective };
  }
  return out;
}

// ---------------------------------------------------------------------------
// 变更操作(全部经 enqueueMcpRegistryMutation 串行执行)
// ---------------------------------------------------------------------------

/**
 * @param {(registry: McpRegistry) => { changed: boolean } | Promise<{ changed: boolean }>} mutator
 * @returns {Promise<{ changed: boolean }>}
 */
async function mutateRegistry(mutator) {
  return enqueueMcpRegistryMutation(async () => {
    const registry = await readMcpServersRegistry(); // fail-closed:损坏拒绝写
    const result = await mutator(registry);
    if (result?.changed) {
      await writeMcpServersRegistry(registry);
      const readback = normalizeRegistry(
        JSON.parse(await readFile(mcpServersRegistryPath(), "utf8")),
      );
      if (!readback) throw createMobileWorkConnectorError("mcpConfigWriteFailed", "注册表写后读回不合法");
    }
    return result;
  });
}

/**
 * 注册/更新一个工具(server 为 resolveSignedMcpServer 产物,签名型已是
 * loopback url)。enabled 语义随传入 server.enabled:连接 true / 断开 false
 * (定义保留)——与旧「断开=重注册 enabled:false」逐字对齐。
 *
 * @param {string} name
 * @param {{ server?: Record<string, unknown>, secrets?: Record<string, unknown>, custom?: Record<string, unknown>, baseSettings?: Record<string, unknown>, sourceWorkspaceId?: string | null }} entry
 */
export async function upsertMcpServer(name, { server, secrets, custom, baseSettings, sourceWorkspaceId }) {
  if (!name) return { ok: false, error: "缺少工具名" };
  if (!isRecord(server)) return { ok: false, error: "缺少服务器定义" };
  const result = await mutateRegistry((registry) => {
    const prev = registry.servers[name] ?? {};
    const next = { ...prev, server, updatedAt: Date.now() };
    if (secrets !== undefined) next.secrets = isRecord(secrets)
      ? Object.fromEntries(Object.entries(secrets).map(([k, v]) => [k, encryptSecret(String(v))]))
      : undefined;
    if (custom !== undefined) next.custom = isRecord(custom) ? custom : undefined;
    if (baseSettings !== undefined) next.baseSettings = isRecord(baseSettings) ? baseSettings : undefined;
    if (sourceWorkspaceId) next.sourceWorkspaceId = sourceWorkspaceId;
    registry.servers[name] = next;
    return { changed: true };
  });
  await scheduleWorkspaceSync();
  return { ok: true, path: mcpServersRegistryPath(), ...result };
}
/**
 * @param {string} name
 * @param {{ secrets?: Record<string, unknown>, custom?: Record<string, unknown>, baseSettings?: Record<string, unknown> }} meta
 */
export async function saveConnectorMeta(name, { secrets, custom, baseSettings }) {
  if (!name) return { ok: false, error: "缺少工具名" };
  await mutateRegistry((registry) => {
    const prev = registry.servers[name];
    // 尚未注册时也允许先落 meta(hook 在 register 之前 setKey);upsert 会保留。
    const next = { ...prev, updatedAt: Date.now() };
    if (secrets !== undefined && isRecord(secrets)) {
      next.secrets = Object.fromEntries(
        Object.entries(secrets).map(([k, v]) => [k, encryptSecret(String(v))]),
      );
    }
    if (custom !== undefined) next.custom = isRecord(custom) ? custom : undefined;
    if (baseSettings !== undefined) next.baseSettings = isRecord(baseSettings) ? baseSettings : undefined;
    registry.servers[name] = next;
    return { changed: true };
  });
  await scheduleWorkspaceSync();
  return { ok: true, path: mcpServersRegistryPath() };
}

/** hook 写透:只更新 secrets/custom/baseSettings,不动 server 体(注册由
 * engine:registerConnector 承担)。渲染层防「B 区无密钥重连覆盖全局」的关键。 */

/** 全局删除:删条目 + 清所有 workspaceOverrides 中该 name 的禁用记录
 * (防孤儿;否则同名重建会捡到旧的停用状态)。 */
export async function removeMcpServer(name) {
  if (!name) return { ok: false, error: "缺少工具名" };
  let requiresReload = false;
  await mutateRegistry((registry) => {
    if (!(name in registry.servers)) return { changed: false };
    // 与引擎投影一致：仅 custom 的未连接工具不进入引擎配置，删除无需重载。
    // 曾连接后关闭的工具仍有 server（enabled:false），删除仍需刷新运行配置。
    requiresReload = isRecord(registry.servers[name].server);
    delete registry.servers[name];
    for (const workspaceId of Object.keys(registry.workspaceOverrides)) {
      const disabled = stringSet(registry.workspaceOverrides[workspaceId].disabled)
        .filter((item) => item !== name);
      if (disabled.length > 0) registry.workspaceOverrides[workspaceId] = { disabled };
      else delete registry.workspaceOverrides[workspaceId];
    }
    return { changed: true };
  });
  await scheduleWorkspaceSync();
  return { ok: true, path: mcpServersRegistryPath(), requiresReload };
}

/** 每工作区开关:只动 overrides 段,与全局连接态正交。 */
export async function setWorkspaceEnabled(name, workspaceId, enabled) {
  if (!name) return { ok: false, error: "缺少工具名" };
  if (!workspaceId) return { ok: false, error: "缺少工作区" };
  await mutateRegistry((registry) => {
    const overrides = registry.workspaceOverrides;
    const disabled = new Set(stringSet(overrides[workspaceId]?.disabled));
    if (enabled) disabled.delete(name);
    else disabled.add(name);
    if (disabled.size > 0) overrides[workspaceId] = { disabled: [...disabled] };
    else delete overrides[workspaceId];
    return { changed: true };
  });
  await scheduleWorkspaceSync();
  return { ok: true, path: mcpServersRegistryPath() };
}

// ---------------------------------------------------------------------------
// workspace id 解析(server.json 唯一权威;id 缺失按 stableWorkspaceId 派生)
// ---------------------------------------------------------------------------

function normalizeFsPath(value) {
  return path.resolve(String(value ?? "")).toLowerCase();
}

export async function resolveWorkspaceIdByPath(serverConfigPath, projectDir) {
  const target = normalizeFsPath(projectDir);
  if (!target) return null;
  try {
    const raw = JSON.parse(await readFile(serverConfigPath, "utf8"));
    const workspaces = Array.isArray(raw?.workspaces) ? raw.workspaces : [];
    for (const workspace of workspaces) {
      if (!isRecord(workspace)) continue;
      const workspacePath = String(workspace.path ?? "").trim();
      if (!workspacePath || normalizeFsPath(workspacePath) !== target) continue;
      const id = String(workspace.id ?? "").trim();
      return id || stableWorkspaceId(workspacePath);
    }
    // server.json 尚未登记此目录(例如刚创建未激活):派生稳定 id,
    // 与 server 侧 stableWorkspaceId 的登记行为收敛到同一值。
    return stableWorkspaceId(projectDir);
  } catch {
    return stableWorkspaceId(projectDir);
  }
}

// ---------------------------------------------------------------------------
// 工作区投影:注册表 → 各工作区 .opencode/opencode.jsonc 的 mcp 段
//
// 为什么必须投影、不能经 MOBILE_CODER_CONFIG_CONTENT 注入:CONTENT 是引擎 spawn
// 时的快照,/instance/dispose 重读的是 MOBILE_CODER_CONFIG 文件与逐目录 jsonc,
// 不重算 CONTENT——放 CONTENT 会把注册表钉死在 boot 时刻,运行中连接的工具
// reload 也进不了引擎(与 provider 刻意不进 CONTENT 同理,见
// managed-opencode-config.ts 头注)。jsonc 是活文件,投影 + reload 即生效。
// ---------------------------------------------------------------------------

/** 工作区列表提供者:main.mjs 装配(注入 server.json 在册本地工作区路径的
 * listRegisteredLocalWorkspacePaths),避免本模块依赖 workspace-store 造成循环。
 * 未装配时变更只写注册表、不投影(测试场景)。 */
let workspaceListProvider = async () => [];

export function setMcpServersWorkspaceListProvider(provider) {
  workspaceListProvider = typeof provider === "function" ? provider : (async () => []);
}

/**
 * 把不在注册表里的 jsonc mcp 条目收编进注册表(含用户手工添加——注册表是
 * 唯一事实源,任何出现在工作区 jsonc 的 mcp 都归它管理)。返回是否新增。
 */
function absorbEntryIntoRegistry(registry, name, server, sourceWorkspaceId) {
  const prev = registry.servers[name];
  const prevServer = isRecord(prev?.server) ? prev.server : null;
  if (prevServer && countDefinedFields(server) <= countDefinedFields(prevServer)) {
    return false; // 已有更完整定义:保留,不覆盖
  }
  registry.servers[name] = {
    ...prev,
    server,
    updatedAt: Date.now(),
    ...(sourceWorkspaceId ? { sourceWorkspaceId } : {}),
  };
  return true;
}

/**
 * 投影单个工作区:mcp 段 = { 用户手工条目(非本投影产物), ...注册表 effective }。
 *
 * 所有权判据用投影台账 projectionLedger[wsId](上次投影写入的键):
 * - 台账里的键 = 投影产物 → 本次以注册表 effective 为准(删除/改名即清除);
 * - 不在台账的键 = 用户手工添加(或启动 absorb 前的存量,已由 absorb 收编)→ 保留,
 *   下次启动 absorb 将其收编进注册表。没有台账,「删除后的残留」和「手工新条目」
 * 无法区分——纯全量替换会误删手工工具,纯增量则删除永远复活。
 */
async function projectMcpServersToWorkspace({ registry, workspacePath, serverConfigPath, logger }) {
  const file = mobileworkConfigPath(workspacePath);
  let originalText;
  try {
    originalText = await readFile(file, "utf8");
  } catch {
    // 文件不存在:按 ensureMobileworkConfig 语义先创建默认模板(补 agent.ask),
    // 投影才能落进引擎逐目录读取的活文件——跳过会让"新建工作区/从未打开过的
    // 工作区"永远拿不到工具。
    const effectiveProbe = Object.keys(registry.servers).length;
    if (effectiveProbe === 0) return { ok: true, changed: false, reason: "missing" };
    try {
      await ensureMobileworkConfig(workspacePath);
      originalText = await readFile(file, "utf8");
    } catch (error) {
      logger?.warn?.(`[mcp-servers] projection cannot ensure config: ${error?.message}`);
      return { ok: true, changed: false, reason: "missing" };
    }
  }
  const workspaceId = await resolveWorkspaceIdByPath(serverConfigPath, workspacePath);
  const effective = injectableMcpServers(registry, workspaceId);
  const ledger = new Set(stringSet(registry.projectionLedger?.[workspaceId]?.keys));

  const formattingOptions = { insertSpaces: true, tabSize: 2 };
  const existingMcp = parseJsonc(originalText)?.mcp;
  const mcpKeys = isRecord(existingMcp) ? Object.keys(existingMcp) : [];
  const keep = mcpKeys.filter((name) => !ledger.has(name) && !(name in effective));

  let nextText = originalText;
  for (const stale of [...ledger].filter((name) => !(name in effective))) {
    // 上一轮投影写入、本轮注册表已没有(删除/改名)→ 清除残留。
    nextText = applyEdits(nextText, modify(nextText, ["mcp", stale], undefined, { formattingOptions }));
  }
  for (const [name, entry] of Object.entries(effective)) {
    nextText = applyEdits(nextText, modify(nextText, ["mcp", name], entry, { formattingOptions }));
  }
  const expectedKeys = [...new Set([...keep, ...Object.keys(effective)])];
  if (expectedKeys.length === 0 && mcpKeys.length > 0) {
    nextText = applyEdits(nextText, modify(nextText, ["mcp"], undefined, { formattingOptions }));
  }
  if (nextText === originalText) return { ok: true, changed: false };

  await writeFileAtomic(file, nextText);
  const readbackMcp = parseJsonc(await readFile(file, "utf8"))?.mcp;
  const mismatch = expectedKeys.some((name) => !isRecord(readbackMcp) || !(name in readbackMcp))
    || Object.keys(effective).some(
      (name) => JSON.stringify(readbackMcp?.[name]) !== JSON.stringify(effective[name]),
    )
    || mcpKeys.some((name) => !expectedKeys.includes(name) && isRecord(readbackMcp) && name in readbackMcp);
  if (mismatch) {
    await writeFileAtomic(file, originalText); // readback 失败:回滚原文,下轮重试
    logger?.warn?.(`[mcp-servers] projection readback mismatch, rolled back: ${file}`);
    return { ok: false, changed: false, reason: "readback-mismatch" };
  }
  return { ok: true, changed: true, ledgerKeys: Object.keys(effective) };
}

/**
 * 全量同步(投影):注册表 → 各工作区 jsonc 的 mcp 段,带投影台账(所有权判据
 * 见 projectMcpServersToWorkspace)。不做反向收编——收编若放这里,删除后的
 * jsonc 残留会被当成新条目收编复活;未知条目的收编只在启动 absorb 一次性做。
 * 注册表读侧 fail-open(损坏不阻断);幂等(jsonc mcp = 投影 → noop)。
 *
 * @param {{ workspacePaths?: string[], serverConfigPath?: string, logger?: McpLogger }} [options]
 */
export async function syncMcpServersToWorkspaces({ workspacePaths = [], serverConfigPath, logger = console } = {}) {
  const registry = await readMcpServersRegistrySafe(logger);
  const results = [];
  let ledgerChanged = false;
  for (const workspacePath of workspacePaths ?? []) {
    try {
      const projected = await projectMcpServersToWorkspace({ registry, workspacePath, serverConfigPath, logger });
      results.push({ path: workspacePath, ...projected });
      const workspaceId = await resolveWorkspaceIdByPath(serverConfigPath, workspacePath);
      if (workspaceId && projected.changed) {
        registry.projectionLedger = {
          ...registry.projectionLedger,
          [workspaceId]: { keys: projected.ledgerKeys ?? [] },
        };
        ledgerChanged = true;
      }
    } catch (error) {
      results.push({ path: workspacePath, ok: false, changed: false, error: error?.message ?? String(error) });
    }
  }
  if (ledgerChanged) {
    await writeMcpServersRegistry(registry);
  }
  return { workspaces: results };
}

/** 变更后同步:在变更 mutation 完成、队列空出后独立入队(不嵌套)。 */
async function scheduleWorkspaceSync() {
  const workspacePaths = await Promise.resolve(workspaceListProvider()).catch(() => []);
  if (!Array.isArray(workspacePaths) || workspacePaths.length === 0) return;
  await enqueueMcpRegistryMutation(() =>
    syncMcpServersToWorkspaces({
      workspacePaths,
      serverConfigPath: process.env.MOBILEWORK_SERVER_CONFIG ?? "",
    }),
  );
}

// ---------------------------------------------------------------------------
// 存量收编:工作区 jsonc mcp 段 + 账号 overlay → 全局注册表
// ---------------------------------------------------------------------------

function countDefinedFields(server) {
  return Object.values(server ?? {}).filter(
    (value) => value !== undefined && value !== null && value !== "",
  ).length;
}

async function readWorkspaceMcpSection(workspacePath) {
  const file = mobileworkConfigPath(workspacePath);
  let text;
  try {
    text = await readFile(file, "utf8");
  } catch {
    return null;
  }
  const parsed = parseJsonc(text);
  const mcp = isRecord(parsed) ? parsed.mcp : undefined;
  if (!isRecord(mcp) || Object.keys(mcp).length === 0) return null;
  return mcp;
}

async function collectOverlayMeta(overlayRoots, logger) {
  // overlay 布局:<root>/<accountId>/connectors/registry/<workspaceId>.json,
  // 条目 { connected, lifecycleState, secrets, custom, baseSettings }。
  const meta = new Map(); // name → { secrets, custom, baseSettings, connectedAny, mtimeMs }
  for (const root of overlayRoots ?? []) {
    let accountDirs = [];
    try {
      accountDirs = await readdir(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const accountDir of accountDirs) {
      if (!accountDir.isDirectory()) continue;
      const registryDir = path.join(root, accountDir.name, "connectors", "registry");
      let files = [];
      try {
        files = await readdir(registryDir);
      } catch {
        continue;
      }
      for (const file of files.filter((f) => f.endsWith(".json"))) {
        const full = path.join(registryDir, file);
        let mtimeMs = 0;
        let parsed;
        try {
          ({ mtimeMs } = await stat(full));
          parsed = JSON.parse(await readFile(full, "utf8"));
        } catch {
          continue;
        }
        if (!isRecord(parsed)) continue;
        for (const [name, value] of Object.entries(parsed)) {
          if (!isRecord(value)) continue;
          const prev = meta.get(name);
          const newer = !prev || mtimeMs >= prev.mtimeMs;
          meta.set(name, {
            secrets: newer && isRecord(value.secrets) && Object.keys(value.secrets).length > 0
              ? value.secrets
              : prev?.secrets,
            custom: newer && isRecord(value.custom) && Object.keys(value.custom).length > 0
              ? value.custom
              : prev?.custom,
            baseSettings: newer && isRecord(value.baseSettings)
              ? value.baseSettings
              : prev?.baseSettings,
            connectedAny: Boolean(prev?.connectedAny || value.connected === true),
            mtimeMs: Math.max(mtimeMs, prev?.mtimeMs ?? 0),
          });
        }
      }
    }
  }
  return meta;
}

async function writeAbsorbBackup(workspacesWithMcp, logger) {
  const backupPath = mcpServersAbsorbBackupPath();
  let existing = {};
  if (existsSync(backupPath)) {
    try {
      existing = JSON.parse(await readFile(backupPath, "utf8"));
    } catch {
      logger?.warn?.(`[mcp-servers] absorb backup unreadable, rewriting: ${backupPath}`);
    }
  }
  for (const { workspacePath, mcp } of workspacesWithMcp) {
    existing[workspacePath] = mcp; // 同路径多次收编保留最新原文
  }
  await writeFileAtomic(backupPath, `${JSON.stringify(existing, null, 2)}\n`);
}

async function stripWorkspaceMcpSection(workspacePath, names, logger) {
  const file = mobileworkConfigPath(workspacePath);
  const originalText = await readFile(file, "utf8");
  const formattingOptions = { insertSpaces: true, tabSize: 2 };
  const parsed = parseJsonc(originalText);
  if (!isRecord(parsed) || !isRecord(parsed.mcp)) return { ok: true, changed: false };
  const remaining = Object.keys(parsed.mcp).filter((name) => !names.includes(name));
  let nextText = originalText;
  if (remaining.length === 0) {
    nextText = applyEdits(nextText, modify(nextText, ["mcp"], undefined, { formattingOptions }));
  } else {
    for (const name of names) {
      nextText = applyEdits(nextText, modify(nextText, ["mcp", name], undefined, { formattingOptions }));
    }
  }
  await writeFileAtomic(file, nextText);
  const readback = parseJsonc(await readFile(file, "utf8"));
  const readbackMcp = isRecord(readback) ? readback.mcp : undefined;
  const lingering = names.some((name) => isRecord(readbackMcp) && name in readbackMcp);
  if (!isRecord(readback) || lingering) {
    await writeFileAtomic(file, originalText); // readback 校验失败:回滚原文,下轮重试
    return { ok: false, changed: false, reason: "readback-mismatch" };
  }
  return { ok: true, changed: true, removedMcpBlock: remaining.length === 0 };
}

/**
 * 启动收编(main.mjs 建窗后台链,startMcpProxy 之后调用):
 * 工作区 jsonc mcp 段 + overlay meta → 注册表,然后删除 jsonc 条目。
 * 幂等:二次执行 jsonc 已无 mcp 段、注册表已含条目 → 全 noop。
 * 失败不抛:逐工作区记录结果,下轮启动重试(与模型 workspaceCleanup 同构)。
 *
 * @param {{ workspacePaths?: string[], overlayRoots?: string[], serverConfigPath?: string, logger?: McpLogger }} [options]
 */
export async function absorbLegacyWorkspaceMcp({
  workspacePaths = [],
  overlayRoots = [],
  serverConfigPath,
  logger = console,
} = {}) {
  const registry = await readMcpServersRegistrySafe(logger);
  const workspacesWithMcp = [];
  for (const workspacePath of workspacePaths ?? []) {
    try {
      const mcp = await readWorkspaceMcpSection(workspacePath);
      if (mcp) workspacesWithMcp.push({ workspacePath, mcp });
    } catch (error) {
      logger?.warn?.(`[mcp-servers] absorb read failed for ${workspacePath}: ${error?.message}`);
    }
  }
  const overlayMeta = await collectOverlayMeta(overlayRoots, logger);
  const absorbedNames = [];
  const droppedDiffs = [];

  // 收编冲突保留定义更完整者(sync 的 absorbEntryIntoRegistry 同款策略);
  // 落差逐条记录可见。
  const mergeEntry = (name, server, sourceWorkspaceId) => {
    const prev = registry.servers[name];
    const prevServer = isRecord(prev?.server) ? prev.server : null;
    const adopted = absorbEntryIntoRegistry(registry, name, server, sourceWorkspaceId);
    if (prevServer && digestValue(server) !== digestValue(prevServer)) {
      droppedDiffs.push({ name, kept: adopted ? "workspace" : "registry", dropped: adopted ? "registry" : "workspace" });
    }
    return adopted;
  };

  for (const { workspacePath, mcp } of workspacesWithMcp) {
    const workspaceId = await resolveWorkspaceIdByPath(serverConfigPath, workspacePath);
    for (const [name, server] of Object.entries(mcp)) {
      if (!isRecord(server)) continue;
      if (mergeEntry(name, server, workspaceId)) absorbedNames.push(name);
    }
  }

  // overlay meta(custom/secrets/baseSettings)上移;任一工作区曾 connected
  // → 全局连接态 true(jsonc 收编定义未显式 false 时)。
  let metaChanged = false;
  for (const [name, meta] of overlayMeta) {
    const entry = registry.servers[name];
    if (!entry) {
      // 注册表与 jsonc 都没有的 overlay 条目(例如旧"删除"残留)不凭空造条目。
      continue;
    }
    if (meta.custom && !entry.custom) { entry.custom = meta.custom; metaChanged = true; }
    if (meta.baseSettings && !entry.baseSettings) { entry.baseSettings = meta.baseSettings; metaChanged = true; }
    if (meta.secrets && !entry.secrets) {
      entry.secrets = Object.fromEntries(
        Object.entries(meta.secrets).map(([k, v]) => [k, encryptSecret(String(v))]),
      );
      metaChanged = true;
    }
    if (meta.connectedAny && isRecord(entry.server) && entry.server.enabled === undefined) {
      entry.server = { ...entry.server, enabled: true };
      metaChanged = true;
    }
  }

  if (workspacesWithMcp.length > 0) {
    await writeAbsorbBackup(workspacesWithMcp, logger);
  }
  if (absorbedNames.length > 0 || metaChanged) {
    await writeMcpServersRegistry(registry);
  }

  const workspaces = [];
  const allNames = [
    ...new Set(workspacesWithMcp.flatMap(({ mcp }) => Object.keys(mcp))),
  ];
  for (const { workspacePath, mcp } of workspacesWithMcp) {
    const names = Object.keys(mcp).filter((name) => isRecord(mcp[name]));
    try {
      const stripped = await stripWorkspaceMcpSection(workspacePath, names, logger);
      workspaces.push({ path: workspacePath, ...stripped, removed: names });
    } catch (error) {
      workspaces.push({
        path: workspacePath,
        ok: false,
        changed: false,
        removed: names,
        error: error?.message ?? String(error),
      });
    }
  }
  if (allNames.length > 0) {
    logger?.log?.(
      `[mcp-servers] absorb: ${allNames.length} entries → registry; ` +
      `${workspaces.filter((w) => w.ok).length}/${workspaces.length} workspaces cleaned`,
    );
  }
  for (const diff of droppedDiffs) {
    logger?.warn?.(
      `[mcp-servers] absorb conflict on "${diff.name}": kept ${diff.kept}, dropped ${diff.dropped}`,
    );
  }
  return { absorbedNames, droppedDiffs, workspaces };
}
