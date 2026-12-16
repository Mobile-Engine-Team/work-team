/**
 * Pre-send token-quota gate: query remainTokenPoint before a send that would
 * enter「思考中」. Depleted balance → show banner and block the send.
 *
 * 用户自建模型（设置 → 模型）不纳入管控：跳过 exceeded 软闸与余额预检。
 * 查询超过 `TOKEN_QUOTA_PREFLIGHT_TIMEOUT_MS` 视为失败并放行。
 * 拦截的唯一条件：余额接口返回成功（HTTP 200 且业务 code 200）且积分为有限
 * 数字 **不大于 0**（0 或负数）；null / 超时 / 报错一律放行。网关 429（额度耗尽
 * 或纯限流）不再触发拦截，按普通上游错误走重试 / 报错卡呈现。
 */

import {
  fetchRemainTokenPoint,
  type RemainTokenPointResult,
} from "@/react-app/domains/auth/mobilework-client";
import { useTokenQuotaStore } from "./token-quota-store";
import { captureIdentityGuard, getIdentitySnapshot } from "@/app/lib/execution-identity";
import {
  isTokenQuotaManagedProviderAsync,
  type IsTokenQuotaManagedDeps,
} from "./token-quota-scope";

/** Send-preflight wait cap for remainTokenPoint. Timeout → fail-open. */
export const TOKEN_QUOTA_PREFLIGHT_TIMEOUT_MS = 3_000;

const PREFLIGHT_TIMEOUT_ERROR = "remainTokenPoint preflight timeout";

/** True when remaining balance must block a new model turn. A finite value <= 0 counts (0 = 用尽). */
export function isRemainPointBalanceDepleted(balance: number | null): boolean {
  return typeof balance === "number" && Number.isFinite(balance) && balance <= 0;
}

/**
 * Race the balance query against a deadline. Timeout returns `ok: false` so
 * the send gate fail-opens; the in-flight query is not cancelled.
 */
export function fetchRemainTokenPointForPreflight(
  fetchBalance: () => Promise<RemainTokenPointResult>,
  timeoutMs: number,
): Promise<RemainTokenPointResult> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return fetchBalance();

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut: RemainTokenPointResult = {
    ok: false,
    error: PREFLIGHT_TIMEOUT_ERROR,
  };
  return Promise.race([
    fetchBalance()
      .catch((error: unknown): RemainTokenPointResult => ({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      }))
      .finally(() => {
        if (timer !== undefined) clearTimeout(timer);
      }),
    new Promise<RemainTokenPointResult>((resolve) => {
      timer = setTimeout(() => resolve(timedOut), timeoutMs);
    }),
  ]);
}

export type TokenQuotaPreflightDeps = IsTokenQuotaManagedDeps & {
  /** 本轮将使用的 provider id（= ModelConfig.id）。自建模型跳过整条闸门。 */
  providerId?: string | null;
  /** 仅做 exceeded 软闸，不再打 remainTokenPoint（handleSend 已预检过）。 */
  skipBalanceCheck?: boolean;
  fetchBalance?: () => Promise<RemainTokenPointResult>;
  /** Override send-preflight wait cap (ms). Default TOKEN_QUOTA_PREFLIGHT_TIMEOUT_MS. */
  preflightTimeoutMs?: number;
  markExceeded?: (sessionId: string) => void;
  /** 注入：账户是否已因平台模型超额。默认读 token-quota-store。 */
  isExceeded?: () => boolean;
  showExceededBanner?: () => void;
};

/**
 * Soft gate（exceeded）+ 余额预检。自建模型直接放行。
 * @returns true if send may proceed; false if quota banner was shown and send must stop.
 *
 * Fail-open unless the query returns a finite balance <= 0.
 */
export async function ensureTokenBalanceAllowsSend(
  sessionId: string,
  deps: TokenQuotaPreflightDeps = {},
): Promise<boolean> {
  const assertCurrent = captureIdentityGuard();
  const identity = getIdentitySnapshot().identity;
  const managed = await isTokenQuotaManagedProviderAsync(deps.providerId, deps);
  assertCurrent();
  if (!managed) {
    console.info("[token-quota] skip gate for user model", {
      sessionId,
      providerId: deps.providerId,
    });
    return true;
  }

  const quota = useTokenQuotaStore.getState();
  const isExceeded = deps.isExceeded ?? (() => quota.exceeded);
  if (isExceeded()) {
    if (deps.isExceeded === undefined && quota.bannerDismissed) {
      quota.prepareSendRetry();
    } else {
      const showBanner = deps.showExceededBanner
        ?? (() => {
          useTokenQuotaStore.getState().revealBanner();
        });
      showBanner();
      return false;
    }
  }

  if (deps.skipBalanceCheck) return true;

  // sessionId 只作为会话 trace 的输入原样带给主进程；是否是真会话（`ses_…`）、
  // 有没有可续接的引擎 trace，统一由主进程 session-trace-context 判定，预检不再判断。
  const fetchBalance = deps.fetchBalance ?? (() => fetchRemainTokenPoint({ sessionId }, identity ? { expectedIdentity: identity } : undefined));
  const timeoutMs = deps.preflightTimeoutMs ?? TOKEN_QUOTA_PREFLIGHT_TIMEOUT_MS;
  const markExceeded = deps.markExceeded ?? ((id: string) => {
    useTokenQuotaStore.getState().markExceeded(id);
  });

  let result: RemainTokenPointResult;
  try {
    result = await fetchRemainTokenPointForPreflight(fetchBalance, timeoutMs);
    assertCurrent();
  } catch (error) {
    assertCurrent();
    console.warn("[token-quota] preflight fetch threw; allowing send", error);
    return true;
  }

  if (!result.ok) {
    console.warn("[token-quota] preflight fetch failed; allowing send", result.error);
    return true;
  }

  if (isRemainPointBalanceDepleted(result.balance)) {
    console.info(
      "[token-quota] preflight blocked send",
      { sessionId, balance: result.balance, providerId: deps.providerId },
    );
    markExceeded(sessionId);
    return false;
  }

  console.info("[token-quota] preflight ok", {
    sessionId,
    balance: result.balance,
    providerId: deps.providerId,
  });
  return true;
}
