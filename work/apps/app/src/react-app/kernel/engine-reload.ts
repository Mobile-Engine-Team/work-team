/** @jsxImportSource react */
import { create } from "zustand";

import {
  OpenworkServerError,
  createOpenworkServerClient,
  isOpenworkRequestTimeoutError,
} from "@/app/lib/openwork-server";
import { resolveOpenworkConnection } from "@/react-app/shell/openwork-connection";
import { isTransientRequestFailure } from "@/app/lib/runtime-availability";
import {
  isBusySessionActivityStatus,
  useSessionActivityStore,
} from "@/react-app/domains/session/status/session-activity-store";
import { invalidateSessionSkillDisplayState } from "@/react-app/domains/shared/skill-display-query";
import { invalidateSkillApplicationState } from "@/react-app/domains/shared/skill-application-query";
import { clearPendingConfigItems } from "@/react-app/domains/shared/pending-config-items-store";
import {
  cancelConversationMemoryRuns,
  isAnyConversationMemoryRunning,
  isConversationMemoryRunning,
} from "@/react-app/domains/shared/conversation-memory-runs";
import {
  hasTrackedPendingChange,
  pendingChangeSignature,
} from "@/react-app/domains/shared/pending-change-signature";
import { dispatchWorkspaceModelsInvalidated } from "@/app/lib/provider-events";
import { reloadWouldInterruptRun } from "./reload-busy";

export { EngineReloadCancelledError, isEngineReloadCancelledError } from "./engine-reload-cancelled";

/**
 * 工作区引擎 reload / activate 的统一协调层（客户端门禁）。
 *
 * 与服务端契约对齐：`POST /workspace/:id/engine/reload` 与
 * `POST /workspaces/:id/activate` 在检测到工作区有活跃会话时会跳过
 * dispose/reload（除非 `force=true`），仅更新注册表或返回 deferred。
 *
 * 客户端忙碌呈现来自 `session-activity-store`，门禁经服务端聚合快照复核。
 * 所有 reloadEngine / activateWorkspace 调用必须经本模块，禁止直调 SDK。
 *
 * `prompt` 模式**等待用户点击**后才 resolve（见 requestPromptDecision）：门禁弹窗是
 * 这次 reload 请求的一部分，调用方必须能按用户的选择决定自己是继续还是中止。
 */
export type EngineReloadMode = "prompt" | "defer" | "force";

/** reload 触发来源:auto(事件驱动自动 reload)与 manual(用户显式点击)的失败语义不同。 */
export type EngineReloadOrigin = "auto" | "manual";

/**
 * reload 失败分类:
 * - transport:网络/传输层故障(fetch 失败,服务端 503 network_unavailable);
 * - timeout:请求超时(语言无关标记,见 MOBILEWORK_REQUEST_TIMEOUT_ERROR_NAME);
 * - unavailable:客户端拿不到引擎连接(baseUrl 缺失等);
 * - rejected:服务端明确返回了 HTTP 错误响应。
 * transport / timeout / unavailable 视为瞬态,允许按指南 §2.9 透明重试一次并排队补做;
 * rejected 是确定性失败,重试无意义。
 */
export type EngineReloadFailure = "transport" | "timeout" | "unavailable" | "rejected";

export type EngineReloadResult = {
  /** 请求已满足；配置已确认且无需释放实例时也为 true，活动收尾独立按实际效果决定。 */
  reloaded: boolean;
  deferred: boolean;
  /**
   * 用户在门禁弹窗点了「取消」。与 `deferred`（门禁已接管、idle 后自动补重载）不同，
   * `cancelled` 表示**这次不重载、以后也不补**，发起方应中止自己的流程。
   */
  cancelled: boolean;
  failure?: EngineReloadFailure;
  message?: string;
  /**
   * 服务端 reload 成功时返回的事件游标(ReloadEventStore 全局 seq)。调用方用它
   * ack「自己写入引发的、reload 前已记录」的 reload 事件,替代时间窗抑制。
   */
  eventCursor?: number;
};

export type WorkspaceActivateResult = {
  activeId: string;
  reloaded: boolean;
  deferred: boolean;
};

/** 该工作区是否有任一会话正在忙(流式生成 / 等待权限 / 压缩)。 */
export function isWorkspaceBusy(workspaceId: string): boolean {
  const statuses = useSessionActivityStore.getState().statusesByWorkspaceId[workspaceId] ?? {};
  return Object.values(statuses).some(isBusySessionActivityStatus);
}

