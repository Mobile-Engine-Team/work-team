import { readFileSync } from "node:fs";
import path from "node:path";

import { ensurePrivateDirectorySync, ensurePrivateDirectoryTreeSync } from "./mobilework/private-fs.mjs";

import {
  ACCOUNT_SCOPED_ENV_KEYS,
  accountScopedPathEnvForRoot,
  mobileworkAccountRootUnder,
  mobileworkAccountWorkspaceDir,
} from "@openwork/mobilework-paths";

/**
 * 活跃账号 id 的子进程通道：服务端（openwork-server）据此判定工作目录属主
 * 账本（workdir-ownership）的当前账号；standalone server 无此 env 时账本
 * 操作全部 no-op，保持旧版行为。与路径键同纪律：登出即删，不残留上个账号。
 */
export const MOBILEWORK_ACCOUNT_ID_ENV = "MOBILEWORK_ACCOUNT_ID";

/**
 * 多账号隔离的主进程侧执行点（docs/designs/windows-multi-account-isolation.md §4.2）。
 *
 * 活跃账号只来自 store 已核验并提交的身份，派生账号快照不授予能力。
 * 冷启动先核验持久化身份；换号先撤销、排空旧工作，再提交新身份和环境。
 * 引擎每次启动按已提交身份派生账号根，禁止重新读取派生文件猜测账号。
 *
 * 换根纪律（与 mobilework-paths 的测试同构）：先删空 ACCOUNT_SCOPED_ENV_KEYS
 * 再赋值，上一个账号的根不允许以任何形式存活到下一个账号的进程里。
 */

/** @type {ReturnType<typeof import("./desktop-path-context.mjs").createDesktopPathContext> | null} */
let boundPaths = null;
let committedAccountReader = null;
/** 由 store 注入已核验身份，禁止仅凭衍生文件恢复账号能力。 */
export function setCommittedAccountReader(reader) { committedAccountReader = reader; }

/**
 * Bind the desktop path context this module derives account roots from.
 * Called once from createRuntimeManager, before any applyAccountScopedEnv().
 * @param {ReturnType<typeof import("./desktop-path-context.mjs").createDesktopPathContext>} paths
 */
export function bindAccountScopedPaths(paths) {
  boundPaths = paths;
}

/**
 * Read the active account id from a current-account.json snapshot.
 * Missing / corrupt / empty files mean "logged out" (null) — never throw:
 * the logged-out state is legitimate and must keep the shared-root behavior.
 * @param {string} currentAccountJsonPath
 * @returns {string | null}
 */
export function readActiveAccountId(currentAccountJsonPath) {
  try {
    const data = JSON.parse(readFileSync(currentAccountJsonPath, "utf8"));
    const id = data?.account?.id;
    return typeof id === "string" && id.trim() ? id.trim() : null;
  } catch {
    return null;
  }
}

/** Active account id, or null when logged out / paths not yet bound. */
export function activeAccountId() {
  if (!boundPaths) return null;
  return committedAccountReader ? committedAccountReader() : null;
}

/**
 * Active account's data root (`users/<accountId>`), or null when logged out.
 * Consumers that need per-account storage (personal docs, ledger context)
 * resolve their paths from here — never re-derive from env.HOME.
 * @returns {string | null}
 */
export function activeAccountRoot() {
  if (!boundPaths) return null;
  const accountId = activeAccountId();
  if (!accountId) return null;
  return mobileworkAccountRootUnder(boundPaths.runtime.rootDir, accountId);
}

/** 路径桥实时读取账号，不能把创建时的账号或共享父目录缓存为默认工作区。 */
export function activeAccountWorkspaceDir() {
  if (!boundPaths) return null;
  const accountId = activeAccountId();
  return accountId
    ? mobileworkAccountWorkspaceDir(boundPaths.persistent.defaultWorkspaceDir, accountId)
    : null;
}

function ensureAccountDirs(accountRoot, applied) {
  const dirs = [
    applied.XDG_CONFIG_HOME,
    applied.XDG_DATA_HOME,
    applied.XDG_CACHE_HOME,
    applied.XDG_STATE_HOME,
    applied.MOBILE_CODER_CONFIG_DIR,
    applied.MC_SDK_ENGINE_STATE_ROOT,
    path.dirname(applied.MOBILEWORK_SERVER_CONFIG),
    applied.MOBILEWORK_DATA_DIR,
    applied.MOBILEWORK_SKILLS_DIR,
    applied.MOBILEWORK_SKILLS_ENABLED_DIR,
    applied.MOBILEWORK_EXPERTS_DIR,
    applied.MOBILEWORK_MY_EXPERTS_DIR,
  ];
  try {
    ensurePrivateDirectorySync(path.dirname(accountRoot));
  } catch (error) {
    console.warn(`[account-scoped-env] private users dir failed: ${error?.message ?? error}`);
  }
  for (const dir of dirs) {
    try {
      ensurePrivateDirectoryTreeSync(accountRoot, dir);
    } catch (error) {
      // 建目录失败不阻断登录/换根：后续真正写文件的路径会各自报错，
      // 这里只记录，避免把一次可恢复的 IO 问题放大成登录失败。
      console.warn(`[account-scoped-env] mkdir ${dir} failed: ${error?.message ?? error}`);
    }
  }
}

/**
 * Point `target` (default process.env) at the active account's root, or clear
 * every account-scoped key when logged out. Returns the applied map (empty
 * when clearing). Idempotent; re-reads the active account on every call.
 * @param {NodeJS.ProcessEnv} [target]
 * @returns {Record<string, string>}
 */
export function applyAccountScopedEnv(target = process.env) {
  const accountId = activeAccountId();
  delete target[MOBILEWORK_ACCOUNT_ID_ENV];
  for (const key of ACCOUNT_SCOPED_ENV_KEYS) delete target[key];
  if (!accountId || !boundPaths) return {};
  const accountRoot = mobileworkAccountRootUnder(boundPaths.runtime.rootDir, accountId);
  const applied = accountScopedPathEnvForRoot(accountRoot);
  ensureAccountDirs(accountRoot, applied);
  Object.assign(target, applied, { [MOBILEWORK_ACCOUNT_ID_ENV]: accountId });
  return applied;
}

/** 从已提交身份纯派生；不读会被共享路径准备覆盖的进程环境，也不发布账号根。 */
export function readAppliedAccountScopedEnv() {
  const accountId = activeAccountId();
  if (!accountId || !boundPaths) return {};
  return {
    ...accountScopedPathEnvForRoot(mobileworkAccountRootUnder(boundPaths.runtime.rootDir, accountId)),
    [MOBILEWORK_ACCOUNT_ID_ENV]: accountId,
  };
}
