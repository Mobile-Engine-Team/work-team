import { subscribeIdentityRevocation } from "@/app/lib/execution-identity";
import { notifyHitlPresentation } from "./hitl-presentation";
import { getDesktopHomeDir } from "@/app/lib/desktop";
import { resolveSessionDirectory } from "@/app/lib/session-directory-registry";
import type { Client } from "@/app/types";
import { getReactQueryClient } from "@/react-app/infra/query-client";
import { isSandboxPlatformSupported } from "@/react-app/domains/shared/sandbox-status";
import {
  sandboxBlacklistVerdict,
  type SandboxPathEntry,
  type SandboxPlatform,
} from "@/react-app/domains/settings/mobilework/sandbox/rules";
import { resolvePermissionModeForRequest } from "./permission-policy";
import { applySandboxSnapshot, sandboxPendingKey, type SandboxPending } from "./sandbox-state";
import {
  forgetSandboxTrustApproval,
  isSandboxApprovalInTrustBatch,
  isSandboxSessionTrusted,
} from "./sandbox-trust";
import { syncClient, currentWorkspaceSync, workspaceSyncLeaseOwner } from "./sync/sync-registry";
import { getIdentitySnapshot } from "@/app/lib/execution-identity";
import type { SyncOptions } from "./sync/sync-types";

/**
 * 沙箱审批的「允许一次（trustOnce）」自动结算执行器 —— 工作区级单一入口，两种授权来源：
 *
 * 1. **完全访问档**：档位是客户端策略（`permission-policy`），引擎侧没有 yolo 结算通道
 *    （引擎的 `automatic()` 只读 `session.permissionMode`），完全访问承诺的「不再逐项询问」
 *    由本模块在审批到达时补上，且覆盖**全部**会话而不只是 URL 选中会话（自动化作业、用户
 *    切走的会话同样要能结算，否则工具调用会一直停在待批上直到超时）。子智能体跑在独立
 *    子会话里，其审批沿用父会话的完全访问档（档位沿父子链继承）。判定按沙箱下发的
 *    命中来源（`hitType`）：明确的 `outOfWorkDirs` 直接放行，黑名单命中与来源缺失/未知
 *    一律交人工（完全访问不豁免黑名单；2.5.1.0 起的沙箱会下发该字段，老包不再适配）。
 * 2. **信任目录（`sandbox-trust`）**：产品口径（2026-10-22 定案）是「点一次 = 本任务内后续
 *    所有审批都不再询问」，含工作区之外的路径；服务侧 `trustDir` 只覆盖被点的那一级目录、
 *    强制审批路径又不查信任表，所以「不再询问」与「并发批次一并放行」这两条也在这里执行。
 *    **黑名单命中不自动放行**（安全底线，PRD 4.4：完全访问也不豁免黑名单）。
 *
 * 可靠性语义（与 permission-auto-resolver 同款）：
 * - 幂等：同一 approvalId+token 只提交一次（在途游标，同时是审批面板的「正在结算」判据）；
 *   失败按同一键计数，连续失败达上限即停手 —— 卡片留在会话里交给人工，不静默重试成风暴。
 * - 档位判定取客户端策略（按审批自己的会话查）；应用重启后未打开过的会话一律默认档，
 *   不再回读引擎规则集（SRS 4.1.7）。
 * - 非 Windows/Linux、无活跃 sync 连接：跳过不报错，等下一次缓存写入自然重触发
 *   （待批快照的 SSE 与轮询都会写这条缓存）；目录解析不到时与审批面板同口径 ——
 *   不带头与查询参数提交，由引擎按会话定位。
 * - 黑名单判定要读策略与主目录：读不到（或策略里有渲染层解析不了的条目）按「不自动放行」
 *   处理，绝不在不确定时放行受保护路径。
 * - 审计口径：宿主自动提交带 `decisionSource:{actor:"host"}`，与用户手点可区分。
 */

