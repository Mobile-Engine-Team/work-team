/** @jsxImportSource react */
import { useEffect, useRef } from "react";
import type { JSX, Ref } from "react";
import { ChevronLeft, Slash } from "lucide-react";
import backIcon from "./assets/digitalEmployee/icon-back.png";
/** webview 元素用到的 Electron 方法（Electron.WebviewTag 的最小子集） */
interface WebviewElement extends HTMLElement {
  insertCSS(css: string): Promise<string>;
}
import { t } from "@/i18n";

/**
 * webview 标签包装组件:React 运行时对非标准属性只接受字符串,传 boolean 会被
 * 丢弃并告警(allowpopups={true} 静默失效即此原因);而 @types/react 把 allowpopups
 * 声明为 boolean,与运行时矛盾。这里统一收窄为字符串,确保属性真实落到 DOM。
 */
const Webview = "webview" as unknown as (props: {
  src: string;
  allowpopups?: string;
  className?: string;
  ref?: Ref<WebviewElement>;
}) => JSX.Element;

interface IframeOverlayProps {
  src: string | null;
  onClose: () => void;
  title?: string;
  /** 偏移顶部距离（用于避开顶部 tabs 等元素），默认 0。仅在 headerBar=false 时生效 */
  offsetTop?: string;
  /** 是否显示返回按钮，默认 true */
  showBack?: boolean;
  /**
   * 是否显示标题栏（返回按钮 + 标题文字横条）。
   * false（默认）时返回按钮浮动在左上角，保持聊天页原样；
   * true 时渲染带底分割线的标题栏，用于任务列表等需要明确标题的场景。
   */
  headerBar?: boolean;
  /**
   * 嵌入方式，默认 "iframe"。
   * "webview" 用于桌面端加载带 X-Frame-Options: sameorigin 的第三方页面
   * （如 staff 聊天页）：webview 是独立 WebContents，不受该头限制。
   */
  embed?: "iframe" | "webview";
  /**
   * webview 模式下 dom-ready 后注入页面的 CSS，用于对第三方页面（如 chatWeb）
   * 做客户端侧兜底补丁。CSS 作为用户样式表驻留文档，对后续动态渲染的元素同样
   * 生效。选择器与第三方实现强耦合，调用方必须带 TODO 与移除条件。
   * 面包屑路径。支持两种形式：
   * - 段数组：每段 { label, onClick? }，非最后一段传入 onClick 则可点击导航，
   *   最后一段为当前页（不可点击）。
   * 不传则 fallback 到 title（单段，无前缀）。
   */
  webviewCss?: string;
  breadcrumb?: string | BreadcrumbSegment[];
}

/** 面包屑段：label 为文案，onClick 存在时该段可点击（一般用于返回上级页面）。 */
export interface BreadcrumbSegment {
  label: string;
  onClick?: () => void;
}

/**
 * 通用 iframe 覆盖层。
 * - headerBar=false（默认）：浮动返回按钮，全屏 iframe/webview，保持聊天页原样。
 * - headerBar=true：顶部标题栏（返回按钮 + 标题文字），内容区填充剩余空间。
 * 当 src 为 null 时不渲染。
 */
