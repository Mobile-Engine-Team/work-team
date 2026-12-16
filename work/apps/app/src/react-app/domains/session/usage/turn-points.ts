import { useQuery } from "@tanstack/react-query";
import { accountStorageKey, captureIdentityGuard, executionIdentitySignal } from "@/app/lib/execution-identity";
import type { UIMessage } from "ai";
import { matchInnerProviderId } from "@openwork/mobilework-paths/model-source";
import type { ReportQaStatus } from "@openwork/types/reporting";

import {
  checkMessage,
  fetchInnerProviderIds,
  fetchPointUsed,
  INNER_PROVIDER_IDS_QUERY_KEY,
  type PointUsedResult,
  type TurnSessionStatus,
} from "@/react-app/domains/auth/mobilework-client";
import {
  groupMessages,
  isMessageGroup,
  resolveGroupRunStatus,
  type UIMessageWithIndex,
} from "@/components/chat/utils";
import { getReactQueryClient } from "../../../infra/query-client";
import { selectSessionAbortMark, useAbortMarkStore } from "../status/abort-mark-store";
import type { SessionRunOutputOutcome } from "../status/session-run-machine";
import { opencodeMessageFacts } from "../sync/opencode-message-metadata";
import { transcriptKey } from "../sync/sync-types";

/**
 * 本轮消耗积分（接口文档「查询单个会话的积分消耗量」，入参 `x-msg-id`）。
 *
 * 轮次锚点取 assistant 消息的 `parentID`：引擎把「当前轮用户消息 id」写进 parentID
 * （otel-core 注入网关头 `x-msg-id` 用的就是它），网关按同一个 id 归属该轮的全部
 * 模型调用——包括子代理（x-msg-id 取委派父轮）与标题/压缩等内部调用。
 *
 * 正常情况下整组只有一条 id；**续跑**（输出截断后的 output-length 续跑、压缩后的
 * synthetic 续跑）会插入一条隐藏的用户消息，续跑段 assistant 的 parentID 因此不同，
 * 那段模型调用在网关上也归到新 id。这里收集全部去重后的 id，逐条查询后求和，
 * 避免只查首条时漏掉续跑段的积分。
 */
export function readTurnMsgIds(messages: readonly UIMessage[]): string[] {
  const ids: string[] = [];
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    const parentID = opencodeMessageFacts(message)?.parentID;
    if (typeof parentID !== "string") continue;
    const trimmed = parentID.trim();
    if (trimmed && !ids.includes(trimmed)) ids.push(trimmed);
  }
  return ids;
}

/**
 * 多段 id 的查询结果合并：全部成功才求和，任一失败或没有数值就返回 null。
 *
 * 这条规则是产品口径的一部分——「接口报错时展示「—」」不能变成「展示少算的部分和」，
 * 所以宁可整项没有数字，也不给一个看起来正常的错误读数。
 */
export function combinePointUsed(results: readonly PointUsedResult[]): number | null {
  let total = 0;
  for (const result of results) {
    if (!result.ok || result.points === null) return null;
    total += result.points;
  }
  return total;
}

/**
 * 本轮 5 档终态 → 接口 4 的 `x-msg-status`：**成功与用户终止都算 success**，
 * 失败 / 超时 / 安全拦截都算 fail（失败轮由云端返还积分）。
 */
export function turnSessionStatus(
  outcome: ReportQaStatus | null,
  outputOutcome: SessionRunOutputOutcome,
): TurnSessionStatus {
  if (outcome !== null) {
    return outcome === "success" || outcome === "stop" ? "success" : "fail";
  }
  // 没有可判定的消息事实（后台会话无转写等）时退化为 run 结局。
  return outputOutcome === "completed" || outputOutcome === "user-stopped" ? "success" : "fail";
}

/** 界面口径：失败轮不查积分，直接展示 0（云端已按失败返还）。 */
export function isFailedTurnOutcome(outcome: ReportQaStatus | null): boolean {
  return outcome !== null && outcome !== "success" && outcome !== "stop";
}

