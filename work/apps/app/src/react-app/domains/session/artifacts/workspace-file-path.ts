import type { OpenworkServerClient } from "@/app/lib/openwork-server";

/**
 * 工作区文件 → 本机绝对路径（桌面「在文件夹中显示 / 用系统程序打开」用）。
 *
 * **为什么必须走服务端**：默认工作空间的会话文件在 per-session 子目录
 * `<root>/<dirId>/` 里（模型 CWD），而渲染层只有 `sessionId`、算不出 `dirId`
 * （见服务端 files/resolve-path 与 session-subdir-map.ts）。曾经两处面板各自用
 * `` `${workspaceRoot}/${relativePath}` `` 朴素拼接，在默认工作空间下必然指向不存在的
 * 路径；而 `shell.showItemInFolder()` 对不存在的路径是**静默 no-op**，于是表现为
 * 「按钮点了没反应」——既无结果也无报错，极难归因。
 *
 * 非默认工作空间下朴素拼接恰好是对的，所以这个缺陷只在默认工作空间复现。
 *
 * 单一入口：两处面板都从这里取，不要再各自拼路径。
 */
/** 只依赖解析端点；完整 client 结构性兼容 Pick，测试可传最小 stub。 */
type AbsolutePathClient = Pick<OpenworkServerClient, "resolveWorkspaceFileAbsolutePath">;

export async function resolveWorkspaceFileAbsolutePath(
  client: AbsolutePathClient,
  workspaceId: string,
  workspaceRelativePath: string,
  sessionId?: string,
): Promise<string> {
  const resolved = await client.resolveWorkspaceFileAbsolutePath(
    workspaceId,
    workspaceRelativePath,
    sessionId,
  );
  const absolutePath = resolved?.absolutePath?.trim();
  if (!absolutePath) {
    throw new Error("无法解析文件的本机路径");
  }
  return absolutePath;
}

type ResolveWorkspaceFileAbsolutePathDeps = {
  client: AbsolutePathClient;
  workspaceId: string;
  sessionId: string;
  path: string;
};

const absolutePathCache = new Map<string, string>();

function absolutePathCacheKey(deps: Pick<ResolveWorkspaceFileAbsolutePathDeps, "workspaceId" | "sessionId" | "path">) {
  return `${deps.workspaceId}:${deps.sessionId}:${deps.path}`;
}

/**
 * 产物绝对路径解析（带进程内缓存）：产物 Tooltip 等 hover 场景复用「打开所在
 * 文件夹」的同一服务端解析通道，避免每次 hover 都发请求。缓存只存内存——解析
 * 随时可重取、落盘反而引入过期一致性问题，重启即清空；失败不缓存，下次 hover
 * 重试。返回 null 表示解析失败，调用方按自身场景降级（Tooltip 回退相对路径）。
 */
export async function resolveWorkspaceFileAbsolutePathCached(
  deps: ResolveWorkspaceFileAbsolutePathDeps,
): Promise<string | null> {
  const key = absolutePathCacheKey(deps);
  const cached = absolutePathCache.get(key);
  if (cached) return cached;
  try {
    const absolutePath = await resolveWorkspaceFileAbsolutePath(
      deps.client,
      deps.workspaceId,
      deps.path,
      deps.sessionId,
    );
    absolutePathCache.set(key, absolutePath);
    return absolutePath;
  } catch {
    return null;
  }
}

/** 测试用：清空缓存。 */
export function resetWorkspaceAbsolutePathCache() {
  absolutePathCache.clear();
}
