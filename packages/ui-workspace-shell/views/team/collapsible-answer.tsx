import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { TeamMarkdown } from "./markdown";
import { useDevicePreferences } from "./device-preferences";

export const ANSWER_PREVIEW_DEFAULT = 600;
export const ANSWER_PREVIEW_CHOICES = [400, 600, 900, 0] as const;
export const COMPOSER_MAX_CHARS_DEFAULT = 16000;
export const COMPOSER_MAX_CHARS_CHOICES = [8000, 16000, 32000, 64000] as const;

export function useAnswerPreviewHeight() {
  const device = useDevicePreferences();
  const value = device.data?.answerPreviewHeight;
  return typeof value === "number" ? value : ANSWER_PREVIEW_DEFAULT;
}

export function useComposerMaxChars() {
  const device = useDevicePreferences();
  const value = device.data?.composerMaxChars;
  return typeof value === "number" ? value : COMPOSER_MAX_CHARS_DEFAULT;
}

export function charCount(value: string) {
  return [...value].length;
}

function scrollParent(node: HTMLElement | null) {
  let current = node?.parentElement ?? null;
  while (current) {
    const style = getComputedStyle(current);
    if (/(auto|scroll|overlay)/.test(style.overflowY) && current.scrollHeight > current.clientHeight) {
      return current;
    }
    current = current.parentElement;
  }
  return null;
}

function foldStats(content: string | undefined, previewHeight: number, fullHeight: number) {
  const ratio = Math.min(1, previewHeight / Math.max(fullHeight, 1));
  if (content != null) {
    const lines = Math.max(1, content.split("\n").length);
    const chars = Math.max(1, charCount(content));
    return {
      lines: Math.max(1, Math.round(lines * (1 - ratio))),
      chars: Math.max(1, Math.round(chars * (1 - ratio))),
    };
  }
  const linePx = 24;
  return {
    lines: Math.max(1, Math.round((fullHeight - previewHeight) / linePx)),
    chars: 0,
  };
}

export function CollapsibleAnswer({
  content,
  children,
  images = false,
  previewHeight,
  className = "",
}: {
  content?: string;
  children?: ReactNode;
  images?: boolean;
  previewHeight?: number;
  className?: string;
}) {
  const preferred = useAnswerPreviewHeight();
  const limit = previewHeight ?? preferred;
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflow, setOverflow] = useState(false);
  const [fullHeight, setFullHeight] = useState(0);

  useLayoutEffect(() => {
    const element = body.current;
    if (!element) return;
    if (limit <= 0) {
      setOverflow(false);
      setFullHeight(0);
      return;
    }
    const measure = () => {
      const height = element.scrollHeight;
      setFullHeight(height);
      setOverflow(height > limit + 2);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    if (element.firstElementChild) observer.observe(element.firstElementChild);
    measure();
    return () => observer.disconnect();
  }, [content, children, limit]);

  const collapsed = overflow && !expanded && limit > 0;
  // Prefer source text stats only when this component owns the markdown render.
  const hidden = collapsed
    ? foldStats(children == null ? content : undefined, limit, fullHeight || limit + 1)
    : null;

  const onToggle = () => {
    const anchor = toggle.current || root.current;
    const scroller = scrollParent(anchor);
    const before = anchor?.getBoundingClientRect().top ?? 0;
    setExpanded((value) => !value);
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (!anchor || !scroller) return;
        const after = anchor.getBoundingClientRect().top;
        scroller.scrollTop += after - before;
      });
    });
  };

  const style = {
    ["--answer-preview-height" as string]: `${Math.max(limit, 0)}px`,
    maxHeight: collapsed ? limit : undefined,
  } as CSSProperties;

  return (
    <div
      ref={root}
      className={`mw-collapsible-answer${collapsed ? " is-collapsed" : ""}${className ? ` ${className}` : ""}`}
    >
      <div id={id} ref={body} className="mw-collapsible-answer-body" style={style}>
        {children ?? (content != null ? <TeamMarkdown content={content} images={images} /> : null)}
      </div>
      {overflow && limit > 0 && (
        <button
          ref={toggle}
          type="button"
          className="mw-collapsible-answer-toggle"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={onToggle}
        >
          {expanded
            ? "收起"
            : hidden
              ? hidden.chars > 0
                ? `展开全文 · 已折叠 ${hidden.lines} 行 / 约 ${hidden.chars} 字`
                : `展开全文 · 已折叠约 ${hidden.lines} 行`
              : "展开全文"}
        </button>
      )}
    </div>
  );
}

export function ComposerCharHint({
  value,
  max,
}: {
  value: string;
  max?: number;
}) {
  const preferred = useComposerMaxChars();
  const limit = max ?? preferred;
  if (limit <= 0) return null;
  const count = charCount(value);
  if (count === 0) return <span>{`最多 ${limit} 字`}</span>;
  if (count > limit) {
    return (
      <span className="mw-composer-char-over" role="alert">
        {`已超出上限 ${count - limit} 字（最多 ${limit} 字）`}
      </span>
    );
  }
  if (count >= Math.floor(limit * 0.9)) {
    return <span role="status">{`${count} / ${limit} 字`}</span>;
  }
  return <span>{`${count} / ${limit} 字`}</span>;
}

export function composerOverLimit(value: string, max: number) {
  return max > 0 && charCount(value) > max;
}
