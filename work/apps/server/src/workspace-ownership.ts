import { join } from "node:path";

import { directoryWithinWorkspace, type DirectoryWithinWorkspaceOptions } from "./session-aggregate.js";
import { directoryComparisonKey } from "@openwork/mobilework-paths/directory-identity";
import { mobileworkWorkspaceMarkerPath } from "@openwork/mobilework-paths";

/**
 * 目录 → 归属工作区（最长前缀归属，SSOT）。
 *
 * 「默认根内建子工作区」是合法决策（见 docs/prd 与工作区创建链路），对应的
 * 归属语义必须是：一个目录产生的事件/会话属于**包含它的最具体工作区**。
 * 此前各消费方只判断「是否在本工作区子树内」（directoryWithinWorkspace），
 * 嵌套子工作区的目录天然穿过父工作区的过滤——事件流、会话列表、reload
 * 目标枚举三处都需要同一个归属判据，故收敛为本纯函数。
 *
 * 路径归一（符号链接 / 大小写 / sep 前缀防兄弟目录误配）全部复用
 * directoryWithinWorkspace 的既有口径，不发明第二套路径比较。
 */

export type WorkspaceOwnershipEntry = {
  id: string;
  /** 本地工作区根；空串（如纯远程工作区）不参与归属判定。 */
  path: string;
};

/**
 * 返回 `directory` 归属的工作区 id：在所有「子树包含该目录」的工作区中，
 * 取归一化后根路径最长者（最具体）。无包含者返回 null。
 *
 * 纯函数：登记表与 realpath 均由调用方注入；同步（SSE 逐帧过滤链是同步的，
 * realpath 结果由调用方按目录缓存，见 session-aggregate 的流式包装）。
 */
export function resolveOwningWorkspace(
  directory: string | null | undefined,
  workspaces: readonly WorkspaceOwnershipEntry[],
  sep: string,
  options?: Pick<DirectoryWithinWorkspaceOptions, "realpath" | "caseSensitive" | "spelling">,
): string | null {
  if (!directory) return null;
  let ownerId: string | null = null;
  let ownerRootLength = -1;
  for (const workspace of workspaces) {
    const root = workspace.path.trim();
    if (!root) continue;
    if (!directoryWithinWorkspace(directory, root, sep, options)) continue;
    const realpath = options?.realpath;
    // 「谁更具体」必须和「是否包含」用同一套归一化（目录身份口径）：只比裸 realpath 长度时，
    // 带多余尾分隔符 / Windows 扩展前缀的登记根会凭长度赢过嵌套子工作区（2026-09-18 实测：
    // `/ws/root////` 赢过 `/ws/root/a`）。大小写口径也走同一份平台规则，不再内联。
    const comparable = directoryComparisonKey(realpath ? realpath(root) : root, {
      caseSensitive: options?.caseSensitive,
    });
    if (comparable.length > ownerRootLength) {
      ownerRootLength = comparable.length;
      ownerId = workspace.id;
    }
  }
  return ownerId;
}

/**
 * 孤儿子工作空间会话判定：目录归属根 ownerRoot，且其在 ownerRoot 下的第一级
 * 子目录带有 MobileWork 工作区标记文件、又不在注册表 —— 即「曾是注册工作空间、
 * 注册条目已删」的目录（删除工作区只清注册表，磁盘目录与标记保留）。
 *
 * 判别依据是 `<root>/.mobilework-workspace` 显式标记文件（注册即写：
 * ensureWorkspaceFiles / automation 预留，服务端每次启动对全部注册工作区自愈
 * 重写），**不是** `.opencode` 目录存在性——`.opencode` 是引擎通用配置目录，
 * 专家团工作流（deeptrading / deepinspect 等）会往会话产物目录写
 * `.opencode/scripts/*.mjs`，曾按裸 `.opencode` 判孤儿导致这类会话在下一次
 * 列表刷新（典型：应用重启首拉）从侧边栏消失（2026-09-22 事故，根因 ede860e18）。
 * 代价：本修复上线前已删除、磁盘上无显式标记的子空间，其会话会被父空间按
 * 最长前缀收编（回到 2026-09-20 之前的行为）；在册空间由启动自愈补标记。
 *
 * 纯函数：磁盘探测经 markerExists 注入（调用方按子目录 memoize existsSync）；
 * 子目录提取与注册根比对复用 directoryComparisonKey（与 resolveOwningWorkspace
 * 同一目录身份口径），身份键恒为 "/" 分隔，第一段即根下第一级子目录。
 */