async function resolveEngineClient() {
  const { normalizedBaseUrl, resolvedToken } = await resolveOpenworkConnection();
  if (!normalizedBaseUrl) return null;
  return createOpenworkServerClient({ baseUrl: normalizedBaseUrl, token: resolvedToken || undefined });
}

/**
 * force reload 要 dispose 工作区 root + 所有会话子目录的 opencode 实例再冷启动,
 * 窗口期经常超过全局 10s(timeouts.config)预算——超时不代表失败,只是还没 dispose 完。
 * reload 请求独立放宽到 30s,不改动全局 config 预算。
 */
export const ENGINE_RELOAD_TIMEOUT_MS = 30_000;

type EngineReloadClient = Pick<
  ReturnType<typeof createOpenworkServerClient>,
  "reloadEngine"
> & Partial<Pick<ReturnType<typeof createOpenworkServerClient>, "activateWorkspace">>;

let engineReloadClientResolverForTests: (() => Promise<EngineReloadClient | null>) | null = null;

/** 仅测试用:替换 reload 的引擎 client 解析;传 null 恢复默认走真实连接。 */
export function setEngineReloadClientResolverForTests(
  resolver: (() => Promise<EngineReloadClient | null>) | null,
): void {
  engineReloadClientResolverForTests = resolver;
}

let engineBusyReaderForTests: ((workspaceId: string) => Promise<Set<string> | null>) | null = null;

/** 仅测试用:替换门禁里的引擎忙闲快照读取;传 null 恢复默认走真实服务端。 */
export function setEngineBusyReaderForTests(
  reader: ((workspaceId: string) => Promise<Set<string> | null>) | null,
): void {
  engineBusyReaderForTests = reader;
}

/**
 * 门禁复核用的引擎忙闲快照：`activitySummary` 由服务端跨实例聚合（root + 各会话
 * 子目录），返回 busy / waiting 两类，等待确认同样会被 reload 打断，故都算忙。
 *
 * 读不到（未连接、超时、端点异常）返回 null —— 调用方必须据此保守处理，不能用
 * 「读不到 = 空闲」放行 reload。刻意不用带 directory 的定向客户端：定向读只问单个
 * 实例，会漏掉子目录里在跑的会话。
 */
async function readEngineBusySessionsForReload(workspaceId: string): Promise<Set<string> | null> {
  try {
    if (engineBusyReaderForTests) return await engineBusyReaderForTests(workspaceId);
    const client = await resolveEngineClient();
    if (!client) return null;
    const { sessions } = await client.activitySummary(workspaceId);
    const busy = new Set<string>();
    for (const [sessionId, kind] of Object.entries(sessions ?? {})) {
      if (kind === "busy" || kind === "waiting") busy.add(sessionId);
    }
    return busy;
  } catch {
    return null;
  }
}

/** 把 reload 调用的异常分类成失败语义(不再静默吞掉)。 */
function classifyReloadError(error: unknown): { failure: EngineReloadFailure; message?: string } {
  if (isOpenworkRequestTimeoutError(error)) return { failure: "timeout" };
  if (error instanceof OpenworkServerError) {
    // 瞬态判定委托 runtime-availability SSOT：network_unavailable 之外，503
    // workspace_instances_starting（引擎冷启动）、408/502/504 网关抖动同样是
    // 传输层瞬时故障，允许 §2.9 透明重试一次；其余（4xx/500 业务错误）不重试。
    if (isTransientRequestFailure(error)) {
      return { failure: "transport", message: error.diagnosticMessage };
    }
    return { failure: "rejected", message: error.diagnosticMessage || error.message };
  }
  // 非服务端错误(连接解析异常等)按瞬态传输故障归类,允许 §2.9 透明重试一次。
  return { failure: "transport", message: error instanceof Error ? error.message : undefined };
}

/**
 * reload 单飞（C5）：同一工作区在飞的 reload 只执行一次，并发调用共享同一
 * Promise。事故的放大机制之一是多个 defer 源对同一工作区连发 reload（实证
 * 1 分钟内 3 次全量 dispose）；与服务端单飞（server engineReloadInFlight）
 * 构成双侧去重。幂等合并，非重试（§2.6 不涉及）。
 */
type ReloadFlight = { kind: "reload"; ifChanged: boolean; promise: Promise<EngineReloadResult> };
type WorkspaceTransitionFlight = ReloadFlight | { kind: "activate"; promise: Promise<WorkspaceActivateResult | null> };
const engineReloadInFlight = new Map<string, Set<WorkspaceTransitionFlight>>();

