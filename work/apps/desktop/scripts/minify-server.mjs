#!/usr/bin/env node
/**
 * JS 树 L1 压缩（去注释 / 压空白 / 短局部名）。
 *
 * 逐文件转译，不 bundle：server 与 Electron 主进程都依赖相对路径、import.meta、
 * fixtures 和动态 import，合并模块会破坏这些约定。字符串、导出名、文件名保持不变。
 *
 * 用法：
 *   node minify-server.mjs <dist-dir>
 */
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const BUN = process.platform === "win32" ? "bun.exe" : "bun";

function isServerSkipped(relativePath) {
  return (
    relativePath.includes("mobilecoder-plugins/")
    || relativePath.endsWith(".test.js")
  );
}

export function listFiles(root, extensions, skip) {
  return readdirSync(root, { recursive: true })
    .filter((entry) => typeof entry === "string")
    .map((entry) => entry.split("\\").join("/"))
    .filter((entry) => extensions.some((extension) => entry.endsWith(extension)))
    .filter((entry) => !skip(entry))
    .sort();
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 只给「压缩前源码里真实存在的 JSON import」补 attribute。
 *
 * Bun 的 --no-bundle --minify 会删掉 `with { type: "json" }`，Node 22+ 又会拒绝
 * 没有 attribute 的 JSON import。这里先收集真实 import 的 specifier，再只对这些
 * specifier 替换，避免把错误文案里的 `from "./x.json"` 误改成 import 语法。
 */
function patchJsonImportAttributes(source, output) {
  const specifiers = new Set();
  const importPattern = /(?:^|[;}])\s*(?:import|export)\s+[^;]*?\bfrom\s*(["'])((?:[^"'\\]|\\.)*\.json)\1/gm;
  for (const match of source.matchAll(importPattern)) {
    specifiers.add(match[2]);
  }

  let patched = output;
  for (const specifier of specifiers) {
    const quoted = `"${specifier}"`;
    // 只匹配语句起始的 import/export，避免命中字符串里的 `import x from "./x.json"`。
    const pattern = new RegExp(
      `(^|[;}\\n])(\\s*(?:import|export)\\b[^;]*?\\bfrom\\s*)${escapeRegExp(quoted)}(?!\\s*with\\b)`,
      "g",
    );
    patched = patched.replace(pattern, `$1$2${quoted} with { type: "json" }`);
  }
  return patched;
}

/**
 * @param {string} rootDir
 * @param {{
 *   extensions?: string[],
 *   skip?: (relativePath: string) => boolean,
 *   formatFor?: (relativePath: string) => "esm" | "cjs",
 * }} [options]
 * @returns {{ files: number, bytesBefore: number, bytesAfter: number }}
 */
export function minifyJsTree(rootDir, options = {}) {
  const {
    extensions = [".js"],
    skip = () => false,
    formatFor = () => "esm",
  } = options;
  const root = resolve(rootDir);
  const files = listFiles(root, extensions, skip);
  if (files.length === 0) {
    throw new Error(`没有找到可压缩的 JS 产物: ${root}`);
  }

  let bytesBefore = 0;
  let bytesAfter = 0;
  for (const relativePath of files) {
    const filePath = join(root, relativePath);
    const source = readFileSync(filePath, "utf8");
    bytesBefore += Buffer.byteLength(source);

    const result = spawnSync(
      BUN,
      [
        "build",
        filePath,
        "--no-bundle",
        "--minify",
        "--target=node",
        `--format=${formatFor(relativePath)}`,
        "--keep-names",
      ],
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    );
    if (result.error) {
      throw new Error(`压缩 ${relativePath} 失败: ${result.error.message}`);
    }
    if (result.status !== 0) {
      throw new Error(`压缩 ${relativePath} 失败:\n${result.stderr || result.stdout}`);
    }
    if (!result.stdout.trim()) {
      // 只有注释/空白的文件压缩后就是空文件，属于正常结果；有代码却输出空才是失败。
      const withoutComments = source
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/\/\/[^\n]*/g, "");
      if (withoutComments.trim()) {
        throw new Error(`压缩 ${relativePath} 得到空输出`);
      }
    }
    // Bun 的 --no-bundle --minify 会把 JSON import 的 `with { type: "json" }`
    // 一起删掉；Node 22+ 对 JSON import 强制要求该 attribute，必须补回。
    const output = patchJsonImportAttributes(source, result.stdout);
    writeFileSync(filePath, output, "utf8");
    bytesAfter += Buffer.byteLength(output);
  }

  for (const relativePath of files) {
    const check = spawnSync(process.execPath, ["--check", join(root, relativePath)], { encoding: "utf8" });
    if (check.status !== 0) {
      throw new Error(`压缩后语法检查失败 ${relativePath}:\n${check.stderr}`);
    }
  }

  return { files: files.length, bytesBefore, bytesAfter };
}

export function minifyServerDist(distDir) {
  return minifyJsTree(distDir, {
    extensions: [".js"],
    skip: isServerSkipped,
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const target = process.argv[2];
  if (!target) {
    console.error("用法: node minify-server.mjs <dist-dir>");
    process.exit(2);
  }
  const result = minifyServerDist(target);
  const mb = (bytes) => (bytes / 1024 / 1024).toFixed(1);
  console.log(
    `[minify-server] ${result.files} files: ${mb(result.bytesBefore)} MB -> ${mb(result.bytesAfter)} MB`,
  );
}
