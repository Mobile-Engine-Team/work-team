/** @jsxImportSource react */
import { Fragment, useEffect, useLayoutEffect, useRef } from "react";

import { cn } from "@/lib/utils";

import {
  AVATAR_CROP_SIZE,
  AVATAR_SCALE_STEP,
  clampOffset,
  coverScale,
  displayedSize,
  zoomCropView,
  type CropOffset,
  type CropSource,
  type CropView,
} from "../lib/avatar-crop";
import { drawCropPreview } from "../lib/avatar-image";

/** 取景框内的三分参考线位置（画板 627:29230：参考框 + 虚线）。 */
const GUIDE_RATIOS = [1 / 3, 2 / 3] as const;
/** 参考框的角点与边中点那 8 个 4×4 蓝点。 */
const GUIDE_HANDLES = [
  [1 / 3, 1 / 3],
  [2 / 3, 1 / 3],
  [1 / 3, 2 / 3],
  [2 / 3, 2 / 3],
  [1 / 2, 1 / 3],
  [1 / 2, 2 / 3],
  [1 / 3, 1 / 2],
  [2 / 3, 1 / 2],
] as const;
/** 圆形取景区之外压暗：用径向渐变遮罩在方形底上抠出内切圆（画板 627:28998 是同形状的矩形减圆）。 */
const SCRIM_MASK = "radial-gradient(circle closest-side at 50% 50%, transparent 0 99%, #000 100%)";

/**
 * 「修改头像」的取景框：按住拖动、滚轮缩放，圆形取景区之内明亮、之外压暗。
 * 视图状态由弹窗持有（保存时要用同一份），这里只管把手势翻译成新的视图。
 */
export function AvatarCropViewport(props: {
  /** 已解码的源图；为空时只回显默认头像，不可拖动。 */
  source: CropSource | null;
  view: CropView;
  onViewChange: (next: CropView) => void;
  /** 未选图时回显的当前头像。 */
  fallback: React.ReactNode;
  /** 取景框的无障碍名称。 */
  label: string;
}) {
  const { source, view, onViewChange, fallback, label } = props;
  const frameRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origin: CropOffset;
  } | null>(null);

  // 预览按设备像素比渲染，高分屏下不糊。
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !source) return;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    drawCropPreview(canvas, source, view, Math.round(AVATAR_CROP_SIZE * ratio));
  }, [source, view]);

  // 滚轮缩放：必须挂非 passive 的原生监听，否则拦不住设置弹窗那层的滚动。
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame || !source) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = frame.getBoundingClientRect();
      const factor = event.deltaY < 0 ? AVATAR_SCALE_STEP : 1 / AVATAR_SCALE_STEP;
      onViewChange(
        zoomCropView(view, source, view.scale * factor, {
          x: event.clientX - rect.left,
          y: event.clientY - rect.top,
        }),
      );
    };
    frame.addEventListener("wheel", onWheel, { passive: false });
    return () => frame.removeEventListener("wheel", onWheel);
  }, [source, view, onViewChange]);

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!source) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      origin: view.offset,
    };
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || !source || drag.pointerId !== event.pointerId) return;
    onViewChange({
      scale: view.scale,
      offset: clampOffset(
        {
          x: drag.origin.x + (event.clientX - drag.startX),
          y: drag.origin.y + (event.clientY - drag.startY),
        },
        displayedSize(source, coverScale(source), view.scale),
      ),
    });
  };

  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  return (
    <div
      ref={frameRef}
      role="group"
      aria-label={label}
      className={cn(
        "relative select-none overflow-hidden bg-[var(--mw-dialog-surface)]",
        source && "cursor-grab touch-none active:cursor-grabbing",
      )}
      style={{ width: AVATAR_CROP_SIZE, height: AVATAR_CROP_SIZE }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      {source ? null : fallback}
      <canvas
        ref={canvasRef}
        className="absolute inset-0"
        style={{ width: AVATAR_CROP_SIZE, height: AVATAR_CROP_SIZE }}
      />
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 rounded-full bg-[var(--mw-avatar-crop-scrim)]"
        style={{ maskImage: SCRIM_MASK, WebkitMaskImage: SCRIM_MASK }}
      />
      <div aria-hidden className="pointer-events-none absolute inset-0">
        <div className="absolute inset-0 rounded-full border border-[var(--mw-avatar-crop-ring)]" />
        {GUIDE_RATIOS.map((ratio) => (
          <Fragment key={ratio}>
            <div
              className="absolute bottom-0 top-0 border-l border-dashed border-[var(--mw-avatar-crop-guide)]"
              style={{ left: Math.round(AVATAR_CROP_SIZE * ratio) }}
            />
            <div
              className="absolute left-0 right-0 border-t border-dashed border-[var(--mw-avatar-crop-guide)]"
              style={{ top: Math.round(AVATAR_CROP_SIZE * ratio) }}
            />
          </Fragment>
        ))}
        {GUIDE_HANDLES.map(([x, y]) => (
          <div
            key={`${x}-${y}`}
            className="absolute size-1 bg-[var(--mw-avatar-crop-ring)]"
            style={{
              left: Math.round(AVATAR_CROP_SIZE * x) - 2,
              top: Math.round(AVATAR_CROP_SIZE * y) - 2,
            }}
          />
        ))}
      </div>
    </div>
  );
}
