import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import {
  decodeOpencodeDirectoryHeader,
  encodeOpencodeDirectoryHeader,
} from "@openwork/mobilework-paths/directory-identity";

/**
 * `x-opencode-directory` 的编解码守卫。
 *
 * 为什么需要：这个头值有两个**静默致命**的坑，且都已经在真机出过事故——
 * 1. 非 ASCII 原样上头：fetch 构造 Headers 时抛 `Cannot convert argument to a ByteString`，
 *    请求根本发不出去（2026-09-28 Linux `/media/Admin/数据盘1/2、mobilework/...` 实例初始化
 *    358 次全失败）；
 * 2. 反斜杠原样上头：HTTP 传输把它剥掉，引擎的 `absolute()` 判 "Path is not absolute"。
 *
 * 两处都需要「编码」，因此实现只能有一份（`@openwork/mobilework-paths/directory-identity`）。
 * 本测试既守实现存在，也守调用点不再各写一套。
 */

const srcRoot = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(srcRoot, "..", "..", "..");

function collectSourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      files.push(...collectSourceFiles(full));
      continue;
    }
    if (!/\.(ts|tsx|mjs)$/.test(entry) || /\.test\.(ts|tsx|mjs)$/.test(entry)) continue;
    files.push(full);
  }
  return files;
}

describe("x-opencode-directory 编解码守卫", () => {
  const serverFiles = collectSourceFiles(srcRoot);
  const appFiles = collectSourceFiles(join(repoRoot, "apps", "app", "src"));

  test("扫描到服务端与渲染层源码", () => {
    expect(serverFiles.length).toBeGreaterThan(50);
    expect(appFiles.length).toBeGreaterThan(50);
  });

  test("所有设置该头的位置都过共享编码器（不得原样塞目录）", () => {
    const offenders: string[] = [];
    for (const file of [...serverFiles, ...appFiles]) {
      const source = readFileSync(file, "utf8");
      const lines = source.split("\n");
      // 先收集「从编码器出来的变量名」，再校验每个赋值点：允许
      // `headers.set("x-opencode-directory", encodeOpencodeDirectoryHeader(dir))`
      // 与 `const header = encodeOpencodeDirectoryHeader(dir); …set(…, header)` 两种写法。
      const encodedVariables = new Set<string>();
      for (const line of lines) {
        const match = line.match(/(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*encodeOpencodeDirectoryHeader\(/);
        if (match) encodedVariables.add(match[1]);
      }
      for (const line of lines) {
        if (!/["']x-opencode-directory["']\s*,/.test(line)) continue;
        // 只关心「往 Headers 里写值」的行；读（headers.get）与文档注释不在此列。
        if (!/\.set\(|\[["']x-opencode-directory["']\]\s*=/.test(line)) continue;
        if (/encodeOpencodeDirectoryHeader\(/.test(line)) continue;
        const value = line.slice(line.indexOf(",") + 1);
        if ([...encodedVariables].some(name => new RegExp(`\\b${name}\\b`).test(value))) continue;
        offenders.push(`${relative(repoRoot, file)}: ${line.trim()}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  test("所有解码该头的位置都过共享解码器（裸 decodeURIComponent 会因半截转义序列抛错）", () => {
    const offenders: string[] = [];
    for (const file of [...serverFiles, ...appFiles]) {
      const source = readFileSync(file, "utf8");
      const lines = source.split("\n");
      for (const [index, line] of lines.entries()) {
        if (!/decodeURIComponent\(/.test(line)) continue;
        // 只查「解码目录头」的那一行：同一行里出现 header 变量或相邻行取了这个头。
        const window = [lines[index - 1] ?? "", line, lines[index + 1] ?? ""].join("\n");
        if (!/x-opencode-directory|directoryHeader|DirectoryHeader/.test(window)) continue;
        if (/decodeOpencodeDirectoryHeader\(/.test(line)) continue;
        offenders.push(`${relative(repoRoot, file)}: ${line.trim()}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  test("共享实现可用且编解码互为逆运算", () => {
    const directory = "/media/Admin/数据盘1/2、mobilework/zidonghua";
    const header = encodeOpencodeDirectoryHeader(directory);
    expect(decodeOpencodeDirectoryHeader(header)).toBe(directory);
    expect(new Headers({ "x-opencode-directory": header }).get("x-opencode-directory")).toBe(header);
  });
});
