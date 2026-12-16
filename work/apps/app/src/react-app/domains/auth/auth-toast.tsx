/** @jsxImportSource react */
import { toast as sonnerToast } from "sonner";

import { MobileWorkErrorDisplay } from "../shared/errors/mobilework-error-display";
import type { MobileWorkError } from "../shared/errors/mobilework-error";

/**
 * 登录前全局错误 toast 通道：与 `login-page.tsx` 的 `showNetworkGateToast` 同一视觉契约
 * （白底横条 + 红色错误图标 + `MobileWorkErrorDisplay` compact 变体 + 顶部居中）。
 * 登录页不展示产品错误码，标题只显示可读文案。
 *
 * 当前只供 `authPackageBlocked`（errors.auth.failed.package_blocked.title）使用——
 * 用户登录前无需进任何登录卡片，全局弹一条。稳定 id 用于：
 *   - 同身份重复时按 id 替换上一条，而不是堆叠；
 *   - 切换账号 / 清除错误身份时按 id 干净 dismiss。
 */
const PACKAGE_BLOCKED_TOAST_ID = "mw-auth-package-blocked";

/** 高保真「Message 全局提示」错误图标（MasterGo 19:07101, #E5616E 圆形感叹号）。
 *  与 `login-page.tsx#NetworkGateIcon` 视觉一致；不在文件间共享 SVG 字节以避免对登录页
 *  内部组件做不必要的导出。 */
function AuthErrorToastIcon({ className }: { className?: string }) {
  return (
    <svg className={className} xmlns="http://www.w3.org/2000/svg" viewBox="1 1 14 14" fill="none">
      <path
        d="M15,8.0000024C15.000001,4.1340091,11.865995,1.0000011829168,8.0000024,1.0000000000010978C4.1340091,0.9999978581429,1.0000011829168,4.1340048,1.0000000000010978,7.9999981C0.9999978581429,11.865992,4.1340048,14.999999,7.9999981,15C11.865992,15.000001,14.999995,11.865995,15,8.0000024Z M8.4999981,4.000303000000001C8.4999981,4.000303000000001,8.4999981,9.4999943,8.4999981,9.4999943C8.4999981,9.4999943,7.4999981,9.4999943,7.4999981,9.4999943C7.4999981,9.4999943,7.4999981,4.000303000000001,7.4999981,4.000303000000001C7.4999981,4.000303000000001,8.4999981,4.000303000000001,8.4999981,4.000303000000001Z M7.3942852,10.9999943C7.3942852,10.9999943,8.594285,10.9999943,8.594285,10.9999943C8.594285,10.9999943,8.594285,12.199994,8.594285,12.199994C8.594285,12.199994,7.3942852,12.199994,7.3942852,12.199994C7.3942852,12.199994,7.3942852,10.9999943,7.3942852,10.9999943Z"
        fill="#E5616E"
        fillRule="evenodd"
      />
    </svg>
  );
}

/**
 * 弹出安装包版本被云端阻断（authPackageBlocked）的全局提示。
 * 不自动消失（duration: Infinity），由调用方在错误身份清空时主动 dismiss。
 */
export function showPackageBlockedToast(error: MobileWorkError) {
  sonnerToast.custom(
    () => (
      <div className="flex w-[min(582px,92vw)] items-center gap-2 rounded-lg bg-white px-4 py-[13px] shadow-[0_6px_24px_rgba(18,19,20,0.12)] ring-1 ring-black/5">
        <AuthErrorToastIcon className="size-6 shrink-0" />
        <MobileWorkErrorDisplay error={error} variant="compact" showCode={false} className="text-[14px] leading-[22px] text-[#121314]" />
      </div>
    ),
    { id: PACKAGE_BLOCKED_TOAST_ID, duration: Infinity, position: "top-center" },
  );
}

/** 主动 dismiss 安装包阻断 toast。账号切换 / 离开登录流时调用，避免残留。 */
export function dismissPackageBlockedToast() {
  sonnerToast.dismiss(PACKAGE_BLOCKED_TOAST_ID);
}
