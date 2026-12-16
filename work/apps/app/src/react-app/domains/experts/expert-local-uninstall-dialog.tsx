/** @jsxImportSource react */
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { t } from "@/i18n";

/** 标题行警示图标（设计稿 2124:93745：color/error/normal 实心圆 + 镂空感叹号，21×21，
 * 图标取自设计稿导出，感叹号为反方向环绕镂空）。 */
function UninstallAlertIcon() {
  return (
    <svg viewBox="1 1 14 14" className="size-[21px] shrink-0" aria-hidden="true">
      <path
        fill="var(--mw-error)"
        d="M15,8.0000024C15.000001,4.1340091,11.865995,1.0000011829168,8.0000024,1.0000000000010978C4.1340091,0.9999978581429,1.0000011829168,4.1340048,1.0000000000010978,7.9999981C0.9999978581429,11.865992,4.1340048,14.999999,7.9999981,15C11.865992,15.000001,14.999999,11.865995,15,8.0000024ZM8.4999981,4.000303000000001C8.4999981,4.000303000000001,8.4999981,9.4999943,8.4999981,9.4999943C8.4999981,9.4999943,7.4999981,9.4999943,7.4999981,9.4999943C7.4999981,9.4999943,7.4999981,4.000303000000001,7.4999981,4.000303000000001C7.4999981,4.000303000000001,8.4999981,4.000303000000001,8.4999981,4.000303000000001ZM7.3942852,10.9999943C7.3942852,10.9999943,8.594285,10.9999943,8.594285,10.9999943C8.594285,10.9999943,8.594285,12.199994,8.594285,12.199994C8.594285,12.199994,7.3942852,12.199994,7.3942852,12.199994C7.3942852,12.199994,7.3942852,10.9999943,7.3942852,10.9999943Z"
      />
    </svg>
  );
}

/** 专家/专家团卸载确认弹窗（我的专家「卸载」菜单入口，设计稿 2124:93745）：
 * 344×194 居中布局——标题行「警示图标 + 卸载专家/卸载专家团」20px/500 居中，
 * 单行描述 14px，底部居中 取消/确认卸载（danger 红 132×40，间距 16px）。
 * 个人包与市场安装共用此弹窗：个人包确认后走 my-experts-page 的 confirmDelete
 * 管线（deleteMyExpertPackage：运行中会话门禁 / revision 冲突 / 选中态清理），
 * 市场安装走 useExpertUninstall 管线（busy 门禁 + runExpertUninstall）。
 * 与技能一致只有「卸载」没有「删除」，卸载即从本地移除。
 * 文案写死中文（与下架/驳回弹窗约定一致）。 */
export function ExpertLocalUninstallDialog({
  kind,
  onClose,
  onConfirm,
}: {
  /** 卸载目标类型：专家 / 专家团（标题与描述文案区分）。 */
  kind: "expert" | "team";
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-w-[344px] gap-0 rounded-lg p-6 sm:max-w-[344px]">
        <DialogHeader>
          <DialogTitle className="flex items-center justify-center gap-2 text-xl font-medium leading-[30px] text-[var(--mw-gray-1)]">
            <UninstallAlertIcon />
            {kind === "team" ? "卸载专家团" : "卸载专家"}
          </DialogTitle>
        </DialogHeader>

        <p className="mt-[26px] text-center text-sm leading-[22px] text-[var(--mw-gray-2)]">
          该{kind === "team" ? "专家团" : "专家"}卸载后将从本地移除，请确认是否卸载
        </p>

        <div className="mt-7 flex items-center justify-center gap-4">
          <Button
            variant="outline"
            className="h-10 w-[132px] rounded border-[var(--mw-gray-6)] bg-white text-base text-[var(--mw-gray-2)] shadow-none before:shadow-none hover:bg-[var(--mw-gray-9)] dark:border-dls-border dark:bg-dls-surface dark:text-dls-text dark:hover:bg-dls-canvas"
            onClick={onClose}
          >
            {t("common.cancel")}
          </Button>
          <Button
            className="h-10 w-[132px] rounded bg-[var(--mw-error)] text-base text-white shadow-none before:shadow-none hover:bg-[var(--mw-error)]/85"
            onClick={onConfirm}
          >
            确认卸载
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
