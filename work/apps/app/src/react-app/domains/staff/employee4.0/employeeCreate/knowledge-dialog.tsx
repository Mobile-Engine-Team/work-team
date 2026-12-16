/** @jsxImportSource react */
import { useState } from "react";

import { Search, X } from "lucide-react";

import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogPortal } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

/** 知识库列表项。 */
export interface KnowledgeItem {
  /** 知识库唯一标识（占位数据用序号，接入真实接口后替换为后端 id）。 */
  id: number;
  name: string;
  /** 知识库类型标签（如 即传即用）。 */
  type: string;
  desc: string;
}

// TODO(employee4.0): 占位知识库列表数据，接入真实接口后替换
const KNOWLEDGE_OPTIONS: KnowledgeItem[] = Array.from({ length: 5 }, (_, index) => ({
  id: index + 1,
  name: "产品知识库",
  type: "即传即用",
  desc: "包含产品手册、FAQ及技术文档",
}));

const FORM_INPUT_CLASS =
  "h-[36px] rounded-[4px] border border-[#E7EBF0] bg-[#FFFFFF] p-2 text-[14px] font-normal text-[#383C40] [&::placeholder]:text-[14px] [&::placeholder]:font-normal [&::placeholder]:text-[#AAAEB2] shadow-none focus-visible:ring-0 focus-visible:border-[#E7EBF0] dark:border-[#4B4C50] dark:bg-[#3a3b3f] dark:text-[#F9FAFC] dark:[&::placeholder]:text-[#7C8085] dark:focus-visible:border-[#4B4C50]";

const FORM_SCROLL_CLASS =
  "overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden";

/** 选择知识库弹窗：搜索 + 知识库列表 + 底部操作。 */
export function KnowledgeDialog({
  open,
  onOpenChange,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 确认添加：回传勾选的知识库列表。 */
  onConfirm: (knowledges: KnowledgeItem[]) => void;
}) {
  const [keyword, setKeyword] = useState("");
  // 已勾选知识库的 id 集合
  const [checkedIds, setCheckedIds] = useState<Set<number>>(new Set());

  const filtered = KNOWLEDGE_OPTIONS.filter(
    (knowledge) =>
      knowledge.name.includes(keyword.trim()) ||
      knowledge.desc.includes(keyword.trim()),
  );

  const toggleChecked = (id: number) => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPortal>
        <div
          aria-hidden="true"
          className="fixed inset-0 z-[60] bg-black/30"
          onClick={() => onOpenChange(false)}
        />
        <DialogPrimitive.Popup
          data-slot="knowledge-select-dialog"
          className={cn(
            "fixed top-1/2 start-1/2 z-[60] flex h-[520px] w-[600px] max-w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-[8px] bg-[#FFFFFF] shadow-xl outline-none duration-100 dark:bg-[#2f3034]",
            "data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          )}
        >
          {/* 标题 + 关闭 */}
          <div className="flex shrink-0 items-center justify-between px-6 pt-5 pb-0">
            <DialogPrimitive.Title className="text-[18px] font-medium text-[#121314] dark:text-[#F9FAFC]">
              选择知识库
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

          {/* 搜索 */}
          <div className="px-6 py-4">
            <div className="relative w-[350px]">
              <Search className="pointer-events-none absolute inset-y-0 left-3 z-10 my-auto size-4 text-[#AAAEB2]" />
              <Input
                className={cn(FORM_INPUT_CLASS, "pl-8")}
                value={keyword}
                onChange={(event) => setKeyword(event.target.value)}
                placeholder="搜索..."
              />
            </div>
          </div>

          {/* 知识库列表 */}
          <div className={cn("min-h-0 flex-1 px-6", FORM_SCROLL_CLASS)}>
            {filtered.length > 0 ? (
              <div className="flex flex-col gap-2">
                {filtered.map((knowledge) => (
                  <button
                    key={knowledge.id}
                    type="button"
                    onClick={() => toggleChecked(knowledge.id)}
                    className={cn(
                      "flex h-[106px] shrink-0 flex-col items-start justify-center rounded-[6px] border px-3 text-start transition-colors",
                      checkedIds.has(knowledge.id)
                        ? "border-[#1890FF] bg-[#EFF6FD] dark:bg-[#2C4056]"
                        : "border-[#E7EBF0] hover:bg-[var(--mw-hover)] dark:border-[#4B4C50] dark:bg-[#2f3034]",
                    )}
                  >
                    <span className="mb-2 flex items-center gap-2 text-[16px] font-semibold text-[#383C40] dark:text-[#F9FAFC]">
                      <Checkbox
                        checked={checkedIds.has(knowledge.id)}
                        onCheckedChange={() => toggleChecked(knowledge.id)}
                        className="size-4 rounded-[4px] border border-[#E7EBF0] bg-transparent data-checked:border-[#1890FF] data-checked:bg-[#1890FF]"
                        tabIndex={-1}
                      />
                      {knowledge.name}
                      <span className="flex h-[26px] items-center rounded-[4px] bg-[#EEF4FF] px-2 py-[3px] text-[12px] font-normal text-[#5B8FF9] dark:bg-[#2C4056] dark:text-[#52B9F9]">
                        {knowledge.type}
                      </span>
                    </span>
                    <span className="line-clamp-2 pl-6 text-[14px] font-normal text-[#7C8085] dark:text-[#CAD0D6]">
                      {knowledge.desc}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="flex h-full items-center justify-center">
                <p className="text-[14px] font-normal text-[#AAAEB2]">无匹配知识库</p>
              </div>
            )}
          </div>

          {/* 底部按钮 */}
          <div className="flex shrink-0 items-center justify-end px-6 py-4">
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
                  onConfirm(
                    KNOWLEDGE_OPTIONS.filter((knowledge) => checkedIds.has(knowledge.id)),
                  );
                  onOpenChange(false);
                }}
                className="flex h-10 min-w-24 items-center justify-center rounded-[4px] bg-[#1890FF] px-4 text-[16px] font-normal text-[#FFFFFF] transition-colors hover:bg-[var(--mw-brand-dark)]"
              >
                确认添加{checkedIds.size > 0 && `(${checkedIds.size})`}
              </button>
            </div>
          </div>
        </DialogPrimitive.Popup>
      </DialogPortal>
    </Dialog>
  );
}
