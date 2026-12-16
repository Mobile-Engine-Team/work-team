/** @jsxImportSource react */
import { useState } from "react";

import { X } from "lucide-react";

import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogPortal } from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";

import marketIcon from "../../assets/market-icon.png";

/** 审批人下拉的表单项。 */
const APPROVER_FIELDS = [
  { key: "unitLevel1", label: "单位一级审批人" },
  { key: "unitLevel2", label: "单位二级审批人" },
  { key: "domainLevel1", label: "领域一级审批人" },
  { key: "domainLevel2", label: "领域二级审批人" },
] as const;

type ApproverKey = (typeof APPROVER_FIELDS)[number]["key"];

// TODO(employee4.0): 占位审批人选项，接入真实接口后替换
const APPROVER_OPTIONS = ["审批人A", "审批人B", "审批人C"];

const PUBLISH_FORM_LABEL_CLASS =
  "text-[14px] font-normal text-[#121314] dark:text-[#F9FAFC]";
const PUBLISH_SELECT_TRIGGER_CLASS =
  "h-[36px] w-full rounded-[4px] border border-[#E7EBF0] bg-[#FFFFFF] px-2 text-[14px] font-normal text-[#383C40] shadow-none outline-none ring-0 dark:border-[#4B4C50] dark:bg-[#3a3b3f] dark:text-[#F9FAFC]";

