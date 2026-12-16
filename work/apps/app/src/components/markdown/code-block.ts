/**
 * Shared code-block rendering + interaction logic for the markdown renderer
 * (`components/markdown/markdown.tsx`).
 *
 * Single source of truth for: the language-label map, the code-block HTML
 * structure (header with language title + copy / collapse buttons, and a
 * scrollable body), and the event-delegated copy / collapse interactions.
 *
 * Markdown is rendered to an HTML string and injected via
 * `dangerouslySetInnerHTML`; interactions follow the same event-delegation
 * pattern as the image preview toggle (`data-openwork-image-*`).
 */

export type CodeBlockLabels = {
  /** Copy button default label. */
  copy: string;
  /** Transient label shown right after copying. */
  copied: string;
  /** Label to expand a collapsed code block. */
  expand: string;
  /** Label to collapse an expanded code block. */
  collapse: string;
  /** Fallback language title when no language is specified. */
  code: string;
};

/**
 * Max visible code height before vertical scrolling kicks in (~30 lines at
 * text-xs / leading-6 = 24px line-height + padding).
 */
export const CODE_BLOCK_MAX_HEIGHT = 720;

/** Time the "copied" feedback stays visible before reverting (ms). */
// Number() 不是运行时需要：bun test 的覆盖率管线会把模块级数字字面量 const 内联进
// .then()→setTimeout() 嵌套回调，生成的回跳 sourcemap 会让本行之后所有行的 lcov
// 命中归并丢失（bun 1.3.14/1.4.0-canary 均存在）。Number() 破坏内联即可恢复行映射。
const COPY_RESTORE_DELAY = Number(1500);

/** Copy icon (two overlapping squares), inherits button text color. */
const COPY_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>';

/** Chevron-up icon (^) — shown in expanded state (click to collapse). */
const CHEVRON_UP_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m18 15-6-6-6 6"/></svg>';

/** Chevron-down icon (V) — shown in collapsed state (click to expand). */
const CHEVRON_DOWN_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>';

const LANGUAGE_LABELS: Record<string, string> = {
  typescript: "TypeScript",
  ts: "TypeScript",
  tsx: "TSX",
  mts: "TypeScript",
  cts: "TypeScript",
  javascript: "JavaScript",
  js: "JavaScript",
  jsx: "JSX",
  mjs: "JavaScript",
  cjs: "JavaScript",
  python: "Python",
  py: "Python",
  ipython: "Python",
  bash: "Shell",
  sh: "Shell",
  shell: "Shell",
  zsh: "Shell",
  fish: "Shell",
  json: "JSON",
  jsonc: "JSON",
  json5: "JSON",
  go: "Go",
  golang: "Go",
  rust: "Rust",
  rs: "Rust",
  java: "Java",
  kotlin: "Kotlin",
  kts: "Kotlin",
  sql: "SQL",
  mysql: "SQL",
  postgresql: "SQL",
  postgres: "SQL",
  sqlite: "SQL",
  yaml: "YAML",
  yml: "YAML",
  html: "HTML",
  xml: "XML",
  svg: "SVG",
  css: "CSS",
  scss: "SCSS",
  sass: "Sass",
  less: "LESS",
  markdown: "Markdown",
  md: "Markdown",
  mdx: "MDX",
  dockerfile: "Dockerfile",
  toml: "TOML",
  ini: "INI",
  conf: "Config",
  c: "C",
  cpp: "C++",
  cxx: "C++",
  cc: "C++",
  h: "C",
  hpp: "C++",
  csharp: "C#",
  cs: "C#",
  php: "PHP",
  ruby: "Ruby",
  rb: "Ruby",
  swift: "Swift",
  objectivec: "Objective-C",
  objc: "Objective-C",
  dart: "Dart",
  lua: "Lua",
  r: "R",
  scala: "Scala",
  groovy: "Groovy",
  perl: "Perl",
  powershell: "PowerShell",
  ps1: "PowerShell",
  plaintext: "Text",
  text: "Text",
  txt: "Text",
  diff: "Diff",
  graphql: "GraphQL",
  proto: "Protocol Buffers",
  protobuf: "Protocol Buffers",
  vue: "Vue",
  svelte: "Svelte",
  nginx: "Nginx",
  apache: "Apache",
  makefile: "Makefile",
  cmake: "CMake",
  gradle: "Gradle",
  "vue-html": "Vue Template",
  astro: "Astro",
  stylus: "Stylus",
  postcss: "PostCSS",
  bat: "Batch",
  cmd: "Batch",
  ahk: "AutoHotkey",
};

/**
 * Resolve a fenced-code language string to a friendly display label.
 * Unknown languages fall back to the raw (trimmed, first token) value so the
 * header always reflects what the author wrote.
 */