function registerWorkspaceTransition(id: string, flight: WorkspaceTransitionFlight): () => void {
  const flights = engineReloadInFlight.get(id) ?? new Set<WorkspaceTransitionFlight>();
  flights.add(flight);
  engineReloadInFlight.set(id, flights);
  return () => {
    flights.delete(flight);
    if (flights.size === 0) engineReloadInFlight.delete(id);
  };
}

/** 重载事务持有开始时的运行范围；配置确认与实际实例重载分别收尾。 */
function beginWorkspaceTransition(id: string) {
  const completeActivity = useSessionActivityStore.getState().beginWorkspaceReload(id);
  return (result: { reloaded?: boolean; unchanged?: boolean }) => {
    const outcome = result.reloaded === false ? "not-applied" : result.unchanged ? "unchanged" : "reloaded";
    switch (outcome) {
      case "reloaded":
        completeActivity();
        dispatchWorkspaceModelsInvalidated({ workspaceId: id, reason: "engine-reload" });
        void invalidateSessionSkillDisplayState(id);
        void invalidateSkillApplicationState();
        clearPendingConfigItems(id);
        break;
      case "unchanged":
        clearPendingConfigItems(id);
        break;
      case "not-applied":
        break;
    }
  };
}

/**
 * force 请求在「有在飞 reload」时最多等几轮。
 * 每轮等一个有在飞的请求结算；只有它**没真重载**才继续（见 `reloadWorkspaceEngineById`）。
 * 有界是防病态情况（连续不断的非 force 请求）把「立即终止并生效」无限期推迟。
 */
const ENGINE_RELOAD_FORCE_WAIT_ATTEMPTS = 3;

/**
 * 等待该工作区已经开始的 reload 落地。
 *
 * prompt 派发用它封住「reload 已通过 idle 检查、但 prompt 尚未登记 busy」的窗口：
 * 若 reload 已在飞，先等它结束；返回后调用方必须在下一次 await 前同步登记 busy，
 * 让之后的新 reload 统一走 requestEngineReload 的 defer 门禁。
 */
export async function waitForWorkspaceEngineReload(workspaceId: string): Promise<void> {
  const id = workspaceId.trim();
  if (!id) return;
  while (engineReloadInFlight.has(id)) {
    await Promise.all(Array.from(engineReloadInFlight.get(id) ?? [], entry => entry.promise));
  }
}

/**
 * 底层执行:重载指定工作区的引擎。与服务端 busy 契约对齐；force 时无视 busy。
 * transport / timeout 透明重试一次(指南 §2.9 传输层瞬时故障),再失败才按分类返回。
 */
export async function reloadWorkspaceEngineById(
  workspaceId: string,
  opts?: { force?: boolean; timeoutMs?: number; ifChanged?: boolean },
): Promise<EngineReloadResult> {
  const id = workspaceId.trim();
  if (!id) return { reloaded: false, deferred: false, cancelled: false, failure: "unavailable" };
  const force = opts?.force === true;
  // 单飞去重 + force 的例外：非 force 的并发请求照旧合并成一次；
  // 但 force（「立即终止并生效」）**不能**无条件复用那个在飞的结果——busy 工作区的非 force
  // reload 只会返回 `deferred`（一个实例都不释放），复用它就等于「点了没反应」。
  // 判据是结果自带的 `reloaded`：真重载过（工作区恰好空闲、实例确实被释放）才复用；
  // `deferred` / `cancelled` / `failure` 都视为没重载，自己再发一次真 force。
  // 配置检查交给服务端按内容版本合并，不能与无条件恢复共享结果或吞掉执行期间的新写入。
  for (let attempt = 0; !opts?.ifChanged && attempt < ENGINE_RELOAD_FORCE_WAIT_ATTEMPTS; attempt += 1) {
    const existing = Array.from(engineReloadInFlight.get(id) ?? [])
      .find((entry): entry is ReloadFlight => entry.kind === "reload" && !entry.ifChanged)?.promise;
    if (!existing) break;
    if (!force) return existing;
    const settled = await existing.catch(() => null);
    if (settled?.reloaded === true) return settled;
  }
  const promise = executeReloadWorkspaceEngine(id, opts);
  const release = registerWorkspaceTransition(id, { kind: "reload", ifChanged: opts?.ifChanged === true, promise });
  // 并发调用方共享同一 Promise；若它拒绝，各 await 方各自接收，不产生 unhandled。
  promise.catch(() => undefined);
  try {
    return await promise;
  } finally {
    release();
  }
}

