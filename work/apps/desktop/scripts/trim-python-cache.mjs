#!/usr/bin/env node
// 清理 Python 载荷里的字节码缓存：__pycache__ 目录与散落的 *.pyc / *.pyo。
//
// 这些是构建期调用内置解释器（依赖校验、解析冒烟）产生的中间物，运行时会在用户目录
// 按 PYTHONPYCACHEPREFIX 重新生成；删掉不影响任何业务调用，也不动 Python 自身的库文件。
//
// 用法: node trim-python-cache.mjs [--dir <python 目录>]
//   默认 <仓库>/apps/desktop/resources/sidecars/python
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const dirIndex = args.indexOf("--dir");
const target = resolve(
  dirIndex >= 0 && args[dirIndex + 1]
    ? args[dirIndex + 1]
    : join(dirname(fileURLToPath(import.meta.url)), "..", "resources", "sidecars", "python"),
);

if (!existsSync(target)) {
  console.log(`[trim-python-cache] 跳过：${target} 不存在`);
  process.exit(0);
}

let removedDirs = 0;
let removedFiles = 0;
let freedBytes = 0;
const failures = [];

function sizeOf(dir) {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    try {
      if (entry.isDirectory()) total += sizeOf(full);
      else if (entry.isFile()) total += statSync(full).size;
    } catch {
      // 单文件读不到就跳过，不影响整体清理
    }
  }
  return total;
}

function walk(dir) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "__pycache__") {
        try {
          freedBytes += sizeOf(full);
          rmSync(full, { recursive: true, force: true });
          removedDirs++;
        } catch (error) {
          failures.push(`${full}: ${error.message}`);
        }
        continue;
      }
      walk(full);
      continue;
    }
    if (entry.isFile() && (entry.name.endsWith(".pyc") || entry.name.endsWith(".pyo"))) {
      try {
        freedBytes += statSync(full).size;
        rmSync(full, { force: true });
        removedFiles++;
      } catch (error) {
        failures.push(`${full}: ${error.message}`);
      }
    }
  }
}

walk(target);
console.log(
  `[trim-python-cache] ${target}：删除 ${removedDirs} 个 __pycache__ 目录、${removedFiles} 个 .pyc/.pyo，释放 ${(freedBytes / 1048576).toFixed(1)} MB`,
);
if (failures.length > 0) {
  console.warn(`[trim-python-cache] ${failures.length} 项删除失败，前两条：${failures.slice(0, 2).join("；")}`);
}
