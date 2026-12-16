// 专家统一存储的启动对账 executor。
//
// 消费 expert-catalog.mjs 的纯函数 planner（planExpertCatalogReconcile），把
// 「磁盘 → 索引 → 全局 agents/tools 池 → deny 基线」的单向对账真正落到磁盘。启动时由 main.mjs
// 在 prepareRuntimePaths 之后调用一次；失败只告警不阻断启动。
//
// 动作语义与 planner 一一对应（PRD §5.3）：
//   purge-crashed-install → 删整个包目录 + 索引条目（池文件由孤儿清理兜底）
//   adopt-package         → publishPackageAgents/Tools + upsertExpertCatalogEntry 收编
//   drop-entry            → 按索引 digest 回收 agents/tools 池文件 + 删索引条目
//   remove-orphan-agent   → force 删池文件（池是纯投影，不承载事实）
//   republish-agents      → 以包目录为准重刷池文件
//   remove-stale-tool / republish-tools → 只处理 catalog 明确拥有的 custom tool
//   agent-id-conflict / tool-name-conflict / external-tool-conflict / skip-invalid-package
//                         → 只告警不动作
//
// 所有动作执行完后统一重写 deny 基线与索引：managedAgentIds 必须带上被删条目的
// subagentIds（来自对账前的旧索引），否则已删 agent 的 deny 键会永远残留。

import { rm } from "node:fs/promises";
import path from "node:path";

import {
  buildGlobalTaskDenyBaseline,
  applyGlobalTaskDenyBaseline,
  globalAgentPoolDir,
  globalToolPoolDir,
  publishPackageAgents,
  publishPackageTools,
  unpublishAgentFiles,
  unpublishToolFiles,
} from "./expert-global-publish.mjs";
import {
  catalogEntryId,
  planExpertCatalogReconcile,
  readExpertCatalog,
  readPackageAgentFiles,
  removeExpertCatalogEntry,
  scanExpertPackages,
  scanGlobalAgentPool,
  scanGlobalToolPool,
  upsertExpertCatalogEntry,
  writeExpertCatalog,
} from "./expert-catalog.mjs";
import { listEmployeeAgentFiles } from "./digital-employees/local/store.mjs";
import { migrateExpertPackagePermissions } from "./expert-permission-migration.mjs";

/** catalog id `<kind>:<slug>` 拆开；kind 不含冒号，slug 里也不允许路径分隔符。 */
function splitEntryId(id) {
  const sep = String(id).indexOf(":");
  if (sep <= 0) return null;
  return { kind: id.slice(0, sep), slug: id.slice(sep + 1) };
}

/**
 * 执行一轮启动对账。逐动作 try/catch：单个包失败不拖垮整轮——对账的意义就是
 * 把能修的都修好，修不了的留给下一轮并留痕。
 *
 * 返回结构化结果供调用方逐项落日志；`errors` 非空时 `ok` 为 false。
 * @param {{ homeDir?: string, opencodeConfigDir?: string }} [options]
 */
