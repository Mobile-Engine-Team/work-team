/**
 * SIM 登录结果条状态派生（唯一事实源，登录页渲染与回归测试共用）。
 *
 * 背景时序：主进程 SIM 轮询 deadline 为 57s（`SIM_WAIT_TIMEOUT_MS`，逐秒倒计时
 * 独立于本模块；最坏 ~59.5s 回包），而渲染层「重新发送」冷却倒计时为 60s。
 * 超时回包先于倒计时归零到达时被扣住（`triggerSimLogin` 不清
 * 冷却与提示条状态），倒计时完整走完 60→0 后，结果条才由 waiting 切换为
 * timeout——避免倒计时中途夭折、超时时点漂移。极端挂起场景（单次轮询请求
 * 最长 15s）下结果晚于归零到达：只要轮询仍在途（`simTriggering`）就保持
 * waiting，不提前判死。
 */
export type SimResultStrip = "waiting" | "timeout" | null;

export function deriveSimResultStrip(input: {
  loginTab: "code" | "sim";
  simNotice: boolean;
  simTriggering: boolean;
  simCountdown: number;
  oidcErrorId: string | null | undefined;
}): SimResultStrip {
  if (input.loginTab !== "sim") return null;
  const timedOut = input.oidcErrorId === "authSimTimeout";
  if (timedOut && input.simCountdown === 0 && !input.simTriggering) return "timeout";
  if (input.simNotice) return "waiting";
  return null;
}
