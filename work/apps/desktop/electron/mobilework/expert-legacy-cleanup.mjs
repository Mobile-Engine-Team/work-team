// 工作区 legacy 残留清理（专家统一存储 Phase 3，PRD §5.4/§9）。
//
// 投影时代（Phase 1/2 之前）会在每个工作区留下三类残留：
//
//   1. `<ws>/.mobilework-engine/asset-preset-installations.json` —— 资产安装收据台账
//   2. `<ws>/.mobilework-engine/my-expert-projections.json`    —— personal 投影所有权台账
//   3. 台账能证明的 `.opencode/agents/` 受管 copy，以及历史 merge 进工作区
//      config 的 `agent.*` / projection 键
//
// 统一存储之后这些都是死残留：真相源在 `~/.mobilework/experts/`，agents 走全局池。
// 本模块逐工作区清理，原则：
//
//   - 只删台账能证明是受管的文件/键；现文件 digest 与台账不符说明用户动过，保留。
//   - 两份台账都没有的工作区完全不碰 `.opencode/agents/`。
//   - config 清理走 jsonc 逐 key modify + 写后 readback + 失败回滚
//     （范式同 model-projection.mjs cleanupLegacyWorkspaceProviders）。
//   - `.mobilework-engine/expert-meta.json`（上报的 agentId → assetId 映射）先
//     并进全局 `~/.mobilework/experts/expert-meta.json` 再删——映射本就是全局
//     事实（agent 发布到扁平全局池、安装期查重保证 agentId 唯一），逐工作区
//     存本身就是同一事实的 N 份拷贝。并完之后 `.mobilework-engine/` 空了就 rmdir。
//   - 幂等：二次运行全部 noop。
//
// 另删共享技能目录的投影台账 `~/.mobilework/skills/.mobilework-expert-projections.json`。

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, readdir, readFile, rm, rmdir } from "node:fs/promises";
import path from "node:path";

import { applyEdits, modify, parse as parseJsonc } from "jsonc-parser";

import {
  EXPERT_META_FILE,
  mobileworkConfigCandidates,
  mobileworkExpertMetaPath,
  mobileworkSkillsDir,
} from "@openwork/mobilework-paths";
import { writeFileDurable } from "./atomic-write.mjs";

const ENGINE_DIR_NAME = ".mobilework-engine";
const RECEIPT_LEDGER_NAME = "asset-preset-installations.json";
const PROJECTION_LEDGER_NAME = "my-expert-projections.json";
const SHARED_LEDGER_NAME = ".mobilework-expert-projections.json";
const WORKSPACE_AGENTS_DIR = path.join(".opencode", "agents");