export async function reconcileExpertStore({ homeDir, opencodeConfigDir } = {}) {
  const catalogHomeDir = homeDir;
  const agentPoolDir = globalAgentPoolDir({ homeDir, opencodeConfigDir });
  const resolvedConfigDir = path.dirname(agentPoolDir);
  const toolPoolDir = globalToolPoolDir({ opencodeConfigDir: resolvedConfigDir });
  const packages = await scanExpertPackages({ homeDir: catalogHomeDir });
  const migrationErrors = [];
  const migratedIds = new Set();
  for (const pkg of packages) {
    if (!pkg.manifest || pkg.installing) continue;
    const id = catalogEntryId(pkg.kind, pkg.slug);
    try {
      if (!(await migrateExpertPackagePermissions(pkg.packageDir, pkg.manifest.agentIds)).length) continue;
      pkg.agentFiles = await readPackageAgentFiles(pkg.packageDir, pkg.manifest.agentIds);
      migratedIds.add(id);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      migrationErrors.push({ action: "migrate-permissions", id, error: message });
      console.warn(`[expert-reconcile] ${id} 权限迁移失败，本轮不发布：${message}`);
    }
  }
  const catalog = await readExpertCatalog({ homeDir: catalogHomeDir });
  const poolFiles = await scanGlobalAgentPool({
    homeDir: catalogHomeDir,
    agentPoolDir,
  });
  const toolPoolFiles = await scanGlobalToolPool({ toolPoolDir });
  const plan = planExpertCatalogReconcile({ packages, catalog, poolFiles, toolPoolFiles });

  const packagesById = new Map(
    packages.map((pkg) => [catalogEntryId(pkg.kind, pkg.slug), pkg]),
  );
  // 迁移失败或资源冲突的包本轮不发布；其他包继续按 planner 处理。
  const blockedIds = new Set([
    ...migrationErrors.map((error) => error.id),
    ...plan.actions
      .filter((action) => action.type === "agent-id-conflict" || action.type === "tool-name-conflict")
      .map((action) => action.conflicting),
  ]);
  for (const action of plan.actions) {
    if (action.type === "external-tool-conflict") blockedIds.add(action.id);
  }
  // deny 基线的 managed 集合 = 旧索引全部 subagentIds ∪ 对账后仍存在的 subagentIds。
  // 只放对账后的值会让被删条目（drop/purge）的 deny 键失去 managed 身份而残留。
  const managedSubagentIds = new Set();
  for (const entry of Object.values(catalog?.entries ?? {})) {
    for (const id of entry?.subagentIds ?? []) managedSubagentIds.add(id);
  }

  // upsert/remove 在索引文件缺失时的兜底是「从磁盘全量重建」，会把冲突包、
  // 无效包一并扫进索引，与 planner 的逐包语义冲突。本轮有收编动作而索引缺失
  // （不存在/损坏）时先垫一个空索引，让后续逐包操作都走文件、不触发重建。
  if (!catalog && plan.actions.some((action) => action.type === "adopt-package")) {
    await writeExpertCatalog({ entries: {} }, { homeDir: catalogHomeDir });
  }

  const result = {
    ok: migrationErrors.length === 0,
    purged: [],
    adopted: [],
    dropped: [],
    republished: [],
    toolsRepublished: [],
    staleToolsRemoved: [],
    orphansRemoved: [],
    conflicts: [],
    toolConflicts: [],
    skippedInvalid: [],
    baseline: null,
    errors: migrationErrors,
  };
  const refreshEntryIds = new Set(migratedIds);
  const fail = (action, error) => {
    const message = error instanceof Error ? error.message : String(error);
    result.ok = false;
    result.errors.push({ action: action.type, id: action.id ?? action.fileName ?? "", error: message });
    console.warn(`[expert-reconcile] ${action.type} 失败（${action.id ?? action.fileName}）：${message}`);
  };

  let digitalEmployeeAgentFiles = listEmployeeAgentFiles();

  for (const action of plan.actions) {
    try {
      switch (action.type) {
        case "purge-crashed-install": {
          // 安装中崩溃：半个包不可信，整目录删掉重来（PRD §5.3）。
          await rm(action.packageDir, { recursive: true, force: true });
          // 崩在「已发布、未写索引」窗口的池文件无人认领，由 remove-orphan-agent 清。
          // 索引缺失时不调 removeExpertCatalogEntry——它的重建兜底会扫入无关包。
          if (catalog?.entries?.[action.id]) {
            await removeExpertCatalogEntry({
              kind: action.kind,
              slug: action.slug,
              homeDir: catalogHomeDir,
            });
          }
          result.purged.push(action.id);
          console.info(`[expert-reconcile] 清理安装中断的包目录：${action.id}`);
          break;
        }
        case "skip-invalid-package": {
          // 包被手改到无法解析：不收编也不删（可能是用户数据），只留痕。
          result.skippedInvalid.push(action.id);
          console.warn(
            `[expert-reconcile] 包目录无法解析（expert.json 缺失/无效或与目录名不符），跳过：${action.packageDir}`,
          );
          break;
        }
        case "agent-id-conflict": {
          // 先到先得，冲突方不 publish；与 planner 语义一致，只告警。
          result.conflicts.push({
            fileName: action.fileName,
            holder: action.holder,
            conflicting: action.conflicting,
          });
          console.warn(
            `[expert-reconcile] ${action.fileName} 同时属于 ${action.holder} 与 ${action.conflicting}，保留先到者；请卸载其一`,
          );
          break;
        }
        case "tool-name-conflict": {
          result.toolConflicts.push({
            toolName: action.toolName,
            relativePath: action.relativePath,
            holder: action.holder,
            conflicting: action.conflicting,
          });
          console.warn(
            `[expert-reconcile] tool ${action.toolName} 同时属于 ${action.holder} 与 ${action.conflicting}，保留先到者；请卸载其一`,
          );
          break;
        }
        case "external-tool-conflict": {
          result.toolConflicts.push({
            toolName: action.toolName,
            relativePath: action.relativePath,
            holder: "external",
            conflicting: action.id,
          });
          console.warn(
            `[expert-reconcile] tool ${action.toolName} 与用户全局工具 ${action.relativePath} 冲突，跳过 ${action.id}`,
          );
          break;
        }
        case "adopt-package": {
          if (blockedIds.has(action.id)) {
            console.warn(`[expert-reconcile] ${action.id} 因迁移失败或资源冲突暂不收编`);
            break;
          }
          // 直接 publish + upsert，不走 syncExpertPackageToStore：它在索引缺失时
          // 全量重建会把冲突包扫进索引；deny 基线本论末尾统一重写，无需逐包写。
          const pkg = packagesById.get(action.id);
          if (!pkg) throw new Error(`找不到包目录：${action.id}`);
          await publishPackageAgents({
            packageDir: action.packageDir,
            agentFiles: pkg.agentFiles ?? [],
            opencodeConfigDir: resolvedConfigDir,
          });
          await publishPackageTools({
            packageDir: action.packageDir,
            toolFiles: pkg.toolFiles ?? [],
            opencodeConfigDir: resolvedConfigDir,
          });
          const entry = await upsertExpertCatalogEntry({
            kind: action.kind,
            slug: action.slug,
            packageDir: action.packageDir,
            homeDir: catalogHomeDir,
          });
          if (!entry) throw new Error("专家索引写入失败");
          result.adopted.push(action.id);
          console.info(`[expert-reconcile] 收编未索引的包：${action.id}`);
          break;
        }
        case "drop-entry": {
          const identity = splitEntryId(action.id);
          if (!identity) throw new Error(`索引条目 id 无效：${action.id}`);
          // 池文件按索引记录的 digest 校验后删，保护用户手放的同名文件。
          const entry = catalog?.entries?.[action.id];
          await unpublishAgentFiles({
            agentFiles: entry?.globalAgentFiles
              ?? action.removeAgentFiles.map((fileName) => ({ fileName })),
            opencodeConfigDir: resolvedConfigDir,
          });
          await unpublishToolFiles({
            toolFiles: entry?.globalToolFiles ?? action.removeToolFiles ?? [],
            opencodeConfigDir: resolvedConfigDir,
          });
          await removeExpertCatalogEntry({ ...identity, homeDir: catalogHomeDir });
          result.dropped.push(action.id);
          console.info(`[expert-reconcile] 包目录已消失，删除索引条目并回收池文件：${action.id}`);
          break;
        }
        case "remove-stale-tool": {
          if (blockedIds.has(action.id)) break;
          const removed = await unpublishToolFiles({
            toolFiles: [action.file],
            opencodeConfigDir: resolvedConfigDir,
          });
          result.staleToolsRemoved.push(...removed.removed);
          refreshEntryIds.add(action.id);
          break;
        }
        case "remove-orphan-agent": {
          if (digitalEmployeeAgentFiles !== null && digitalEmployeeAgentFiles.has(action.fileName)) break;
          await unpublishAgentFiles({
            agentFiles: [{ fileName: action.fileName }],
            opencodeConfigDir: resolvedConfigDir,
            force: true,
          });
          result.orphansRemoved.push(action.fileName);
          console.info(`[expert-reconcile] 删除无人认领的全局池文件：${action.fileName}`);
          break;
        }
        case "republish-agents": {
          if (blockedIds.has(action.id)) break;
          const pkg = packagesById.get(action.id);
          const file = pkg?.agentFiles?.find((candidate) => candidate.fileName === action.fileName);
          if (!pkg || !file) throw new Error(`找不到 ${action.id} 的 ${action.fileName} 源文件`);
          await publishPackageAgents({
            packageDir: pkg.packageDir,
            agentFiles: [file],
            opencodeConfigDir: resolvedConfigDir,
          });
          result.republished.push(action.fileName);
          refreshEntryIds.add(action.id);
          console.info(
            `[expert-reconcile] 以包目录为准重刷池文件：${action.fileName}（${action.reason}）`,
          );
          break;
        }
        case "republish-tools": {
          if (blockedIds.has(action.id)) break;
          const pkg = packagesById.get(action.id);
          const file = pkg?.toolFiles?.find(
            (candidate) => candidate.relativePath === action.relativePath,
          );
          if (!pkg || !file) {
            throw new Error(`找不到 ${action.id} 的 ${action.relativePath} custom tool 源文件`);
          }
          await publishPackageTools({
            packageDir: pkg.packageDir,
            toolFiles: [file],
            opencodeConfigDir: resolvedConfigDir,
          });
          result.toolsRepublished.push(action.relativePath);
          refreshEntryIds.add(action.id);
          console.info(
            `[expert-reconcile] 以包目录为准重刷 custom tool：${action.relativePath}（${action.reason}）`,
          );
          break;
        }
        default:
          break;
      }
    } catch (error) {
      fail(action, error);
    }
  }

  for (const id of refreshEntryIds) {
    if (blockedIds.has(id)) continue;
    const pkg = packagesById.get(id);
    if (!pkg) continue;
    try {
      await upsertExpertCatalogEntry({
        kind: pkg.kind,
        slug: pkg.slug,
        packageDir: pkg.packageDir,
        homeDir: catalogHomeDir,
      });
    } catch (error) {
      fail({ type: "refresh-entry", id }, error);
    }
  }

  // 末尾统一重写：deny 基线（managed 含被删条目的 subagentIds）+ 索引落盘。
  // 索引文件已存在时才重写（规范化 updatedAt）；磁盘上一个包都没有时不制造空索引。
  const stored = await readExpertCatalog({ homeDir: catalogHomeDir });
  const finalCatalog = stored ?? { entries: {} };
  const denyAgentIds = buildGlobalTaskDenyBaseline(finalCatalog);
  for (const id of denyAgentIds) managedSubagentIds.add(id);
  const baseline = await applyGlobalTaskDenyBaseline({
    opencodeConfigDir: resolvedConfigDir,
    denyAgentIds,
    managedAgentIds: [...managedSubagentIds],
  });
  if (!baseline.ok) {
    result.ok = false;
    result.errors.push({ action: "task-deny-baseline", id: "", error: baseline.reason });
    console.warn(`[expert-reconcile] 全局子智能体 deny 基线写入失败：${baseline.reason}`);
  }
  result.baseline = baseline;
  if (stored) await writeExpertCatalog(stored, { homeDir: catalogHomeDir });

  return result;
}
