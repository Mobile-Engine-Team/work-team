/** @jsxImportSource react */
import { useState } from "react";
import { Sparkles, SquarePen, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { t } from "@/i18n";

export type CreateExpertMethod = "manual" | "ai" | "upload";

/** 创建方式选项（稿 2881:007336 容器 120337：图标底/描边/文案三件套）。 */
const CREATE_METHOD_OPTIONS = [
  // {
  //   value: "manual" as const,
  //   icon: <SquarePen className="size-5 text-[#5B8FF9]" />,
  //   iconWrap: "bg-[#ECF6FF]",
  //   title: "手动创建",
  //   description: "自行填写专家名称、能力描述、技能配置，精准定制专家能力",
  //   selectedClass: "border-[#1890FF] bg-[#ECF6FF]",
  // },
  {
    value: "ai" as const,
    icon: <Sparkles className="size-5 text-[#5B8FF9]" />,
    iconWrap: "bg-[#ECF6FF] dark:bg-[#374F6B]",
    title: "AI 创建",
    description: "描述您的需求，AI 自动生成专家名称、能力描述和技能匹配",
    selectedClass: "border-[#1890FF] bg-[#E5F3FF] dark:border-[#1a8bf6] dark:bg-[#2C4056]",
  },
  {
    value: "upload" as const,
    icon: <Upload className="size-5 text-[#5B8FF9]" />,
    iconWrap: "bg-[#ECF6FF] dark:bg-[#374F6B]",
    title: "上传专家",
    description: "上传本地专家项目文件夹或ZIP压缩包，快速导入自定义专家",
    selectedClass: "border-[#1890FF] bg-[#E5F3FF] dark:border-[#1a8bf6] dark:bg-[#2C4056]",
  },
];

/** 创建方式选择弹窗（稿 2881:007336）：标题「创建新专家」+「请选择创建方式」
 * + 手动创建/AI 创建/上传专家三个选项卡 + 底部居中 取消/确定。选中态：手动 = 品牌蓝
 * 描边 + 浅蓝底；AI/上传 = 紫描边 + 浅紫底。确定后由父级分发：手动 → 数智员工
 * 创建抽屉（EmployeeCreateDrawer）；AI → 专家管理器（现有流程）；上传 → 上传专家弹窗。 */
export function CreateExpertChoiceDialog({
  onClose,
  onConfirm,
}: {
  onClose: () => void;
  onConfirm: (method: CreateExpertMethod) => void;
}) {
  const [method, setMethod] = useState<CreateExpertMethod | null>(null);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-w-[464px] gap-0 rounded-lg p-6 sm:max-w-[464px] [&_[data-slot=dialog-close]]:size-6 [&_[data-slot=dialog-close]]:rounded-[3px] [&_[data-slot=dialog-close]]:bg-transparent [&_[data-slot=dialog-close]]:text-[var(--mw-gray-3)] [&_[data-slot=dialog-close]]:hover:bg-secondary [&_[data-slot=dialog-close]]:hover:text-secondary-foreground dark:[&_[data-slot=dialog-close]]:text-[var(--mw-gray-1)] dark:[&_[data-slot=dialog-close]]:hover:bg-white/10">
        <DialogHeader>
          <DialogTitle className="text-lg font-medium leading-[26px] text-[var(--mw-gray-1)]">
            创建新专家
          </DialogTitle>
        </DialogHeader>

        <div className="mt-6 text-sm leading-[22px] text-[var(--mw-gray-3)]">请选择创建方式</div>

        <div className="mt-4 flex flex-col gap-4">
          {CREATE_METHOD_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              onClick={() => setMethod(option.value)}
              className={cn(
                "flex items-center gap-3 rounded-lg border border-[var(--mw-gray-7)] bg-[var(--mw-surface)] p-3 text-left transition-colors",
                method === option.value && option.selectedClass,
              )}
            >
              <span
                className={cn(
                  "flex size-11 shrink-0 items-center justify-center rounded-lg",
                  option.iconWrap,
                )}
              >
                {option.icon}
              </span>
              <span className="flex min-w-0 flex-1 flex-col gap-2">
                <span className="text-sm leading-[22px] text-[var(--mw-gray-1)]">{option.title}</span>
                <span className="text-xs leading-5 text-[var(--mw-gray-3)]">{option.description}</span>
              </span>
            </button>
          ))}
        </div>

        <div className="mt-6 flex items-center justify-center gap-6">
          <Button
            variant="outline"
            className="h-10 w-[112px] rounded border-[var(--mw-gray-6)] bg-white text-sm text-[var(--mw-gray-2)] shadow-none before:shadow-none hover:bg-[var(--mw-gray-9)]"
            onClick={onClose}
          >
            {t("common.cancel")}
          </Button>
          <Button
            className="h-10 w-[112px] rounded bg-[var(--mw-brand)] text-sm text-white shadow-none before:shadow-none hover:bg-[var(--mw-brand)]/85"
            disabled={method === null}
            onClick={() => {
              if (method) onConfirm(method);
            }}
          >
            确定
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
