/** @jsxImportSource react */
import * as React from "react";

import { PreviewError } from "./preview";

/**
 * 脑图预览（基于已加载的 Markdown 大纲文本）：markmap 把缩进式 Markdown 渲染成
 * 可折叠/可缩放的交互式脑图 SVG。懒加载 markmap-lib / markmap-view，避免常驻体积。
 *
 * 供本地工作区文件（ArtifactPanel）与远端交付物（workbench FilePreviewView）两条
 * 预览路径复用。渲染失败时就地展示错误（脑图无在线回退，遵循 Q2 决策）。
 */
export function MarkmapPreview({
  text,
  className,
}: {
  text: string;
  className?: string;
}) {
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const svgRef = React.useRef<SVGSVGElement | null>(null);
  const [renderError, setRenderError] = React.useState<string | null>(null);

  React.useEffect(() => {
    const container = containerRef.current;
    const svg = svgRef.current;
    if (!container || !svg) return;
    let cancelled = false;
    setRenderError(null);

    Promise.all([import("markmap-lib"), import("markmap-view")])
      .then(([{ Transformer }, { Markmap }]) => {
        if (cancelled) return;
        const { root } = new Transformer().transform(text);
        svg.replaceChildren();
        const mm = Markmap.create(svg, { autoFit: true, duration: 200 });
        mm.setData(root);
        mm.fit();
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setRenderError(err instanceof Error ? err.message : "无法渲染脑图");
      });

    return () => {
      cancelled = true;
    };
  }, [text]);

  if (renderError) return <PreviewError message={renderError} />;
  return (
    <div ref={containerRef} className={className ?? "h-full w-full overflow-auto bg-white"}>
      <svg ref={svgRef} className="h-full w-full" />
    </div>
  );
}
