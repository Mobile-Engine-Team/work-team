/**
 * Permission/question replies must reach the OpenCode instance that owns the
 * pending request's Deferred — and in the default (scratch) workspace that is a
 * per-session subdirectory instance, not the workspace root.
 *
 * Why a fan-out is needed at all: `/permission/:requestID/reply`,
 * `/question/:requestID/reply` and `/question/:requestID/reject` carry no
 * session id, so nothing in the path tells the engine (or us) which instance
 * holds the request. OpenCode resolves the target instance as
 *
 *   `?directory=` → `x-opencode-directory` header → `process.cwd()`
 *
 * (workspace-routing.ts `defaultDirectory`), and its session-based override only
 * fires for `/session/:id/...` paths (`getWorkspaceRouteSessionID`). There is **no
 * global lookup across instances** — omitting the directory does not search, it
 * falls back to the engine's cwd. So a reply aimed at the wrong directory returns
 * `PermissionNotFoundError` / `QuestionNotFoundError` (404), which callers
 * reasonably read as "already resolved" — dropping the card and stranding the tool
 * call forever. Subagents hit this most: their pending request belongs to a child
 * session that may not be in the caller's session cache, so the caller cannot
 * resolve its directory either.
 *
 * The fix is to walk the live session subdirectories and let the workspace root
 * be the fallback at the END of the list (`rootOrder: "last"`). Root-first used
 * to be the default because it is "always correct" as a first guess — but on a
 * cold engine that guess *boots the root instance* (60-120s+) for a reply that
 * almost always belongs to a session subdirectory, and marking the root touched
 * then makes the next status poll query it again (a self-sustaining loop). Root
 * is still never dropped: it is the correct — and only — target for a
 * non-default workspace, for a legacy default-workspace session that predates
 * subdir isolation, and for the two bypass paths that hold pending requests on
 * the root without the coordinator knowing: internal bypass runtimes have their own
 * engine URL, and the proxy itself fails open
 * when preparation cannot be accepted. Those are covered by the fallback, not by
 * being the first guess.
 */
import { engineDirectoryKey } from "./on-disk-directory.js";
import { normalizeOpencodeDirectory } from "./opencode-touched-directories.js";

/** HITL routes that carry no session id, so the owning instance is unknown. */
const SESSIONLESS_REPLY_PATTERN = /^\/(?:permission\/[^/]+\/reply|question\/[^/]+\/(?:reply|reject))$/;

/**
 * Does this request need the retry fan-out?
 *
 * Deliberately narrow: only POSTs to the sessionless HITL routes above. Anything
 * that names its session in the path is already routed correctly by
 * `classifyOpencodeSessionRequest`, and a fan-out there would be wasted work.
 */
export function isSessionlessReplyRequest(method: string, path: string): boolean {
  if (method.toUpperCase() !== "POST") return false;
  const clean = path.split("?")[0].replace(/\/+$/, "");
  return SESSIONLESS_REPLY_PATTERN.test(clean);
}

/**
 * A 404 `PermissionNotFoundError` / `QuestionNotFoundError` means "this instance
 * does not hold that request" — the one case where trying another directory can
 * help. Every other status is a real answer (success, auth failure, bad payload)
 * and must be returned as-is rather than re-sent to further instances.
 *
 * Matches the renderer's `isPermissionNotFoundError`口径: the tagged `_tag`
 * first, then a message probe, so a shape change upstream degrades to "no retry"
 * rather than to a wrong retry.
 */
export function isReplyNotFoundBody(status: number, body: string): boolean {
  if (status !== 404) return false;
  return /PermissionNotFoundError|QuestionNotFoundError|(?:Permission|Question) request not found/i.test(body);
}

/**
 * 客户端定向目录（渲染层按 `session-directory-registry` 解析出的会话真实目录）排在候选最前。
 *
 * 哪条目录持有这个 pending，客户端有确切答案：会话的真实目录由引擎的 `session.updated`
 * 登记在渲染层注册表里，HITL 快照本来就靠它带目录拉取（`hitl-snapshot.ts`）。应答又带上了
 * 这个目录，代理入口的归属护栏已保证它在本工作区内（越界 403）。先按它精确命中，是为了
 * 兜住「协调器 `readyDirectories` 为空」的窗口——初始化持续失败但实例已存在时，只按就绪
 * 过滤会让候选只剩 root，应答全 404 被当成「已处理」丢掉。未命中仍走原扇出兜底。
 *
 * 去重按目录**身份键** `engineDirectoryKey`（realpath + 磁盘真实拼写 + 平台折叠；与
 * `opencode-touched-directories.ts` 的 touched 集合同一口径）——同一目录换个拼写不重复发一次。
 */
export function withPreferredReplyDirectory(
  preferred: string | null | undefined,
  directories: readonly string[],
): string[] {
  const trimmed = preferred?.trim();
  if (!trimmed) return [...directories];
  const key = engineDirectoryKey(trimmed);
  return [trimmed, ...directories.filter((directory) => engineDirectoryKey(directory) !== key)];
}

/**
 * Ordered directories to try for a sessionless reply: each live session
 * subdirectory, then — by default first, opt-in last — the workspace root.
 *
 * `rootOrder` defaults to `"first"` so the shared alias used by the status
 * aggregation (`session-status-aggregate.ts` re-exports this function as
 * `resolveSessionStatusDirectories`) keeps its existing contract, including the
 * non-default-workspace case where root is the only target. The reply fan-out
 * passes `"last"`: the root is the fallback for what a live subdirectory cannot
 * answer, not the first probe.
 *
 * Why root must stay in the list at all (never delete it): a non-default
 * workspace has only the root, a legacy default-workspace session created before
 * subdir isolation lives in the root, and two legacy/bypass paths can hold a
 * pending request on the root that no coordinator will ever report as ready —
 * internal bypass runtimes, and the proxy's own fail-open
 * fallback. The fallback
 * position is what keeps those working without paying a cold root boot on the
 * common path.
 *
 * Only *touched* subdirectories are included. An untouched directory has no live
 * instance, so it cannot hold a pending request, and probing it would force a
 * full cold instance boot (60-120s+, see opencode-touched-directories.ts) to
 * learn nothing. Duplicates collapse by normalized path so Windows' two spellings
 * of one directory are not tried twice.
 */
export function resolveSessionlessReplyDirectories(input: {
  rootDirectory: string;
  sessionSubdirectories: readonly string[];
  isTouched: (directory: string) => boolean;
  /** `"first"`（缺省）= 根目录优先；`"last"` = 已就绪子目录优先，根目录兜底。 */
  rootOrder?: "first" | "last";
}): string[] {
  const ordered: string[] = [];
  const seen = new Set<string>();
  const push = (candidate: string) => {
    const trimmed = candidate?.trim() ?? "";
    if (!trimmed) return;
    const key = normalizeOpencodeDirectory(trimmed);
    if (seen.has(key)) return;
    seen.add(key);
    ordered.push(trimmed);
  };

  if ((input.rootOrder ?? "first") === "first") push(input.rootDirectory);
  for (const subdir of input.sessionSubdirectories) {
    if (input.isTouched(subdir)) push(subdir);
  }
  // 末位兜底：子目录全 404（或一个都没就绪）时仍然答得到 root 上挂着的遗留/旁路请求。
  if (input.rootOrder === "last") push(input.rootDirectory);
  return ordered;
}