/** 在途提交（approvalId+token）。 */
type SettleAttempt = { business: NonNullable<ReturnType<typeof currentWorkspaceSync>>["business"] };
const inFlight = new Map<string, SettleAttempt>();
/** 失败计数（approvalId+token）：达上限后不再自动重试。 */
const failures = new Map<string, number>();
/** 已提交但连接交接丢失回执：保留人工入口，不自动重复提交。 */
const unknownSubmissions = new Set<string>();
const MAX_ATTEMPTS = 3;

/** 策略缓存：黑名单判定用；读失败短缓存后重试（策略改动不频繁）。 */
const POLICY_TTL_MS = 60_000;
const POLICY_FAILURE_TTL_MS = 10_000;
const policies = new Map<string, { blacklist: readonly SandboxPathEntry[]; platform: SandboxPlatform; at: number; failed: boolean }>();

/** 测试接缝：客户端工厂可注入（生产恒为 sync-registry 的 syncClient）。 */
type SandboxSettleClientFactory = (input: SyncOptions) => Client;
let activeClientFactory: SandboxSettleClientFactory = syncClient;

/** 主目录（桌面桥给出，进程内不变）：黑名单内置条目 `~/.ssh/` 这类要展开后才能比较。 */
let homeDirectory: string | undefined;
/** 测试接缝：覆盖主目录（生产恒走桌面桥；web / 桌面桥缺失时为 null）。 */
let activeHomeDirectory: (() => Promise<string | null>) | null = null;

async function desktopHomeDirectory(): Promise<string | null> {
  if (homeDirectory) return homeDirectory;
  // 只在拿到值时缓存：桌面桥一时不可用不该让信任范围永久失效。
  const resolved = activeHomeDirectory ? await activeHomeDirectory() : await getDesktopHomeDir().catch(() => "");
  const value = (resolved ?? "").trim();
  if (value) homeDirectory = value;
  return value || null;
}

/** 从活跃 sync 注册表解析该工作区的连接（baseUrl/auth），无连接返回 null。 */
function workspaceSyncOptions(workspaceId: string): SyncOptions | null {
  return currentWorkspaceSync(workspaceId)?.input ?? null;
}

/**
 * 该会话是否处于「完全访问」档。档位是客户端策略（SRS 4.1.7：只活在本次进程内），
 * 不再从规则集推导 —— 应用重启后未打开的会话一律默认档。子智能体的审批回落父会话
 * 档位（完全访问沿父子链生效），`fallbackSessionId` 传根会话。
 */
function sessionInFullAccess(
  workspaceId: string,
  sessionId: string,
  fallbackSessionId: string,
): boolean {
  return resolvePermissionModeForRequest(workspaceId, sessionId, fallbackSessionId) === "full";
}

/** 黑名单判定要用的策略（含沙箱所在系统）；读不到返回 null。 */
async function sandboxBlacklistContext(
  client: Client,
  workspaceId: string,
): Promise<{ blacklist: readonly SandboxPathEntry[]; platform: SandboxPlatform } | null> {
  const cached = policies.get(workspaceId);
  const identitySnapshot = getIdentitySnapshot();
  const now = Date.now();
  if (cached && now - cached.at < (cached.failed ? POLICY_FAILURE_TTL_MS : POLICY_TTL_MS)) {
    return cached.failed ? null : { blacklist: cached.blacklist, platform: cached.platform };
  }
  try {
    const policy = await client.sandbox.policy();
    if (getIdentitySnapshot() !== identitySnapshot) return null;
    const value = {
      blacklist: policy.blacklist,
      platform: (policy.os === "WINDOWS" ? "windows" : "posix") as SandboxPlatform,
      at: now,
      failed: false,
    };
    policies.set(workspaceId, value);
    return { blacklist: value.blacklist, platform: value.platform };
  } catch (error) {
    if (getIdentitySnapshot() !== identitySnapshot) return null;
    policies.set(workspaceId, { blacklist: [], platform: "posix", at: now, failed: true });
    console.warn("[sandbox] 沙箱策略读取失败，受信范围的审批暂不自动结算:", error);
    return null;
  }
}