/**
 * 本端结算记录（进程内、按轮次 id 链去重）：**同一轮只上报一次**。
 *
 * 同一轮的结算可能被两处触发（会话收尾的 finalizer 与后台自动化任务），两处读的是
 * 同一份转写、算出同一条 id 链，因此用 id 链当键就天然合并成一次。
 *
 * 失败轮的结算会让云端返还积分，重复上报等于重复返还，所以结算完成后记录也不删除
 * ——重入直接复用同一份结果。未完成时值是进行中的 promise，完成后是结算结果
 * （成功轮的积分 / 确认返还后的 0 / 拿不到时的 null）。
 */
const settlements = new Map<string, Promise<number | null>>();

/**
 * 任务结束到上报轮次状态（接口 4）之间的固定缓冲：给网关把本轮模型调用上报到
 * 云端留出时间，减少「程序还未执行完成」的重试次数。等待包含在结算 promise 内，
 * 尾部统计行在此期间显示「计算中...」。
 */
export const SETTLE_REPORT_DELAY_MS = 1_000;

let settleReportDelayMs = SETTLE_REPORT_DELAY_MS;

/** 测试钩子：结算用例不需要真等 1 秒，默认缓冲会拖慢每个用例。 */
export function __setSettleReportDelayForTest(ms: number): void {
  settleReportDelayMs = ms;
}

function waitSettleReportDelay(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, settleReportDelayMs));
}

function settlementKey(msgIds: readonly string[]): string {
  return accountStorageKey(msgIds.join("\u0000"));
}

/** 本轮的结算记录；还没结算过返回 undefined（历史轮次走直接查询）。 */
export function turnSettlement(
  msgIds: readonly string[],
): Promise<number | null> | undefined {
  return settlements.get(settlementKey(msgIds));
}

async function settleTurnPoints(
  msgIds: readonly string[],
  status: TurnSessionStatus,
): Promise<number | null> {
  const assertCurrent = captureIdentityGuard();
  try {
    const reports = await Promise.all(msgIds.map((msgId) => checkMessage(msgId, status)));
    assertCurrent();
    // 上报没成功就没有「云端已结算」这个事实：成功轮拿不到积分，失败轮也不能显示 0
    // （那是云端的返还动作，不是端侧可以自行宣布的状态）。一律按接口异常处理。
    if (!reports.every((report) => report.ok)) return null;
    if (status === "fail") return 0;
    const results = await Promise.all(msgIds.map((msgId) => fetchPointUsed(msgId)));
    assertCurrent();
    return combinePointUsed(results);
  } catch {
    return null;
  }
}

/**
 * 结算一轮：任务结束后先等 {@link SETTLE_REPORT_DELAY_MS} 再按接口 4 上报 success/fail
 * （失败轮云端返还），成功轮再查接口 3 的积分。同一组 id 只上报一次，重入复用同一份
 * 结果；结果写进查询缓存，供尾部统计行读取。
 */
export function settleTurn(
  msgIds: readonly string[],
  status: TurnSessionStatus,
): Promise<number | null> {
  if (msgIds.length === 0) return Promise.resolve(null);
  return registerSettlement(msgIds, status);
}

/**
 * 结算登记的唯一入口：**同步**写进 `settlements` Map（调用方在 completeRun 之前调它，
 * 保证尾部统计行挂载时 `turnSettlement()` 一定能等到这份结果，而不是绕过结算直查），
 * 结算本体在 promise 里异步执行。对外部模型轮的 gate 判定为 null，不等缓冲；内部轮
 * 先等 {@link SETTLE_REPORT_DELAY_MS} 再上报，给网关上报本轮调用留时间，等待期间尾部
 * 消耗项显示「计算中...」。
 * `gate` 是 inner/outer 判定（结算前异步补齐官方集合）：
 * 判定为外部模型返回 null——网关没有该轮记账，无结算也无结算结果。
 *
 * @param {(innerIds: readonly string[] | null) => boolean} [gate]
 */
