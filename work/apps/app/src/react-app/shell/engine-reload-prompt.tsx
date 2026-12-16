/** @jsxImportSource react */
import { useEffect } from "react";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";

import { Dialog, DialogOverlay, DialogPortal } from "@/components/ui/dialog";
import { MwButton } from "@/react-app/domains/settings/mobilework/kit";
import { t } from "@/i18n";
import {
  cancelEngineReload,
  confirmEngineReloadNow,
  deferEngineReloadUntilIdle,
  startDeferredReloadRunner,
  useEngineReloadStore,
} from "@/react-app/kernel/engine-reload";
import { ENGINE_RELOAD_PROMPT_Z_INDEX } from "./overlay-layers";

/**
 * 全局引擎重载弹窗。当用户在忙碌(有会话流式生成)的工作区改动配置、需要重载
 * 引擎时,由 requestEngineReload("prompt") 打开,让用户选择"立即重载(打断当前
 * 对话)"、"等对话完成后自动重载"或"取消"。三个按钮都会结算门禁决策,
 * requestEngineReload 据此 resolve,发起方按结果继续或中止。
 * 同时挂载 deferred 重载的 idle 订阅。
 *
 * 挂在 always-mounted 的 ReloadCoordinatorProvider 内,不受路由 / auth gate 影响。
 */
export function EngineReloadPrompt() {
  const prompt = useEngineReloadStore((state) => state.prompt);

  // 启动"工作区变 idle 后自动执行 deferred 重载"的订阅(整个 App 生命周期一份)。
  useEffect(() => startDeferredReloadRunner(), []);

  const workspaceId = prompt?.workspaceId ?? null;

  // 关闭 = 取消:必须走 cancelEngineReload 结算门禁决策,否则发起方(安装 / 召唤)会
  // 永远等不到结果、继续把流程跑完 —— 正是「点了取消却照常安装并报 reload 失败」。
  return (
    <Dialog open={workspaceId !== null} onOpenChange={(open) => (open ? undefined : cancelEngineReload())}>
      <DialogPortal>
        <DialogOverlay
          className="bg-black/25 backdrop-blur-sm"
          style={{ zIndex: ENGINE_RELOAD_PROMPT_Z_INDEX - 10 }}
        />
        <DialogPrimitive.Popup
          aria-label={t("engine_reload.prompt_title")}
          className="fixed start-1/2 top-1/2 flex w-[min(440px,calc(100%-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 rounded-[10px] border border-[var(--mw-gray-6)] bg-[var(--mw-surface)] p-6 shadow-[0_24px_64px_rgba(0,0,0,0.18)] outline-none"
          style={{ zIndex: ENGINE_RELOAD_PROMPT_Z_INDEX }}
        >
          <div className="flex flex-col gap-2">
            <span className="text-[16px] font-medium leading-6 text-[var(--mw-gray-1)]">
              {t("engine_reload.prompt_title")}
            </span>
            <span className="text-[14px] leading-[22px] text-[var(--mw-gray-3)]">
              {t("engine_reload.prompt_desc")}
            </span>
          </div>
          <div className="flex justify-end gap-3">
            <MwButton variant="secondary" size="sm" onClick={() => cancelEngineReload()}>
              {t("engine_reload.cancel")}
            </MwButton>
            <MwButton
              variant="secondary"
              size="sm"
              onClick={() => {
                if (workspaceId) deferEngineReloadUntilIdle(workspaceId);
              }}
            >
              {t("engine_reload.defer")}
            </MwButton>
            <MwButton
              variant="primary"
              size="sm"
              onClick={() => {
                if (workspaceId) void confirmEngineReloadNow(workspaceId);
              }}
            >
              {t("engine_reload.now")}
            </MwButton>
          </div>
        </DialogPrimitive.Popup>
      </DialogPortal>
    </Dialog>
  );
}