/**
 * 预热结算判定要用的策略与主目录：审批面板在点击后立刻据缓存判定该不该展示，
 * 先读进来才不会让已授权的条目先闪一条。失败不抛 —— 结算时各自还有「读不到不自动放行」的兜底。
 */
export async function warmSandboxAutoSettleContext(client: Client, workspaceId: string): Promise<void> {
  await Promise.all([sandboxBlacklistContext(client, workspaceId), desktopHomeDirectory()]);
  notifyHitlPresentation();
}

/** 同步判据（面板用）：策略与主目录都已就绪，且能明确判为未命中黑名单。 */
function trustedClearFromCache(workspaceId: string, path: string): boolean {
  const cached = policies.get(workspaceId);
  if (!cached || cached.failed || !homeDirectory) return false;
  return sandboxBlacklistVerdict(path, cached.blacklist, { homeDir: homeDirectory, platform: cached.platform }) === "clear";
}

/**
 * 受信范围（点过「信任目录」的会话）的审批能否自动放行：读策略与主目录判黑名单。
 * 三态里只有 `clear` 才放行 —— 读不到策略 / 主目录、或策略里有解析不了的条目时返回 false，
 * 卡片留在面板上交给人工。信任目录的承诺比完全访问宽（本任务内一律不问），所以仍需要
 * 客户端自己判一次黑名单；完全访问档按 `hitType` 判定，不走这一层。
 */
async function trustedPathClearOfBlacklist(client: Client, workspaceId: string, path: string): Promise<boolean> {
  const context = await sandboxBlacklistContext(client, workspaceId);
  if (!context) return false;
  const homeDir = await desktopHomeDirectory();
  if (!homeDir) return false;
  return sandboxBlacklistVerdict(path, context.blacklist, { homeDir, platform: context.platform }) === "clear";
}

/** 提交一次结算：成功消费批次键，失败按同一键计数（面板据此恢复展示）。 */
async function settle(
  client: Client,
  input: { workspaceId: string; rootSessionId: string; approval: SandboxPending; attemptKey: string; trusted: boolean; syncOptions: SyncOptions; attempt: SettleAttempt },
): Promise<void> {
  const { workspaceId, rootSessionId, approval, attemptKey, trusted } = input;
  const isCurrent = () => workspaceSyncOptions(workspaceId) === input.syncOptions;
  const isSameBusiness = () => !input.attempt.business.disposed && workspaceSyncLeaseOwner(workspaceId)?.business === input.attempt.business;
  let submitted = false;
  try {
    // 4.4：完全访问只按沙箱下发的命中来源结算 —— 明确的 `outOfWorkDirs` 放行；
    // 黑名单命中不自动放行；来源缺失（2.5.1.0 之前的沙箱）与未知取值不猜，交人工。
    const hitType = approval.hitType;
    if (hitType === "blacklist") return;
    const fullAccess = sessionInFullAccess(workspaceId, approval.sessionID, rootSessionId);
    if (hitType !== "outOfWorkDirs") {
      if (fullAccess) return;
      if (!trusted) return;
      if (!(await trustedPathClearOfBlacklist(client, workspaceId, approval.path))) return;
    } else if (!fullAccess && !trusted) {
      return;
    }
    const decisionSource = fullAccess
      ? { actor: "host" as const, reason: "full_access" }
      : { actor: "host" as const, reason: "session_trust" };
    const directory = resolveSessionDirectory(workspaceId, approval.sessionID) ?? undefined;
    if (!isCurrent()) return;
    submitted = true;
    const result = await client.sandbox.reply(
      approval.sessionID,
      approval.approvalId,
      approval.token,
      "trustOnce",
      directory,
      decisionSource,
    );
    if (!isCurrent()) throw new Error("连接交接后审批回执需要重新核对");
    const current = applySandboxSnapshot(workspaceId, result.snapshot);
    // 与审批面板同一口径：提交被判定为 inactive 时，只有原 token 仍在待批才算失败
    // （否则是已被处理/失效，快照已把它清掉，不重试）。
    const stillPending =
      current.instanceId === approval.instanceId &&
      current.sessionID === approval.sessionID &&
      current.pending.some((item) => item.approvalId === approval.approvalId && item.token === approval.token);
    if (result.result === "inactive" && stillPending) throw new Error("沙箱审批未确认生效");
    failures.delete(attemptKey);
    forgetSandboxTrustApproval(workspaceId, rootSessionId, approval.approvalId, approval.token);
  } catch (error) {
    if (!isSameBusiness()) return;
    if (submitted && !isCurrent()) {
      unknownSubmissions.add(attemptKey);
      return;
    }
    failures.set(attemptKey, (failures.get(attemptKey) ?? 0) + 1);
    console.warn("[sandbox] 沙箱审批自动结算失败:", error);
  } finally {
    if (inFlight.get(attemptKey) === input.attempt) inFlight.delete(attemptKey);
    if (isSameBusiness()) notifyHitlPresentation();
  }
}

