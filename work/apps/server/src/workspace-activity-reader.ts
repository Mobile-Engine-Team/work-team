/**
 * 工作区活跃态读取——供 sidebar 轮询与 reload 门禁使用。
 *
 * 于 server.ts 中提取，使 activity-scan 域的业务逻辑进入 changed-core-coverage 门禁
 * （与 workspace-activity-scan.ts 同级覆盖）。模块通过依赖注入解耦对
 * createWorkspaceOpencodeClient 的依赖，调用方（server.ts）传入工厂实现。
 */
import type { ServerConfig, WorkspaceInfo } from "./types.js";
import { ApiError } from "./errors.js";
import { z } from "zod";
import { hasOpencodeDirectoryBeenTouched } from "./opencode-touched-directories.js";
import {
  listWorkspaceActivityScanDirectories,
  mergeActivitySummaries,
  selectWorkspaceActivityScanDirectories,
  type WorkspaceActivityState,
} from "./workspace-activity-scan.js";

/** OpenCode 客户端的最小接口——仅覆盖 activity 探测所需的方法。 */
export interface OpencodeActivityClient {
  session: {
    status(): Promise<{
      data?: Record<string, { type?: string }>;
      error?: unknown;
      response: Response;
    }>;
  };
  permission: {
    list(): Promise<{
      data?: Array<{ sessionID?: string }>;
      error?: unknown;
      response: Response;
    }>;
  };
  question: {
    list(): Promise<{
      data?: Array<{ sessionID?: string }>;
      error?: unknown;
      response: Response;
    }>;
  };
}

/** 工厂：创建带 markTouched 选项的 OpenCode 客户端。 */
export type OpencodeActivityClientFactory = (
  config: ServerConfig,
  workspace: WorkspaceInfo,
  directoryOverride?: string,
  options?: { markTouched?: boolean },
) => OpencodeActivityClient;

/** 工作区默认会话子目录解析器（server.ts 中 resolveWorkspaceSessionSubdirectories 的签名）。 */
export type SessionSubdirectoryResolver = (workspace: WorkspaceInfo) => readonly string[];

/**
 * 协调器就绪事实解析器：给定候选目录（root + touched 子目录），返回其中**协调器确认
 * 已就绪**的子集。调用方（server.ts）把它绑到 `instancePreparation.readyDirectories`；
 * 协调器缺省或工作区非受管本地引擎时**不提供**，观察退回旧的 touched 口径。
 */
export type ActivityReadyDirectoryResolver = (
  candidates: readonly string[],
) => Promise<ReadonlySet<string>>;

// 严格门禁不能把未知状态、损坏快照或没有归属的待应答误判为空闲。
const statusSnapshot = z.record(z.string(), z.object({ type: z.enum(["idle", "busy", "retry"]) }));
const pendingSnapshot = z.array(z.object({ sessionID: z.string().min(1) }));

/**
 * 查询单个 OpenCode 目录的活跃态。
 *
 * 使用 markTouched: false 创建客户端——这是只读观察（busy 探测 / 侧边栏轮询），
 * 不是真实业务请求。若顺手 markTouched，冷目录会被「洗白」成热目录，reload 的
 * untouched-skip 过滤自此失效。
 */
export async function readOpencodeActivityAtDirectory(
  config: ServerConfig,
  workspace: WorkspaceInfo,
  createClient: OpencodeActivityClientFactory,
  directory?: string | null,
  options?: { strict?: boolean },
): Promise<Record<string, WorkspaceActivityState>> {
  try {
    const trimmed = directory?.trim() ?? "";
    const opencode = trimmed
      ? createClient(config, workspace, trimmed, { markTouched: false })
      : createClient(config, workspace, undefined, { markTouched: false });
    const [statusResult, permissionsResult, questionsResult] = await Promise.all([
      opencode.session.status(),
      opencode.permission.list(),
      opencode.question.list(),
    ]);
    if (options?.strict && (
      [statusResult, permissionsResult, questionsResult].some(result => result.error !== undefined || !result.response?.ok)
      || !statusSnapshot.safeParse(statusResult.data).success
      || !pendingSnapshot.safeParse(permissionsResult.data).success
      || !pendingSnapshot.safeParse(questionsResult.data).success
    )) {
      throw new ApiError(502, "skills_activity_unavailable", "无法确认任务是否结束，技能配置尚未应用");
    }
    const out: Record<string, WorkspaceActivityState> = {};
    for (const [sessionId, status] of Object.entries(statusResult.data ?? {})) {
      if (status?.type === "busy" || status?.type === "retry") out[sessionId] = "busy";
    }
    for (const permission of permissionsResult.data ?? []) {
      if (typeof permission.sessionID === "string") out[permission.sessionID] = "waiting";
    }
    for (const question of questionsResult.data ?? []) {
      if (typeof question.sessionID === "string") out[question.sessionID] = "waiting";
    }
    return out;
  } catch (error) {
    if (options?.strict) throw error;
    return {};
  }
}