/** 发布设置弹窗：发布目标 + 审批人配置。 */
export function PublishDialog({
  open,
  onOpenChange,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 确认发布。 */
  onConfirm: () => void;
}) {
  // 四个审批人表单值（key 对应 APPROVER_FIELDS）
  const [approvers, setApprovers] = useState<Record<ApproverKey, string | null>>({
    unitLevel1: null,
    unitLevel2: null,
    domainLevel1: null,
    domainLevel2: null,
  });
  // 点击确认发布且校验失败后置为 true，各表单项开始显示红字提示
  const [showErrors, setShowErrors] = useState(false);
  // 可推广范围，当前仅“全部可见”一个选项且默认选中
  const [promotionScope, setPromotionScope] = useState("全部可见");

  const isValid = APPROVER_FIELDS.every(
    (field) => approvers[field.key] !== null,
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPortal>
        <div
          aria-hidden="true"
          className="fixed inset-0 z-[60] bg-black/30"
          onClick={() => onOpenChange(false)}
        />
        <DialogPrimitive.Popup
          data-slot="publish-dialog"
          className={cn(
            "fixed top-1/2 start-1/2 z-[60] flex w-[800px] max-w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-[8px] bg-[#FFFFFF] shadow-xl outline-none duration-100 dark:bg-[#2f3034]",
            "data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          )}
        >
          {/* 标题 + 关闭 */}
          <div className="flex shrink-0 items-center justify-between px-6 pt-5 pb-0">
            <DialogPrimitive.Title className="text-[18px] font-medium text-[#121314] dark:text-[#F9FAFC]">
              发布设置
            </DialogPrimitive.Title>
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              className="flex size-8 items-center justify-center rounded-[6px] text-[var(--mw-gray-3)] transition-colors hover:bg-[var(--mw-hover)] hover:text-[var(--mw-gray-1)]"
              aria-label="关闭"
            >
              <X className="size-[14px] text-[#7C8085]" />
            </button>
          </div>

          {/* 内容区域：发布设置表单（高度随内容自适应） */}
          <div className="shrink-0 px-6 py-4">
            <p className="text-[14px] font-normal text-[#383C40] dark:text-[#F9FAFC]">发布目标</p>
            <div className="mt-2 flex items-center rounded-[4px] border border-[#E7EBF0] px-2 py-1.5 dark:border-[#4B4C50] dark:bg-[#3a3b3f]">
              <Checkbox
                checked
                disabled
                className="size-4 rounded-[4px]"
                tabIndex={-1}
              />
              <img src={marketIcon} alt="" className="mx-2 size-6" />
              <span className="text-[14px] font-normal text-[#121314] dark:text-[#F9FAFC]">数智员工市场</span>
            </div>

            <p className={cn(PUBLISH_FORM_LABEL_CLASS, "mt-6")}>选择审批人</p>
            <div className="mt-3 flex flex-col gap-3">
              {[0, 1].map((row) => (
                <div key={row} className="flex items-start gap-6">
                  {APPROVER_FIELDS.slice(row * 2, row * 2 + 2).map((field) => (
                    <label
                      key={field.key}
                      className="flex flex-1 flex-col gap-1"
                    >
                      <span className="flex items-center gap-2">
                        <span className={cn(PUBLISH_FORM_LABEL_CLASS, "shrink-0")}>
                          <span className="mr-1 text-[#FF4D4F]">*</span>
                          {field.label}
                        </span>
                      </span>
                      <Select
                          value={approvers[field.key]}
                          onValueChange={(next) => {
                            if (next === null) return;
                            setApprovers((prev) => ({ ...prev, [field.key]: next }));
                          }}
                        >
                          <SelectTrigger
                            className={cn(
                              PUBLISH_SELECT_TRIGGER_CLASS,
                              "w-auto min-w-0 flex-1 shrink",
                              showErrors && approvers[field.key] === null
                                ? "border-[#FF4D4F]"
                                : undefined,
                            )}
                          >
                            <span
                              className={cn(
                                "min-w-0 flex-1 truncate text-start",
                                approvers[field.key] === null && "text-[#AAAEB2] dark:text-[#7C8085]",
                              )}
                            >
                              {approvers[field.key] ?? "请选择审批人"}
                            </span>
                          </SelectTrigger>
                          <SelectContent align="start" className="text-[14px]">
                            {APPROVER_OPTIONS.map((option) => (
                              <SelectItem
                                key={option}
                                value={option}
                                className="rounded-[4px] text-[14px]"
                              >
                                {option}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        {showErrors && approvers[field.key] === null && (
                          <p className="text-[12px] font-normal text-[#FF4D4F]">
                            请选择{field.label}
                          </p>
                        )}
                    </label>
                  ))}
                </div>
              ))}
            </div>

            <p className={cn(PUBLISH_FORM_LABEL_CLASS, "mt-6")}>可推广范围</p>
            <div className="mt-3 flex items-center">
              <label className="flex flex-1 items-center gap-2">
                <span className={cn(PUBLISH_FORM_LABEL_CLASS, "shrink-0")}>
                  可推广范围
                </span>
                <Select
                  value={promotionScope}
                  onValueChange={(next) => {
                    if (next !== null) setPromotionScope(next);
                  }}
                >
                  <SelectTrigger className={PUBLISH_SELECT_TRIGGER_CLASS}>
                    <span className="min-w-0 flex-1 truncate text-start">
                      {promotionScope}
                    </span>
                  </SelectTrigger>
                  <SelectContent align="start" className="text-[14px]">
                    <SelectItem value="全部可见" className="rounded-[4px] text-[14px]">
                      全部可见
                    </SelectItem>
                  </SelectContent>
                </Select>
              </label>
            </div>
          </div>

          {/* 底部按钮 */}
          <div className="flex shrink-0 items-center justify-center px-6 py-4">
            <div className="flex items-center gap-4">
              <button
                type="button"
                onClick={() => onOpenChange(false)}
                className="flex h-10 w-24 items-center justify-center rounded-[4px] border border-[#DCE1E6] bg-[#FFFFFF] text-[16px] font-normal text-[#383C40] transition-colors hover:bg-[var(--mw-hover)] dark:border-[#4B4C50] dark:bg-[#444548] dark:text-[#F9FAFC] dark:hover:bg-[#56575B]"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!isValid) {
                    setShowErrors(true);
                    return;
                  }
                  onConfirm();
                }}
                className="flex h-10 w-24 items-center justify-center rounded-[4px] bg-[#1890FF] text-[16px] font-normal text-[#FFFFFF] transition-colors hover:bg-[var(--mw-brand-dark)]"
              >
                确认发布
              </button>
            </div>
          </div>
        </DialogPrimitive.Popup>
      </DialogPortal>
    </Dialog>
  );
}
