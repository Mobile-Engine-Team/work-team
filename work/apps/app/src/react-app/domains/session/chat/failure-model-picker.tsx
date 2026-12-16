/** @jsxImportSource react */
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import type { ModelRef } from "@/app/types";
import { ModelSelect } from "@/components/model-select";
import { cn } from "@/lib/utils";
import {
  COMPOSER_DROPDOWN_PANEL_CHROME,
} from "@/react-app/design-system/composer-dropdown-chrome";
import type { WorkspaceModelReadinessSnapshot } from "@/react-app/domains/connections/workspace-model-readiness";

/** 触发按钮在点击瞬间的位置；只取定位需要的三条边。 */
export type FailurePickerAnchorRect = { top: number; right: number; bottom: number };

type FailureModelPickerProps = {
  /**
   * 触发按钮（异常卡上的「切换模型」）点击时的位置：面板贴着它弹出。
   * 传矩形而不是元素——点下后异常卡立刻收起（错误降为文字），按钮随即卸载，
   * 面板再量元素只能拿到全零矩形。
   */
  anchorRect: FailurePickerAnchorRect;
  workspaceId: string;
  value: ModelRef;
  allowAuto: boolean;
  readiness?: WorkspaceModelReadinessSnapshot;
  onReadinessRetry?: () => void;
  onReadinessResolve?: () => void;
  readinessResolveLabel?: string;
  onConfigureModels?: () => void;
  onChange: (model: ModelRef) => void;
  onClose: () => void;
};

/** 面板高 450 + 浮层内边距/描边，用于判断向上还是向下弹出。 */
const PICKER_MAX_HEIGHT = 470;
const PICKER_GAP = 6;
/** ModelSelect 面板固定 310 宽，加浮层左右各 8 内边距。 */
const PICKER_WIDTH = 318;
/** 与窗口边缘的最小间距。 */
const PICKER_MARGIN = 8;

export type PickerPosition = {
  right: number;
  bottom?: number;
  top?: number;
};

/**
 * 浮层相对视口的位置：右边缘对齐按钮右边缘；按钮上方放得下就向上弹（bottom），
 * 放不下（卡片靠近窗口顶部）就向下弹（top）。右边缘至少留 8px，避免贴屏。
 */
export function failureModelPickerPosition(
  anchorRect: { top: number; right: number; bottom: number },
  viewport: { width: number; height: number },
): PickerPosition {
  // 默认右边缘对齐按钮；按钮靠近左边时把面板往右推，避免左侧超出窗口。
  const rightAligned = Math.max(PICKER_MARGIN, viewport.width - anchorRect.right);
  const right = Math.min(
    rightAligned,
    Math.max(PICKER_MARGIN, viewport.width - PICKER_WIDTH - PICKER_MARGIN),
  );
  if (anchorRect.top > PICKER_MAX_HEIGHT + PICKER_GAP) {
    return { right, bottom: viewport.height - anchorRect.top + PICKER_GAP };
  }
  return { right, top: anchorRect.bottom + PICKER_GAP };
}

/**
 * 异常卡「切换模型」的浮层：内容与会话框的模型下拉是同一个 `ModelSelect`（同一份
 * 数据与选择回调），位置贴着触发按钮弹出（按钮上方放不下时改为下方），并在选择/失焦/
 * Esc/滚动时关闭。选择后走与输入框相同的 `onModelChange`，输入框的模型显示同步更新。
 */
export function FailureModelPicker({
  anchorRect,
  workspaceId,
  value,
  allowAuto,
  readiness,
  onReadinessRetry,
  onReadinessResolve,
  readinessResolveLabel,
  onConfigureModels,
  onChange,
  onClose,
}: FailureModelPickerProps) {
  const [position] = useState(() =>
    failureModelPickerPosition(anchorRect, {
      width: window.innerWidth,
      height: window.innerHeight,
    }),
  );
  const panelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    const close = () => onClose();
    /* 面板内部列表可以滚动；只有面板外的滚动才让浮层跟着按钮走（关闭）。 */
    const onScroll = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && panelRef.current?.contains(target)) return;
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [onClose]);

  return createPortal(
    <>
      {/* 点击面板外任意位置关闭；透明遮罩不改变卡片外观。 */}
      <div className="fixed inset-0 z-40" onClick={onClose} aria-hidden="true" />
      <div
        ref={panelRef}
        role="dialog"
        className={cn(
          "fixed z-50 overflow-hidden rounded-[8px] bg-[var(--mw-dropdown-surface)] p-1",
          COMPOSER_DROPDOWN_PANEL_CHROME,
        )}
        style={position}
      >
        <ModelSelect
          panelOnly
          open
          workspaceId={workspaceId}
          value={value}
          allowAuto={allowAuto}
          readiness={readiness}
          onReadinessRetry={onReadinessRetry}
          onReadinessResolve={onReadinessResolve}
          readinessResolveLabel={readinessResolveLabel}
          onConfigureModels={onConfigureModels}
          onOpenChange={(nextOpen) => {
            if (!nextOpen) onClose();
          }}
          onChange={(model) => {
            onChange(model);
            onClose();
          }}
        />
      </div>
    </>,
    document.body,
  );
}