async function executeReloadWorkspaceEngine(
  id: string,
  opts?: { force?: boolean; timeoutMs?: number; ifChanged?: boolean },
): Promise<EngineReloadResult> {
  const completeTransition = beginWorkspaceTransition(id);
  const client = engineReloadClientResolverForTests
    ? await engineReloadClientResolverForTests()
    : await resolveEngineClient();
  if (!client) return { reloaded: false, deferred: false, cancelled: false, failure: "unavailable" };
  const timeoutMs = opts?.timeoutMs ?? ENGINE_RELOAD_TIMEOUT_MS;
  let classified: { failure: EngineReloadFailure; message?: string } = { failure: "unavailable" };
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const result = await client.reloadEngine(id, {
        force: opts?.force,
        ...(opts?.ifChanged ? { ifChanged: true } : {}),
        timeoutMs,
      });
      if (result.deferred) {
        return { reloaded: false, deferred: true, cancelled: false };
      }
      completeTransition(result);
      return {
        reloaded: result.reloaded !== false,
        deferred: false,
        cancelled: false,
        eventCursor: result.eventCursor,
      };
    } catch (error) {
      classified = classifyReloadError(error);
      const retryable = classified.failure === "transport" || classified.failure === "timeout";
      if (!retryable || attempt === 1) break;
    }
  }
  return { reloaded: false, deferred: false, cancelled: false, ...classified };
}

/**
 * 底层执行:激活工作区（更新服务端注册表）。busy 时服务端仍激活但跳过 reload。
 */
export async function activateWorkspaceById(
  workspaceId: string,
  opts?: { persist?: boolean; force?: boolean },
): Promise<WorkspaceActivateResult | null> {
  const id = workspaceId.trim();
  if (!id) return null;
  const promise = executeWorkspaceActivation(id, opts);
  const release = registerWorkspaceTransition(id, { kind: "activate", promise });
  try { return await promise; }
  finally { release(); }
}

async function executeWorkspaceActivation(
  id: string,
  opts?: { persist?: boolean; force?: boolean },
): Promise<WorkspaceActivateResult | null> {
  const completeTransition = beginWorkspaceTransition(id);
  try {
    const client = engineReloadClientResolverForTests
      ? await engineReloadClientResolverForTests()
      : await resolveEngineClient();
    if (!client?.activateWorkspace) return null;
    const result = await client.activateWorkspace(id, {
      persist: opts?.persist,
      force: opts?.force,
    });
    completeTransition({ reloaded: result.reloaded === true });
    return {
      activeId: result.activeId,
      reloaded: result.reloaded === true,
      deferred: result.deferred === true,
    };
  } catch {
    return null;
  }
}

type PromptState = { workspaceId: string } | null;

type EngineReloadStore = {
  prompt: PromptState;
  deferredReloads: Record<string, { ifChanged: boolean }>;
  openPrompt: (workspaceId: string) => void;
  closePrompt: () => void;
  addDeferred: (workspaceId: string, ifChanged?: boolean) => void;
  removeDeferred: (workspaceId: string) => void;
};

export const useEngineReloadStore = create<EngineReloadStore>((set) => ({
  prompt: null,
  deferredReloads: {},
  openPrompt: (workspaceId) => {
    const id = workspaceId.trim();
    if (!id) return;
    set({ prompt: { workspaceId: id } });
  },
  closePrompt: () => set({ prompt: null }),
  addDeferred: (workspaceId, ifChanged = false) => {
    const id = workspaceId.trim();
    if (!id) return;
    set((state) => ({
      // 合并请求时无条件重载优先，不能把用户要求的恢复降为配置检查。
      deferredReloads: {
        ...state.deferredReloads,
        [id]: { ifChanged: (state.deferredReloads[id]?.ifChanged ?? true) && ifChanged },
      },
    }));
  },
  removeDeferred: (workspaceId) =>
    set((state) => {
      const deferredReloads = { ...state.deferredReloads };
      delete deferredReloads[workspaceId];
      return { deferredReloads };
    }),
}));

/**
 * 「立即终止并生效」等提示的等待上限与轮询：中止记忆整理后等引擎收敛再重试。
 * 中止是异步的（内部会话 abort → 引擎把 run 收到终态 → busy 归零）。
 */
const MEMORY_INTERRUPT_SETTLE_TIMEOUT_MS = 3_000;
const MEMORY_INTERRUPT_SETTLE_POLL_MS = 150;

