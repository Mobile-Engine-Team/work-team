import { subscribeIdentityRevocation } from "./execution-identity";
/**
 * 会话父子关系注册表：`${workspaceId}:${sessionId}` → parentSessionId。
 *
 * 子智能体（subagent）跑在**独立的子会话**里。它们发出的权限/提问请求带的是子会话 id，
 * 而渲染层只读「当前选中会话」那一个 key，且同步层的 `isTrackedSession` 只认用户正在看的
 * 会话 —— 结果子会话的审批请求既不入缓存也不渲染，opencode 那边的 Deferred 又没有超时，
 * 任务就永久卡住（界面显示「处理中」，实际永远不动）。
 *
 * 这张表让同步层能把子会话的阻塞态**上浮到根会话**去展示与批复。写入源是 SSE
 * `session.updated` 的 `info.parentID`，登记时机与 `session-directory-registry` 并列 ——
 * 都在 `isTrackedSession` 闸门之前，否则未被 track 的子会话根本没机会登记。
 *
 * 与目录注册表同为进程内存、不持久化：重连时 `session.updated` 会重新灌入；解析不到父级
 * 时一律退化为「自身即根」，宁可少上浮一层，也不要把请求丢给错误的会话。
 */

const sessionParents = new Map<string, string>();

/** 上溯深度上限。真实的子智能体嵌套只有一两层，这里纯粹是防御脏数据成环/超长链。 */
const MAX_ANCESTOR_DEPTH = 32;

function registryKey(workspaceId: string, sessionId: string) {
  return `${workspaceId}:${sessionId}`;
}

export function registerSessionParent(
  workspaceId: string,
  sessionId: string,
  parentId: string | null | undefined,
) {
  const child = sessionId?.trim();
  const parent = parentId?.trim();
  if (!child || !parent) return;
  // 自指会让上溯永远停在原地；直接丢弃，等同于「无父级」。
  if (child === parent) return;
  sessionParents.set(registryKey(workspaceId, child), parent);
}

export function resolveSessionParent(workspaceId: string, sessionId: string): string | null {
  return sessionParents.get(registryKey(workspaceId, sessionId)) ?? null;
}

/**
 * 沿父链上溯到根会话；无父级 / 解析不到时返回自身。
 *
 * 带成环保护：脏数据（A→B→A）不能让调用方死循环 —— 这条路径跑在 SSE 事件处理里，
 * 转不出来就是整个同步层卡死。
 */
export function resolveRootSessionId(workspaceId: string, sessionId: string): string {
  const start = sessionId?.trim();
  if (!start) return "";
  const seen = new Set<string>([start]);
  let current = start;
  for (let depth = 0; depth < MAX_ANCESTOR_DEPTH; depth += 1) {
    const parent = resolveSessionParent(workspaceId, current);
    if (!parent || seen.has(parent)) return current;
    seen.add(parent);
    current = parent;
  }
  return current;
}

/** `sessionId` 是否是 `ancestorId` 的后代（严格后代，自身不算）。 */
export function isDescendantSession(
  workspaceId: string,
  ancestorId: string,
  sessionId: string,
): boolean {
  const ancestor = ancestorId?.trim();
  const start = sessionId?.trim();
  if (!ancestor || !start || ancestor === start) return false;
  const seen = new Set<string>([start]);
  let current = start;
  for (let depth = 0; depth < MAX_ANCESTOR_DEPTH; depth += 1) {
    const parent = resolveSessionParent(workspaceId, current);
    if (!parent || seen.has(parent)) return false;
    if (parent === ancestor) return true;
    seen.add(parent);
    current = parent;
  }
  return false;
}

export function forgetSessionParent(workspaceId: string, sessionId: string) {
  sessionParents.delete(registryKey(workspaceId, sessionId));
}

/** 测试用：清空整张注册表。 */
export function resetSessionParentRegistry() {
  sessionParents.clear();
}

subscribeIdentityRevocation(resetSessionParentRegistry);