function registerSettlement(
  msgIds: readonly string[],
  status: TurnSessionStatus,
  gate?: (innerIds: readonly string[] | null) => boolean,
): Promise<number | null> {
  const assertCurrent = captureIdentityGuard();
  const identitySignal = executionIdentitySignal();
  const key = settlementKey(msgIds);
  const existing = settlements.get(key);
  if (existing) return existing;
  const task = (async () => {
    let innerIds: readonly string[] | null = null;
    if (gate) {
      try {
        innerIds = await getReactQueryClient().ensureQueryData({ ...INNER_PROVIDER_IDS_QUERY });
      } catch {
        // 官方集合取不到：保守按 inner 结算（与展示口径一致）。
        innerIds = null;
      }
      assertCurrent();
      if (!gate(innerIds)) return null;
    }
    // 只对实际要上报的轮次等待：以「任务结束」为起点留出网关上报本轮模型调用的时间。
    await waitSettleReportDelay();
    return await settleTurnPoints(msgIds, status);
  })().then((points) => {
    if (identitySignal.aborted) return null;
    getReactQueryClient().setQueryData(["session-turn-points", ...msgIds], points);
    return points;
  }).catch(() => null);
  settlements.set(key, task);
  return task;
}

function lastAssistantGroupMessages(transcript: readonly UIMessage[]): UIMessageWithIndex[] | null {
  const items = groupMessages([...transcript], "ready");
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (isMessageGroup(item)) return item.messages;
  }
  return null;
}

/**
 * 从转写里还原一轮的结算输入：轮次 id 链 + 接口 4 的 success/fail。
 *
 * 只有转写最后一组 assistant 消息确实包含本轮 generation 时才采信它的 id 链与终态；
 * 否则（转写尚未落地、后台会话无缓存、下一轮已经开始）退化为单 id + run 结局，
 * 至少保证结果被上报。抽成纯函数是为了让「读哪一组、用哪个判决」的规则可回归。
 */
export function resolveCompletedTurnSettlement(params: {
  transcript: readonly UIMessage[];
  generation: string;
  outputOutcome: SessionRunOutputOutcome;
  userStopped: boolean;
}): { msgIds: string[]; status: TurnSessionStatus; providerIds: string[] } {
  const group = lastAssistantGroupMessages(params.transcript);
  const groupIds = group ? readTurnMsgIds(group.map((entry) => entry.message)) : [];
  if (!group || !groupIds.includes(params.generation)) {
    return {
      msgIds: [params.generation],
      status: turnSessionStatus(null, params.outputOutcome),
      // 退化路径没有消息事实可读 providerID，交由 isInnerRound 按「判定不了」保守处理。
      providerIds: [],
    };
  }
  const outcome = resolveGroupRunStatus(group, params.userStopped);
  return {
    msgIds: groupIds,
    status: turnSessionStatus(outcome, params.outputOutcome),
    providerIds: readTurnProviderIds(group.map((entry) => entry.message)),
  };
}

/**
 * 收集组内 assistant 消息的 providerID（去重）。一轮的主回复与子代理步骤可能来自
 * 不同 provider；网关按轮次 id 记账，任一步骤走了官方（内部）模型就有云犀积分
 * 消耗，所以判定取「任一 inner」。
 */
export function readTurnProviderIds(messages: readonly UIMessage[]): string[] {
  const ids: string[] = [];
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    const providerID = opencodeMessageFacts(message)?.providerID;
    if (typeof providerID !== "string") continue;
    const trimmed = providerID.trim();
    if (trimmed && !ids.includes(trimmed)) ids.push(trimmed);
  }
  return ids;
}

/**
 * 本轮是否内部（官方）模型轮：任一 providerID 命中官方集合即 inner。
 *
 * 两类「判定不了」都保守按 inner 处理（保持既有展示与上报行为，不能把「读不到」
 * 读成「外部模型」）：官方集合取不到（web 模式 / IPC 失败，`innerIds` 为 null），
 * 或本轮没有任何 providerID 元数据（历史快照等）。
 */
export function isInnerRound(
  providerIds: readonly string[],
  innerIds: readonly string[] | null,
): boolean {
  if (innerIds === null || providerIds.length === 0) return true;
  return providerIds.some((id) => matchInnerProviderId(id, innerIds));
}

/** inner 判定集合的查询口径（展示 hook 与结算前 ensureQueryData 共用同一份）。 */
const INNER_PROVIDER_IDS_QUERY = {
  queryKey: INNER_PROVIDER_IDS_QUERY_KEY,
  queryFn: fetchInnerProviderIds,
  staleTime: Infinity,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
  retry: false,
} as const;

/** inner 判定集合的读取 hook（react-query 缓存，目录刷新变更时由 auth 侧失效）。 */
export function useInnerProviderIds(): readonly string[] | null {
  const query = useQuery(INNER_PROVIDER_IDS_QUERY);
  return query.data ?? null;
}

