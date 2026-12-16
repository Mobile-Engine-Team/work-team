import {
  directoryWithin,
  findLongestOwningIndex,
  stripWindowsVerbatimPrefix,
  type DirectoryWithinOptions,
} from "@openwork/mobilework-paths/directory-identity";
import { normalizeDirectoryPath } from "../utils";
import { normalizeDirectoryQueryPath } from "../utils";

/**
 * 两侧都已过 {@link normalizeDirectoryPath}（规范形 + 平台折叠），包含判定只需 `sep` 前缀
 * 比较；`caseSensitive: true` 表示「不必再折一次」。目录身份口径的唯一实现在
 * @openwork/mobilework-paths/directory-identity。
 */
const NORMALIZED_DIRECTORY_OPTIONS: DirectoryWithinOptions = {
  caseSensitive: true,
  separators: "forward",
};

/**
 * Branded string for directory values sent over the wire to the OpenCode server.
 *
 * The server compares `session.directory === query.directory` with strict
 * equality, so every call site that creates, lists, or deletes sessions must
 * use the same canonical format.  The brand makes it a *compile error* to pass
 * a raw `string` where a `TransportDirectory` is expected — you must go
 * through {@link toSessionTransportDirectory} first.
 *
 * On Windows this preserves native backslashes (`C:\Users\…`); on Unix it
 * normalises to forward-slashed paths without a trailing separator.
 */
export type TransportDirectory = string & {
  readonly __transportDirectory: unique symbol;
};

type WorkspaceType = "local" | "remote";

export function resolveScopedClientDirectory(input: {
  directory?: string | null;
  targetRoot?: string | null;
  workspaceType?: WorkspaceType | null;
}): TransportDirectory {
  const directory = toSessionTransportDirectory(input.directory);
  if (directory) return directory;

  if (input.workspaceType === "remote") return "" as TransportDirectory;

  return toSessionTransportDirectory(input.targetRoot);
}

/**
 * Canonical formatter for directory values sent to the OpenCode server.
 *
 * Returns a {@link TransportDirectory} — the only format the server accepts for
 * exact directory matching.  All session create / list / delete calls must use
 * this (or {@link resolveScopedClientDirectory}) instead of the local-only
 * {@link normalizeDirectoryQueryPath}.
 */
export function toSessionTransportDirectory(input?: string | null): TransportDirectory {
  const trimmed = (input ?? "").trim();
  if (!trimmed) return "" as TransportDirectory;

  // 扩展长度前缀：UNC 归一回 `\\server\share`、盘符归一回 `C:\...`（共享原语，
  // 此前本地写着 `slice(7)` 会把 UNC 拼成三个反斜杠）。
  const stripped = stripWindowsVerbatimPrefix(trimmed);
  if (stripped !== trimmed) return stripped as TransportDirectory;

  if (/^(?:[a-zA-Z]:[\\/]|\\\\)/.test(trimmed)) {
    return trimmed as TransportDirectory;
  }

  return normalizeDirectoryQueryPath(trimmed) as TransportDirectory;
}

export function describeDirectoryScope(input?: string | null) {
  const raw = input ?? "";
  const trimmed = raw.trim();
  const transport = toSessionTransportDirectory(trimmed);
  const normalized = normalizeDirectoryPath(trimmed);
  return {
    raw: trimmed || null,
    transport: (transport || null) as TransportDirectory | null,
    normalized: normalized || null,
  };
}

export function scopedRootsMatch(a?: string | null, b?: string | null) {
  const left = normalizeDirectoryPath(a ?? "");
  const right = normalizeDirectoryPath(b ?? "");
  if (!left || !right) return false;
  return left === right;
}

/**
 * Whether a session belongs to a workspace, for sidebar/list scoping.
 *
 * OpenCode's session list is global, so the app filters by directory. A workspace
 * owns the sessions whose directory equals its root, **plus** those living in its
 * per-session subdirs (`<root>/<dirId>`) — the layout the default workspace uses.
 *
 * 子目录归属**不以当下的 isDefault 为条件**:那些会话是该空间当默认时创建的,磁盘布局
 * 不会因为它后来被降级而改变。曾经按 isDefault 门控,导致「更改默认工作空间」后原默认
 * 空间下的历史任务全部消失(实测过一次)——它们仍在服务端,只是被这个过滤丢掉了。
 *
 * ⚠️ 嵌套工作区(一个根是另一个的子目录,例如 A3 默认存储下再建子空间):该函数仅做简单
 * 前缀匹配,**会把会话同时归属到所有包含该路径的工作区**。当存在嵌套工作区时,必须使用
 * {@link sessionBelongsToWorkspaceStrict} 并传入全部工作区根,以「最长前缀归一」原则
 * 唯一归属。请在列表/设置等批量过滤的调用点统一升级为 Strict 版本。
 *
 * Returns true (no scoping) when no root is given.
 */
