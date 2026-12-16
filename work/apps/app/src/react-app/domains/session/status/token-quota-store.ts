/**
 * Account-level token quota gate. Shown only when the pre-send
 * getRemainTokenPoint query succeeds（HTTP 200 且业务 code 200）and the
 * balance is a finite value <= 0（0 视为已用尽）. 网关 429（额度耗尽或纯限流）
 * 不再触发本闸门，按普通上游错误走重试 / 报错卡呈现。
 * Applies only to平台/内置模型；用户自建模型（settings → 模型）由
 * `token-quota-scope` 整条豁免统计与管控（含旁路官方标题/压缩回合）。
 * We mark the account exceeded and show a banner; sends stay blocked while
 * the banner is visible.
 *
 * Closing the banner hides it for this quota episode and keeps `exceeded`;
 * the next user send starts a new episode and clears the gate.
 */

import { create } from "zustand";
import { subscribeIdentityRevocation } from "@/app/lib/execution-identity";

type TokenQuotaState = {
  /** Quota exceeded after the remain-token preflight（接口成功且余额 <= 0）. */
  exceeded: boolean;
  /** Banner visible (user may dismiss without clearing exceeded). */
  bannerVisible: boolean;
  /** User closed the banner this episode; a re-mark must not re-open it. */
  bannerDismissed: boolean;
  /** Session that triggered the latest quota gate. */
  sessionId: string | null;
  markExceeded: (sessionId: string) => void;
  dismissBanner: () => void;
  /** User is sending again after dismiss — a later mark may show a new banner. */
  prepareSendRetry: () => void;
  revealBanner: () => void;
  clearExceeded: () => void;
};

const QUOTA_CLEAR: Pick<
  TokenQuotaState,
  "exceeded" | "bannerVisible" | "bannerDismissed" | "sessionId"
> = {
  exceeded: false,
  bannerVisible: false,
  bannerDismissed: false,
  sessionId: null,
};

export const useTokenQuotaStore = create<TokenQuotaState>((set) => ({
  exceeded: false,
  bannerVisible: false,
  bannerDismissed: false,
  sessionId: null,
  markExceeded: (sessionId) =>
    set((state) => ({
      exceeded: true,
      sessionId,
      bannerVisible: state.bannerDismissed ? false : true,
    })),
  dismissBanner: () =>
    set({
      bannerVisible: false,
      bannerDismissed: true,
    }),
  prepareSendRetry: () => set({ ...QUOTA_CLEAR }),
  revealBanner: () =>
    set({
      bannerVisible: true,
      bannerDismissed: false,
    }),
  clearExceeded: () => set({ ...QUOTA_CLEAR }),
}));

subscribeIdentityRevocation(() => useTokenQuotaStore.getState().clearExceeded());
