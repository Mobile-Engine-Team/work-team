/** @jsxImportSource react */
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { motion } from "motion/react";
import {
  Marked,
  type MarkedExtension,
  type RendererExtension,
  type Tokens,
  type TokenizerExtension,
} from "marked";
import { markedEmoji } from "marked-emoji";
import markedShiki from "marked-shiki";
import emojiKeywords from "emojilib";
import {
  transformerMetaHighlight,
  transformerMetaWordHighlight,
  transformerNotationDiff,
  transformerNotationErrorLevel,
  transformerNotationFocus,
  transformerNotationHighlight,
  transformerNotationWordHighlight,
} from "@shikijs/transformers";
import { bundledLanguages, codeToHtml } from "shiki";
import type { ThemeRegistrationRaw } from "shiki";
import markedKatex from "marked-katex-extension";

import { cn } from "@/lib/utils";
import { currentLocale, LOCALE_CHANGE_EVENT, t } from "@/i18n";

import { applyTextHighlights } from "./text-highlights";
import { createInternalHtmlGate, type InternalHtmlGate } from "./markdown-html-gate";
import { safeHref, type MarkdownUrlTransform } from "./safe-href";
import { sanitizeMarkdownHtml } from "./sanitize-html";
import { markdownAutolinkTokenizer } from "./markdown-autolinks";
import {
  attachCodeBlockInteractions,
  buildCodeBlockHtml,
  type CodeBlockLabels,
} from "./code-block";

export type { MarkdownUrlTransform };

/**
 * 裸 HTML 处理策略（两份 marked 渲染器合一后的行为开关）：
 * - "sanitize"（默认）：`html()` 透传，全输出过收紧配置的 DOMPurify
 *   （见 sanitize-html.ts）——`<kbd>/<br>/<sup>` 等内联 HTML 可正常渲染。
 * - "drop"：`html()` 经来源门（markdown-html-gate）只放行登记的本轮高亮产物，
 *   源码裸 HTML 整段丢弃（P0-3 历史口径）。渲染半可信工作区文件
 *   （artifacts/preview）时使用。
 */
export type MarkdownHtmlMode = "sanitize" | "drop";

/** Markdown 排版变体：chat 为聊天气泡样式；preview 为工作台结果预览的高保真排版。 */
export type MarkdownTypography = "chat" | "preview";

/**
 * KaTeX 渲染选项（preview 变体数学公式）：
 * - `nonStandard: true`：允许 `$` 前后无空格（如 `：$E = mc^2$，`）；
 * - `throwOnError: false`：公式非法时回退为原文，不抛错中断整篇渲染。
 * `displayMode` 由 marked-katex-extension 按 `$`/`$$` 自动设置。
 */
const KATEX_OPTIONS = { throwOnError: false, nonStandard: true };

/**
 * 内联扩展语法，以自定义 token 渲染，同时兼容两种 htmlMode：
 * - sanitize 模式：DOMPurify 默认白名单放行 u/sub/sup/mark，直接存活；
 * - drop 模式：自定义 token 不经 html 门（markdown-html-gate 只拦源码裸 HTML），
 *   由扩展 renderer 直接产出，同样生效。
 * 语法与输出：
 * - `==高亮==` → <mark>（复用搜索高亮样式 bg-amber-4/70，见 text-highlights.ts）
 * - `H~2~O`  → <sub>；单 `~` 为下标，双 `~~` 仍交给 GFM 删除线
 * - `x^2^`   → <sup>
 * - `<u>下划线</u>` → <u>（仅无属性裸标签）
 */
type InlineStyleExtension = TokenizerExtension & RendererExtension;

function createInlineStyleExtension(config: {
  name: string;
  startToken: string;
  pattern: RegExp;
  wrap: (inner: string) => string;
}): InlineStyleExtension {
  return {
    name: config.name,
    level: "inline",
    start(src) {
      const index = src.indexOf(config.startToken);
      return index === -1 ? undefined : index;
    },
    tokenizer(src) {
      const match = config.pattern.exec(src);
      if (!match) return undefined;
      return {
        type: config.name,
        raw: match[0],
        text: match[1],
        tokens: this.lexer.inlineTokens(match[1]),
      };
    },
    renderer(token) {
      return config.wrap(this.parser.parseInline(token.tokens ?? []));
    },
  };
}