export function IframeOverlay({ src, onClose, title, offsetTop, showBack = true, headerBar = false, embed = "iframe", webviewCss,breadcrumb }: IframeOverlayProps) {
  const webviewRef = useRef<WebviewElement | null>(null);

  // webview 模式下 dom-ready 后注入兜底 CSS。src 变化（切换对话）会触发 webview
  // 重新导航，dom-ready 随之再触发，监听随 effect 重新挂载，无需单独处理。
  useEffect(() => {
    if (embed !== "webview" || !src || !webviewCss) return;
    const wv = webviewRef.current;
    if (!wv) return;
    const onDomReady = () => { void wv.insertCSS(webviewCss); };
    wv.addEventListener("dom-ready", onDomReady);
    return () => wv.removeEventListener("dom-ready", onDomReady);
  }, [src, embed, webviewCss]);

  if (!src) return null;

  if (headerBar) {
    return (
      <div className="absolute inset-0 z-30 flex flex-col overflow-hidden">
        {(showBack || title) && (
          <div className="flex shrink-0 items-center gap-2 bg-[var(--mw-surface)] px-4 py-3">
            {showBack && (
               <button
        type="button"
        onClick={onClose}
        className="flex h-[32px] w-[72px] shrink-0 items-center justify-center gap-1.5 rounded border border-[var(--mw-gray-6)] bg-white px-2 text-base text-[var(--mw-gray-2)] whitespace-nowrap dark:border-[#3A3B3F] dark:bg-[#2F3034] dark:text-[#CAD0D6]"
      >
        <ChevronLeft className="size-3.5" /> {t("automation.back")}
      </button>
            )}
            {title && (
              <nav className="flex items-center text-[18px] leading-[30px]" aria-label="面包屑">
                {(() => {
                  // 统一规整成段数组：字符串按 "/" 拆分（不可点击），数组直接使用
                  const segments: BreadcrumbSegment[] = Array.isArray(breadcrumb)
                    ? breadcrumb
                    : (breadcrumb ?? title).split("/").map((part) => ({ label: part.trim() }));
                  return segments.map((seg, idx, arr) => {
                    const isLast = idx === arr.length - 1;
                    const clickable = !isLast && typeof seg.onClick === "function";
                    const labelClass = isLast
                      ? "font-medium text-[var(--mw-text-title)] dark:text-[#F9FAFC]"
                      : "font-normal text-[#7C8085]";
                    return (
                      <span key={idx} className="flex items-center">
                        {idx > 0 && <Slash className="mx-0 size-4 -rotate-[30deg] text-[var(--mw-gray-3)]" />}
                        {clickable ? (
                          <button
                            type="button"
                            onClick={seg.onClick}
                            className={`${labelClass} cursor-pointer bg-transparent p-0 text-left`}
                            style={{ fontFamily: '"PingFang SC"', letterSpacing: "0px" }}
                          >
                            {seg.label}
                          </button>
                        ) : (
                          <span
                            className={labelClass}
                            style={{ fontFamily: '"PingFang SC"', letterSpacing: "0px" }}
                          >
                            {seg.label}
                          </span>
                        )}
                      </span>
                    );
                  });
                })()}
              </nav>
            )}
          </div>
        )}
        <div className="min-h-0 flex-1">
          {embed === "webview" ? (
            <Webview ref={webviewRef} src={src} allowpopups="true" className="h-full w-full border-0 bg-[var(--mw-surface)]" />
          ) : (
            <iframe src={src} title={title ?? "iframe"} className="h-full w-full border-0 bg-[var(--mw-surface)]" allow="clipboard-read; clipboard-write" />
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="absolute inset-0 z-30" style={offsetTop ? { paddingTop: offsetTop } : undefined}>
      {showBack && (
        <img
          src={backIcon}
          alt="返回"
          onClick={onClose}
          className="absolute top-7.5 z-40 size-6 cursor-pointer rounded hover:opacity-80"
          title="返回"
        />
      )}
      {embed === "webview" ? (
        // webview 的剪贴板等权限不走 iframe 的 allow 属性，由 permissionrequest 事件控制；
        // allowpopups 默认 false，H5 内 target=_blank / window.open 会被静默拦截，
        // 开启后第三方链接在新的原生 Electron 窗口中打开
        <Webview ref={webviewRef} src={src} allowpopups="true" className="h-full w-full border-0 bg-[var(--mw-surface)]" />
      ) : (
        <iframe src={src} title={title ?? "iframe"} className="h-full w-full border-0 bg-[var(--mw-surface)]" allow="clipboard-read; clipboard-write" />
      )}
    </div>
  );
}
