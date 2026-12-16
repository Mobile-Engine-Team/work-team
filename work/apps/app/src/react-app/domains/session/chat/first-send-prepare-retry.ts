import type { WorkspaceModelReadinessSnapshot } from "@/react-app/domains/connections/workspace-model-readiness";
import { sleep } from "@/app/lib/backoff";

/**
 * 首发「工作区准备失败：Workspace model runtime is unreachable」的静默重试。
 *
 * 为什么需要：`prepareFirstSend` 一开始就同步解析端点并显式校验（失败给
 * `connection lost`），但模型就绪读回在**另一个时间点**才拿端点。两者之间
 * `refreshRouteState` 可能处于断开态（`use-refresh-route-state.ts` 的
 * `normalizedBaseUrl || resolvedToken` 缺失分支会把端点 ref 清空），于是发送
 * 会在 loader 里以 `unreachable` 终态失败——明明刚刚校验过端点有效。用户看到
 * 的是一条把方向指向「模型运行时」的错误，且点「重试」不会改变任何前提。
 *
 * 做法：把这种「刚校验过、随即不可达」的失败判定为传输层瞬态，静默重跑若干次
 * （每次重新解析端点 + 重跑路由刷新），浮层停在「准备工作区」不动；次数用尽才
 * 按原样抛出，由浮层呈现。
 *
 * 只重试 `unreachable`：`auth-required` / `empty` 是业务事实（凭据缺失、工作区
 * 未配置），重试只会白等——与协调器自身的终态语义一致。
 */

/** 首发准备的重试节奏：3 次短退避，总耗时约 3.5s。 */
export const FIRST_SEND_PREPARE_RETRY_DELAYS_MS: readonly number[] = [500, 1_000, 2_000];

/**
 * 该 readiness 终态是否值得重试。
 * `loading` / `retrying` 不在此列：它们不是终态，调用方拿到就说明本次 prepare
 * 被抢占或取消，重跑一次即可，同样按可重试处理。
 */
export function isRetryableFirstSendModelFailure(
  snapshot: Pick<WorkspaceModelReadinessSnapshot, "status">,
): boolean {
  return snapshot.status === "unreachable";
}

/**
 * 把 readiness 终态映射成用户可见的首发错误文案（`prepareFirstSend` 抛出的错误
 * 原文，经 describeTaskCreateError 呈现）。
 *
 * `unreachable` 是兜底档，它同时兜住了 `loading` / `retrying` 这类非终态——这时
 * 说「模型运行时不可达」是误导，但修文案属于另一件事（见 fix-record 的范围说明）；
 * 本模块先把这类情况挡在重试里。
 */
export function firstSendModelFailureMessage(
  snapshot: Pick<WorkspaceModelReadinessSnapshot, "status">,
): string {
  if (snapshot.status === "auth-required") return "Model provider authentication is required";
  if (snapshot.status === "empty") return "No model provider is configured for this workspace";
  return "Workspace model runtime is unreachable";
}

export type FirstSendPrepareRetryOptions = {
  /** 重试间隔，索引即第几次重试；缺省 {@link FIRST_SEND_PREPARE_RETRY_DELAYS_MS}。 */
  delaysMs?: readonly number[];
  /** 每次重试前的恢复动作（重跑路由刷新，让端点重新可用）。失败不阻断重试。 */
  refresh?: () => Promise<void>;
  /** 每次决定重试时回调一次（首次重试前触发），用于诊断计数。 */
  onRetry?: (attempt: number, delayMs: number) => void;
  /** 仅测试注入。 */
  wait?: (delayMs: number) => Promise<void>;
};

/**
 * 静默重试 `prepareFirstSend`。**只**对「连接类错误 + readiness 为 unreachable」
 * 重试，其余错误（专家选择冲突、模型不在工作区、余额拦截…）立即抛出，避免把
 * 确定性失败放大成几秒白等。
 */
export async function runFirstSendPrepareWithRetry<T>(
  prepare: () => Promise<T>,
  options: FirstSendPrepareRetryOptions = {},
): Promise<T> {
  const delays = options.delaysMs ?? FIRST_SEND_PREPARE_RETRY_DELAYS_MS;
  const refresh = options.refresh;
  const wait = options.wait ?? ((delayMs: number) => sleep(delayMs));
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await prepare();
    } catch (error) {
      const delayMs = delays[attempt];
      if (delayMs === undefined || !isRetryableFirstSendPreparationError(error)) throw error;
      options.onRetry?.(attempt, delayMs);
      // 恢复动作本身失败不阻断：下一轮 prepare 会拿到刷新后的连接快照（轮询
      // 在飞时 refreshRouteState 自身有 refreshInFlightRef 去重，不会叠加请求）。
      await refresh?.().catch(() => undefined);
      await wait(delayMs);
    }
  }
}

/** 端点解析失败（连接丢失）与模型就绪 `unreachable` 是同一类瞬态，区别只在失败点。 */
export function isRetryableFirstSendPreparationError(error: unknown): boolean {
  // 携带快照的错误按 status 判定，不再一律视为瞬态——`auth-required` / `empty`
  // 是业务事实，重试只会白等。
  if (error instanceof FirstSendModelUnreachableError) {
    return isRetryableFirstSendModelFailure(error);
  }
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return message === "connection lost";
}

/**
 * 携带 readiness 快照的首发准备失败。让重试层能按 `status` 判定可重试性，而不是
 * 去匹配错误文案。
 */
export class FirstSendModelUnreachableError extends Error {
  readonly status: WorkspaceModelReadinessSnapshot["status"];

  constructor(status: WorkspaceModelReadinessSnapshot["status"], message: string) {
    super(message);
    this.name = "FirstSendModelUnreachableError";
    this.status = status;
  }
}