const INLINE_STYLE_EXTENSIONS: MarkedExtension = {
  extensions: [
    createInlineStyleExtension({
      name: "mark",
      startToken: "==",
      pattern: /^==([^=\n]+?)==/,
      wrap: (inner) => `<mark class="rounded px-0.5 bg-amber-4/70 text-current">${inner}</mark>`,
    }),
    createInlineStyleExtension({
      name: "sub",
      startToken: "~",
      pattern: /^~([^~\s]+)~(?!~)/,
      wrap: (inner) => `<sub>${inner}</sub>`,
    }),
    createInlineStyleExtension({
      name: "sup",
      startToken: "^",
      pattern: /^\^([^\s^]+)\^/,
      wrap: (inner) => `<sup>${inner}</sup>`,
    }),
    createInlineStyleExtension({
      name: "underline",
      startToken: "<u>",
      pattern: /^<u>([\s\S]*?)<\/u>/,
      wrap: (inner) => `<u>${inner}</u>`,
    }),
  ],
};

/**
 * 预览（preview）代码块浅色语法高亮主题 —— 对齐高保真「其他使用规范」：
 * 关键字 #22CE76、字符串 #F6903D、数字 #52B9F9，正文 #121314，浅灰底 #F9FAFC。
 * 深色模式与 chat 共用 CHAT_CODE_THEME，经 --shiki-dark 切换（容器深底 #2F3034）。
 */
const PREVIEW_HIFI_THEME: ThemeRegistrationRaw = {
  name: "mobilework-preview-hifi",
  type: "light",
  colors: {
    background: "#F9FAFC",
    foreground: "#121314",
    "editorLineNumber.foreground": "#AAAEB2",
  },
  settings: [
    {
      settings: {
        foreground: "#121314",
        background: "#F9FAFC",
      },
    },
  ],
  tokenColors: [
    {
      scope: [
        "keyword",
        "keyword.control",
        "keyword.operator",
        "keyword.other",
        "storage",
        "storage.type",
        "storage.modifier",
        "support.type",
        "constant.language",
        "variable.language",
        "entity.name.tag",
      ],
      settings: { foreground: "#22CE76" },
    },
    {
      scope: [
        "string",
        "string.quoted",
        "string.quoted.single",
        "string.quoted.double",
        "string.template",
        "string.interpolated",
        "string.regexp",
      ],
      settings: { foreground: "#F6903D" },
    },
    {
      scope: ["constant.numeric", "constant.other", "variable.other.constant", "number"],
      settings: { foreground: "#52B9F9" },
    },
  ],
};

/**
 * chat 聊天气泡代码块深色高亮主题（MasterGo 699:29728）：
 * 容器 #2F3034、正文白；关键字/字符串绿（success/normal）、
 * 函数名橙（chart/orange）、内置函数与数字蓝（chart/blue）、注释灰（Gray4）。
 * 仅在深色模式生效——highlight() 里与 github-light 组成 shiki 双主题，
 * 浅色保持 github-light，暗色经 --shiki-dark 变量切换（见 code-block.ts bodyClass）。
 */
