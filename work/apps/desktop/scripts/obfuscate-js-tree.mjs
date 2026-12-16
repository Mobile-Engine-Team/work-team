/**
 * L2：对已 minify 的 JS 树做字符串数组 + 标识符重命名。
 *
 * 只做低强度混淆：
 * - 字符串数组 + base64，阈值 0.5；
 * - 十六进制局部标识符；
 * - 不做控制流平坦化、死代码、自校验、反调试。
 *
 * 不做 bundle，保持模块边界与相对路径；每处理完一个文件都跑 node --check。
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

import { obfuscateSeedNumber } from "./obfuscate-config.mjs";
import { listFiles } from "./minify-server.mjs";

const require = createRequire(import.meta.url);

let JavaScriptObfuscator;

function getObfuscator() {
  // 只有真正执行 L2 时才加载这个构建期依赖；off/l1 不碰它。
  JavaScriptObfuscator ??= require("javascript-obfuscator");
  return JavaScriptObfuscator;
}

const BASE_OPTIONS = {
  compact: true,
  controlFlowFlattening: false,
  deadCodeInjection: false,
  debugProtection: false,
  disableConsoleOutput: false,
  identifierNamesGenerator: "hexadecimal",
  identifiersPrefix: "mw_",
  renameGlobals: false,
  selfDefending: false,
  splitStrings: false,
  stringArray: true,
  stringArrayEncoding: ["base64"],
  stringArrayRotate: true,
  stringArrayShuffle: true,
  stringArrayThreshold: 0.5,
  sourceMap: false,
  target: "node",
  seed: obfuscateSeedNumber(),
};

/**
 * @param {string} rootDir
 * @param {{
 *   extensions?: string[],
 *   skip?: (relativePath: string) => boolean,
 * }} [options]
 * @returns {{ files: number, bytesBefore: number, bytesAfter: number }}
 */
export function obfuscateJsTree(rootDir, options = {}) {
  const { extensions = [".js"], skip = () => false } = options;
  const root = resolve(rootDir);
  const files = listFiles(root, extensions, skip);
  if (files.length === 0) {
    throw new Error(`没有找到可混淆的 JS 产物: ${root}`);
  }

  let bytesBefore = 0;
  let bytesAfter = 0;
  const obfuscator = getObfuscator();
  for (const relativePath of files) {
    const filePath = join(root, relativePath);
    const source = readFileSync(filePath, "utf8");
    bytesBefore += Buffer.byteLength(source);
    if (!source.trim()) {
      // L1 会把「只有注释」的模块压成空文件，保持空文件即可。
      continue;
    }

    const result = obfuscator.obfuscate(source, {
      ...BASE_OPTIONS,
      sourceType: relativePath.endsWith(".cjs") ? "script" : "module",
    });
    const output = result.getObfuscatedCode();
    if (!output.trim()) {
      throw new Error(`混淆 ${relativePath} 得到空输出`);
    }
    writeFileSync(filePath, output, "utf8");
    bytesAfter += Buffer.byteLength(output);
  }

  for (const relativePath of files) {
    const check = spawnSync(process.execPath, ["--check", join(root, relativePath)], { encoding: "utf8" });
    if (check.status !== 0) {
      throw new Error(`混淆后语法检查失败 ${relativePath}:\n${check.stderr}`);
    }
  }

  return { files: files.length, bytesBefore, bytesAfter };
}