/**
 * 同一批待生效变更的弹窗决策备忘 —— 「有变更后弹一次，之后没有新变更就不再弹」。
 *
 * 为什么需要：同一个变更会被多个来源反复请求重载（配置事件、专家初始化、deferred 补做、徽标「立即生效」…）。旧机制每来一次请求就重新判断忙闲并弹窗，
 * 用户在一次变更期间会被反复问同一件事。这里按**变更签名**记账：签名不变 = 同一批变更，
 * 直接按用户已经给出的选择处理（一律排队等 idle，不再弹窗，也不返回 cancelled——那会让
 * 调用方以为「用户取消了本次操作」而回滚无关的东西）；签名变了 = 新变更，重新问一次。
 */
let promptDecisionForBatch: { signature: string; choice: EngineReloadPromptChoice } | null = null;

function recordPromptDecision(choice: EngineReloadPromptChoice): void {
  promptDecisionForBatch = { signature: pendingChangeSignature(), choice };
}

function decidedChoiceForCurrentBatch(): EngineReloadPromptChoice | null {
  if (!promptDecisionForBatch) return null;
  // 只对「可追踪的批量变更」（本地按项标记）去重：其它弹窗来源不在签名覆盖
  // 范围内，按签名去重会把它们后续的弹窗一起吞掉（见 pending-change-signature.ts）。
  if (!hasTrackedPendingChange()) return null;
  return promptDecisionForBatch.signature === pendingChangeSignature()
    ? promptDecisionForBatch.choice
    : null;
}

/** 测试用：清掉决策备忘（生产不调用——签名变化本来就会让它失效）。 */
export function resetEngineReloadPromptDecisionForTests(): void {
  promptDecisionForBatch = null;
}

/** 已问过的业务：按「排队等 idle」结算，不重复打断用户。 */
function settledDecisionResult(workspaceId: string, ifChanged?: boolean): EngineReloadResult {
  useEngineReloadStore.getState().addDeferred(workspaceId, ifChanged);
  return { reloaded: false, deferred: true, cancelled: false };
}

/** 客户端可见的忙（用户会话：流式生成 / 待确认）；不含应用自己发起的记忆整理。 */
function hasVisibleBusySessions(): boolean {
  const statuses = useSessionActivityStore.getState().statusesByWorkspaceId;
  return Object.values(statuses).some((bySession) =>
    Object.values(bySession).some(isBusySessionActivityStatus),
  );
}

/**
 * 仅有记忆整理在跑时：直接终止它再重试一次，**不为它弹窗**。
 *
 * 记忆整理是应用自己发起的 best-effort 内部 run（会话列表里看不到），用户既不知道它在跑、
 * 也无从判断该不该打断；把它当成需要用户拍板的事只会白弹一次窗。返回 null 表示「重试后仍
 * 被挡住」——那说明还有客户端看不见的忙（别的窗口/连接驱动的会话），交给弹窗正常询问。
 */
async function interruptMemoryRunsAndRetry(
  workspaceId: string,
  timeoutMs?: number,
  ifChanged?: boolean,
): Promise<EngineReloadResult | null> {
  await cancelConversationMemoryRuns();
  const deadline = Date.now() + MEMORY_INTERRUPT_SETTLE_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (!isWorkspaceBusy(workspaceId) && !isAnyConversationMemoryRunning()) break;
    await new Promise((resolve) => setTimeout(resolve, MEMORY_INTERRUPT_SETTLE_POLL_MS));
  }
  const retried = await reloadWorkspaceEngineById(workspaceId, { timeoutMs, ifChanged });
  return retried.reloaded ? retried : null;
}

/** 门禁弹窗的三个出口。`cancel` 同时覆盖 Esc / 点遮罩关闭。 */
export type EngineReloadPromptChoice = "now" | "defer" | "cancel";

/**
 * 等待弹窗决策的 resolver。模块级单例而非放进 store：它不是渲染状态，且必须在
 * 「弹窗被替换 / 被关闭」时确保一定结算，否则调用方会永久挂起。
 */
let pendingPromptChoice: ((choice: EngineReloadPromptChoice) => void) | null = null;
/** 当前弹窗属于哪个工作区（判断并发请求能否并入同一个弹窗）。 */
let pendingPromptWorkspaceId: string | null = null;
/** 当前弹窗的共享 Promise：同一工作区的并发请求拿同一份用户决策。 */
let pendingPromptPromise: Promise<EngineReloadPromptChoice> | null = null;

