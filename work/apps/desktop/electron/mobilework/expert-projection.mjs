// personal（我的专家）包的同步：copy 发布模型。
//
// Phase 2 起不再做工作区投影（.opencode copy + mobilework.jsonc merge + 所有权
// 台账）：包目录 `experts/personal/<slug>/` 是真相源，agents 以 copy 发布到全局
// agents 池、写入派生索引与全局子智能体 deny 基线（expert-global-publish.mjs）。
// 工作区里旧投影时代的残留文件由 Phase 3 统一清理（PRD §9）。

import { existsSync } from "node:fs";
import { readdir, rm } from "node:fs/promises";
import path from "node:path";

import {
  myExpertPackageDir,
  snapshotMyExpertPackage,
  withMyExpertPackageLock,
} from "./my-experts.mjs";
import { syncExpertPackageToStore } from "./expert-global-publish.mjs";
import {
  installSkillDirectory,
  preflightSkillDirectory,
  sharedSkillRoot,
  SKILL_LOCKED_MESSAGE,
  SkillLockedError,
} from "./skill-filesystem.mjs";

/** @type {Promise<unknown>} */
let projectionQueue = Promise.resolve();

/**
 * @template T
 * @param {() => Promise<T>} run
 * @returns {Promise<T>}
 */
function enqueueProjection(run) {
  const current = projectionQueue.then(run, run);
  projectionQueue = current.catch(() => undefined);
  return current;
}

/**
 * 把包内 skills 发布到共享技能目录。personal 包归用户所有，同 id 直接覆盖
 * （投影时代的所有权台账已随 copy 发布模型移除）。
 *
 * @returns {Promise<{ ok: true, skillIds: string[] } | import("./skill-filesystem.mjs").SkillOperationFailure>}
 */
async function publishPackageSkills(packageDir, options) {
  const skillsRoot = path.join(packageDir, ".opencode", "skills");
  const skillIds = [];
  if (!existsSync(skillsRoot)) return { ok: true, skillIds };
  const sharedRoot = options.sharedRoot ?? sharedSkillRoot();
  const plans = [];
  for (const entry of await readdir(skillsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const source = path.join(skillsRoot, entry.name);
    const destination = path.join(sharedRoot, entry.name);
    const preflight = await preflightSkillDirectory(source, destination, { overwrite: true });
    if (preflight.ok === false) return preflight;
    plans.push({ source, destination, id: entry.name });
  }
  for (const plan of plans) {
    const result = await installSkillDirectory(plan.source, plan.destination, { overwrite: true });
    if (result.ok === false) return result;
    skillIds.push(plan.id);
  }
  return { ok: true, skillIds };
}

async function publishPersonalPackage(slug, packageDir, options) {
  const skills = await publishPackageSkills(packageDir, options);
  if (skills.ok === false) return skills;
  const synced = await syncExpertPackageToStore({ kind: "personal", slug, packageDir });
  if (!synced.ok) {
    return {
      ok: false,
      errorCode: "errorCode" in synced ? synced.errorCode : undefined,
      error: "error" in synced ? synced.error : "专家包发布失败",
    };
  }
  return { ok: true, synced, skillIds: skills.skillIds };
}

/**
 * Normalize personal-package publication failures at the Electron bridge boundary.
 * Lock errors are deliberately path-free because Node's raw EPERM/EACCES messages
 * can contain the user's absolute home directory.
 *
 * @param [error]
 * @param {string} [revision]
 * @returns {{ ok: false, errorCode: string, error: string, revision?: string }}
 */
export function toExpertProjectionFailure(error, revision) {
  const isRecord = Boolean(error && typeof error === "object");
  const locked = error instanceof SkillLockedError
    || (isRecord && (error.code === "locked" || error.errorCode === "skill_locked"));
  const errorCode = locked
    ? "skill_locked"
    : isRecord && typeof error.errorCode === "string"
      ? error.errorCode
      : isRecord && typeof error.code === "string"
        ? error.code
        : "sync-failed";
  const message = locked
    ? SKILL_LOCKED_MESSAGE
    : isRecord && typeof error.error === "string"
      ? error.error
      : error instanceof Error
        ? error.message
        : "专家包同步失败";
  return {
    ok: false,
    errorCode,
    error: message,
    ...(revision ? { revision } : {}),
  };
}

/**
 * 无 revision 守卫的 personal 发布：`installExpert(source="my-experts")` 用。
 * 召唤链路（session-route）走带守卫的 syncMyExpertPackage。
 *
 * @returns {Promise<{ ok: true, primaryAgentId: string, error?: undefined } | { ok: false, errorCode: string, error: string, primaryAgentId?: undefined }>}
 */
export async function publishMyExpertPackage(slug) {
  return enqueueProjection(async () => withMyExpertPackageLock(slug, async () => {
    const packageDir = myExpertPackageDir(slug);
    if (!packageDir) return { ok: false, error: `未找到我的专家包：${slug}` };
    try {
      const result = await publishPersonalPackage(slug, packageDir, {});
      if (result.ok === false) return toExpertProjectionFailure(result);
      return { ok: true, primaryAgentId: result.synced.manifest.primaryAgentId };
    } catch (error) {
      return toExpertProjectionFailure(error);
    }
  }));
}

/**
 * personal 同步：快照（revision 守卫）→ 发布全局池 + 索引 + deny 基线 + 共享技能。
 *
 * 返回形状与投影时代一致（{ ok, action, skillIds, revision, primaryAgentId, ... }），
 * renderer 的 shouldReloadExpertProjection 不需要变：action !== "unchanged" 即
 * 触发 reload 让引擎拾取全局池里的新 copy。
 *
 * projectDir 仅为 IPC 兼容保留——copy 发布模型不再写工作区。
 */
export function syncMyExpertPackage(projectDir, slug, expectedRevision, options = {}) {
  return enqueueProjection(async () => withMyExpertPackageLock(slug, async () => {
    const snapshot = await snapshotMyExpertPackage(slug, expectedRevision);
    if (!snapshot.ok) return snapshot;
    try {
      const result = await publishPersonalPackage(slug, snapshot.snapshotDir, options);
      if (result.ok === false) {
        return toExpertProjectionFailure(result, snapshot.revision);
      }
      return {
        ...snapshot,
        snapshotDir: undefined,
        temporaryRoot: undefined,
        action: result.synced.action,
        skillIds: result.skillIds,
      };
    } catch (error) {
      return toExpertProjectionFailure(error, snapshot.revision);
    } finally {
      await rm(snapshot.temporaryRoot, { recursive: true, force: true }).catch(() => undefined);
    }
  }));
}