/**
 * 对某根会话的待批沙箱审批执行结算：完全访问档的、或本会话已授权「不再询问」的，
 * 按 trustOnce 提交。幂等：在途/已达失败上限的条目被排除；可在任意时机重复调用。
 */
export function runSandboxAutoSettle(workspaceId: string, rootSessionId: string): void {
  if (!workspaceId || !rootSessionId || !isSandboxPlatformSupported()) return;
  const pendingList =
    getReactQueryClient().getQueryData<SandboxPending[]>(sandboxPendingKey(workspaceId, rootSessionId)) ?? [];
  if (pendingList.length === 0) return;
  const input = workspaceSyncOptions(workspaceId);
  if (!input) return;
  const entry = currentWorkspaceSync(workspaceId);
  if (!entry) return;
  const client = activeClientFactory(input);
  for (const approval of pendingList) {
    const attemptKey = `${approval.approvalId}:${approval.token}`;
    if (unknownSubmissions.has(attemptKey)) continue;
    if (inFlight.get(attemptKey)?.business === entry.business) continue;
    if ((failures.get(attemptKey) ?? 0) >= MAX_ATTEMPTS) continue;
    // 黑名单审批始终人工处理：SDK 自身也不会按 YOLO/临时文件规则自动批准。
    if (approval.hitType === "blacklist") continue;
    const trusted =
      isSandboxSessionTrusted(workspaceId, rootSessionId) ||
      isSandboxApprovalInTrustBatch(workspaceId, rootSessionId, approval.approvalId, approval.token);
    // 默认档又没有会话级授权时不必提交；档位是客户端策略，冷会话（应用重启后
    // 未打开过）一律按默认档处理（SRS 4.1.7）。
    if (!trusted && !sessionInFullAccess(workspaceId, approval.sessionID, rootSessionId)) continue;
    // 在途游标在首个 await 之前置位：同一审批重复触发只提交一次。
    const attempt = { business: entry.business };
    inFlight.set(attemptKey, attempt);
    void settle(client, { workspaceId, rootSessionId, approval, attemptKey, trusted, syncOptions: input, attempt });
  }
}

/**
 * 审批面板的展示口径：这条待批会被本模块自动结算（会话级授权/并发批次、或完全访问档）时
 * 面板不再展示，避免「已授权还闪一条」。判定不了的（策略没读到、主目录没拿到、黑名单命中）
 * 一律继续展示 —— 否则会出现「面板没有卡片、审批却一直待批到超时」的死角。失败达上限后
 * 同样恢复展示，交给人工。
 */
