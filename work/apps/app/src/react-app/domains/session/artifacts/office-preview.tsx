/** @jsxImportSource react */
import * as React from "react";

import { PreviewError } from "./preview";

/**
 * pptx 幻灯片预览（基于已加载的字节）：pptx-preview（懒加载，内含 echarts 渲染
 * 图表）把 OOXML 渲染进容器。保真度有限。供本地工作区文件（ArtifactPanel）与
 * 远端交付物（workbench FilePreviewView）两条预览路径复用，避免各自重复实现。
 *
 * 渲染失败时：若上层提供 `onError`（如远端 URL 场景可回退微软在线预览器），交由
 * 上层处理；否则就地展示错误（本地文件无在线回退）。
 */
export function PptxBytesPreview({
  data,
  onError,
  className,
}: {
  data: ArrayBuffer;
  onError?: () => void;
  className?: string;
}) {
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const [renderError, setRenderError] = React.useState<string | null>(null);

  React.useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let cancelled = false;
    setRenderError(null);
    container.replaceChildren();
    const width = container.clientWidth || 960;
    // list 模式下不传 height：传入会让库给内层 wrapper 设固定高度（= 一页 16:9）+ 自身
    // overflow，导致所有幻灯片被挤进「一页高」的滚动框、下方留白。省略后 wrapper 随所有
    // 幻灯片自然撑高，交由外层容器（h-full overflow-auto）滚动并撑满高度。
    import("pptx-preview")
      .then(({ init }) => init(container, { width, mode: "list" }).preview(data))
      .catch((err: unknown) => {
        if (cancelled) return;
        if (onError) onError();
        else setRenderError(err instanceof Error ? err.message : "无法渲染幻灯片");
      });
    return () => {
      cancelled = true;
    };
  }, [data, onError]);

  if (renderError) return <PreviewError message={renderError} />;
  // 滚动交给外层 `.mw-preview-scroll`；本容器只承载 pptx-preview 渲染结果，避免内层默认滚动条。
  return <div ref={containerRef} className={className ?? "w-full duration-300 animate-in fade-in"} />;
}
