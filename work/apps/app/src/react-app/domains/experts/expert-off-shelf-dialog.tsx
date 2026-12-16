/** @jsxImportSource react */
import { useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "@/components/ui/sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { t } from "@/i18n";
import { EXPERT_PUBLISH_REGISTRY_PATH } from "./asset-publish/expert-publish-record";
import { useAssetOffShelf } from "./asset-publish/use-asset-off-shelf";

/** 下架原因字数上限（接口契约 remark ≤500 字；设计稿 2170:93143 限制 300 字并在右下角显示计数。
 * 接口本身非必填，客户端要求必填后才能提交）。 */
const OFF_SHELF_REMARK_MAX = 300;

/** 专家下架确认弹窗（我的专家 on_shelf 状态入口，设计稿 2170:92838）：标题「下架专家」
 * + 下架原因 label + 70px 输入区 + 底部居中 取消/确认下架（danger 红）。提交走
 * useAssetOffShelf 管线（offshelf 接口 + experts/registry.json 回写，与技能管线同构
 * 仅 registry 路径不同）；提交中禁用取消/关闭，失败错误条展示、弹窗不关可重试；
 * 成功 toast 后关闭。技能侧保持 AssetOffShelfDialog 原样。 */
export function ExpertOffShelfDialog({
  item,
  onClose,
  onOffShelved,
}: {
  /** 下架目标：id 为 experts/registry.json 发布记录的 key，kind 用于成功 toast 文案区分。 */
  item: { id: string; name: string; kind: "expert" | "team" };
  onClose: () => void;
  onOffShelved: () => void;
}) {
  const [remark, setRemark] = useState("");
  const { stage, submitError, submit } = useAssetOffShelf({
    itemId: item.id,
    registryPath: EXPERT_PUBLISH_REGISTRY_PATH,
  });
  const submitting = stage === "submitting";

  const handleConfirm = () => {
    if (submitting) return;
    void (async () => {
      const ok = await submit(remark);
      if (ok) {
        // 成功提示（的「专家、专家团下架/卸载成功」）：按目标
        // 类型区分「专家/专家团下架成功」
        toast.success(`${item.kind === "team" ? "专家团" : "专家"}下架成功`, {
          duration: 3000,
          position: "top-center",
        });
        onOffShelved();
      }
    })();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !submitting) onClose();
      }}
    >
      <DialogContent className="max-w-[528px] gap-0 rounded-lg p-6 sm:max-w-[528px]">
        <DialogHeader>
          <DialogTitle className="text-xl font-semibold leading-7 text-[var(--mw-gray-1)]">
            下架专家
          </DialogTitle>
        </DialogHeader>

        <div className="mt-6 text-sm leading-[22px] text-[var(--mw-gray-1)]">下架原因</div>
        <div className="relative mt-2">
          <Textarea
            className="h-[70px] w-full resize-none break-all rounded-[6px] border-[#E7EBF0] bg-white py-[5px] pl-2 pr-12 text-sm leading-6 placeholder:text-[var(--mw-gray-4)] focus-visible:ring-0 dark:border-dls-border dark:bg-dls-surface dark:text-dls-text dark:placeholder:text-[var(--mw-gray-4)]"
            maxLength={OFF_SHELF_REMARK_MAX}
            placeholder="请输入下架原因"
            value={remark}
            disabled={submitting}
            onChange={(event) => setRemark(event.target.value)}
          />
          <span className="pointer-events-none absolute bottom-[5px] right-3 text-xs leading-5 text-[var(--mw-gray-4)]">
            {remark.length}/{OFF_SHELF_REMARK_MAX}
          </span>
        </div>

        {submitError ? (
          <div className="mt-4 rounded border border-[var(--mw-error)]/40 px-3 py-2 text-sm text-[var(--mw-error)]">
            {submitError}
          </div>
        ) : null}

        <div className="mt-6 flex items-center justify-center gap-6">
          <Button
            variant="outline"
            className="h-10 w-[132px] rounded border-[var(--mw-gray-6)] bg-white text-base text-[var(--mw-gray-2)] shadow-none before:shadow-none hover:bg-[var(--mw-gray-9)] dark:border-dls-border dark:bg-dls-surface dark:text-dls-text dark:hover:bg-dls-canvas"
            disabled={submitting}
            onClick={onClose}
          >
            {t("common.cancel")}
          </Button>
          <Button
            className="h-10 w-[132px] rounded bg-[var(--mw-error)] text-base text-white shadow-none before:shadow-none hover:bg-[var(--mw-error)]/85"
            disabled={submitting || remark.trim().length === 0}
            onClick={handleConfirm}
          >
            {submitting ? (
              <>
                <Loader2 className="size-4 animate-spin" />
                下架中
              </>
            ) : (
              "确认下架"
            )}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