/** 结算等待中的弹窗决策；返回是否真的有调用方在等这次选择。 */
function settlePromptChoice(choice: EngineReloadPromptChoice): boolean {
  const resolve = pendingPromptChoice;
  pendingPromptChoice = null;
  pendingPromptWorkspaceId = null;
  pendingPromptPromise = null;
  if (!resolve) return false;
  resolve(choice);
  return true;
}

/**
 * 打开门禁弹窗并等待用户点击。
 *
 * **同一工作区的并发请求共用一个弹窗**：配置事件与初始化可以对同一工作区同时发起
 * prompt 重载；若各开一个弹窗，后一个会先把前一个按「取消」结算再重开，
 * 表现为「点了等待弹窗不消失，再点一次才消失」。并入共享 Promise 后，所有发起方拿到同一份
 * 决策（等待=都入队、立即=都触发重载，重载本身两侧都是单飞）。
 *
 * 不同工作区的请求仍按「前一个按取消结算」处理，避免调用方悬挂。
 */
function openPromptAndWait(workspaceId: string): Promise<EngineReloadPromptChoice> {
  const id = workspaceId.trim();
  if (pendingPromptPromise && pendingPromptWorkspaceId === id) return pendingPromptPromise;
  settlePromptChoice("cancel");
  const promise = new Promise<EngineReloadPromptChoice>((resolve) => {
    pendingPromptChoice = resolve;
    pendingPromptWorkspaceId = id;
    useEngineReloadStore.getState().openPrompt(id);
  });
  pendingPromptPromise = promise;
  return promise;
}

/** busy 时弹窗询问，并按用户选择落地：立即重载 / 排队到 idle / 取消。 */
async function requestPromptDecision(id: string, timeoutMs?: number, ifChanged?: boolean): Promise<EngineReloadResult> {
  const choice = await openPromptAndWait(id);
  if (choice === "now") {
    return reloadWorkspaceEngineById(id, { force: true, timeoutMs, ifChanged });
  }
  if (choice === "defer") {
    useEngineReloadStore.getState().addDeferred(id, ifChanged);
    return { reloaded: false, deferred: true, cancelled: false };
  }
  return { reloaded: false, deferred: false, cancelled: true };
}

/**
 * 统一入口:请求重载指定工作区的引擎。忙时行为由 mode 决定。
 *
 * `mode: "prompt"` 会一直等到用户在弹窗上做出选择才 resolve —— 调用方据此决定继续
 * 还是中止（`cancelled`）。fire-and-forget 的调用点用 `void` 忽略返回值即可。
 *
 * `promptOrigin` 决定「同一批变更只问一次」的记账是否生效：
 * - `"auto"`（缺省）= 对账 / 校验这类**自动**发起的请求 → 记账生效，同一批变更不重复打扰；
 * - `"user"` = 用户明确点的（徽标「立即生效」、召唤、手动重载）→ **永不**被记账吞掉：
 *   用户点了就得有反应（忙时照常弹三选一），否则表现为「点了立即生效没效果」。
 */