export function isSandboxApprovalAutoSettled(
  workspaceId: string,
  rootSessionId: string,
  approval: { approvalId: string; token: string; sessionID: string; path: string; hitType?: string },
): boolean {
  if (unknownSubmissions.has(`${approval.approvalId}:${approval.token}`)) return false;
  if ((failures.get(`${approval.approvalId}:${approval.token}`) ?? 0) >= MAX_ATTEMPTS) return false;
  if (approval.hitType === "blacklist") return false;
  // 没有活跃同步连接时结算器什么都不做：这时不能把卡片藏起来，否则审批会一直待批到超时。
  if (!workspaceSyncOptions(workspaceId)) return false;
  if (sessionInFullAccess(workspaceId, approval.sessionID, rootSessionId)) {
    // 完全访问只按明确的「工作区外」结算；来源缺失/未知不猜（沙箱 2.5.1.0 起会下发该字段）。
    return approval.hitType === "outOfWorkDirs";
  }
  const trusted =
    isSandboxSessionTrusted(workspaceId, rootSessionId) ||
    isSandboxApprovalInTrustBatch(workspaceId, rootSessionId, approval.approvalId, approval.token);
  if (!trusted) return false;
  if (approval.hitType === "outOfWorkDirs") return true;
  if (approval.hitType !== undefined) return false;
  return trustedClearFromCache(workspaceId, approval.path);
}

/** 沙箱待批缓存键形状：[ "sandbox-pending", workspaceId, rootSessionId ]。 */
function parseSandboxPendingKey(queryKey: readonly unknown[]): {
  workspaceId: string;
  rootSessionId: string;
} | null {
  if (queryKey[0] !== "sandbox-pending") return null;
  const workspaceId = queryKey[1];
  const rootSessionId = queryKey[2];
  if (typeof workspaceId !== "string" || typeof rootSessionId !== "string") return null;
  if (!workspaceId || !rootSessionId) return null;
  return { workspaceId, rootSessionId };
}

let subscribedClient: ReturnType<typeof getReactQueryClient> | null = null;

/**
 * 启动工作区级结算订阅（幂等，随首个工作区 sync 挂载，之后常驻）。订阅 react-query
 * 缓存：待批沙箱快照的任何写入（SSE 事件 / 轮询 / 恢复树）都触发一次该根会话的结算。
 * 订阅挂在**当前** query client 上；client 被整体替换后再次 ensure 会重订阅到新 client。
 */
export function ensureSandboxAutoSettleStarted(): void {
  if (!isSandboxPlatformSupported()) return;
  const client = getReactQueryClient();
  if (subscribedClient === client) return;
  subscribedClient = client;
  client.getQueryCache().subscribe((event) => {
    if (event.type !== "added" && event.type !== "updated") return;
    const parsed = parseSandboxPendingKey(event.query.queryKey);
    if (!parsed) return;
    runSandboxAutoSettle(parsed.workspaceId, parsed.rootSessionId);
  });
}

/** 测试专用：清空在途/失败游标与策略缓存（缓存由测试各自用唯一键隔离）。 */
export function __clearSandboxAutoSettleStateForTest(): void {
  unknownSubmissions.clear();
  inFlight.clear();
  failures.clear();
  policies.clear();
  homeDirectory = undefined;
}

/** 测试专用：覆盖/还原结算使用的客户端工厂（传 null 还原为生产实现）。 */
export function __setSandboxAutoSettleClientForTest(factory: SandboxSettleClientFactory | null): void {
  activeClientFactory = factory ?? syncClient;
}

/** 测试专用：覆盖/还原主目录来源（传 null 还原为桌面桥）。 */
export function __setSandboxAutoSettleHomeDirForTest(factory: (() => Promise<string | null>) | null): void {
  activeHomeDirectory = factory;
}

// 身份撤销只清本轮内存，保留订阅者。连接交接不会触发此清理。
subscribeIdentityRevocation(() => {
  unknownSubmissions.clear();
  inFlight.clear();
  failures.clear();
  policies.clear();
});
