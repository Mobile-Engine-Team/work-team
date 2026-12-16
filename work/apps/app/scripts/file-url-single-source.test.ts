import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

// file:// URL 构造的单一来源守卫。
//
// 历史上 draftToParts 用裸模板 `file://` + absolute 拼 URL，Windows 下保留反斜杠、
// 中文/空格不编码，server 端 fileURLToPath 解析失败。现在所有 file:// URL 必须经由
// prompt-file-parts.ts 的 toFileUrl 构造；本测试扫描 src/ 与 scripts/，任何绕过
// toFileUrl 自行拼 file:// 的新代码都会在这里失败。
//
// 注意：匹配的是「URL 构造」模式（模板插值/字符串相加），注释里提到 file:// 不会命中。

const APP_ROOT = join(import.meta.dir, "..");

/** 唯一允许自行拼 file:// 的文件——toFileUrl 本体。 */
const ALLOWLIST = new Set(["src/react-app/domains/session/sync/prompt-file-parts.ts"]);

const CONSTRUCTION_PATTERNS = [
  /`file:\/\/\$\{/, // 模板插值形式
  /["']file:\/\/["']\s*\+/, // 字符串在前做加法
  /\+\s*["']file:\/\/["']/, // 字符串在后做加法
];

function collectFiles(dir: string, extensions: string[]): string[] {
  const entries = readdirSync(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && extensions.some((ext) => entry.name.endsWith(ext)))
    .map((entry) => join(entry.parentPath, entry.name));
}

describe("file:// URL 构造单一来源(toFileUrl)", () => {
  test("src/ 与 scripts/ 内不存在绕过 toFileUrl 的 file:// 拼接", () => {
    const files = [
      ...collectFiles(join(APP_ROOT, "src"), [".ts", ".tsx"]),
      ...collectFiles(join(APP_ROOT, "scripts"), [".ts", ".mts", ".mjs"]),
    ];

    const offenders: string[] = [];
    for (const file of files) {
      const rel = relative(APP_ROOT, file);
      if (ALLOWLIST.has(rel)) continue;
      const content = readFileSync(file, "utf8");
      if (CONSTRUCTION_PATTERNS.some((pattern) => pattern.test(content))) {
        offenders.push(rel);
      }
    }

    expect(
      offenders,
      `这些文件绕过了 toFileUrl 自行拼 file:// URL，请改用 prompt-file-parts.ts 的 toFileUrl:\n${offenders.join("\n")}`,
    ).toEqual([]);
  });
});