export function resolveLanguageLabel(lang: string | undefined, fallback: string): string {
  const first = lang?.trim().split(/\s+/)[0];
  if (!first) return fallback;
  const normalized = first.toLowerCase();
  return LANGUAGE_LABELS[normalized] ?? first;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeAttribute(value: string): string {
  return escapeHtml(value).replace(/`/g, "&#96;");
}

/**
 * Code-block visual variant. `chat` = 聊天气泡（圆角大卡、带描边）；
 * `preview` = 工作台结果预览高保真「其他使用规范」：圆角 8、浅灰底 #F9FAFC、
 * 无描边、语言标签 #AAAEB2、正文 14px。
 */
export type CodeBlockVariant = "chat" | "preview";

/**
 * Build the full code-block HTML: a header (language title on the left,
 * copy + collapse buttons on the right) wrapping an already-rendered `<pre>`
 * inside a scrollable body. `innerHtml` is either an escaped
 * `<pre><code>…</code></pre>` (sync mode) or a shiki-highlighted `<pre>`.
 *
 * `borderClass` is the border-token class used by the calling renderer
 * (currently always `border-dls-border/70`) so the renderer keeps its own
 * token theme. `variant` switches the container/header/body styles between
 * chat and preview (hi-fi) layouts.
 *
 * Interactions are self-contained: button labels for every state are embedded
 * as data attributes so the delegated handlers need no runtime closure.
 */
export function buildCodeBlockHtml(opts: {
  lang: string | undefined;
  labels: CodeBlockLabels;
  innerHtml: string;
  borderClass: string;
  variant?: CodeBlockVariant;
  /** 初始是否收起（流式结束后自动收起）。默认 false（展开）。 */
  collapsed?: boolean;
}): string {
  const { labels, innerHtml, borderClass, variant = "chat", collapsed = false } = opts;
  const isPreview = variant === "preview";
  const langLabel = escapeHtml(resolveLanguageLabel(opts.lang, labels.code));
  const copyLabel = escapeHtml(labels.copy);
  const copiedLabel = escapeAttribute(labels.copied);
  const expandLabel = escapeAttribute(labels.expand);
  const collapseLabel = escapeAttribute(labels.collapse);

  // 按钮：preview / chat 深色模式统一用 Gray4 文字 + 白色低透明 hover（深底 #2F3034）。
  const buttonClass = isPreview
    ? "inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-gray-3/60 hover:text-foreground dark:text-[var(--mw-text-muted-dark)] dark:hover:bg-white/10 dark:hover:text-white"
    : "inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-gray-3/60 hover:text-foreground dark:text-[var(--mw-text-muted-dark)] dark:hover:bg-white/10 dark:hover:text-white";

  // chat 容器/头部：浅色对齐 MasterGo 699:42508——白底 + 8px 圆角 + Gray8 分割线；
  // 深色模式保持 MasterGo 699:29728 的深底 #2F3034（border 保留 transparent
  // 占位避免布局跳动）。
  // preview：浅色仍用 Gray10；深色改为 #2F3034，避免 Gray10(#181f28) 上浅色主题字不可读。
  const containerClass = isPreview
    ? "my-4 overflow-hidden rounded-[8px] bg-[var(--mw-gray-10)] dark:bg-[#2f3034]"
    : `my-4 overflow-hidden rounded-[8px] border ${borderClass} bg-white dark:border-transparent dark:bg-[var(--mw-composer-shell)]`;
  const headerClass = isPreview
    ? "flex items-center justify-between border-b border-[var(--mw-gray-8)] px-4 py-1.5 dark:border-[var(--mw-codeblock-border)]"
    : `flex items-center justify-between border-b border-[var(--mw-gray-8)] bg-[var(--mw-gray-10)] px-4 py-1.5 dark:border-[var(--mw-codeblock-border)] dark:bg-transparent`;
  const langClass = isPreview
    ? "text-[12px] font-medium text-[var(--mw-gray-4)] dark:text-[var(--mw-text-muted-dark)]"
    : "text-[11px] font-medium text-muted-foreground dark:text-[var(--mw-text-muted-dark)]";
  // chat / preview body：深色模式下 shiki token 切换规则在 index.css
  // （.dark [data-mw-codeblock] .shiki span → var(--shiki-dark)），
  // 变量经 sanitize-html 白名单放行，见 ALLOWED_STYLE_DECLARATIONS。
  // preview 未高亮的纯 <pre> 兜底用会话正文色，避免深底上残留浅色主题字。
  const bodyClass = isPreview
    ? "overflow-auto [&>pre]:!m-0 [&>pre]:!rounded-none [&>pre]:!bg-transparent [&>pre]:px-4 [&>pre]:py-3 [&>pre]:text-sm [&>pre]:leading-[22px] dark:[&>pre]:text-dls-text"
    : "overflow-auto [&>pre]:!m-0 [&>pre]:!rounded-none [&>pre]:!bg-transparent [&>pre]:px-4 [&>pre]:py-3 [&>pre]:text-xs [&>pre]:leading-6";

  const initialState = collapsed ? "collapsed" : "expanded";
  const bodyDisplay = collapsed ? "display:none; " : "";
  const iconUpDisplay = collapsed ? "none" : "inline-flex";
  const iconDownDisplay = collapsed ? "inline-flex" : "none";
  const toggleText = collapsed ? expandLabel : collapseLabel;

  return (
    `<div data-mw-codeblock="${initialState}" class="${containerClass}">` +
      `<div class="${headerClass}">` +
        `<span class="${langClass}">${langLabel}</span>` +
        `<div class="flex items-center gap-0.5">` +
          `<button type="button" data-mw-code-copy="" data-mw-code-copy-done="${copiedLabel}" class="${buttonClass}">${COPY_ICON_SVG}<span data-mw-code-copy-text="">${copyLabel}</span></button>` +
          `<button type="button" data-mw-code-toggle="" data-mw-code-toggle-expand="${expandLabel}" data-mw-code-toggle-collapse="${collapseLabel}" class="${buttonClass}"><span data-mw-code-toggle-icon-up="" style="display:${iconUpDisplay}">${CHEVRON_UP_SVG}</span><span data-mw-code-toggle-icon-down="" style="display:${iconDownDisplay}">${CHEVRON_DOWN_SVG}</span><span data-mw-code-toggle-text="">${toggleText}</span></button>` +
        `</div>` +
      `</div>` +
      `<div data-mw-code-body="" class="${bodyClass}" style="${bodyDisplay}max-height: ${CODE_BLOCK_MAX_HEIGHT}px">${innerHtml}</div>` +
    `</div>`
  );
}

/**
 * Attach event-delegated copy / collapse handlers to a markdown root element.
 * Returns a cleanup function that removes the listeners. Idempotent: safe to
 * call on the same root after every HTML update.
 */
export function attachCodeBlockInteractions(root: HTMLElement): () => void {
  function handleCopyClick(event: MouseEvent) {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const btn = target.closest("[data-mw-code-copy]");
    if (!(btn instanceof HTMLButtonElement)) return;

    const block = btn.closest("[data-mw-codeblock]");
    if (!block) return;
    const body = block.querySelector("[data-mw-code-body]");
    const pre = body?.querySelector("pre");
    if (!pre) return;

    const textSpan = btn.querySelector("[data-mw-code-copy-text]");
    if (!(textSpan instanceof HTMLElement)) return;

    if (!textSpan.getAttribute("data-mw-code-copy-original")) {
      textSpan.setAttribute("data-mw-code-copy-original", textSpan.textContent ?? "");
    }

    const text = pre.textContent ?? "";
    const done = btn.getAttribute("data-mw-code-copy-done") ?? "";

    void navigator.clipboard.writeText(text).then(() => {
      textSpan.textContent = done;
      window.setTimeout(() => {
        const restore = textSpan.getAttribute("data-mw-code-copy-original");
        if (restore) textSpan.textContent = restore;
      }, COPY_RESTORE_DELAY);
    });
  }

  function handleToggleClick(event: MouseEvent) {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const btn = target.closest("[data-mw-code-toggle]");
    if (!(btn instanceof HTMLButtonElement)) return;

    const block = btn.closest("[data-mw-codeblock]");
    if (!(block instanceof HTMLElement)) return;
    const body = block.querySelector("[data-mw-code-body]");
    if (!(body instanceof HTMLElement)) return;

    const textSpan = btn.querySelector("[data-mw-code-toggle-text]");
    const iconUp = btn.querySelector("[data-mw-code-toggle-icon-up]");
    const iconDown = btn.querySelector("[data-mw-code-toggle-icon-down]");

    const expanded = block.getAttribute("data-mw-codeblock") === "expanded";
    if (expanded) {
      block.setAttribute("data-mw-codeblock", "collapsed");
      body.style.display = "none";
      if (textSpan) {
        const next = btn.getAttribute("data-mw-code-toggle-expand");
        if (next !== null) textSpan.textContent = next;
      }
      if (iconUp instanceof HTMLElement) iconUp.style.display = "none";
      if (iconDown instanceof HTMLElement) iconDown.style.display = "inline-flex";
    } else {
      block.setAttribute("data-mw-codeblock", "expanded");
      body.style.display = "";
      if (textSpan) {
        const next = btn.getAttribute("data-mw-code-toggle-collapse");
        if (next !== null) textSpan.textContent = next;
      }
      if (iconUp instanceof HTMLElement) iconUp.style.display = "inline-flex";
      if (iconDown instanceof HTMLElement) iconDown.style.display = "none";
    }
  }

  root.addEventListener("click", handleCopyClick);
  root.addEventListener("click", handleToggleClick);

  return () => {
    root.removeEventListener("click", handleCopyClick);
    root.removeEventListener("click", handleToggleClick);
  };
}
