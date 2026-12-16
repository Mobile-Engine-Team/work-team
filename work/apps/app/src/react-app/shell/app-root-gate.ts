import { t } from "@/i18n";

import type { ProgressOverlayState } from "./progress-overlay-model";

/**
 * MobileWorkAuthGate 的门控判定(纯函数,2026-08-03 安全决策的承载点):
 * checking 期间不渲染任何路由内容(显示品牌启动画面),不做乐观放行。
 *
 * 返回值与渲染行为的对应(与改造前逐字一致):
 *   - "checking":auth 状态未解析,渲染品牌启动画面(改造前是 null);
 *   - "redirect-login":signed-out 且不在公开认证路由,渲染 null 并由 effect
 *     导航到 /login;
 *   - "redirect-session":signed-in 但落在公开认证路由,按改造前行为暂渲染
 *     children(登录页),effect 随即导航到 /session;
 *   - "children":正常渲染(children 含 signed-out 的登录页本身)。
 */
export type AuthGateView = "checking" | "redirect-login" | "redirect-session" | "children";

export type AuthStatus = "checking" | "signed-out" | "signed-in";

export function resolveAuthGateView(authStatus: string, onPublicAuth: boolean): AuthGateView {
  if (authStatus === "checking") return "checking";
  if (authStatus === "signed-out" && !onPublicAuth) return "redirect-login";
  if (authStatus === "signed-in" && onPublicAuth) return "redirect-session";
  return "children";
}

/** auth 解析期的静态品牌启动画面状态(不驱动 boot 状态机——boot 尚未开始)。 */
export const AUTH_CHECKING_OVERLAY_STATE: ProgressOverlayState = {
  status: "running",
  title: t("progress.startup.title"),
  steps: [
    {
      id: "checking-auth",
      label: t("progress.startup.checking_auth"),
      description: t("progress.startup.checking_auth_detail"),
    },
  ],
  activeStepId: "checking-auth",
  errorTitle: null,
  errorMessage: null,
  actions: [],
};
