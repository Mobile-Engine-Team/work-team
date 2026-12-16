/** @jsxImportSource react */
import type * as React from "react";
import { useMemo, useRef } from "react";
import { Loader2 } from "lucide-react";

import { cn } from "@/lib/utils";
import { MarkdownBlock, type MarkdownUrlTransform } from "@/components/markdown/markdown";
import { resolveMarkdownPreviewUrl } from "./file-preview";

interface PreviewLoadingProps extends React.ComponentProps<"div"> {}

export function PreviewLoading({ className, ...props }: PreviewLoadingProps) {
  return (
    <div className={cn("flex h-full items-center justify-center text-muted-foreground", className)} {...props}>
      <Loader2 className="size-4 animate-spin" />
    </div>
  );
}

/** Human-readable byte count (B / KB / MB). */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

type PreviewProgressProps =
  | { mode: "processing"; label: string }
  | {
      mode?: "download";
      /** 实际已接收字节；转换、解析等无字节进度的阶段使用 processing。 */
      loaded: number;
      /** 已知下载总量；未知时只显示已接收字节，不绘制比例进度条。 */
      total: number | null;
      label?: string;
    };

/**
 * 预览等待反馈：处理阶段只显示转圈与阶段文案；下载阶段显示真实传输数据，
 * 只有已知总量时才显示比例进度，避免把不可测的等待误报为零字节或固定百分比。
 */
export function PreviewProgress(props: PreviewProgressProps) {
  const { label = "正在加载…" } = props;
  const progress = props.mode === "processing" ? null : props;
  const ratio = progress && progress.total !== null && progress.total > 0
    ? Math.min(progress.loaded / progress.total, 1)
    : null;
  const percent = ratio === null ? null : Math.round(ratio * 100);
  const detail = progress ? (percent === null ? formatBytes(progress.loaded) : `${percent}%`) : null;
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-muted-foreground duration-200 animate-in fade-in">
      <Loader2 className="size-5 animate-spin text-primary" />
      <div className={cn("max-w-full", progress ? "w-48" : "w-72")}>
        {percent !== null && (
          <div
            role="progressbar"
            aria-label={label}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            className="h-1.5 w-full overflow-hidden rounded-full bg-dls-hover"
          >
            <div
              className="h-full rounded-full bg-primary transition-[width] duration-200 ease-out"
              style={{ width: `${percent}%` }}
            />
          </div>
        )}
        <div className={cn(
          "text-[11px] leading-relaxed",
          percent !== null && "mt-2",
          progress ? "flex items-start justify-between gap-3" : "text-center",
        )}>
          <span>{label}</span>
          {detail !== null && <span className="shrink-0 tabular-nums">{detail}</span>}
        </div>
      </div>
    </div>
  );
}

interface PreviewErrorProps extends React.ComponentProps<"div"> {
  message: string;
}

export function PreviewError({ message, className, ...props }: PreviewErrorProps) {
  return <div className={cn("p-4 text-sm text-muted-foreground", className)} {...props}>{message}</div>;
}

interface PlainTextProps extends React.ComponentProps<"pre"> {
  content: string;
}

export function PlainText({ content, className, ...props }: PlainTextProps) {
  return <pre className={cn("mw-preview-scroll h-full overflow-auto p-4 text-xs leading-5 text-foreground whitespace-pre-wrap", className)} {...props}>{content}</pre>;
}

interface MarkdownPreviewProps extends React.ComponentProps<"div"> {
  content: string;
  sourceUrl?: string;
}

export function MarkdownPreview({ content, sourceUrl, className, ...props }: MarkdownPreviewProps) {
  const urlTransform = useMemo<MarkdownUrlTransform | undefined>(() => {
    if (!sourceUrl) return undefined;
    return (value: string) => resolveMarkdownPreviewUrl(value, sourceUrl);
  }, [sourceUrl]);

  const cardRef = useRef<HTMLDivElement | null>(null);

  // 目录锚点：`#…` 链接在预览卡片内滚动定位到对应标题，不改变路由（HashRouter）也不外跳。
  // 相对链接/内部资源链接（markdown.tsx 已对非「绝对外链」不加 target=_blank）：preventDefault
  // 屏蔽跳转，避免 Electron 的 window-open（弹新窗口）/ will-navigate / openExternal（拉起协议
  // 客户端）等任何导航副作用。带 target 的绝对 http(s)/mailto 外链不受影响，照常外开。
  const handleLinkClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const target = event.target instanceof Element ? event.target : null;
    const anchor = target?.closest("a[href]");
    if (!anchor) return;
    const href = anchor.getAttribute("href") ?? "";
    if (href.startsWith("#")) {
      event.preventDefault();
      const id = href.slice(1);
      if (!id) return;
      const el = cardRef.current?.querySelector(`[id="${CSS.escape(id)}"]`);
      el?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    // 无 target 的链接即相对链接 / 内部资源链接：屏蔽默认跳转。
    if (!anchor.hasAttribute("target")) {
      event.preventDefault();
    }
  };

  return (
    // 非全屏：画布 py-4；白卡上 8 / 左右 32 / 下 24。全屏白卡 max 1054、上 24 / 左右下 56
    // 由 `.mw-workbench-preview-expanded` 覆盖。
    <div
      className={cn("mw-preview-scroll h-full overflow-auto bg-[var(--mw-gray-10)] px-[16px] py-4 dark:bg-transparent", className)}
      onClick={handleLinkClick}
      {...props}
    >
      <div
        ref={cardRef}
        className="mw-preview-card w-full rounded-lg bg-[var(--mw-surface)] px-8 pt-2 pb-6 shadow-[var(--mw-preview-card-shadow)] dark:bg-[var(--mw-composer-inner)]"
      >
        {/* 渲染半可信工作区文件（P0-3 历史攻击面）：裸 HTML 整段丢弃，不走 sanitize。 */}
        <MarkdownBlock
          text={content}
          urlTransform={urlTransform}
          htmlMode="drop"
          typography="preview"
          imagePreview={false}
        />
      </div>
    </div>
  );
}