export async function requestEngineReload(
  workspaceId: string,
  opts?: { mode?: EngineReloadMode; timeoutMs?: number; promptOrigin?: "auto" | "user"; ifChanged?: boolean },
): Promise<EngineReloadResult> {
  const id = workspaceId.trim();
  if (!id) return { reloaded: false, deferred: false, cancelled: false, failure: "unavailable" };
  const mode = opts?.mode ?? "prompt";

  if (mode === "force") {
    return reloadWorkspaceEngineById(id, { force: true, timeoutMs: opts?.timeoutMs, ifChanged: opts?.ifChanged });
  }

  // 客户端 busy 优先于服务端查询，避免服务端 root 实例漏检子目录会话时仍执行 reload。
  // 但本地 busy 可能是 reload 自身遗留下来的陈旧活动态：实例被 dispose 后，在途 run
  // 永远收不到 idle / error 事件。因此本地判忙时先用引擎快照复核 —— 引擎确认空闲才
  // 放行（仍发非 force reload，由服务端 busy 契约做最后一道门）；读不到则维持保守弹窗。
  let localBusy = isWorkspaceBusy(id);
  if (localBusy) {
    const engineBusy = await readEngineBusySessionsForReload(id);
    if (engineBusy) {
      // 引擎可读时顺手自愈本地陈旧忙碌（与专家链路的判据同一口径，见 reload-busy）。
      useSessionActivityStore.getState().reconcileWorkspaceBusy(id, engineBusy);
      localBusy = reloadWouldInterruptRun({ engineBusySessionIds: engineBusy, localStoreBusy: localBusy });
    }
  }
  if (localBusy) {
    if (mode === "defer") {
      useEngineReloadStore.getState().addDeferred(id, opts?.ifChanged);
      return { reloaded: false, deferred: true, cancelled: false };
    }
    // 同一批变更已经问过用户 → 按他的选择排队等 idle，不再重复弹窗（用户明确点的除外）。
    if (opts?.promptOrigin !== "user" && decidedChoiceForCurrentBatch() !== null) {
      return settledDecisionResult(id, opts?.ifChanged);
    }
    // 只有应用自己在整理记忆 → 直接终止它再重试，不为它弹窗。
    if (!hasVisibleBusySessions() && isAnyConversationMemoryRunning()) {
      const retried = await interruptMemoryRunsAndRetry(id, opts?.timeoutMs, opts?.ifChanged);
      if (retried) return retried;
    }
    return requestPromptDecision(id, opts?.timeoutMs, opts?.ifChanged);
  }

  const result = await reloadWorkspaceEngineById(id, { timeoutMs: opts?.timeoutMs, ifChanged: opts?.ifChanged });
  if (result.reloaded) return result;

  if (result.deferred) {
    if (mode === "defer") {
      useEngineReloadStore.getState().addDeferred(id, opts?.ifChanged);
      return result;
    }
    // 服务端报 busy（本地 store 漏检的子目录 / 远程会话）：同样交给用户决策。
    if (opts?.promptOrigin !== "user" && decidedChoiceForCurrentBatch() !== null) {
      return settledDecisionResult(id, opts?.ifChanged);
    }
    if (!hasVisibleBusySessions() && isConversationMemoryRunning(id)) {
      const retried = await interruptMemoryRunsAndRetry(id, opts?.timeoutMs, opts?.ifChanged);
      if (retried) return retried;
    }
    return requestPromptDecision(id, opts?.timeoutMs, opts?.ifChanged);
  }

  // 瞬态失败(transport / timeout / unavailable):排队到 deferred
  // 队列,startDeferredReloadRunner 会在 activity 跳变时补做;返回值带 failure 语义,
  // 由调用方(auto 保持 pending 静默等待,manual 提示)决定如何呈现。
  if (result.failure && result.failure !== "rejected") {
    useEngineReloadStore.getState().addDeferred(id, opts?.ifChanged);
    return { ...result, deferred: true };
  }

  return result;
}

/**
 * 统一入口:激活工作区。注册表始终更新；引擎 reload 由服务端按 busy 契约决定。
 * 若 reload 被 defer 且 mode=defer，idle 后自动补一次 reload。
 */
export async function requestWorkspaceActivate(
  workspaceId: string,
  opts?: { persist?: boolean; mode?: EngineReloadMode },
): Promise<WorkspaceActivateResult | null> {
  const id = workspaceId.trim();
  if (!id) return null;
  const mode = opts?.mode ?? "defer";

  const result = await activateWorkspaceById(id, {
    persist: opts?.persist,
    force: mode === "force",
  });
  if (!result) return null;

  if (result.deferred) {
    if (mode === "defer") {
      // 激活登记已经成功，剩余的实例重载进入同一队列；不再次登记或强制中断任务。
      useEngineReloadStore.getState().addDeferred(id);
    } else if (mode === "prompt" && isWorkspaceBusy(id)) {
      // 注册表已更新，只有 reload 被跳过：走同一个弹窗决策，结果并回 activate 结果。
      const decision = await requestPromptDecision(id);
      return { ...result, reloaded: decision.reloaded, deferred: decision.deferred };
    }
  }
  return result;
}

/**
 * 弹窗「立即重新加载」。有调用方在等这次决策时由它执行重载（这样它才能拿到结果继续
 * 自己的流程）；没有等待方（例如 fire-and-forget 的 `void requestEngineReload(...)`）
 * 时在这里兜底执行。defer / cancel 同理。
 */
export async function confirmEngineReloadNow(workspaceId: string): Promise<void> {
  // 用户对本批变更的决策记账：同一批变更（签名不变）之后不再弹窗。
  recordPromptDecision("now");
  useEngineReloadStore.getState().closePrompt();
  if (settlePromptChoice("now")) return;
  await reloadWorkspaceEngineById(workspaceId, { force: true });
}

