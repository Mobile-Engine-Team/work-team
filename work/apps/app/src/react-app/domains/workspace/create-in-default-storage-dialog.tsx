/** @jsxImportSource react */
import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";

import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { t } from "../../../i18n";
import { errorBannerClass } from "./modal-styles";
import {
  validateWorkspaceName,
  type WorkspaceNameValidationError,
} from "./workspace-name-validator";

/**
 * 默认存储空间创建弹窗（设计稿：标题 + 说明 + 名称输入 + 等宽「取消/确认」双按钮）。
 * 校验实时进行：名称合法且非提交中时「确认」才可用；失败不关弹窗，错误就地展示。
 */
export type CreateInDefaultStorageDialogProps = {
  open: boolean;
  onClose: () => void;
  onSubmit: (name: string) => Promise<void> | void;
  submitting: boolean;
  /** 创建失败（服务端/网络）的错误文案；名称校验错误不在其列。 */
  error: string | null;
  /** A3：默认存储父目录（重名校验用）；空串时入口不应被打开。 */
  storageDir: string;
  existingWorkspacePaths: string[];
};

const ERROR_I18N: Record<WorkspaceNameValidationError, string> = {
  empty: "workspace_list.workspace_name_empty",
  invalid_chars: "workspace_list.workspace_name_invalid_chars",
  duplicate_in_default_storage: "workspace_list.workspace_name_duplicate",
};

export function CreateInDefaultStorageDialog(props: CreateInDefaultStorageDialogProps) {
  const [name, setName] = useState("");
  const [touched, setTouched] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  // 打开时复位并聚焦（与 CreateWorkspaceModal 的 reset-on-open 行为一致）。
  useEffect(() => {
    if (!props.open) return;
    setName("");
    setTouched(false);
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [props.open]);

  const validation = validateWorkspaceName(
    name,
    props.existingWorkspacePaths,
    props.storageDir,
  );
  // 未触碰过不显示错误，但「确认」仍以 valid 为准（空名禁用）。
  const showError = touched && !validation.valid;
  const canSubmit = validation.valid && !props.submitting;

  const handleSubmit = () => {
    if (!canSubmit) return;
    if (!validation.valid) return;
    void props.onSubmit(validation.trimmedName);
  };

  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent className="w-full max-w-md gap-4">
        <DialogHeader>
          <DialogTitle className="text-[20px]">{t("workspace_list.create_workspace")}</DialogTitle>
          <DialogDescription className="mt-3">
            {t("workspace_list.create_in_default_storage_subtitle")}
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-2">
          <Input
            ref={inputRef}
            value={name}
            onChange={(event) => setName(event.currentTarget.value)}
            onBlur={() => setTouched(true)}
            placeholder={t("workspace_list.workspace_name_placeholder")}
            disabled={props.submitting}
            aria-invalid={showError}
            className={
              showError && !validation.valid
                ? "border-red-500 focus-visible:border-red-500"
                : undefined
            }
          />
          {showError && !validation.valid ? (
            <span className="text-[12px] leading-5 text-red-11">
              {t(ERROR_I18N[validation.error])}
            </span>
          ) : null}
        </div>

        {props.error ? <div className={errorBannerClass}>{props.error}</div> : null}

        {/* 设计稿：取消/确认两个等宽按钮铺满一行（覆盖 DialogFooter 默认 flex）。 */}
        <DialogFooter className="grid! grid-cols-2 gap-3 border-none pt-0 -mx-4">
          <DialogClose render={<Button variant="outline" type="button" disabled={props.submitting} className="rounded-md h-[40px]" />}>
            {t("common.cancel")}
          </DialogClose>
          <Button type="button" disabled={!canSubmit} onClick={handleSubmit} className="bg-[var(--mw-brand-500)] text-white rounded-md h-[40px] hover:bg-[var(--mw-brand-600)]">
            {props.submitting ? (
              <span className="inline-flex items-center gap-2">
                <Loader2 size={16} className="animate-spin" />
                {t("workspace_list.creating")}
              </span>
            ) : (
              t("workspace_list.create_workspace_confirm")
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
