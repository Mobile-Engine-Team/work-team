export type MarkdownUrlTransform = (href: string) => string;

/**
 * Markdown 链接/图片只允许 http/https/mailto、锚点与相对路径，其余降级为 "#"。
 * 两份 marked 渲染器合一后的唯一实现（原 surface/components 各有一份）。
 */
export function safeHref(href: string, urlTransform?: MarkdownUrlTransform): string {
  const trimmed = (urlTransform ? urlTransform(href) : href).trim();
  if (!trimmed) return "#";
  if (trimmed.startsWith("#") || trimmed.startsWith("/") || trimmed.startsWith("./") || trimmed.startsWith("../")) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (["http:", "https:", "mailto:"].includes(parsed.protocol)) return trimmed;
  } catch {
    return "#";
  }
  return "#";
}
