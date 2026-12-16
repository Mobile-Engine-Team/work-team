/** @jsxImportSource react */
import { useCallback, useState, type ReactNode } from "react";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";

import { Dialog, DialogOverlay, DialogPortal } from "@/components/ui/dialog";
import { toast } from "@/components/ui/sonner";
import { t } from "@/i18n";
import { pickDirectoryPath } from "@/react-app/domains/auth/mobilework-client";
import { useLocal } from "@/react-app/kernel/local-provider";
import {
  createAndSwitchDefaultWorkspace,
  getDefaultWorkspace,
} from "@/react-app/shell/relocate-default-workspace";
import { MwButton } from "../kit";

type Pending = { newPath: string; workspaceId: string; oldPath: string };

/**
 * 「修改默认工作区路径」共享交互:设置里两处「更改」按钮都用它。
 * 点击 → 选目录 → 若已有默认工作区,弹二选(新建默认空间 / 取消)—— 在新目录新建默认工作区,
 * 旧默认降级并改名(避免两个「默认工作空间」);不迁移旧数据。
 * 若还没有默认工作区,仅记住位置(交给 ensureScratchWorkspace 在新路径创建)。
 * 返回 `{ change, dialog }`:各页保留自己的按钮样式,onClick 调 change、并渲染 dialog。
 */
export function useChangeDefaultWorkspacePath(): { change: () => void; dialog: ReactNode } {
  const local = useLocal();
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);

  const change = useCallback(() => {
    void (async () => {
      const picked = await pickDirectoryPath({ title: t("mw_settings.system.choose_storage_path") });
      const newPath = picked?.trim();
      if (!newPath) return;
      const current = await getDefaultWorkspace();
      if (!current) {
        // 还没有默认工作区:只记住位置,由 ensureScratchWorkspace 在新路径创建。
        local.setPrefs((previous) => ({ ...previous, scratchFolderPath: newPath }));
        toast.success(t("mw_settings.system.relocate_success"));
        return;
      }
      setPending({ newPath, workspaceId: current.id, oldPath: current.path });
    })();
  }, [local]);

  const run = useCallback(
    async () => {
      if (!pending) return;
      setBusy(true);
      const result = await createAndSwitchDefaultWorkspace({
        newPath: pending.newPath,
        oldDefault: { id: pending.workspaceId, path: pending.oldPath },
      });
      setBusy(false);
      if (result.ok) {
        local.setPrefs((previous) => ({ ...previous, scratchFolderPath: pending.newPath }));
        toast.success(t("mw_settings.system.relocate_success"));
        setPending(null);
        return;
      }
      toast.error(t("mw_settings.system.relocate_failed"), {
        description: result.message,
      });
    },
    [pending, local],
  );

  const dialog = (
    <Dialog
      open={pending !== null}
      onOpenChange={(open) => {
        if (!open && !busy) setPending(null);
      }}
    >
      <DialogPortal>
        <DialogOverlay forceRender className="z-[55] bg-[var(--mw-settings-overlay)] backdrop-blur-sm" />
        <DialogPrimitive.Popup
          aria-label={t("mw_settings.system.relocate_choose_title")}
          className="fixed start-1/2 top-1/2 z-[60] flex w-[min(392px,calc(100%-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col gap-6 rounded-[8px] border border-[var(--mw-gray-6)] bg-[var(--mw-surface)] p-6 shadow-[var(--mw-account-dialog-shadow)] outline-none"
        >
          <div className="flex flex-col gap-2">
            <span className="text-center text-[18px] font-semibold leading-[26px] text-[var(--mw-gray-1)]">
              {t("mw_settings.system.relocate_choose_title")}
            </span>
            <span className="break-all text-center text-[14px] leading-[22px] text-[var(--mw-gray-2)]">
              {pending?.newPath}
            </span>
          </div>
          <div className="flex flex-col gap-3">
            <MwButton variant="primary" size="sm" disabled={busy} onClick={() => void run()}>
              {busy ? t("mw_settings.common.processing") : t("mw_settings.system.relocate_keep")}
            </MwButton>
            <MwButton variant="secondary" size="sm" disabled={busy} onClick={() => setPending(null)}>
              {t("mw_settings.common.cancel")}
            </MwButton>
          </div>
        </DialogPrimitive.Popup>
      </DialogPortal>
    </Dialog>
  );

  return { change, dialog };
}