/**
 * 一轮结束时调用（运行结算的唯一出口）：读转写，还原该轮的轮次 id 链与终态，再交给
 * {@link settleTurn} 上报并取积分。
 *
 * 只由本端结算的 run 触发（历史轮次在打开会话时不会走这里），因此不会把很久以前
 * 的轮次重新报一遍、也不会误按当前状态返还积分。
 *
 * **外部（用户自配）模型轮次跳过结算**：其流量不过云犀网关，网关没有该轮记账，
 * checkMessage 必然「查无此轮」，失败上报也不会有返还可对账。判定与上报
 * modelSource 同源（`isInnerRound` + IPC 集合，见 `mobilework-client` 的
 * `models:innerProviderIds`）；判定不了保守照常结算。
 */
export function settleCompletedTurn(params: {
  workspaceId: string;
  sessionId: string;
  generation: string | null;
  outputOutcome: SessionRunOutputOutcome;
}): void {
  const { workspaceId, sessionId, generation } = params;
  if (!generation) return;
  const transcript = getReactQueryClient().getQueryData<UIMessage[]>(
    transcriptKey(workspaceId, sessionId),
  ) ?? [];
  const { msgIds, status, providerIds } = resolveCompletedTurnSettlement({
    transcript,
    generation,
    outputOutcome: params.outputOutcome,
    // 中止原因的两处同源读数取或：界面中止标记（文件）与 run 结局（用户点停）。
    userStopped: params.outputOutcome === "user-stopped"
      || selectSessionAbortMark(useAbortMarkStore.getState(), workspaceId, sessionId) !== null,
  });
  // 空 id 链（极端退化）没有可上报的轮次：直接不登记，避免空数组把失败轮误判成可返还的 0。
  if (msgIds.length === 0) return;
  // 同步预登记：本函数在 completeRun 之前返回，尾部统计行挂载时结算已在 Map 里等它，
  // inner/outer 判定在结算 promise 内部异步补齐（见 registerSettlement）。
  registerSettlement(msgIds, status, (innerIds) => isInnerRound(providerIds, innerIds));
}

/**
 * 读取本轮消耗积分：本端结算过就等它的结果（0 = 失败轮确认返还，null = 接口异常）；
 * 历史轮次没有结算记录，失败轮按产品口径固定 0，成功轮直接按 id 查询。`points` 为
 * null 表示没取到，界面显示「—」。
 *
 * `pending` 表示结算还在进行（任务结束后先等 1 秒给网关上报本轮调用，再由主进程核对
 * 最后一次模型调用是否入账，未入账时按 2s 间隔重试）：界面在此期间显示「计算中...」，
 * 不提前给出一个还会变化的读数。
 *
 * 已完成的轮次读数不会再变（staleTime 无穷），滚动回看与重新挂载都不会重复请求。
 * 本端结算给出的 null 是该轮的终局读数（再报一次等于重复请求云端返还）；只有查询
 * 本身失败（没有写入缓存）才不算终值，重新挂载会再试一次（retry 关闭，避免在不可用
 * 接口上连续打点）。`enabled` 由调用方按「本轮已结束且有尾部统计行」控制。
 */
export function useTurnPointUsage(
  msgIds: readonly string[],
  enabled: boolean,
  failed: boolean,
): { points: number | null; pending: boolean } {
  const query = useQuery({
    queryKey: ["session-turn-points", ...msgIds],
    queryFn: async () => {
      // 本轮刚结束：结算结果与查询缓存共用同一个 key，先等它，避免读到结算前的值。
      const settlement = turnSettlement(msgIds);
      if (settlement) return settlement;
      // 历史失败轮没有本端结算记录：云端按自己的口径返还，界面口径固定为 0。
      if (failed) return 0;
      const results = await Promise.all(msgIds.map((msgId) => fetchPointUsed(msgId)));
      const total = combinePointUsed(results);
      if (total === null) throw new Error("积分接口未返回完整数值");
      return total;
    },
    enabled: enabled && msgIds.length > 0,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
  // 结算返回前先按产品口径给失败轮显示 0；结算完成后以缓存值为准，上报失败会变成 null。
  if (query.data !== undefined) return { points: query.data, pending: false };
  return { points: failed ? 0 : null, pending: query.isLoading };
}
