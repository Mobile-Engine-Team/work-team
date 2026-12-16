/** @jsxImportSource react */
import { useState, useImperativeHandle, useRef } from "react";
import type { Ref } from "react";

import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { Dialog, DialogOverlay, DialogPortal } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { AgentDetailV3Body } from "./agent-detail-v3";
import { AgentDetailV4Body } from "./agent-detail-v4";

/** 员工详情弹窗的打开目标（最小编制）：调用页面数据结构可异构，只需保证以下必填字段。 */
export interface EmployeeDetailTarget {
  /** 员工 id：详情/技能/联系人请求都用它。 */
  id: number | string;
  /** 详情主体渲染类型（可选，默认 3）：3-3.0 数智员工（AgentDetailV3Body），4-4.0 数智员工（AgentDetailV4Body）。 */
  renderType?: 3 | 4;
  /** 展示名（可选）：详情接口返回前先用作头部标题。 */
  name?: string;
  /** 当前触发弹窗的页面 */
  curPage?: 'my' | 'market'
}

export interface EmployeeDetailDialogRef {
  /** 打开员工详情（传 EmployeeDetailTarget）；每次调用都会重新请求并重置数据。 */
  open: (target: EmployeeDetailTarget) => void;
}

export interface EmployeeDetailDialogProps {
  ref?: Ref<EmployeeDetailDialogRef>;
  /** 订购/取消订购；resolve 为 true 表示订购成功，详情主体据此直接更新本地状态刷新按钮。 */
  onOrder?: (target: EmployeeDetailTarget, type: 1 | 2) => Promise<boolean> | boolean;
  /** 开始对话。 */
  onStartChat?: (target: EmployeeDetailTarget) => void;
  /** 召唤：交由宿主页触发该员工卡片的召唤；点击使用示例时携带示例内容。 */
  onSummon?: (target: EmployeeDetailTarget, example?: string) => void;
}

/**
 * 员工详情弹窗（显示/隐藏内部控制）。open 只收最小编制的 EmployeeDetailTarget
 * （id 必填 + renderType 可选默认 3 + name 可选），与调用方 agent 数据结构解耦，多个页面可直接复用。
 * 详情主体类型经 target.renderType（3-3.0 / 4-4.0）指定：3.0 渲染 AgentDetailV3Body，
 * 4.0 渲染 AgentDetailV4Body（数据请求与渲染自包含）。
 * 关闭（按钮/遮罩/ESC）时 Portal 卸载主体并清空数据。
 */
export function EmployeeDetailDialog({ ref, onOrder, onStartChat, onSummon }: EmployeeDetailDialogProps) {
  const [open, setOpen] = useState(false);
  // 关闭时保留 target 以播放退场动画，Portal 卸载后才真正清空；下次打开用新的 openSeq 重挂载主体。
  const [target, setTarget] = useState<EmployeeDetailTarget | null>(null);
  const [openSeq, setOpenSeq] = useState(0);

  useImperativeHandle(
    ref,
    () => ({
      open: (next: EmployeeDetailTarget) => {
        setTarget(next);
        setOpenSeq((seq) => seq + 1);
        setOpen(true);
      },
    }),
    [],
  );

  const handleOpenChange = (next: boolean) => {
    if (next) return;
    setOpen(false);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogPortal>
        <DialogOverlay className="bg-black/45! dark:bg-black/55!" />
        <DialogPrimitive.Popup
          data-slot="dialog-content"
          className={cn(
            "fixed top-1/2 start-1/2 z-50 grid w-[calc(100%-2rem)] max-w-md -translate-x-1/2 rtl:translate-x-1/2 -translate-y-1/2 gap-6 overflow-hidden rounded-4xl bg-popover p-6 text-sm text-popover-foreground shadow-xl ring-1 ring-foreground/5 duration-100 outline-none sm:max-w-md dark:ring-foreground/10 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
            "flex max-h-[857px] h-[calc(100vh-2rem)] !max-w-[750px] w-[calc(100%-2rem)] flex-col gap-0 overflow-hidden rounded-[12px] bg-[var(--staff-market-dialog-bg)] p-0 shadow-[var(--staff-market-dialog-shadow)]",
          )}
        >
          {target ? (
            // renderType 在 open 时传入（可选默认 3）：3-3.0 数智员工渲染 AgentDetailV3Body，4-4.0 数智员工渲染 AgentDetailV4Body。
            (target.renderType ?? 3) === 4 ? (
              <AgentDetailV4Body
                key={openSeq}
                target={target}
                onClose={() => handleOpenChange(false)}
                onSummon={onSummon}
              />
            ) : (
              <AgentDetailV3Body
                key={openSeq}
                target={target}
                onClose={() => handleOpenChange(false)}
                onOrder={onOrder}
                onStartChat={onStartChat}
              />
            )
          ) : null}
        </DialogPrimitive.Popup>
      </DialogPortal>
    </Dialog>
  );
}

export interface UseEmployeeDetailDialogOptions {
  /** 订购/取消订购；resolve 为 true 表示订购成功，详情主体据此直接更新本地状态刷新按钮。 */
  onOrder?: EmployeeDetailDialogProps["onOrder"];
  /** 开始对话。 */
  onStartChat?: EmployeeDetailDialogProps["onStartChat"];
  /** 召唤：交由宿主页触发该员工卡片的召唤；点击使用示例时携带示例内容。 */
  onSummon?: EmployeeDetailDialogProps["onSummon"];
}

/**
 * 函数式封装：每个页面各自持有弹窗实例（不共享宿主），返回 open 与需挂载到该页面的 host。
 * 各页面（如员工市场 / 数智员工）数据异构，只需 open 传 { id, name } 最小编制；
 * 详情主体类型在 open 时经 target.renderType（可选，默认 3）指定。
 */
export function useEmployeeDetailDialog({
  onOrder,
  onStartChat,
  onSummon,
}: UseEmployeeDetailDialogOptions = {}) {
  const ref = useRef<EmployeeDetailDialogRef>(null);
  return {
    open: (target: EmployeeDetailTarget) => ref.current?.open(target),
    host: <EmployeeDetailDialog ref={ref} onOrder={onOrder} onStartChat={onStartChat} onSummon={onSummon} />,
  };
}