function isRecord(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function digestValue(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

async function hashFile(file) {
  return createHash("sha256").update(await readFile(file)).digest("hex");
}

/** 原子写（落盘安全）：委托 writeFileDurable（与各 expert/model 模块同款）。 */
async function writeFileAtomic(file, content) {
  await writeFileDurable(file, content);
}

/** 三态读台账：不存在静默；损坏告警（含路径）后按「没有」处理，不阻断清理。 */
async function readLedger(filePath, workspacePath) {
  let raw;
  try {
    raw = await readFile(filePath, "utf8");
  } catch {
    return { state: "missing", value: null };
  }
  try {
    const value = JSON.parse(raw);
    return isRecord(value) ? { state: "ok", value } : { state: "corrupt", value: null };
  } catch {
    return { state: "corrupt", value: null };
  }
}

function parseJsoncObject(content) {
  const errors = [];
  const value = parseJsonc(content, errors, { allowTrailingComma: true });
  if (errors.length > 0) return null;
  return isRecord(value) ? value : {};
}

/** 台账收集到的待删项。 */
function emptyRemovalPlan() {
  return {
    // 受管 agent 文件：绝对路径 → 台账记录过的 digest 集合（任一匹配即可删）。
    agentFiles: new Map(),
    // config 对象键：section → Set(key)。
    objectKeys: new Map(),
    // config 列表项：section → Set(item)。
    listItems: new Map(),
    // config 标量 section（整段即一个标量值）：Set(section)。
    scalarSections: new Set(),
  };
}

function addObjectKey(plan, section, key) {
  if (!plan.objectKeys.has(section)) plan.objectKeys.set(section, new Set());
  plan.objectKeys.get(section).add(key);
}

function addListItem(plan, section, item) {
  if (!plan.listItems.has(section)) plan.listItems.set(section, new Set());
  plan.listItems.get(section).add(item);
}

function addAgentFile(plan, absolutePath, digest) {
  if (!plan.agentFiles.has(absolutePath)) plan.agentFiles.set(absolutePath, new Set());
  if (digest) plan.agentFiles.get(absolutePath).add(digest);
}

/** 台账里的相对路径 → 绝对路径；越出 agentsDir 的一律拒绝（台账可被手改）。 */
function resolveManagedAgentPath(workspacePath, relativePath) {
  const normalized = relativePath.split("/").join(path.sep);
  const agentsRoot = path.resolve(workspacePath, WORKSPACE_AGENTS_DIR);
  const absolute = path.resolve(workspacePath, normalized);
  return absolute.startsWith(`${agentsRoot}${path.sep}`) ? absolute : null;
}

/** 资产收据台账：agents → 受管文件；configAgents → config 的 `agent.<id>` 键。 */
function collectReceiptLedger(workspacePath, ledger, plan) {
  const installations = isRecord(ledger?.installations) ? ledger.installations : {};
  for (const installation of Object.values(installations)) {
    for (const agent of Array.isArray(installation?.agents) ? installation.agents : []) {
      const relativePath = text(agent?.relativePath);
      if (!relativePath) continue;
      const absolute = resolveManagedAgentPath(
        workspacePath,
        path.join(WORKSPACE_AGENTS_DIR, relativePath),
      );
      if (absolute) addAgentFile(plan, absolute, text(agent?.digest));
    }
    for (const configAgent of Array.isArray(installation?.configAgents) ? installation.configAgents : []) {
      const agentId = text(configAgent?.agentId);
      if (agentId) addObjectKey(plan, "agent", agentId);
    }
  }
}

/**
 * personal 投影台账：resources 里 `.opencode/agents/` 下的键 → 受管文件；
 * configObjects/configLists/configScalars 的 ownershipKey（`<section>/<key>`，
 * configScalars 只有 section）→ config 键。历史格式见 Phase 2 前的
 * expert-projection.mjs `configOwnershipKey`。
 */
function collectProjectionLedger(workspacePath, ledger, plan) {
  const resources = isRecord(ledger?.resources) ? ledger.resources : {};
  for (const [relative, owner] of Object.entries(resources)) {
    const normalized = relative.split("\\").join("/");
    if (!normalized.startsWith(".opencode/agents/")) continue;
    const absolute = resolveManagedAgentPath(workspacePath, normalized);
    if (absolute) addAgentFile(plan, absolute, text(owner?.digest));
  }

  const splitOwnershipKey = (ownershipKey) => {
    const sep = ownershipKey.indexOf("/");
    if (sep <= 0) return null;
    return { section: ownershipKey.slice(0, sep), key: ownershipKey.slice(sep + 1) };
  };
  for (const ownershipKey of Object.keys(isRecord(ledger?.configObjects) ? ledger.configObjects : {})) {
    const parsed = splitOwnershipKey(ownershipKey);
    if (parsed) addObjectKey(plan, parsed.section, parsed.key);
  }
  for (const ownershipKey of Object.keys(isRecord(ledger?.configLists) ? ledger.configLists : {})) {
    const parsed = splitOwnershipKey(ownershipKey);
    if (parsed) addListItem(plan, parsed.section, parsed.key);
  }
  for (const section of Object.keys(isRecord(ledger?.configScalars) ? ledger.configScalars : {})) {
    if (section) plan.scalarSections.add(section);
  }
}

/**
 * 删受管 agent copy：仅当现文件 sha256 与台账记录的任一 digest 一致才删；
 * 不一致保留并记入 skipped（不删用户改过的文件）。
 */
async function removeManagedAgentFiles(plan) {
  const removed = [];
  const skipped = [];
  const failed = [];
  for (const [absolute, digests] of plan.agentFiles) {
    if (!existsSync(absolute)) continue;
    try {
      const actual = await hashFile(absolute);
      if (!digests.has(actual)) {
        skipped.push({ file: absolute, reason: "digest-mismatch" });
        continue;
      }
      await rm(absolute, { force: true });
      removed.push(absolute);
    } catch (error) {
      failed.push({ file: absolute, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return { removed, skipped, failed };
}

/**
 * 清理单个 config 候选文件里的受管键。
 * 数据级先算出目标状态，再按 section 逐段 modify（空块整段删），
 * 写后 readback 与目标状态摘要比对，不一致回滚原文件。
 */
async function cleanWorkspaceConfigFile(configPath, plan) {
  const noop = { ok: true, changed: false, removedKeys: [] };
  let fileStat;
  try {
    fileStat = await lstat(configPath);
  } catch (error) {
    if (error?.code === "ENOENT") return { ...noop, reason: "missing" };
    return { ok: false, changed: false, removedKeys: [], error: error?.message ?? String(error) };
  }
  if (!fileStat.isFile() || fileStat.isSymbolicLink()) return { ...noop, reason: "unsafe-file" };

  const originalText = await readFile(configPath, "utf8");
  const parsed = parseJsoncObject(originalText);
  if (parsed === null) return { ok: false, changed: false, removedKeys: [], reason: "corrupt-config" };

  // 数据级目标状态：标量整段删；对象键删除后空块整段删；列表项过滤后空列表整段删。
  const next = structuredClone(parsed);
  const removedKeys = [];
  const touchedSections = new Set();
  for (const section of [...plan.scalarSections].sort()) {
    if (!Object.hasOwn(next, section)) continue;
    delete next[section];
    touchedSections.add(section);
    removedKeys.push(section);
  }
  for (const [section, keys] of plan.objectKeys) {
    if (plan.scalarSections.has(section)) continue;
    const target = next[section];
    if (!isRecord(target)) continue;
    const present = [...keys].filter((key) => Object.hasOwn(target, key)).sort();
    if (present.length === 0) continue;
    for (const key of present) delete target[key];
    if (Object.keys(target).length === 0) delete next[section];
    touchedSections.add(section);
    for (const key of present) removedKeys.push(`${section}/${key}`);
  }
  for (const [section, items] of plan.listItems) {
    if (plan.scalarSections.has(section)) continue;
    const target = next[section];
    if (!Array.isArray(target)) continue;
    const filtered = target.filter((item) => !(typeof item === "string" && items.has(item)));
    if (filtered.length === target.length) continue;
    if (filtered.length === 0) delete next[section];
    else next[section] = filtered;
    touchedSections.add(section);
    for (const item of target) {
      if (typeof item === "string" && items.has(item)) removedKeys.push(`${section}/${item}`);
    }
  }
  if (touchedSections.size === 0) return noop;

  let nextText = originalText;
  try {
    const formattingOptions = { insertSpaces: true, tabSize: 2 };
    for (const section of touchedSections) {
      nextText = applyEdits(
        nextText,
        modify(
          nextText,
          [section],
          Object.hasOwn(next, section) ? next[section] : undefined,
          { formattingOptions },
        ),
      );
    }
  } catch (error) {
    return { ok: false, changed: false, removedKeys: [], error: error?.message ?? String(error) };
  }
  if (nextText === originalText) return noop;

  let wrote = false;
  const rollback = async (failure) => {
    try {
      await writeFileAtomic(configPath, originalText);
      return { ok: false, changed: false, removedKeys: [], ...failure };
    } catch (rollbackError) {
      return {
        ok: false,
        changed: true,
        removedKeys,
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
    const readback = parseJsoncObject(await readFile(configPath, "utf8"));
    if (readback === null || digestValue(readback) !== digestValue(next)) {
      return rollback({ reason: "readback-mismatch" });
    }
  } catch (error) {
    const failure = { error: error?.message ?? String(error) };
    if (wrote) return rollback(failure);
    return { ok: false, changed: false, removedKeys: [], ...failure };
  }

  return { ok: true, changed: true, removedKeys };
}

/** 清理单个工作区。硬失败（config 写坏/回滚失败/agent 文件删除失败）时保留台账，留待下轮重试。 */
/** 一条上报映射行的结构校验（与 reporter.ts isExpertMeta 同口径）。 */
function isExpertMetaRow(value) {
  return isRecord(value)
    && typeof value.assetId === "string"
    && typeof value.assetName === "string"
    && typeof value.updatedAt === "number";
}

/** 读 expert-meta.json 的 experts 映射；文件缺失/损坏都返回 null（区分于「空映射」）。 */
async function readExpertMetaRows(filePath) {
  let raw;
  try {
    raw = await readFile(filePath, "utf8");
  } catch {
    return null;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || !isRecord(parsed.experts)) return null;
  const rows = {};
  for (const [agentId, row] of Object.entries(parsed.experts)) {
    if (isExpertMetaRow(row)) rows[agentId] = row;
  }
  return rows;
}

/**
 * 把 `<ws>/.mobilework-engine/expert-meta.json` 并进全局
 * `~/.mobilework/experts/expert-meta.json`，然后删掉旧文件。
 *
 * 冲突按 `updatedAt` 取新——同一 agentId 在多个工作区各注册过一次，留最后一次
 * 的资产身份即可（agentId 全局唯一，指向的必是同一资产）。
 * 旧文件损坏（无法解析）时无可迁移内容，直接删：reporter 读它同样只会降级成
 * 空映射，留着只会让 `.mobilework-engine/` 永远回收不掉。
 *
 * 只在 main 进程的启动链里跑（`modelServicesReady` 之前），逐工作区串行，因此
 * 全局文件的 read-modify-write 之间没有本模块内部的并发。
 */
async function migrateWorkspaceExpertMeta(engineDir, homeDir, result, warn) {
  const legacyPath = path.join(engineDir, EXPERT_META_FILE);
  if (!existsSync(legacyPath)) return;

  const legacyRows = await readExpertMetaRows(legacyPath);
  if (legacyRows && Object.keys(legacyRows).length > 0) {
    const globalPath = mobileworkExpertMetaPath(homeDir);
    const globalRows = (await readExpertMetaRows(globalPath)) ?? {};
    let merged = 0;
    for (const [agentId, row] of Object.entries(legacyRows)) {
      const current = globalRows[agentId];
      if (current && current.updatedAt >= row.updatedAt) continue;
      globalRows[agentId] = row;
      merged += 1;
    }
    if (merged > 0) {
      try {
        await writeFileAtomic(
          globalPath,
          `${JSON.stringify({ schemaVersion: 1, experts: globalRows }, null, 2)}\n`,
        );
        result.migratedExpertMeta = merged;
      } catch (error) {
        // 合并写失败就保留旧文件，下轮再迁——绝不先删后写。
        warn(`上报映射迁移失败：${legacyPath} → ${globalPath}（${error instanceof Error ? error.message : String(error)}）`);
        return;
      }
    }
  } else if (legacyRows === null) {
    console.warn(`[expert-legacy] ${legacyPath} 损坏，无可迁移内容，直接删除`);
  }

  try {
    await rm(legacyPath, { force: true });
    result.removedLegacyExpertMeta = true;
  } catch (error) {
    warn(`旧上报映射删除失败：${legacyPath}（${error instanceof Error ? error.message : String(error)}）`);
  }
}

async function cleanupWorkspace(workspacePath, homeDir) {
  const result = {
    path: workspacePath,
    ok: true,
    changed: false,
    removedAgentFiles: [],
    keptAgentFiles: [],
    removedConfigKeys: [],
    configFiles: [],
    removedLedgers: [],
    migratedExpertMeta: 0,
    removedLegacyExpertMeta: false,
    removedEngineDir: false,
    warnings: [],
  };
  const warn = (message) => {
    result.ok = false;
    result.warnings.push(message);
    console.warn(`[expert-legacy] ${workspacePath}: ${message}`);
  };

  const engineDir = path.join(workspacePath, ENGINE_DIR_NAME);
  const receiptPath = path.join(engineDir, RECEIPT_LEDGER_NAME);
  const projectionPath = path.join(engineDir, PROJECTION_LEDGER_NAME);
  const receipt = await readLedger(receiptPath, workspacePath);
  const projection = await readLedger(projectionPath, workspacePath);
  if (receipt.state === "corrupt") {
    console.warn(`[expert-legacy] ${receiptPath} 损坏，按无台账处理（不据此删任何文件）`);
  }
  if (projection.state === "corrupt") {
    console.warn(`[expert-legacy] ${projectionPath} 损坏，按无台账处理（不据此删任何文件）`);
  }

  const hasLedger = receipt.state === "ok" || projection.state === "ok";
  let clean = true;

  if (hasLedger) {
    const plan = emptyRemovalPlan();
    if (receipt.state === "ok") collectReceiptLedger(workspacePath, receipt.value, plan);
    if (projection.state === "ok") collectProjectionLedger(workspacePath, projection.value, plan);

    const files = await removeManagedAgentFiles(plan);
    result.removedAgentFiles = files.removed;
    result.keptAgentFiles = files.skipped;
    for (const skipped of files.skipped) {
      console.warn(`[expert-legacy] ${skipped.file} 内容与台账不符，保留（疑似用户改过）`);
    }
    for (const failure of files.failed) {
      warn(`受管 agent 文件删除失败：${failure.file}（${failure.error}）`);
      clean = false;
    }

    for (const configPath of mobileworkConfigCandidates(workspacePath)) {
      if (!existsSync(configPath)) continue;
      const cleaned = await cleanWorkspaceConfigFile(configPath, plan);
      if (!cleaned.ok) {
        warn(`config 清理失败：${configPath}（${cleaned.reason ?? cleaned.error}）`);
        clean = false;
        continue;
      }
      if (cleaned.changed) {
        result.configFiles.push(configPath);
        result.removedConfigKeys.push(...cleaned.removedKeys);
      }
    }
  }

  // 台账删除：只有本轮清理无硬失败才删——删了台账就等于放弃了「哪些是受管」
  // 的唯一证据，没清干净的键/文件会永远残留。
  if (hasLedger && clean) {
    for (const ledgerPath of [receiptPath, projectionPath]) {
      if (!existsSync(ledgerPath)) continue;
      try {
        await rm(ledgerPath, { force: true });
        result.removedLedgers.push(ledgerPath);
      } catch (error) {
        warn(`台账删除失败：${ledgerPath}（${error instanceof Error ? error.message : String(error)}）`);
      }
    }
  }

  await migrateWorkspaceExpertMeta(engineDir, homeDir, result, warn);

  // `.mobilework-engine/` 只剩空壳才 rmdir。
  try {
    const remaining = await readdir(engineDir);
    if (remaining.length === 0) {
      await rmdir(engineDir);
      result.removedEngineDir = true;
    }
  } catch (error) {
    if (error?.code !== "ENOENT" && error?.code !== "ENOTEMPTY") {
      warn(`引擎目录清理失败：${engineDir}（${error instanceof Error ? error.message : String(error)}）`);
    }
  }

  result.changed = result.removedAgentFiles.length > 0
    || result.removedConfigKeys.length > 0
    || result.removedLedgers.length > 0
    || result.removedLegacyExpertMeta
    || result.removedEngineDir;
  return result;
}

/**
 * 逐工作区清理专家旧投影残留，并删除共享技能目录的投影台账。
 * 返回结构化结果供 main.mjs 逐项落日志；任一硬失败使 `ok` 为 false。
 *
 * homeDir 刻意缺省化：main.mjs 不传时 mobileworkSkillsDir 吃
 * MOBILEWORK_SKILLS_DIR env（persistent 注入，dev 下也指向真实 home 的共享
 * 技能目录）、全局 expert-meta 吃 MOBILEWORK_EXPERTS_DIR env 与主进程 HOME；
 * 显式传 homeDir（测试）则按该 home 推导两者。
 * @param {{ workspacePaths?: string[], homeDir?: string }} [options]
 */
export async function cleanupExpertWorkspaceLegacy({ workspacePaths = [], homeDir } = {}) {
  const result = { ok: true, workspaces: [], removedSharedLedger: false, warnings: [] };
  for (const workspacePath of workspacePaths) {
    const root = text(workspacePath);
    if (!root) continue;
    try {
      const workspace = await cleanupWorkspace(root, homeDir);
      if (!workspace.ok) result.ok = false;
      result.workspaces.push(workspace);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result.ok = false;
      result.warnings.push(`${root}: ${message}`);
      console.warn(`[expert-legacy] 工作区清理失败：${root}`, message);
    }
  }

  // 共享技能目录的投影台账（所有权保护已随 copy 发布模型移除，台账本身失去读者）。
  const sharedLedgerPath = path.join(mobileworkSkillsDir(homeDir), SHARED_LEDGER_NAME);
  if (existsSync(sharedLedgerPath)) {
    try {
      await rm(sharedLedgerPath, { force: true });
      result.removedSharedLedger = true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result.ok = false;
      result.warnings.push(`共享技能台账删除失败：${sharedLedgerPath}（${message}）`);
      console.warn(`[expert-legacy] 共享技能台账删除失败：${sharedLedgerPath}`, message);
    }
  }

  return result;
}