/**
 * 一个工作区的实时活跃态汇总（执行中 / 待确认）——供左边栏对非选中工作区做
 * 低频轮询兜底（选中工作区走 SSE 事件流）。把 opencode 的 session.status() +
 * permission.list() + question.list() 聚合为一次响应，只回传非 idle 的会话：
 * `waiting`（有待处理权限/提问）优先于 `busy`（正在运行）。读不到时回传空表。
 *
 * 默认工作区会话跑在各 session 子目录实例上，与 reload/reply 一致扫描 root +
 * touched 子目录（冷目录不扫——扫它会冷启实例；且探测用 markTouched:false 的
 * client，只读观察不会把冷目录「洗白」进 touched 集合）。
 *
 * 提供 `observeReadyDirectories`（协调器在场）时口径升级为「只观察协调器确认就绪的实例」，
 * 包含 root：非选中工作区的侧栏轮询不再无条件扫 root、持续冷启它。协调器缺省时保留旧的
 * touched 口径，见函数体内「无从观察 ≠ 确认 idle」的显式分支。
 * 见 `apps/app/pr/mobilework-sidebar-session-status.md` §8。
 */
export async function readWorkspaceActivitySummary(
  config: ServerConfig,
  workspace: WorkspaceInfo,
  rootDirectory: string | null,
  createClient: OpencodeActivityClientFactory,
  resolveSubdirectories: SessionSubdirectoryResolver,
  options?: { touchedOnly?: boolean; observeReadyDirectories?: ActivityReadyDirectoryResolver; strict?: boolean },
): Promise<Record<string, WorkspaceActivityState>> {
  const sessionSubdirectories = resolveSubdirectories(workspace);
  // 有了协调器就把它的事实当唯一观察口径：候选集合先按旧口径枚举（root + touched 子目录），
  // 再问协调器「这些里面哪些真的有就绪实例」。协调器缺省 ⇒ `ready` 为 null ⇒ 不注入谓词，
  // 扫描保持旧行为。
  const observeReady = options?.observeReadyDirectories;
  const ready = observeReady
    ? await observeReady(
      listWorkspaceActivityScanDirectories({
        rootDirectory,
        sessionSubdirectories,
        isTouched: hasOpencodeDirectoryBeenTouched,
      }),
    )
    : null;
  const directories = selectWorkspaceActivityScanDirectories({
    rootDirectory,
    sessionSubdirectories,
    touchedOnly: options?.touchedOnly === true,
    isTouched: hasOpencodeDirectoryBeenTouched,
    ...(ready ? { isObservable: (directory: string) => ready.has(directory) } : {}),
  });
  if (directories.length === 0) {
    // 显式分支，取向是「不谎报」而非「多查一次」：
    // - `ready` 非 null（协调器在场）且可观察集合为空：受管本地引擎没有任何就绪实例，
    //   不存在能持有忙会话的目录 ⇒ 空表。**绝不能**沿着下面的回落去查默认实例——那正是
    //   非选中工作区 20s 侧栏轮询持续冷启其根实例的那条路（本片要消除的行为）。
    // - `touchedOnly` 且 root 可解析：reload 预检的既有契约，root 未 touched ⇒ 无实例。
    // 「没有任何协调器就绪事实」≠「确认 idle」：绕过代理建立的实例（旁路实例、
    // 代理 fail-open）协调器不认识。所以**只有** `observeReadyDirectories`
    // 缺省（无从观察）时才保留下面回落到默认实例的旧行为；把「无从观察」当成「确认 idle」
    // 会漏报旁路实例上的忙会话。协调器在场时的残余（漏一次忙闲徽标）按「宁可漏徽标，
    // 不可 20s 一次冷启根」接受，记入 docs/designs/cold-hot-session-port.md §3.21。
    // strict（技能应用 busy 判定）透传到每一次实例读取：任一子请求失败即 502，
    // 宁可挡住应用也不可在「不确定是否空闲」时放行。
    if (ready || (options?.touchedOnly && rootDirectory)) return {};
    return readOpencodeActivityAtDirectory(config, workspace, createClient, null, options);
  }
  const parts = await Promise.all(
    directories.map((directory) =>
      readOpencodeActivityAtDirectory(config, workspace, createClient, directory, options),
    ),
  );
  return mergeActivitySummaries(parts);
}

/**
 * 工作区是否有活跃会话（reload 门禁用）。
 *
 * 冷目录不可能有活跃会话——查询它只是为了决定 reload 是否可以 dispose 旧实例，
 * 之后 reload 会马上把刚冷启的新实例销毁。先过滤再扫描；协调器在场时再按协调器就绪
 * 事实收窄（见 readWorkspaceActivitySummary）。
 */
export async function workspaceHasBusySessions(
  config: ServerConfig,
  workspace: WorkspaceInfo,
  rootDirectory: string | null,
  createClient: OpencodeActivityClientFactory,
  resolveSubdirectories: SessionSubdirectoryResolver,
  options?: { observeReadyDirectories?: ActivityReadyDirectoryResolver; strict?: boolean },
): Promise<boolean> {
  const summary = await readWorkspaceActivitySummary(
    config,
    workspace,
    rootDirectory,
    createClient,
    resolveSubdirectories,
    { touchedOnly: true, ...options },
  );
  return Object.keys(summary).length > 0;
}
