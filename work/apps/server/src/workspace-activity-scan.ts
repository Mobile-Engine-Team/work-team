import { normalizeOpencodeDirectory } from "./opencode-touched-directories.js";

export type WorkspaceActivityState = "busy" | "waiting";

/**
 * 与 reply/reload 同一 `isTouched` 口径（sessionless-reply-routing.ts /
 * opencode-reload-targets.ts）：root 在旧口径下始终扫描（非默认工作区唯一实例、默认
 * 工作区可能有子目录隔离前的遗留会话），session 子目录只扫 touched 的。
 *
 * 未 touched 的子目录没有 live 实例，扫它会冷启一个完整 opencode 实例
 * （60-120s+，见 opencode-touched-directories.ts）——20s 轮询 × N 个冷子目录
 * 就是冷启风暴。先过滤再扫描，消除冷启。
 *
 * `isObservable`（可选）把「touched 近似」升级成**协调器事实**：提供时每个候选
 * （含 root）都必须被协调器确认为有就绪实例才扫描。非选中工作区的侧栏轮询正是靠它
 * 收口「20s 轮询持续冷启其根实例」——root 没有任何协调器就绪事实就不扫，而不是无条件
 * 先扫一遍。
 *
 * **缺省 `isObservable` 时保持旧行为（无条件带 root）**：没有协调器就说不上「观察」，
 * 此时把 root 摘掉等于用「无从观察」冒充「确认 idle」，会漏报旁路实例上的忙会话。
 * 两种情形的取舍写成显式分支（调用方：workspace-activity-reader.ts），不在本函数里
 * 用「猜」代替事实。
 *
 * 扫描动作本身不得 markOpencodeDirectoryTouched：探测方（readOpencodeActivityAtDirectory）
 * 一律用 markTouched:false 的 client，否则只读观察会把冷目录「洗白」成热目录，
 * reload 的 untouched-skip 过滤自此失效。
 */
export function listWorkspaceActivityScanDirectories(input: {
  rootDirectory: string | null;
  sessionSubdirectories: readonly string[];
  isTouched: (directory: string) => boolean;
  /** 协调器事实谓词：提供时 root 与子目录都必须可观察；缺省时 root 无条件保留。 */
  isObservable?: (directory: string) => boolean;
}): string[] {
  const root = input.rootDirectory?.trim() ?? "";
  if (!root) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (candidate: string) => {
    const trimmed = candidate?.trim() ?? "";
    if (!trimmed) return;
    const key = normalizeOpencodeDirectory(trimmed);
    if (seen.has(key)) return;
    seen.add(key);
    out.push(trimmed);
  };
  const observable = input.isObservable;
  const canObserve = (directory: string) => !observable || observable(directory);
  if (canObserve(root)) push(root);
  for (const subdir of input.sessionSubdirectories) {
    // 子目录两个条件都要过：touched（曾有代理请求进来）且协调器确认就绪。warming/failed/stale
    // 的目录被协调器排除——它们还没有可用实例，不可能持有忙会话；旁路建立的子目录实例则因为
    // 不经代理而不在 touched 里，两种口径都不会误扫。
    if (!input.isTouched(subdir) || !canObserve(subdir)) continue;
    push(subdir);
  }
  return out;
}

/**
 * Reload preflight must inspect only directories that can already own a live
 * OpenCode instance. Sidebar activity reads keep the root plus touched session
 * subdirectories; reload preflight additionally requires the root to be touched.
 * 提供 `isObservable` 时两者都再过一层协调器就绪事实（见
 * listWorkspaceActivityScanDirectories）。
 */
export function selectWorkspaceActivityScanDirectories(input: {
  rootDirectory: string | null;
  sessionSubdirectories: readonly string[];
  touchedOnly: boolean;
  isTouched: (directory: string) => boolean;
  isObservable?: (directory: string) => boolean;
}): string[] {
  const directories = listWorkspaceActivityScanDirectories(input);
  return input.touchedOnly
    ? directories.filter((directory) => input.isTouched(directory))
    : directories;
}

/** 合并多实例 activity；waiting 优先于 busy。 */
export function mergeActivitySummaries(
  parts: ReadonlyArray<Record<string, WorkspaceActivityState>>,
): Record<string, WorkspaceActivityState> {
  const out: Record<string, WorkspaceActivityState> = {};
  for (const part of parts) {
    for (const [sessionId, state] of Object.entries(part)) {
      if (state === "waiting" || out[sessionId] !== "waiting") {
        out[sessionId] = state;
      }
    }
  }
  return out;
}