export function deferEngineReloadUntilIdle(workspaceId: string): void {
  recordPromptDecision("defer");
  useEngineReloadStore.getState().closePrompt();
  if (settlePromptChoice("defer")) return;
  useEngineReloadStore.getState().addDeferred(workspaceId);
}

/** 弹窗「取消」/ Esc / 点遮罩：本次不重载，也不排队；发起方据 `cancelled` 中止流程。 */
export function cancelEngineReload(): void {
  recordPromptDecision("cancel");
  useEngineReloadStore.getState().closePrompt();
  settlePromptChoice("cancel");
}

// --- deferred 补做的可等待出口（P1-6：自动化初始化等 reload 落盘后再首跑） -----------

const deferredReloadWaiters = new Map<string, Array<(result: EngineReloadResult) => void>>();

function settleDeferredReloadWaiters(workspaceId: string, result: EngineReloadResult): void {
  const waiters = deferredReloadWaiters.get(workspaceId);
  if (!waiters || waiters.length === 0) return;
  deferredReloadWaiters.delete(workspaceId);
  for (const resolve of waiters) resolve(result);
}

/**
 * `mode:"defer"` 的可等待变体：不 busy 时立即执行并按结果 resolve；busy（或服务端
 * 报 busy/瞬态失败）时排入 deferred 队列，由 startDeferredReloadRunner 在 idle 补做后
 * 按补做结果 resolve（失败分类照常带在结果里，不会静默丢失）。补做请求落地前工作区
 * 再次 busy（服务端再 defer）会重新入队续等，waiter 只在补做真正落地后才结算。
 *
 * 供「配置必须真正落盘后才允许继续」的调用方（自动化初始化）使用；fire-and-forget
 * 的调用方仍用 `requestEngineReload(mode:"defer")`。
 */
export async function requestEngineReloadDeferred(
  workspaceId: string,
  opts?: { timeoutMs?: number },
): Promise<EngineReloadResult> {
  const id = workspaceId.trim();
  if (!id) return { reloaded: false, deferred: false, cancelled: false, failure: "unavailable" };
  return new Promise<EngineReloadResult>((resolve, reject) => {
    const waiters = deferredReloadWaiters.get(id) ?? [];
    deferredReloadWaiters.set(id, [...waiters, resolve]);
    requestEngineReload(id, { mode: "defer", timeoutMs: opts?.timeoutMs })
      .then((result) => {
        if (result.deferred) return; // 已排队：等 runner 补做后结算。
        // 未被排队（立即执行/确定性失败）：直接结算并摘掉本 waiter。
        const current = deferredReloadWaiters.get(id);
        if (current) {
          const rest = current.filter((waiter) => waiter !== resolve);
          if (rest.length === 0) deferredReloadWaiters.delete(id);
          else deferredReloadWaiters.set(id, rest);
        }
        resolve(result);
      })
      .catch(reject);
  });
}

/**
 * idle 后自动执行 deferred reload / activate-reload。
 * 补做请求落地前工作区再次 busy（服务端再 defer）时重新入队续等，不静默丢弃。
 */
export function startDeferredReloadRunner(): () => void {
  return useSessionActivityStore.subscribe(() => {
    const store = useEngineReloadStore.getState();
    const {
      deferredReloads,
      addDeferred,
      removeDeferred,
    } = store;
    if (Object.keys(deferredReloads).length === 0) return;

    for (const [workspaceId, { ifChanged }] of Object.entries(deferredReloads)) {
      if (!isWorkspaceBusy(workspaceId)) {
        removeDeferred(workspaceId);
        void reloadWorkspaceEngineById(workspaceId, { ifChanged }).then((result) => {
          // 出队→请求落地的窗口内工作区重新 busy（本地新 run，或服务端看到本地漏检的
          // 子目录会话）时服务端会再次 defer：重新入队，等下一次 activity 跳变再补做。
          // waiter 此时不结算——补做尚未发生，继续等最终结果（成功或失败分类），不能按
          // deferred 错结，否则 reload 静默丢失。不会自旋：addDeferred 写的是 reload
          // store，runner 只订阅 activity store，重试仅随下一次 activity 跳变发生
          // （事件驱动，busy 多久就等多久，与 #665 的 defer 语义一致，不加次数上限）。
          if (result.deferred) {
            addDeferred(workspaceId, ifChanged);
            return;
          }
          settleDeferredReloadWaiters(workspaceId, result);
        });
      }
    }
  });
}
