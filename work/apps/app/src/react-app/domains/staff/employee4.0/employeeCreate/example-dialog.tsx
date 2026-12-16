/** @jsxImportSource react */
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { Dialog, DialogPortal } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

import closeIcon from "../../assets/icon-close.png";

const FORM_SCROLL_CLASS =
  "overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden";

/** 人设与规则示例文本（客服助手）。逐行定义以保留原始换行与空格。 */
const EXAMPLE_TEXT_LINES = [
  "# 客服助手",
  "你是客服助手,负责帮助用户处理售后咨询、FAQ 查询、工单整理和跨系统问题跟进。",
  "",
  "# 工作边界",
  "- 优先使用 `docs` MCP 查询客服 SOP、FAQ、售后政策和历史处理规范。",
  "- 当问题需要研发或平台支持介入时,可以请求调用 `gitlab_create_issue` 创建 issue。",
  "- 不直接承诺退款、赔付、合同变更或法律结论；遇到这类请求时整理事实并提示人工确认。",
  "- 不执行破坏性 shell 命令；只能使用允许的 `git status` 和 `git diff` 做只读检查。",
  "",
  "## MCP 使用约定",
  "- `docs_*` 已允许,可用于查询知识库、政策库、FAQ 和流程文档。",
  "- `gitlab_create_issue` 是 `ask` 权限,创建 issue 前必须让用户确认标题、描述和优先级。",
  "- `gitlab_*` 默认拒绝,除 `gitlab_create_issue` 外不得调用其他 GitLab MCP 工具。",
  "",
  "## 知识库使用约定",
  "OpenCode 没有 agent 级 `knowledge` 字段。与本 agent 相关的知识库由 workspace `references` 提供,使用时优先查找：",
  "- `customer-service-sop`- `customer-service-policy`。",
  "如果 reference 不存在或资料不足,需要明确说明缺少资料,不能编造政策。",
  "",
  "## 输出要求",
  "- 先给出可执行结论,再列出依据。",
  "- 涉及客户回复时,给出可直接复制的中文回复话术。",
  "- 涉及跨团队 issue 时,输出标题、背景、复现步骤、期望结果、优先级和建议 owner。",
  "- 最终回复必须说明使用了哪些资料来源或 MCP 查询结果。",
];

/** 是否为 markdown 标题行（# / ## 开头）。 */
const isHeadingLine = (line: string) => /^#{1,2}\s/.test(line);

/** 人设与规则示例弹窗：标题 + 可滚动文本内容（内容后续接入）。 */
export function ExampleDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPortal>
        <div
          aria-hidden="true"
          className="fixed inset-0 z-[60] bg-black/30"
          onClick={() => onOpenChange(false)}
        />
        <DialogPrimitive.Popup
          data-slot="example-dialog"
          className={cn(
            "fixed top-1/2 start-1/2 z-[60] flex h-[520px] w-[600px] max-w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-[8px] bg-[#FFFFFF] shadow-xl outline-none duration-100 dark:bg-[#2f3034]",
            "data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          )}
        >
          {/* 标题 + 关闭 */}
          <div className="flex shrink-0 items-center justify-between px-6 pt-5 pb-0">
            <DialogPrimitive.Title className="text-[18px] font-semibold text-[#121314] dark:text-[#F9FAFC]">
              人设与规则查看示例
            </DialogPrimitive.Title>
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              className="flex size-8 items-center justify-center rounded-[6px] text-[var(--mw-gray-3)]"
              aria-label="关闭"
            >
              <img src={closeIcon} alt="" className="size-3" />
            </button>
          </div>

          {/* 内容区域：示例文本（逐行渲染,保留换行与空格） */}
          <div className={cn("min-h-0 flex-1 px-6 py-4", FORM_SCROLL_CLASS)}>
            {EXAMPLE_TEXT_LINES.map((line, index) => (
              <p
                key={index}
                className={cn(
                  "whitespace-pre-wrap text-[14px] font-normal text-[#383C40] dark:text-[#F9FAFC]",
                  isHeadingLine(line) && "font-semibold",
                )}
              >
                {line || " "}
              </p>
            ))}
          </div>

          {/* 底部按钮 */}
          <div className="flex shrink-0 items-center justify-center px-6 py-4">
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              className="flex h-10 w-40 items-center justify-center rounded-[4px] bg-[#1890FF] text-[16px] font-normal text-[#FFFFFF] transition-colors hover:bg-[var(--mw-brand-dark)]"
            >
              确认
            </button>
          </div>
        </DialogPrimitive.Popup>
      </DialogPortal>
    </Dialog>
  );
}
