import { parse, stringify } from "yaml";

// frontmatter 块正则与 desktop 导入预检共用同一事实来源（skill-metadata 包）；
// commands 等非技能文件也走这里，因为 --- 块语法一致。
import { SKILL_FRONTMATTER_PATTERN } from "@openwork/types/skill-metadata";

export function parseFrontmatter(content: string): { data: Record<string, unknown>; body: string } {
  const match = content.match(SKILL_FRONTMATTER_PATTERN);
  if (!match) {
    return { data: {}, body: content };
  }
  const raw = match[1] ?? "";
  const data = (parse(raw) as Record<string, unknown>) ?? {};
  const body = content.slice(match[0].length);
  return { data, body };
}

export function buildFrontmatter(data: Record<string, unknown>): string {
  const yaml = stringify(data).trimEnd();
  return `---\n${yaml}\n---\n`;
}