export function sessionBelongsToWorkspace(input: {
  sessionDirectory?: string | null;
  workspaceRoot?: string | null;
  /** 保留入参以兼容既有调用点;归属判定已不再依赖它(见上方说明)。 */
  isDefaultWorkspace?: boolean;
}): boolean {
  const root = normalizeDirectoryPath(input.workspaceRoot ?? "");
  if (!root) return true;
  const dir = normalizeDirectoryPath(input.sessionDirectory ?? "");
  if (!dir) return false;
  return directoryWithin(dir, root, "/", NORMALIZED_DIRECTORY_OPTIONS);
}

/**
 * 在存在嵌套工作区时(一个根是另一个的子目录,典型场景:A3 默认存储下再建子空间),
 * 找到一个会话目录的"最长匹配工作区根路径"——唯一归属原则。
 *
 * - 每个候选根: normalize 后非空且 `dir === root` 或 `dir.startsWith(root + "/")`
 * - 从所有命中里挑最长的,避免父目录同时吞掉子目录工作区的会话
 * - 无匹配返回 null
 *
 * 例:已注册根 `/x`、`/x/a`,会话目录 `/x/a/s1/abc` → 命中 `/x` 与 `/x/a`,取 `/x/a`。
 * 空字符串目录、空候选、完全不匹配、均返回 null(调用方按"不归属"过滤)。
 */
export function findBestOwningWorkspaceRoot(
  sessionDirectory: string | null | undefined,
  workspaceRoots: Array<string | null | undefined>,
): string | null {
  const dir = normalizeDirectoryPath(sessionDirectory ?? "");
  if (!dir) return null;
  // 候选根也要先归一（大小写/分隔符/尾分隔符）：包含判定用的是归一后的串，
  // 拿原拼写去比会让「大写注册根 + 小写会话目录」这类真实组合失配。
  const roots = workspaceRoots.map((root) => normalizeDirectoryPath(root ?? ""));
  const index = findLongestOwningIndex(dir, roots, "/", NORMALIZED_DIRECTORY_OPTIONS);
  if (index < 0) return null;
  // 调用方按「归一后的根」比较（历史行为），因此返回归一形而不是候选原拼写。
  return roots[index] ?? null;
}

/**
 * 嵌套工作区安全的会话归属。见 {@link findBestOwningWorkspaceRoot}。
 *
 * 当 `candidateRoots` 里出现多个候选根同时包含会话路径时,取最长(最具体)的那一个,
 * 并且仅当 `workspaceRoot` 等于这个最优根时才判定归属。等价于:
 *   `findBestOwningWorkspaceRoot(sessionDirectory, candidateRoots) === normalize(workspaceRoot)`
 *
 * 当 `candidateRoots` 为空时,降级为与 {@link sessionBelongsToWorkspace} 相同的前缀匹配行为,
 * 避免调用方传空数组导致意外全量不归属。
 */
export function sessionBelongsToWorkspaceStrict(input: {
  sessionDirectory?: string | null;
  workspaceRoot?: string | null;
  candidateWorkspaceRoots: Array<string | null | undefined>;
}): boolean {
  const { sessionDirectory, workspaceRoot, candidateWorkspaceRoots } = input;
  const targets = (candidateWorkspaceRoots ?? []).filter((root) => {
    const normalized = normalizeDirectoryPath(root ?? "");
    return Boolean(normalized);
  });
  if (targets.length === 0) {
    return sessionBelongsToWorkspace({ sessionDirectory, workspaceRoot });
  }
  const best = findBestOwningWorkspaceRoot(sessionDirectory, targets);
  const current = normalizeDirectoryPath(workspaceRoot ?? "");
  if (!current) return !best;
  return best === current;
}

export function shouldApplyScopedSessionLoad(input: {
  loadedScopeRoot?: string | null;
  workspaceRoot?: string | null;
}) {
  const workspaceRoot = normalizeDirectoryPath(input.workspaceRoot ?? "");
  if (!workspaceRoot) return true;
  return scopedRootsMatch(input.loadedScopeRoot, workspaceRoot);
}

export function shouldRedirectMissingSessionAfterScopedLoad(input: {
  loadedScopeRoot?: string | null;
  workspaceRoot?: string | null;
  hasMatchingSession: boolean;
}) {
  if (input.hasMatchingSession) return false;

  const workspaceRoot = normalizeDirectoryPath(input.workspaceRoot ?? "");
  if (!workspaceRoot) return false;

  return scopedRootsMatch(input.loadedScopeRoot, workspaceRoot);
}
