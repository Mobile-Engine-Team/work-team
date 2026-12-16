import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");

// 用仓库自带的 yaml 解析器读 electron-builder.yml，避免手写正则解析配置。
const yaml = createRequire(import.meta.url)("yaml");

const DESKTOP_DIR = join(repoRoot, "apps/desktop");
const MOBILEWORK_DIR = join(DESKTOP_DIR, "electron/mobilework");

// 相对 import（含 ../ 与子目录）；裸包名单独用 BARE_IMPORT_RE 检查。
const RELATIVE_IMPORT_RE = /from\s+"(\.{1,2}\/[^"]+\.mjs)"/g;
const BARE_IMPORT_RE = /from\s+"(@[a-z0-9-]+\/[^"]+|(?!\.)[a-z0-9-][^":]*)"/g;

/** asarUnpack 的 glob（只用到 `*` 通配）转成正则。 */
function globToRegExp(pattern) {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*");
  return new RegExp(`^${escaped}$`);
}

/** 被解包条目里、指向 electron/mobilework 下 .mjs 的精确条目（允许子目录）。 */
function seedFiles(asarUnpack) {
  const seeds = new Set();
  for (const entry of asarUnpack) {
    if (entry.includes("*")) continue;
    const match = /^electron\/mobilework\/(.+\.mjs)$/.exec(entry);
    if (match) seeds.add(match[1]);
  }
  return seeds;
}

/** 顺着相对 import 求「必须一起被解包」的闭包；同时收集闭包内的裸包 import。 */
function importClosure(seeds) {
  const seen = new Set();
  const bare = new Map();
  const queue = [...seeds];
  while (queue.length > 0) {
    const name = seedName(queue.pop());
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const file = join(MOBILEWORK_DIR, name);
    if (!existsSync(file)) continue;
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(RELATIVE_IMPORT_RE)) {
      queue.push(posix.normalize(posix.join(posix.dirname(name), match[1])));
    }
    for (const match of source.matchAll(BARE_IMPORT_RE)) {
      if (!bare.has(match[1])) bare.set(match[1], new Set());
      bare.get(match[1]).add(name);
    }
  }
  return { closure: seen, bare };
}

/** 归一化：去掉 ./ 前缀与重复斜杠。 */
function seedName(value) {
  if (typeof value !== "string") return null;
  const normalized = posix.normalize(value.replace(/^\.\//, ""));
  return normalized.startsWith("..") ? null : normalized;
}

describe("asarUnpack 覆盖解压 worker 的完整 import 闭包", () => {
  const configPath = join(DESKTOP_DIR, "electron-builder.yml");
  const config = yaml.parse(readFileSync(configPath, "utf8"));
  const asarUnpack = Array.isArray(config.asarUnpack) ? config.asarUnpack : [];
  const patterns = asarUnpack.map(globToRegExp);
  const isCovered = (name) => patterns.some((re) => re.test(`electron/mobilework/${name}`));

  it("worker 本体在解包清单里", () => {
    assert.equal(
      isCovered("extract-archives-worker.mjs"),
      true,
      "首启解压 worker 由 ELECTRON_RUN_AS_NODE 拉起，读不了 asar，必须解包",
    );
  });

  it("worker 的每个传递依赖都被解包覆盖（漏一个 worker 就起不来）", () => {
    const seeds = seedFiles(asarUnpack);
    assert.ok(seeds.size > 0, "asarUnpack 里应至少有一个 electron/mobilework/*.mjs 精确条目");

    const { closure } = importClosure(seeds);
    assert.ok(closure.size >= seeds.size);

    const missing = [...closure].filter((name) => !isCovered(name)).sort();
    assert.deepEqual(
      missing,
      [],
      `这些模块被解包文件直接/间接 import，但不在 asarUnpack 里：${missing.join(", ")}`,
    );
  });

  it("worker 闭包里不允许 import 裸包（它们只存在于 asar 内，纯 Node 解析不到）", () => {
    const seeds = seedFiles(asarUnpack);
    const { bare } = importClosure(seeds);
    // node: 内置模块不受影响；其余裸包（含 @openwork/*）一律不允许。
    const offenders = [...bare.entries()]
      .filter(([specifier]) => !specifier.startsWith("node:"))
      .map(([specifier, files]) => `${specifier} ← ${[...files].sort().join(", ")}`)
      .sort();
    assert.deepEqual(
      offenders,
      [],
      `解压 worker 在 asar 外运行，import 这些裸包会以 ERR_MODULE_NOT_FOUND 退出：\n${offenders.join("\n")}`,
    );
  });
});