export function isOrphanedSubworkspaceSession(input: {
  /** 会话目录（DB 形态即可，内部过目录身份归一）。 */
  directory: string | null | undefined;
  /** 归属工作空间根（= 被列工作空间自身 path；空串不判定）。 */
  ownerRoot: string;
  /** 当前注册表：第一级子目录仍是注册根时不判孤儿（正常前缀归属已挡，兜底归一口径分叉）。 */
  workspaces: readonly WorkspaceOwnershipEntry[];
  options?: Pick<DirectoryWithinWorkspaceOptions, "realpath" | "caseSensitive" | "spelling">;
  /** 注入的标记探测：入参为 `<子目录>/.mobilework-workspace`。 */
  markerExists: (markerPath: string) => boolean;
}): boolean {
  const root = input.ownerRoot.trim();
  if (!root || !input.directory?.trim()) return false;
  const realpath = input.options?.realpath;
  const comparison = {
    caseSensitive: input.options?.caseSensitive,
    spelling: input.options?.spelling,
  };
  const rootKey = directoryComparisonKey(realpath ? realpath(root) : root, comparison);
  const dirKey = directoryComparisonKey(realpath ? realpath(input.directory) : input.directory, comparison);
  if (!rootKey || !dirKey.startsWith(`${rootKey}/`)) return false;
  const childSegment = dirKey.slice(rootKey.length + 1).split("/")[0] ?? "";
  if (!childSegment) return false;
  const childKey = `${rootKey}/${childSegment}`;
  for (const workspace of input.workspaces) {
    const registered = workspace.path.trim();
    if (!registered) continue;
    if (directoryComparisonKey(registered, comparison) === childKey) return false;
  }
  return input.markerExists(mobileworkWorkspaceMarkerPath(join(root, childSegment)));
}

/** 会话列表共用的归属过滤；路径及孤儿标记只在本次查询内缓存，避免符号链接改向后沿用旧归属。 */
export function createSessionWorkspaceMatcher(input: {
  workspaceId: string;
  workspaces: readonly WorkspaceOwnershipEntry[];
  sep: string;
  realpath?: (path: string) => string;
  spelling?: (path: string) => string;
  markerExists: (path: string) => boolean;
}): (directory: string | null | undefined) => boolean {
  const resolvedPaths = new Map<string, string>();
  const resolvePath = input.realpath;
  const realpath = resolvePath ? (path: string): string => {
    const cached = resolvedPaths.get(path);
    if (cached !== undefined) return cached;
    const resolved = resolvePath(path);
    resolvedPaths.set(path, resolved);
    return resolved;
  } : undefined;
  const markerChecks = new Map<string, boolean>();
  const markerExists = (path: string): boolean => {
    const cached = markerChecks.get(path);
    if (cached !== undefined) return cached;
    const exists = input.markerExists(path);
    markerChecks.set(path, exists);
    return exists;
  };
  const ownerEntry = input.workspaces.find((workspace) => workspace.id === input.workspaceId);
  const options = { realpath, spelling: input.spelling };
  return (directory) => {
    // 引擎元数据和旧 DB 均可能使用正斜杠；按既有目录身份规则转换后比较。
    const platformDirectory = directory && input.sep !== "/" ? directory.split("/").join(input.sep) : directory;
    if (resolveOwningWorkspace(platformDirectory, input.workspaces, input.sep, options) !== input.workspaceId) return false;
    return !ownerEntry || !isOrphanedSubworkspaceSession({
      directory,
      ownerRoot: ownerEntry.path,
      workspaces: input.workspaces,
      options,
      markerExists,
    });
  };
}
