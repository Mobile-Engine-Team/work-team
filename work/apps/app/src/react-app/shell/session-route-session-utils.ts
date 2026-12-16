import { EXECUTION_AGENT } from "@/react-app/domains/session/surface/composer/work-mode";
import { unwrap, createClient } from "@/app/lib/opencode";
import { normalizeSessionStatus } from "@/app/utils";
import { t } from "@/i18n";
import type {
  Client,
  ModelRef,
  PendingPermission,
  PendingQuestion,
  TodoItem,
} from "@/app/types";
import { useSessionActivityStore } from "@/react-app/domains/session/status/session-activity-store";
import { localStoreBusyForReload, reloadWouldInterruptRun } from "@/react-app/kernel/reload-busy";
import { MODULE_BASE_PATHS } from "./module-routes";

// session-route 的会话杂项工具簇:会话/模型键、引擎 agent 注册表与忙碌会话读取、
// 模块路径判定、prompt 聚焦、空集合常量。从 session-route.tsx 逐字搬出(零行为
// 变化);MODULE_SHELL_PATH_PREFIXES 仅被 isModuleShellPath 使用,保持模块私有。
// 首发编排类型(PreparedFirstSend / FirstSendOverlayRequest)已随 Slice 3 PR 3.1
// 下沉到 domains/session/chat/session-send-controller.ts。
export function modelRefFromSession(session: any): ModelRef | null {
  const model = session?.model ?? session?.info?.model;
  const providerID = typeof model?.providerID === "string" ? model.providerID.trim() : "";
  const modelID = typeof model?.id === "string"
    ? model.id.trim()
    : typeof model?.modelID === "string"
      ? model.modelID.trim()
      : "";
  return providerID && modelID ? { providerID, modelID } : null;
}
export function sessionModelKey(workspaceId: string, sessionId: string): string {
  return `${encodeURIComponent(workspaceId)}::${encodeURIComponent(sessionId)}`;
}
// 首启 owner-token 握手竞态的自愈重试上限:refreshRouteState 遇 401「Invalid bearer token」
// 时重新解析连接取新 token 重试的最大次数(退避 400ms→2s,总窗口约 9s),超出才如常报错。
export const BEARER_RETRY_LIMIT = 6;

// 启动连接轮询硬上限:每 1.5s 一次,约 120s 预算,覆盖引擎冷启动 P95(Windows
// 首启含 Defender 扫描)。旧实现用 `|| bootStatus === "running"` 在 boot 期间无限
// 轮询,服务不可达时用户被永远卡在遮罩上。
export const CONNECT_RETRY_LIMIT = 80;
const MODULE_SHELL_PATH_PREFIXES = [
  MODULE_BASE_PATHS.files,
  MODULE_BASE_PATHS.experts,
  MODULE_BASE_PATHS.knowledge,
  MODULE_BASE_PATHS.automation,
] as const;

export function isModuleShellPath(pathname: string) {
  return MODULE_SHELL_PATH_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}
/** 读引擎 agent 注册表；读不到（引擎异常）返回 null —— 调用方按「不拦截」处理。 */
export async function readRegisteredAgentNames(client: Pick<Client, "app">): Promise<string[] | null> {
  try {
    const agents = unwrap(await client.app.agents());
    return agents.map((agent) => agent.name);
  } catch {
    return null;
  }
}

/**
 * 以 opencode 引擎的实时状态为准,列出某工作区里「确实在忙」的会话 id:
 * 正在流式生成(session.status 为 busy/retry),或有待处理的权限 / 提问。
 * 读不到实时状态时返回 null —— 调用方应据此保守处理,不把工作区误判为空闲。
 * 用于 reload 前核对本地活动状态,避免被中断 / 已删除会话残留的陈旧忙碌态卡死 reload。
 *
 * 调用方必须传**不带 directory** 的 client:这三条读依赖服务端跨实例扇出聚合
 * (session-status-aggregate.ts / pending-hitl-aggregate.ts,覆盖 root + 各会话
 * 子目录实例)。带 directory 的定向 client 会被聚合的 `!clientTargetedDirectory`
 * 门挡回单实例,默认空间下把子目录里在跑/等待的会话读成空闲。
 */
