export const mobileWorkAuthChangedEvent = "mobilework:auth-changed";

/**
 * A workspace session must not survive a signed-in account switch. VenusGuard
 * owns audit rows by account, so continuing the previous account's session
 * would make new messages invisible from the current account's audit view.
 */
export function shouldResetSessionOnAccountChange(previousAccountId: string | null, nextAccountId: string): boolean {
  return previousAccountId !== null
    && previousAccountId !== "default"
    && nextAccountId !== "default"
    && previousAccountId !== nextAccountId;
}

/**
 * 广播当前账号 id（多账号隔离：账号作用域存储键的切换信号）。
 * detail 为真实账号 id；null 表示登出态。不带 detail 的旧监听方不受影响。
 */
export function notifyMobileWorkAuthChanged(accountId: string | null = null): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(mobileWorkAuthChangedEvent, { detail: accountId }));
}
