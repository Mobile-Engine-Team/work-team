import createDOMPurify from "dompurify";

/**
 * markdown 渲染输出的 DOMPurify 净化（htmlMode: "sanitize" 路径）。
 *
 * 收紧点（相对最初直接 `DOMPurify.sanitize(html)` 的配置）：
 * 1. `form/select/textarea/iframe/object/embed` 禁出——LLM 输出可注入钓鱼表单，
 *    默认白名单是放行 form/input 的。`input/button/svg` 保留：任务清单 checkbox、
 *    代码块复制/折叠按钮、图片折叠按钮与代码块 SVG 图标都是内部渲染产物；没有
 *    form 包裹时 input/button 无法提交，on* 事件处理器一律被剥除。
 * 2. `style` 不做属性级放行，改由 `uponSanitizeAttribute` 钩子做声明级二次校验
 *    （见 `sanitizeStyleAttribute`）——裸 HTML 的 `style="position:fixed;inset:0"`
 *    可全屏覆盖点击劫持。
 */

/**
 * style 声明白名单（属性 + 值形态正则）。只覆盖内部渲染实际用到的声明：
 * - shiki 高亮产物：color / background-color / font-style / font-weight / text-decoration
 * - 代码块（code-block.ts）：display（折叠图标显隐）、max-height（滚动上限）
 * - 图片折叠卡：max-height
 * - 表格对齐（alignAttribute）：text-align
 * 值形态为正则白名单而非黑名单，`url(`/`expression`/`position` 等天然无法通过。
 */
const ALLOWED_STYLE_DECLARATIONS: ReadonlyArray<readonly [property: string, valuePattern: RegExp]> = [
  ["color", /^(#[0-9a-f]{3,8}|rgba?\([0-9\s.,%]*\)|hsla?\([0-9\s.,%]*\)|[a-z]+)$/i],
  // shiki 双主题（chat 代码块）：暗色 token 色挂在 span 的自定义属性上，
  // 由 .dark 规则切换（见 code-block.ts bodyClass）。值只允许 hex 字面量。
  ["--shiki-dark", /^#[0-9a-f]{3,8}$/i],
  ["background-color", /^(#[0-9a-f]{3,8}|rgba?\([0-9\s.,%]*\)|hsla?\([0-9\s.,%]*\)|[a-z]+)$/i],
  ["font-style", /^(normal|italic|oblique)$/],
  ["font-weight", /^(normal|bold|bolder|lighter|[1-9]00)$/],
  ["text-decoration", /^[a-z ]+$/],
  ["text-decoration-line", /^[a-z ]+$/],
  ["text-align", /^(left|right|center|start|end|justify)$/],
  ["display", /^(none|block|inline|inline-block|flex|inline-flex)$/],
  ["max-height", /^[0-9]+(\.[0-9]+)?(px|em|rem)$/],
];

/**
 * 对 style 属性值做声明级二次校验：逐条解析 `prop: value`，仅保留白名单属性
 * 且值形态合法的声明，其余丢弃。全部不合法时返回空串。
 */
export function sanitizeStyleAttribute(value: string): string {
  const kept: string[] = [];
  for (const declaration of value.split(";")) {
    const colon = declaration.indexOf(":");
    if (colon <= 0) continue;
    const property = declaration.slice(0, colon).trim().toLowerCase();
    const raw = declaration.slice(colon + 1).trim();
    const rule = ALLOWED_STYLE_DECLARATIONS.find(([name]) => name === property);
    if (rule && rule[1].test(raw)) kept.push(`${property}: ${raw}`);
  }
  return kept.join("; ");
}

// DOMPurify 实例按需创建并绑定调用时的全局 window：
// - 本模块无副作用（不在 import 时注册钩子）——bun 测试/SSR 会在无 window 的
//   环境下 import 本模块（如 scripts/file-preview.test.ts 的 renderToStaticMarkup），
//   此时 dompurify 默认导出是不完整实例（无 addHook/sanitize）。
// - 按 window 身份缓存：生产单 window 只建一次；测试换 window（happy-dom）自动重建。
let cachedWindow: unknown;
let cachedPurify: ReturnType<typeof createDOMPurify> | null = null;

function getDOMPurify(): ReturnType<typeof createDOMPurify> | null {
  if (typeof window === "undefined") return null;
  if (!cachedPurify || cachedWindow !== window) {
    const purify = createDOMPurify(window);
    if (purify.isSupported) {
      // style 属性一律经 sanitizeStyleAttribute 声明级二次校验后再写入。
      purify.addHook("uponSanitizeAttribute", (_node, data) => {
        if (data.attrName !== "style") return;
        data.attrValue = sanitizeStyleAttribute(data.attrValue);
      });
    }
    cachedWindow = window;
    cachedPurify = purify;
  }
  return cachedPurify;
}

export function sanitizeMarkdownHtml(value: string): string {
  const purify = getDOMPurify();
  // 非 DOM 环境（bun SSR 测试）无解析能力，与 DOMPurify 缺省行为一致原样返回；
  // 生产渲染路径（Electron/web）必有 window，不会走到这里。
  if (!purify || !purify.isSupported) return value;
  return purify.sanitize(value, {
    // html+svg 两个 profile 起步（mathml 不入 profile 即禁出）；svg 是代码块
    // 复制/折叠图标的内部依赖，DOMPurify 会正常剥除其中的 script/事件/xlink。
    USE_PROFILES: { html: true, svg: true },
    FORBID_TAGS: ["form", "select", "textarea", "iframe", "object", "embed"],
    ADD_ATTR: [
      "checked",
      "class",
      "data-mw-code-copy",
      "data-mw-code-copy-done",
      "data-mw-code-copy-original",
      "data-mw-code-copy-text",
      "data-mw-code-toggle",
      "data-mw-code-toggle-collapse",
      "data-mw-code-toggle-expand",
      "data-mw-code-toggle-icon-down",
      "data-mw-code-toggle-icon-up",
      "data-mw-code-toggle-text",
      "data-mw-codeblock",
      "data-mw-code-body",
      "data-openwork-image-preview",
      "data-openwork-image-toggle",
      "data-openwork-image-toggle-label",
      "data-openwork-shiki",
      "decoding",
      "disabled",
      "hidden",
      "loading",
      "rel",
      "start",
      "target",
    ],
  });
}
