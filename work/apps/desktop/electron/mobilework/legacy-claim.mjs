import { cp, lstat, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";

import { MOBILEWORK_ENGINE_CONFIG_DIR_NAME as ENGINE_CONFIG_DIR_NAME } from "@openwork/mobilework-paths";
import {
  appendWorkdirOwnershipEntries,
  normalizeOwnedPath,
} from "@openwork/mobilework-paths/workdir-ownership";

/** @typedef {import("@openwork/mobilework-paths/workdir-ownership").WorkdirOwnershipEntry} WorkdirOwnershipEntry */

/**
 * 旧版本数据首登领取（docs/designs/windows-multi-account-isolation.md §9.1）。
 *
 * 纪律：**拷贝而非移动**，legacy 共享目录领取后冻结不写——升级后首个登录的
 * 账号把旧版共享数据整体领进自己的账号根；回退旧版本时读到的仍是升级时点
 * 快照（§9.2）。全部拷贝成功后才写 users/.migrated-v1 标记；标记缺失时下次
 * 登录自动重试（目标账号根首登必空，整树拷贝幂等）。
 *
 * 不随领取转移（§9.1「不领取」清单）：本就按账号隔离的 data/<accountId>/
 * （automations、技能启用注册表）与非用户数据（审计、日志、运行态）。
 * 渲染层偏好（localStorage）的领取由 local-provider 的键迁移完成。
 */

export const LEGACY_CLAIM_MARKER = ".migrated-v1";

/** users/.migrated-v1 —— 机器级一次性标记（在账号根之外，任何账号登录都读它）。 */
export function legacyClaimMarkerPath(persistentRoot) {
  return path.join(persistentRoot, "users", LEGACY_CLAIM_MARKER);
}

/** skills junction 目标在账号根内由既有发现同步重建，领取时跳过避免把共享 overlay 拷穿。 */
async function isJunction(candidate) {
  try {
    const stats = await lstat(candidate);
    return stats.isSymbolicLink();
  } catch {
    return false;
  }
}

async function copyOne(source, target) {
  if (!existsSync(source)) return false;
  const stats = await lstat(source);
  await mkdir(path.dirname(target), { recursive: true });
  if (stats.isFile()) {
    await cp(source, target, { force: false, errorOnExist: false });
    return true;
  }
  await cp(source, target, {
    recursive: true,
    force: false,
    errorOnExist: false,
    filter: async (candidate) => candidate === source || !(await isJunction(candidate)),
  });
  return true;
}

/** 从领取到的 server.json 回填属主账本（origin: migrate）——互斥必须知道旧工作区归属。 */
async function backfillOwnershipLedger(serverJsonPath, accountId, env) {
  let workspaces = [];
  try {
    const config = JSON.parse(await readFile(serverJsonPath, "utf8"));
    workspaces = Array.isArray(config?.workspaces) ? config.workspaces : [];
  } catch {
    return [];
  }
  const entries = workspaces
    .filter((workspace) => {
      const type = workspace?.workspaceType ?? "local";
      return type === "local" && typeof workspace?.path === "string" && workspace.path.trim();
    })
    .map((workspace) => ({
      path: normalizeOwnedPath(workspace.path),
      ownerAccountId: accountId,
      ...(workspace.id ? { workspaceId: String(workspace.id) } : {}),
      origin: "migrate",
      claimedAt: Date.now(),
    }));
  if (entries.length > 0) {
    await appendWorkdirOwnershipEntries(entries, env);
  }
  return entries;
}

/**
 * 领取 legacy 共享数据进账号根。返回领取摘要；标记已存在时返回
 * { claimed: false }（幂等，登录路径上的快速路径）。
 * @param {{
 *   accountId: string,
 *   accountRoot: string,
 *   persistentRoot: string,
 *   userDataDir: string,
 *   env?: NodeJS.ProcessEnv,
 * }} options
 * @returns {Promise<{ claimed: boolean, items: string[], ledgerEntries: WorkdirOwnershipEntry[] }>}
 */
export async function claimLegacyDataForAccount({
  accountId,
  accountRoot,
  persistentRoot,
  userDataDir,
  env = process.env,
}) {
  const marker = legacyClaimMarkerPath(persistentRoot);
  if (existsSync(marker)) return { claimed: false, items: [], ledgerEntries: [] };

  const items = [];
  const copyPairs = [
    // xdg 整树：会话库（SQLite 连同 -wal/-shm 静态拷贝，旧版本已退出无并发写）、
    // 引擎配置、agents、cache。
    [path.join(persistentRoot, "xdg"), path.join(accountRoot, "xdg")],
    // 宿主引擎配置目录（agents/tools/插件 seed/技能发现投影）不在 xdg 树内，单独领取。
    [path.join(persistentRoot, ENGINE_CONFIG_DIR_NAME), path.join(accountRoot, ENGINE_CONFIG_DIR_NAME)],
    [path.join(persistentRoot, "skills"), path.join(accountRoot, "skills")],
    [path.join(persistentRoot, "skills-enabled"), path.join(accountRoot, "skills-enabled")],
    [path.join(persistentRoot, "experts"), path.join(accountRoot, "experts")],
    [path.join(persistentRoot, "skill-policy.json"), path.join(accountRoot, "skill-policy.json")],
    // 工作区登记表 = 产物领取（产物目录随工作区归属转移）。
    [path.join(persistentRoot, "config", "server.json"), path.join(accountRoot, "config", "server.json")],
    // SDK 引擎状态（引擎自身份、兼容配置、沙箱 enabled 偏好）。
    [path.join(userDataDir, "mobile-coder-state"), path.join(accountRoot, "engine-state")],
  ];
  for (const [source, target] of copyPairs) {
    if (await copyOne(source, target)) {
      items.push(path.relative(persistentRoot, source) || path.basename(source));
    }
  }

  const ledgerEntries = await backfillOwnershipLedger(
    path.join(accountRoot, "config", "server.json"),
    accountId,
    env,
  );

  // 全部成功才写标记：中途失败下次登录整树重拷（目标为空时幂等）。
  await mkdir(path.dirname(marker), { recursive: true });
  await writeFile(marker, `${JSON.stringify({ claimedBy: accountId, claimedAt: Date.now() }, null, 2)}\n`, "utf8");
  return { claimed: true, items, ledgerEntries };
}