const CHAT_CODE_THEME: ThemeRegistrationRaw = {
  name: "mobilework-chat-code",
  type: "dark",
  colors: {
    background: "#2F3034",
    foreground: "#FFFFFF",
    "editorLineNumber.foreground": "#AAAEB2",
  },
  settings: [
    {
      settings: {
        foreground: "#FFFFFF",
        background: "#2F3034",
      },
    },
  ],
  tokenColors: [
    {
      scope: ["comment", "punctuation.definition.comment"],
      settings: { foreground: "#AAAEB2" },
    },
    {
      scope: [
        "keyword",
        "keyword.control",
        "keyword.operator",
        "keyword.other",
        "storage",
        "storage.type",
        "storage.modifier",
        "constant.language",
        "variable.language",
        "entity.name.tag",
        "string",
        "string.quoted",
        "string.quoted.single",
        "string.quoted.double",
        "string.template",
        "string.interpolated",
        "string.regexp",
      ],
      settings: { foreground: "#22CE76" },
    },
    {
      scope: ["entity.name.function", "entity.name.method"],
      settings: { foreground: "#F6903D" },
    },
    {
      scope: [
        "support.function",
        "support.type",
        "constant.numeric",
        "constant.other",
        "variable.other.constant",
        "number",
      ],
      settings: { foreground: "#52B9F9" },
    },
  ],
};

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeAttribute(value: string) {
  return escapeHtml(value).replace(/`/g, "&#96;");
}

function alignAttribute(align: Tokens.TableCell["align"]) {
  // align 取值来自 marked 的 'left'|'right'|'center'|null，安全；
  // sanitize 模式下 style 还会再过一次声明级白名单（sanitize-html.ts）。
  return align ? ` style="text-align: ${align}"` : "";
}

function createEmojiAliases() {
  const aliases: Record<string, string> = {};

  for (const [emoji, names] of Object.entries(emojiKeywords)) {
    for (const name of names) {
      if (!aliases[name]) {
        aliases[name] = emoji;
      }
    }
  }

  return aliases;
}

const emojiAliases = createEmojiAliases();
const MARKDOWN_IMAGE_PREVIEW_MAX_HEIGHT = 100;

function parseShikiLanguage(lang: string) {
  const normalized = lang.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  return normalized in bundledLanguages ? normalized : "text";
}

function hasFencedCodeBlock(text: string) {
  return /(^|\n)```/.test(text);
}

function estimatedRenderedImageHeight(image: HTMLImageElement) {
  if (!image.naturalWidth || !image.naturalHeight) return 0;

  const renderedWidth = image.clientWidth || image.getBoundingClientRect().width;
  return renderedWidth > 0
    ? (image.naturalHeight / image.naturalWidth) * renderedWidth
    : image.naturalHeight;
}

function syncMarkdownImagePreviews(root: HTMLElement) {
  const previews = root.querySelectorAll("[data-openwork-image-preview]");

  for (const preview of previews) {
    if (!(preview instanceof HTMLElement)) continue;

    const image = preview.querySelector("img");
    const button = preview.querySelector("[data-openwork-image-toggle]");
    if (!(image instanceof HTMLImageElement) || !(button instanceof HTMLButtonElement)) continue;

    const previewable = estimatedRenderedImageHeight(image) > MARKDOWN_IMAGE_PREVIEW_MAX_HEIGHT;
    button.hidden = !previewable;

    if (!previewable) {
      preview.style.maxHeight = "";
      continue;
    }

    const expanded = preview.dataset.openworkImagePreview === "expanded";
    preview.style.maxHeight = expanded ? "" : `${MARKDOWN_IMAGE_PREVIEW_MAX_HEIGHT}px`;

    const label = button.querySelector("[data-openwork-image-toggle-label]");
    if (label) label.textContent = expanded ? "Show less" : "Show full image";
  }
}

type MarkdownParserOptions = {
  urlTransform?: MarkdownUrlTransform;
  htmlGate?: InternalHtmlGate;
  imagePreview?: boolean;
  /** 排版变体：chat（默认，聊天气泡）/ preview（工作台结果预览高保真）。 */
  typography?: MarkdownTypography;
};

/** preview 变体：对照全屏预览稿标题 24/18/16、正文 14（中黑体 Medium 500）。 */
function previewHeadingClassName(depth: number): string {
  const scale: Record<number, string> = {
    1: "my-6 text-[24px] leading-[32px] font-medium text-[var(--mw-preview-heading)] dark:text-dls-text",
    2: "my-5 text-[18px] leading-[26px] font-medium text-[var(--mw-preview-heading)] dark:text-dls-text",
    3: "my-4 text-[16px] leading-[24px] font-medium text-[var(--mw-preview-heading)] dark:text-dls-text",
    4: "my-4 text-[16px] leading-[24px] font-medium text-[var(--mw-gray-1)] dark:text-dls-text",
    5: "my-3 text-[14px] leading-[22px] font-medium text-[var(--mw-gray-1)] dark:text-dls-text",
    6: "my-3 text-[14px] leading-[22px] font-medium text-[var(--mw-gray-1)] dark:text-dls-text",
  };
  return scale[depth] ?? scale[6];
}

/** preview 变体正文/说明色常量（高保真「其他使用规范」）。 */
const PREVIEW_BODY_CLASS = "text-[14px] leading-[22px] text-[var(--mw-gray-1)] dark:text-dls-text";
const PREVIEW_LIST_CLASS = "my-3 pl-[2em] text-[14px] leading-[22px] text-[var(--mw-preview-list-text)] dark:text-dls-text";

/**
 * 标题锚点 slug：保留字母/数字/CJK/`-`/`_`，去掉标点，空白转 `-`。
 * 目录链接与标题 id 用同一函数生成，保证 `[x](#x)` 能命中对应章节。
 */
function slugifyHeading(value: string): string {
  const slug = value
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-");
  return slug || "section";
}

/** 从渲染后的行内 HTML 反解出纯文本（用于生成标题 id）。 */
function headingTextFromHtml(html: string): string {
  return html
    .replace(/<[^>]*>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ");
}

/**
 * 目录项判定：列表项内容仅为一个指向 `#…` 的链接（无其它文本/嵌套）。
 * 这样的列表按「目录」渲染——去掉项目符号与缩进。
 */
function listItemIsAnchorLink(item: Tokens.ListItem): boolean {
  const blocks = (item.tokens ?? []).filter((token) => token.type !== "space");
  if (blocks.length !== 1) return false;
  const block = blocks[0];
  if (block.type !== "text" && block.type !== "paragraph") return false;
  const inline = "tokens" in block && Array.isArray(block.tokens) ? block.tokens : [];
  const significant = inline.filter(
    (token) => !(token.type === "text" && /^\s*$/.test((token as Tokens.Text).text ?? "")),
  );
  if (significant.length !== 1 || significant[0].type !== "link") return false;
  return ((significant[0] as Tokens.Link).href ?? "").startsWith("#");
}

function createBaseMarkedOptions(labels: CodeBlockLabels, options: MarkdownParserOptions) {
  return {
    async: false,
    breaks: false,
    gfm: true,
    pedantic: false,
    silent: true,
    tokenizer: markdownAutolinkTokenizer,
    renderer: {
      html({ text }) {
        // drop 模式：来源判定替代内容嗅探，只有经 markdown-html-gate 登记的
        // 本轮高亮产物才放行，其余 html token（源码裸 HTML）一律丢弃（P0-3）。
        // sanitize 模式：透传，由输出端的 DOMPurify 收紧配置兜底。
        return options.htmlGate ? options.htmlGate.gate(text) : text;
      },
      paragraph({ tokens }) {
        const className =
          options.typography === "preview"
            ? `my-1 ${PREVIEW_BODY_CLASS}`
            : "my-[16px] text-[16px] leading-[24px]";
        return `<p class="${className}">${this.parser.parseInline(tokens)}</p>`;
      },
      heading({ tokens, depth }) {
        const inner = this.parser.parseInline(tokens);
        // preview：给标题加 id，供目录锚点跳转定位。
        const idAttr =
          options.typography === "preview"
            ? ` id="${escapeAttribute(slugifyHeading(headingTextFromHtml(inner)))}"`
            : "";
        const className =
          options.typography === "preview"
            ? previewHeadingClassName(depth)
            : cn(
                "font-semibold",
                depth === 1 && "mt-[32px] mb-[24px] text-[24px] leading-[32px]",
                depth === 2 && "mt-[24px] mb-[16px] text-[20px] leading-[28px]",
                depth >= 3 && "my-[16px] text-[16px] leading-[24px]",
              );

        return `<h${depth}${idAttr} class="${className}">${inner}</h${depth}>`;
      },
      list(token) {
        const tag = token.ordered ? "ol" : "ul";
        // preview：整表为「锚点链接」的列表按目录渲染——无项目符号、无缩进。
        const isToc =
          options.typography === "preview" && !token.ordered && token.items.every(listItemIsAnchorLink);
        const className = cn(
          options.typography === "preview"
            ? isToc
              ? "my-3 list-none pl-0 text-[14px] leading-[22px] text-[var(--mw-preview-list-text)] dark:text-dls-text"
              : PREVIEW_LIST_CLASS
            : "my-[16px] pl-6 text-[16px] leading-[24px] first:mt-0 last:mb-0",
          !isToc && (token.ordered ? "list-decimal" : "list-disc"),
        );
        const start = token.ordered && typeof token.start === "number" && token.start !== 1
          ? ` start="${token.start}"`
          : "";
        return `<${tag}${start} class="${className}">${token.items.map((item) => this.listitem(item)).join("")}</${tag}>`;
      },
      listitem(item) {
        const checkbox = item.task
          ? `<input disabled="" type="checkbox"${item.checked ? " checked=\"\"" : ""}> `
          : "";

        return `<li class="${options.typography === "preview" ? "my-1.5" : "my-3 text-[var(--mw-gray-2)] dark:text-[#EFF3F8]"}">${checkbox}${this.parser.parse(item.tokens)}</li>`;
      },
      blockquote({ tokens }) {
        return options.typography === "preview"
          ? `<blockquote class="my-4 border-l-[6px] border-[var(--mw-gray-8)] pl-4 text-[14px] leading-[22px] text-[var(--mw-gray-3)] dark:border-dls-border dark:text-dls-secondary">${this.parser.parse(tokens)}</blockquote>`
          : `<blockquote class="my-4 rounded-[12px] border-l border-dls-border bg-[var(--mw-gray-10)] py-[24px] px-4 italic text-muted-foreground dark:bg-[#191B1F]">${this.parser.parse(tokens)}</blockquote>`;
      },
      code({ text, lang }) {
        const inner = `<pre><code>${escapeHtml(text)}</code></pre>`;
        return buildCodeBlockHtml({
          lang,
          labels,
          innerHtml: inner,
          borderClass: "border-[var(--mw-gray-7)]",
          variant: options.typography,
        });
      },
      codespan({ text }) {
        // preview 深色：底 #2F3034；字色与正文同（dls-text），不单独加黑/加粗。
        const className =
          options.typography === "preview"
            ? "rounded-[4px] bg-[var(--mw-gray-10)] px-1.5 py-0.5 font-mono text-[13px] font-normal text-[var(--mw-gray-1)] dark:bg-[#2f3034] dark:text-dls-text"
            : "rounded-md bg-gray-2/70 px-1.5 py-0.5 font-mono text-sm text-foreground";
        return `<code class="${className}">${escapeHtml(text)}</code>`;
      },
      del({ raw, tokens }) {
        if (!raw.startsWith("~~")) {
          return escapeHtml(raw);
        }

        return `<del>${this.parser.parseInline(tokens)}</del>`;
      },
      strong({ tokens }) {
        const inner = this.parser.parseInline(tokens);
        if (options.typography === "preview") {
          return `<strong>${inner}</strong>`;
        }
        // chat：加粗正文用 Gray1（#121314），比普通正文（Gray2）更黑；暗色模式随变量切换。
        return `<strong class="text-[var(--mw-gray-1)]">${inner}</strong>`;
      },
      link({ href, title, tokens }) {
        const raw = safeHref(href, options.urlTransform);
        const isAnchor = raw.startsWith("#");
        // preview：`#…` 目录锚点走页内跳转——fragment 与标题 id 同 slug，不加 target=_blank。
        const resolved =
          isAnchor && options.typography === "preview" ? `#${slugifyHeading(raw.slice(1))}` : raw;
        const safe = escapeAttribute(resolved);
        const titleAttr = title ? ` title="${escapeAttribute(title)}"` : "";

        // preview：链接无下划线、hover 出下划线，色 #1890FF（高保真「链接与图片」）。
        const className =
          options.typography === "preview"
            ? "text-[var(--mw-brand)] transition-colors hover:underline dark:text-[var(--mw-brand-400)]"
            : "text-indigo-10 underline underline-offset-2 transition-colors hover:text-indigo-8";

        // preview 下只有「绝对外链」（http/https/mailto 原文）才加 target=_blank 外开；
        // `#` 锚点与相对链接（./x、x.md 等，经 urlTransform 解析成 case resource 或同源 URL）
        // 都不加 target，交由 preview 的 onClick 屏蔽跳转 / 页内滚动——相对链接加 target
        // 会触发 Electron 的 setWindowOpenHandler（localhost → 弹新窗口；其它协议 → openExternal
        // 拉起注册了该协议的客户端）。
        const isExternalLink = /^(https?:\/\/|mailto:)/i.test(href.trim());
        const isInPage = options.typography === "preview" && !isExternalLink;
        const targetAttr = isInPage ? "" : ' target="_blank" rel="noreferrer noopener"';

        return `<a href="${safe}"${titleAttr}${targetAttr} class="${className}">${this.parser.parseInline(tokens)}</a>`;
      },
      image({ href, title, text }) {
        const safe = escapeAttribute(safeHref(href, options.urlTransform));
        const titleAttr = title ? ` title="${escapeAttribute(title)}"` : "";

        if (options.typography === "preview") {
          // 高保真「链接与图片」：图片完整展示，不做 100px 折叠；hover 时在图片中间
          // 浮出源路径（#1890FF 带下划线）。
          return `<span class="group relative my-4 mx-auto block w-fit max-w-full overflow-hidden rounded-[8px]"><img src="${safe}" alt="${escapeAttribute(text)}"${titleAttr} loading="lazy" decoding="async" class="block h-auto max-w-full"><span class="pointer-events-none absolute inset-0 flex items-center justify-center bg-[var(--mw-surface)]/80 px-4 opacity-0 transition-opacity duration-200 group-hover:opacity-100 dark:bg-[var(--mw-surface)]/80"><span class="max-w-full break-all text-center text-[14px] leading-[22px] text-[var(--mw-brand)] underline dark:text-[var(--mw-brand-400)]">${escapeHtml(href)}</span></span></span>`;
        }

        if (options.imagePreview === false) {
          return `<img src="${safe}" alt="${escapeAttribute(text)}"${titleAttr} loading="lazy" decoding="async" class="my-4 max-w-full rounded-[18px] border border-dls-border/70">`;
        }

        return `<span data-openwork-image-preview="collapsed" class="relative my-4 inline-block max-w-full overflow-hidden rounded-lg border border-dls-border/70 align-top" style="max-height: ${MARKDOWN_IMAGE_PREVIEW_MAX_HEIGHT}px"><img src="${safe}" alt="${escapeAttribute(text)}"${titleAttr} loading="lazy" decoding="async" class="block h-auto max-w-full"><button type="button" data-openwork-image-toggle="" hidden class="absolute inset-x-0 bottom-0 flex justify-center bg-gradient-to-t from-background via-background/90 to-transparent pb-2 pt-8"><span data-openwork-image-toggle-label="" class="rounded-full border border-dls-border bg-background/95 px-3 py-1 text-xs font-medium text-foreground shadow-sm">Show full image</span></button></span>`;
      },
      table(token) {
        const header = token.header.map((cell) => this.tablecell({ ...cell, header: true })).join("");
        const body = token.rows.map((row) => this.tablerow({ text: row.map((cell) => this.tablecell(cell)).join("") })).join("");

        const inner = `<thead>${this.tablerow({ text: header })}</thead><tbody>${body}</tbody>`;
        const tableClass =
          options.typography === "preview"
            // 右侧工作台预览：深色表体统一 --mw-composer-shell（#2F3034），与卡片内底区分。
            ? "my-4 w-full border-collapse dark:bg-[var(--mw-composer-shell)]"
            : "w-full border-collapse bg-white text-[16px] leading-[24px] dark:bg-[#2F3034]";
        const tableHtml = `<table class="${tableClass}">${inner}</table>`;
        // chat：外框与圆角都画在 wrapper 上——table 的方形边框在圆角裁切处会断线出缺口；
        // overflow-hidden 让角落 cell 背景沿圆角裁齐。最右列/末行 cell 边框用任意变体
        // 去掉，避免与 wrapper 边框叠成 2px 双线。深色模式（MasterGo 699:37597）：
        // 外框 #191B1F，内部无分割线，纯色块——表头 #3A3B3F、数据行 #2F3034。
        // 外边距留在 wrapper（my-[16px]），避免画进圆角边框内侧。
        return options.typography === "preview"
          ? tableHtml
          : `<div class="my-[16px] overflow-hidden rounded-[8px] border border-[var(--mw-gray-7)] first:mt-0 last:mb-0 dark:border-[#191B1F] [&_td:last-child]:border-r-0 [&_th:last-child]:border-r-0 [&_tr:last-child_td]:border-b-0">${tableHtml}</div>`;
      },
      tablerow({ text }) {
        return `<tr>${text}</tr>`;
      },
      tablecell({ tokens, header, align }) {
        // preview：无边框表格，表头加粗 + #F5FAFF 底，行间 1px #E7EBF0 分割，单元格 16/24px 内边距。
        // 深色右侧栏：表头/数据行背景均 #2F3034（--mw-composer-shell）。
        const className =
          options.typography === "preview"
            ? header
              ? "px-6 py-4 text-left font-medium text-[var(--mw-gray-1)] border-b border-[var(--mw-gray-7)] bg-[var(--mw-brand-50)] dark:border-dls-border dark:bg-[var(--mw-composer-shell)] dark:text-dls-text dark:[&_code]:bg-transparent"
              : "px-6 py-4 align-top text-[14px] leading-[22px] text-[var(--mw-gray-2)] border-b border-[var(--mw-gray-7)] dark:border-dls-border dark:bg-[var(--mw-composer-shell)] dark:text-dls-secondary dark:[&_code]:bg-transparent"
            // chat：对齐 MasterGo 表格规范——表头灰底 medium 14px/22px，数据行 Gray2，
            // 行/列分割线统一 1px Gray7；外框与圆角由 table() 的 wrapper 提供。
            // 深色模式（MasterGo 699:37597）：表头 #3A3B3F 白字、数据行 #2F3034
            // 文字 #EFF3F8，分割线与外框同为 #3A3B3F。
            // 格内行内代码不再另铺底：深色 gray-2/70 叠在格底上会变成约 #202022。
            : header
              ? "px-6 py-3.5 text-left text-[14px] leading-[22px] font-medium text-[var(--mw-gray-1)] bg-[var(--mw-gray-10)] border-b border-r border-[var(--mw-gray-7)] dark:bg-[#3A3B3F] dark:text-white dark:border-[#3A3B3F] dark:[&_code]:bg-transparent"
              : "px-6 py-4 align-top text-[14px] leading-[22px] text-[var(--mw-gray-2)] border-b border-r border-[var(--mw-gray-7)] dark:text-[#EFF3F8] dark:border-[#3A3B3F] dark:[&_code]:bg-transparent";

        if (header) {
          return `<th${alignAttribute(align)} class="${className}">${this.parser.parseInline(tokens)}</th>`;
        }

        return `<td${alignAttribute(align)} class="${className}">${this.parser.parseInline(tokens)}</td>`;
      },
      hr() {
        const className =
          options.typography === "preview"
            ? "my-6 border-none h-px bg-[var(--mw-gray-7)] dark:bg-dls-border"
            : "my-6 border-none h-px bg-gray-4";
        return `<hr class="${className}">`;
      },
    },
  } satisfies ConstructorParameters<typeof Marked<string, string>>[0];
}

function createMarkdownParser(labels: CodeBlockLabels, options: MarkdownParserOptions) {
  const parser = new Marked(createBaseMarkedOptions(labels, options)).use(
    markedEmoji({
      emojis: emojiAliases,
      renderer: (token) => escapeHtml(token.emoji),
    }),
    INLINE_STYLE_EXTENSIONS,
  );
  // 数学公式只在 preview（工作台结果预览）启用：chat 走 DOMPurify sanitize 会剥掉
  // KaTeX 的定位 style，公式会碎；preview 用 drop 模式不经 sanitize，KaTeX HTML 完整保留。
  if (options.typography === "preview") parser.use(markedKatex(KATEX_OPTIONS));
  return parser;
}

function createHighlightedMarkdownParser(labels: CodeBlockLabels, options: MarkdownParserOptions) {
  const parser = new Marked({
    ...createBaseMarkedOptions(labels, options),
    async: true,
  }).use(
    markedEmoji({
      emojis: emojiAliases,
      renderer: (token) => escapeHtml(token.emoji),
    }),
    INLINE_STYLE_EXTENSIONS,
    markedShiki({
      async highlight(code, lang, props) {
        const language = parseShikiLanguage(lang);
        const meta = { __raw: props.join(" ") };
        const transformers = [
          transformerNotationDiff({ matchAlgorithm: "v3" }),
          transformerNotationHighlight({ matchAlgorithm: "v3" }),
          transformerNotationWordHighlight({ matchAlgorithm: "v3" }),
          transformerNotationFocus({ matchAlgorithm: "v3" }),
          transformerNotationErrorLevel({ matchAlgorithm: "v3" }),
          transformerMetaHighlight(),
          transformerMetaWordHighlight(),
        ];
        // 双主题：浅色内联生效，暗色经 --shiki-dark 变量切换（index.css）。
        // preview 浅色用高保真主题；暗色与 chat 共用 CHAT_CODE_THEME（#2F3034 深底可读）。
        const pre =
          options.typography === "preview"
            ? await codeToHtml(code, {
                lang: language,
                meta,
                themes: { light: PREVIEW_HIFI_THEME, dark: CHAT_CODE_THEME },
                defaultColor: "light",
                transformers,
              })
            : await codeToHtml(code, {
                lang: language,
                meta,
                themes: { light: "github-light", dark: CHAT_CODE_THEME },
                defaultColor: "light",
                transformers,
              });
        const html = buildCodeBlockHtml({
          lang,
          labels,
          innerHtml: pre,
          borderClass: "border-[var(--mw-gray-7)]",
          variant: options.typography,
        });
        // drop 模式：高亮产物登记进 html 门——marked-shiki 会把它改写成 html
        // token 经渲染门放行。sanitize 模式直接返回，由 DOMPurify 兜底。
        return options.htmlGate ? options.htmlGate.register(html) : html;
      },
    }),
  );
  if (options.typography === "preview") parser.use(markedKatex(KATEX_OPTIONS));
  return parser;
}

type MarkdownBlockInnerProps = {
  className?: string;
  text: string;
  streaming?: boolean;
  highlightQuery?: string;
  /** href 解析钩子（工作台 .md 预览的相对路径解析），见 safe-href.ts。 */
  urlTransform?: MarkdownUrlTransform;
  /** 裸 HTML 处理策略，默认 "sanitize"；半可信工作区文件预览用 "drop"。 */
  htmlMode?: MarkdownHtmlMode;
  /** 图片渲染为 100px 折叠预览卡（默认 true）；false 退化为裸 <img>。 */
  imagePreview?: boolean;
  /** 排版变体，默认 "chat"（聊天气泡）；工作台结果预览传 "preview" 走高保真排版。 */
  typography?: MarkdownTypography;
} & Omit<
  React.ComponentProps<typeof motion.div>,
  "ref" | "className" | "children" | "dangerouslySetInnerHTML"
>;

function MarkdownBlockInner({
  className,
  text,
  streaming,
  highlightQuery,
  urlTransform,
  htmlMode = "sanitize",
  imagePreview = true,
  typography = "chat",
  ...props
}: MarkdownBlockInnerProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  // `t()` reads a module-level locale value (not a hook), so we must subscribe
  // to LOCALE_CHANGE_EVENT ourselves to rebuild labels (and thus the parsers)
  // when the user switches language.
  const [, forceRerender] = useState(0);
  useEffect(() => {
    const handler = () => forceRerender((n) => n + 1);
    window.addEventListener(LOCALE_CHANGE_EVENT, handler);
    return () => window.removeEventListener(LOCALE_CHANGE_EVENT, handler);
  }, []);
  const loc = currentLocale();
  const labels = useMemo<CodeBlockLabels>(
    () => ({
      copy: t("config.copy"),
      copied: t("config.copied"),
      expand: t("sidebar.expand"),
      collapse: t("sidebar.collapse"),
      code: t("markdown.code"),
    }),
    [loc],
  );
  const parserOptions = useMemo<MarkdownParserOptions>(
    () => ({
      urlTransform,
      htmlGate: htmlMode === "drop" ? createInternalHtmlGate() : undefined,
      imagePreview,
      typography,
    }),
    [urlTransform, htmlMode, imagePreview, typography],
  );
  const parser = useMemo(() => createMarkdownParser(labels, parserOptions), [labels, parserOptions]);
  const highlightedParser = useMemo(
    () => createHighlightedMarkdownParser(labels, parserOptions),
    [labels, parserOptions],
  );
  const syncHtml = useMemo(() => {
    if (!text.trim()) {
      return "";
    }
    const html = parser.parse(text, { async: false });
    return htmlMode === "sanitize" ? sanitizeMarkdownHtml(html) : html;
  }, [parser, text, htmlMode]);
  const [highlightedHtml, setHighlightedHtml] = useState<{ text: string; html: string } | null>(null);

  useEffect(() => {
    if (streaming || !hasFencedCodeBlock(text)) {
      setHighlightedHtml(null);
      return;
    }

    let cancelled = false;
    void highlightedParser.parse(text, { async: true }).then((html) => {
      const output = htmlMode === "sanitize" ? sanitizeMarkdownHtml(html) : html;

      if (!cancelled && output.trim()) {
        setHighlightedHtml({ text, html: output });
      }
    }).catch(() => {
      if (!cancelled) {
        setHighlightedHtml(null);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [highlightedParser, streaming, text, htmlMode]);

  const html = !streaming && highlightedHtml?.text === text ? highlightedHtml.html : syncHtml;

  useEffect(() => {
    const root = rootRef.current;

    if (!root) {
      return;
    }

    queueMicrotask(() => {
      if (!rootRef.current || rootRef.current !== root) {
        return;
      }

      applyTextHighlights(root, highlightQuery ?? "");
    });
  }, [html, highlightQuery]);

  useEffect(() => {
    if (!imagePreview) return;

    const root = rootRef.current;
    if (!root) return;

    const sync = () => syncMarkdownImagePreviews(root);

    sync();

    const handleLoad = (event: Event) => {
      if (event.target instanceof HTMLImageElement) sync();
    };

    const handleClick = (event: MouseEvent) => {
      if (!(event.target instanceof Element)) return;

      const button = event.target.closest("[data-openwork-image-toggle]");
      if (!(button instanceof HTMLButtonElement)) return;

      const preview = button.closest("[data-openwork-image-preview]");
      if (!(preview instanceof HTMLElement)) return;

      preview.dataset.openworkImagePreview = preview.dataset.openworkImagePreview === "expanded"
        ? "collapsed"
        : "expanded";
      sync();
    };

    root.addEventListener("load", handleLoad, true);
    root.addEventListener("click", handleClick);

    if (globalThis.ResizeObserver === undefined) {
      return () => {
        root.removeEventListener("load", handleLoad, true);
        root.removeEventListener("click", handleClick);
      };
    }

    const observer = new ResizeObserver(sync);
    observer.observe(root);

    return () => {
      observer.disconnect();
      root.removeEventListener("load", handleLoad, true);
      root.removeEventListener("click", handleClick);
    };
  }, [html, imagePreview]);

  // Event-delegated copy / collapse handlers for code blocks. The root element
  // is stable; handlers are re-bound on every HTML update.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    return attachCodeBlockInteractions(root);
  }, [html]);

  if (!html) {
    return null;
  }

  return (
    <motion.div
      ref={rootRef}
      className={cn(
        "markdown-content max-w-none text-foreground",
        typography === "chat" && "dark:text-[#EFF3F8]",
        typography === "preview" && "markdown-content--preview",
        className,
      )}
      dangerouslySetInnerHTML={{ __html: html }}
      {...props}
    />
  );
}

/**
 * Memoize so a message block that has already been rendered — the usual
 * case for every assistant bubble above the currently-streaming one —
 * doesn't re-parse its markdown on every token. Only re-renders when its
 * own text / streaming / highlightQuery props change.
 */
export const MarkdownBlock = memo(MarkdownBlockInner);
MarkdownBlock.displayName = "MarkdownBlock";
