/** @jsxImportSource react */
/**
 * 专家卸载流程的 React 控制器（PRD §8.1/§8.2）：「我的专家」页市场安装条目使用。
 * 纯逻辑在 expert-uninstall.ts（门禁 / 受影响工作区 / 执行），生产接线在
 * expert-uninstall-runtime.ts，这里只做状态 + toast；确认弹窗由页面统一渲染
 * ExpertLocalUninstallDialog（设计稿 2124:93745，个人包与市场安装共用）。
 */

import { useMemo, useState } from "react";
import { toast } from "@/components/ui/sonner";
import { t } from "@/i18n";
import type { ExpertCatalogEntryView } from "../auth/mobilework-client";
import { MwConfirmDialog } from "@/react-app/domains/settings/mobilework/components/mw-confirm-dialog";
import {
  formatMobileWorkErrorTitle,
  resolveMobileWorkExtensionError,
} from "../shared/errors/mobilework-error";
import {
  checkExpertUninstallGate,
  runExpertUninstall,
  workspaceDisplayLabel,
  type ExpertUninstallWorkspace,
} from "./expert-uninstall";
import { defaultExpertUninstallDeps } from "./expert-uninstall-runtime";
import { clearExpertSelectionEverywhere } from "./expert-handoff";

export type ExpertUninstallTarget = {
  entry: ExpertCatalogEntryView;
  affectedWorkspaces: ExpertUninstallWorkspace[];
};

export type ExpertUninstallController = {
  /** 非 null 时确认对话框应处于打开状态。 */
  target: ExpertUninstallTarget | null;
  uninstalling: boolean;
  requestUninstall: (catalogEntry: ExpertCatalogEntryView) => void;
  confirmUninstall: () => Promise<void>;
  cancelUninstall: () => void;
};

/** 卸载流程状态机：点击卸载 → busy 门禁 → 确认目标；确认 → 执行 → refresh + toast。 */
export function useExpertUninstall(refresh: () => Promise<void>): ExpertUninstallController {
  const deps = useMemo(() => defaultExpertUninstallDeps(), []);
  const [target, setTarget] = useState<ExpertUninstallTarget | null>(null);
  const [uninstalling, setUninstalling] = useState(false);

  // 卸载入口（PRD §8.2）：先逐工作区 busy 门禁，再弹确认框。personal 条目不出
  // 卸载入口（走「我的专家」页永久删除），这里仅防御。
  const requestUninstall = (catalogEntry: ExpertCatalogEntryView) => {
    if (catalogEntry.kind === "personal" || uninstalling) return;
    const gate = checkExpertUninstallGate(catalogEntry.slug, deps);
    if (!gate.ok) {
      toast.warning(t("experts.uninstall_blocked_title"), {
        description: t("experts.uninstall_blocked_busy", {
          workspace: workspaceDisplayLabel(gate.busyWorkspace),
        }),
      });
      return;
    }
    setTarget({ entry: catalogEntry, affectedWorkspaces: gate.affectedWorkspaces });
  };

  const confirmUninstall = async () => {
    const current = target;
    setTarget(null);
    if (!current || uninstalling) return;
    setUninstalling(true);
    try {
      // agentIds 取自卸载前的 catalog 条目：卸载后索引里已经查不到它们了。
      const outcome = await runExpertUninstall(current.entry.id, current.entry.agentIds, deps);
      if (!outcome.ok) {
        // 失败也刷新 catalog：invalid-catalog-id 说明索引已变化，本地标记需同步。
        await refresh().catch(() => undefined);
        toast.error(formatMobileWorkErrorTitle(outcome.error), { description: outcome.error.description });
        return;
      }
      await refresh();
      // 卸载成功后清掉该专家在 UI 的残留选中态（最近召唤 / 选中 chip / 各会话
      // lead / 未发送的 pending 召唤），否则点中残留条目发送必撞「未就绪」。
      clearExpertSelectionEverywhere({
        slug: current.entry.slug,
        catalogId: current.entry.id,
        primaryAgentId: current.entry.primaryAgentId,
      });
      // 成功提示（的「专家、专家团下架/卸载成功」）：按条目
      // packageType 区分「专家/专家团」
      toast.success(
        `${current.entry.packageType === "team" ? "专家团" : "专家"}卸载成功`,
        outcome.skipped.length
          ? { description: t("experts.uninstall_success_skipped", { count: outcome.skipped.length }) }
          : undefined,
      );
    } catch (error) {
      console.error("[use-expert-uninstall] uninstall exception", error);
      const presentation = resolveMobileWorkExtensionError("extensionIoFailed");
      toast.error(formatMobileWorkErrorTitle(presentation), { description: presentation.description });
    } finally {
      setUninstalling(false);
    }
  };

  return {
    target,
    uninstalling,
    requestUninstall,
    confirmUninstall,
    cancelUninstall: () => setTarget(null),
  };
}

/** 卸载确认对话框（danger，列出受影响工作区）。两个入口共用同一份文案与布局；样式对齐工作空间删除框。 */
export function ExpertUninstallConfirmModal({
  target,
  onConfirm,
  onCancel,
}: {
  target: ExpertUninstallTarget | null;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <MwConfirmDialog
      nested={false}
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
      title={t("experts.uninstall_confirm_title", { name: target?.entry.name ?? "" })}
      confirmLabel={t("experts.uninstall_confirm_ok")}
      cancelLabel={t("experts.uninstall_confirm_cancel")}
      tone="danger"
      showClose
      onConfirm={onConfirm}
      description={
        target ? (
          <span className="flex flex-col gap-2">
            <span>{t("experts.uninstall_confirm_note")}</span>
            {target.affectedWorkspaces.length ? (
              <span className="flex flex-col gap-1">
                <span>{t("experts.uninstall_confirm_affected")}</span>
                {target.affectedWorkspaces.map((workspace) => (
                  <span key={workspace.id}>· {workspaceDisplayLabel(workspace)}</span>
                ))}
              </span>
            ) : (
              <span>{t("experts.uninstall_confirm_unused")}</span>
            )}
          </span>
        ) : undefined
      }
    />
  );
}