export async function readEngineBusySessionIds(client: Client): Promise<Set<string> | null> {
  try {
    const [statusResult, permissionsResult, questionsResult] = await Promise.all([
      client.session.status(),
      client.permission.list(),
      client.question.list(),
    ]);
    if (statusResult.data === undefined) return null;
    const busy = new Set<string>();
    for (const [sessionId, status] of Object.entries(statusResult.data)) {
      if (status?.type === "busy" || status?.type === "retry") busy.add(sessionId);
    }
    for (const permission of permissionsResult.data ?? []) {
      if (typeof permission.sessionID === "string") busy.add(permission.sessionID);
    }
    for (const question of questionsResult.data ?? []) {
      if (typeof question.sessionID === "string") busy.add(question.sessionID);
    }
    return busy;
  } catch {
    return null;
  }
}
/**
 * 发送/专家链路 reload 前的 busy 组合判定（SSOT，§3 busy 谓词的唯一出口形态）：
 * 引擎实时集优先、本地 store 兜底（`reloadWouldInterruptRun` 锁定语义，外层不再 OR）。
 * 引擎可读时顺手自愈本地陈旧忙碌态；`excludeSessionId` 让当前会话不拦自己的 reload。
 * 命中 busy 时抛 `busyMessage` 错误，由各调用点决定呈现。
 *
 * 这里的 client 刻意不带 directory（连 workspaceRoot 也不带）：默认空间每个会话跑在
 * 自己的子目录实例上，busy/pending 是按实例隔离的内存态；带目录的定向读只会问 root
 * 实例，还会让代理的跨实例聚合失效，把子目录里正在运行/等待确认的会话读成空闲，
 * 放行 reload 打断它们——正是本门禁要防的事。裸调交给代理扇出聚合。
 */
export async function assertExpertReloadWouldNotInterrupt(args: {
  endpoint: { opencodeBaseUrl: string; token?: string | null; assertCurrent?: () => void };
  workspaceId: string;
  excludeSessionId?: string;
  busyMessage: string;
}): Promise<void> {
  const statusClient = createClient(args.endpoint.opencodeBaseUrl, undefined, {
    token: args.endpoint.token ?? undefined,
    mode: "openwork",
  }, { assertCurrent: args.endpoint.assertCurrent });
  const engineBusySessionIds = await readEngineBusySessionIds(statusClient);
  if (engineBusySessionIds !== null) {
    useSessionActivityStore.getState().reconcileWorkspaceBusy(args.workspaceId, engineBusySessionIds);
  }
  const localStoreBusy = localStoreBusyForReload(
    useSessionActivityStore.getState().statusesByWorkspaceId,
    args.workspaceId,
    args.excludeSessionId,
  );
  if (reloadWouldInterruptRun({ engineBusySessionIds, localStoreBusy })) {
    throw new Error(args.busyMessage);
  }
}
/**
 * promptAsync 前的最后防线：引擎对未注册的 agent 只回 UnknownError
 * （createUserMessage 的 Agent not found 分支，Effect defect 会把原始
 * message 丢成堆栈），用户完全看不懂。发送前先查注册表，查不到就 reload
 * 一次（agent 文件可能刚落盘还没被拾起），仍没有就抛出可读错误拦下发送。
 * 注册表本身读不到时不拦截，让 promptAsync 的真实错误透出。
 */
export async function ensurePromptAgentRegistered(params: {
  client: Pick<Client, "app">;
  agentId: string | null;
  reloadEngine: () => Promise<void>;
}): Promise<void> {
  const agentId = params.agentId?.trim();
  if (!agentId) return;
  const names = await readRegisteredAgentNames(params.client);
  if (names === null || names.includes(agentId)) return;
  await params.reloadEngine().catch(() => undefined);
  const reloaded = await readRegisteredAgentNames(params.client);
  if (reloaded === null || reloaded.includes(agentId)) return;
  throw new Error(agentId === EXECUTION_AGENT || agentId === "plan"
    ? t("session.error_mode_not_registered")
    : t("session.error_agent_not_registered", { agent: agentId }));
}
export function focusPromptSoon() {
  if (typeof window === "undefined") return;
  const focus = () => window.dispatchEvent(new Event("openwork:focusPrompt"));
  // Single rAF + one fallback instead of 4 staggered timers.
  // The 4-timer pattern (0/80/240/600) caused layout thrashing during
  // workspace-switch reconciliation — the mid-reconciliation timers
  // (80ms, 240ms) fired exactly when the editor was being re-synced,
  // blocking the main thread and making the editor feel unresponsive.
  // Using rAF defers the focus to after the current paint, and the
  // 100ms fallback covers the case where rAF fires before the editor
  // contenteditable has mounted.
  window.requestAnimationFrame(() => {
    focus();
    window.setTimeout(focus, 100);
  });
}
export const emptyPendingPermissions: PendingPermission[] = [];
export const emptyPendingQuestions: PendingQuestion[] = [];
export const emptyTodos: TodoItem[] = [];
export const emptyModelBehaviorOptions: { value: string | null; label: string }[] = [];
export function isActiveSessionStatus(status: unknown) {
  return status === "running" || status === "retry" || status === "busy" || status === "streaming";
}

export function getSessionStatus(session: any) {
  const status = session?.status ?? session?.state ?? session?.runStatus ?? null;
  return typeof status === "string" ? status : normalizeSessionStatus(status);
}
/** 权限档位缓存键；会话角色选择共用同一身份键。 */
export function permissionKey(workspaceId: string, sessionId: string): string {
  return `${encodeURIComponent(workspaceId)}::${encodeURIComponent(sessionId)}`;
}