interface TextHTMLPreviewProps {
  type: "text";
  title: string;
  content: string;
}

interface BinaryHTMLPreviewProps {
  type: "binary";
  title: string;
  url: string;
}

/** 工作区 HTML：由本机 loopback 预览 server 提供，独立 origin（见下方注释）。 */
interface WorkspaceHTMLPreviewProps {
  type: "workspace";
  title: string;
  url: string;
}

type HTMLPreviewProps = { className?: string } & (
  | TextHTMLPreviewProps
  | BinaryHTMLPreviewProps
  | WorkspaceHTMLPreviewProps
);

// 预览的是不可信内容(AI/工具生成的 HTML)。三种承载的 sandbox **有意不同**,改之前先读完:
//
// · text(srcDoc) / binary(blob URL) —— **不给** `allow-same-origin`。
//   在 Electron 里本地 `file://` 页面与 App 外壳同源,一旦给了 allow-same-origin,
//   被预览页(如 AI 写的贪吃蛇)就能拿到父窗口、把顶层导航替换成自己、全屏遮挡整个
//   App(见 ebca73eec)。去掉后预览页拿到唯一 opaque origin,碰不到父窗口。
//
// · workspace(http://127.0.0.1:<每预览独立端口>/) —— **给** `allow-same-origin`。
//   上面那条禁令的前提是「预览与外壳同源」,而这条路由独立 loopback origin 提供,
//   与外壳(打包 file://、dev http://localhost:5173)跨源,给了也碰不到父窗口
//   —— Electron 35 实机验证 parent.location / top.location / parent.document 一律
//   SecurityError。不给的话预览页是 opaque origin,`localStorage` 直接抛错、AI 生成
//   页面的脚本整段中断(实测断在第一次 localStorage 访问),这正是本承载要修的问题。
//
// 三者都**不加** allow-top-navigation / allow-popups,杜绝逃逸。
// 设计与实测见 docs/designs/html-preview-http-server.md。

export function HTMLPreview({ className, ...props }: HTMLPreviewProps) {
  const frameClass = cn("h-full w-full border-0", className);
  if (props.type === "text") {
    return <iframe srcDoc={props.content} title={props.title} className={frameClass} sandbox="allow-scripts" />;
  }

  if (props.type === "workspace") {
    return (
      <iframe
        src={props.url}
        title={props.title}
        className={frameClass}
        sandbox="allow-scripts allow-same-origin"
      />
    );
  }

  return <iframe src={props.url} title={props.title} className={frameClass} sandbox="allow-scripts" />;
}

interface PdfPreviewProps {
  title: string;
  url: string;
  className?: string;
  /**
   * Hide PDFium's built-in toolbar (`#toolbar=0`). Used when the app renders
   * chrome around the preview and does not want PDFium's native controls.
   */
  hideToolbar?: boolean;
}

/**
 * Inline PDF preview. Unlike {@link HTMLPreview}, this iframe is intentionally
 * NOT sandboxed: Chromium's built-in PDF viewer (PDFium) is disabled inside a
 * sandboxed iframe, which makes the browser fall back to downloading the file
 * instead of rendering it. Prefer a same-origin `blob:` URL (workspace files,
 * or authenticated assets fetched via `assets:fetch`). A raw
 * `static-resource` URL cannot carry Authorization and will render the gateway
 * 401 JSON instead of the PDF.
 */
export function PdfPreview({ title, url, className, hideToolbar = false }: PdfPreviewProps) {
  // MasterGo「预览 pdf-展开」：灰底画布上居中阅读；多页由 Chromium PDFium 原生处理。
  // `#view=FitH` 优先按页宽适配，便于全屏左侧留白与多页纵向滚动。
  const hash = hideToolbar ? "toolbar=0&view=FitH" : "view=FitH";
  const src = `${url}#${hash}`;
  return (
    <div className={cn("h-full w-full overflow-hidden bg-[var(--mw-gray-10)] dark:bg-transparent", className)}>
      <iframe src={src} title={title} className="h-full w-full border-0 bg-transparent" />
    </div>
  );
}

interface ImagePreviewProps extends React.ComponentProps<"div"> {
  src: string;
  alt: string;
}

export function ImagePreview({ src, alt, className, ...props }: ImagePreviewProps) {
  return (
    <div className={cn("flex h-full items-center justify-center overflow-auto bg-muted/30 p-3", className)} {...props}>
      <img src={src} alt={alt} className="max-h-full max-w-full object-contain" />
    </div>
  );
}

interface PreviewUnavailableProps extends React.ComponentProps<"div"> {}

export function PreviewUnavailable({ className, ...props }: PreviewUnavailableProps) {
  return <div className={cn("p-4 text-sm text-muted-foreground", className)} {...props}>Preview unavailable. Open externally to view this file.</div>;
}
