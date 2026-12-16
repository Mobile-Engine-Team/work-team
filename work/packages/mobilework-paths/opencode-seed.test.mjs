import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, lstatSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  ensureOpencodePluginSeed,
  resolveOpencodePluginSeedDir,
} from "./opencode-seed.mjs";

async function withTmp(run) {
  const root = await mkdtemp(path.join(os.tmpdir(), "mw-opencode-seed-"));
  try {
    return await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/**
 * 造一个和 `npm install` 产出同形的 seed:真实包目录 + `.bin/` 下指向包内脚本的
 * **相对**符号链接。相对性是关键——本模块要防的正是 `fs.cp` 默认把它解析成绝对路径。
 */
async function makeSeed(root) {
  const seed = path.join(root, "seed");
  await mkdir(path.join(seed, "node_modules", "uuid", "bin"), { recursive: true });
  await mkdir(path.join(seed, "node_modules", ".bin"), { recursive: true });
  await writeFile(
    path.join(seed, "node_modules", "uuid", "bin", "uuid"),
    "#!/usr/bin/env node\n",
    "utf8",
  );
  await symlink(
    path.join("..", "uuid", "bin", "uuid"),
    path.join(seed, "node_modules", ".bin", "uuid"),
  );
  await writeFile(path.join(seed, "package.json"), '{"name":"seed"}\n', "utf8");
  await writeFile(path.join(seed, "package-lock.json"), '{"lockfileVersion":3}\n', "utf8");
  return seed;
}

describe("ensureOpencodePluginSeed", () => {
  // 回归:`fs.cp` 默认会把 seed 里的**相对**链接重建成**绝对**路径,于是工作区里的
  // `.bin/*` 指回 App 安装目录(App 一移动/卸载就全部悬空);FAT32/exFAT 上更是直接
  // 建不出链接。dereference 之后落盘的必须是实体文件,一个符号链接都不许有。
  it("落盘的 .bin 是实体文件,不留任何符号链接", async () => {
    await withTmp(async (root) => {
      const seed = await makeSeed(root);
      const target = path.join(root, "ws", ".mobile-coder");

      const result = await ensureOpencodePluginSeed({ dir: target, seedDir: seed });

      assert.equal(result.ok, true);
      assert.equal(result.seeded, true);
      const binEntry = path.join(target, "node_modules", ".bin", "uuid");
      assert.equal(lstatSync(binEntry).isSymbolicLink(), false);
      assert.equal(await readFile(binEntry, "utf8"), "#!/usr/bin/env node\n");
      // 原生引擎只需要当前依赖；即使来源残留旧 npm 锁文件，也不再复制。
      assert.equal(existsSync(path.join(target, "package.json")), true);
      assert.equal(existsSync(path.join(target, "package-lock.json")), false);
      assert.equal(result.npmrcCreated, true);
      assert.match(await readFile(path.join(target, ".npmrc"), "utf8"), /registry=https:\/\//);
    });
  });

  // 回归:旧实现直接 cp 到 node_modules,中途失败留下残缺目录;而复播种守卫是
  // `if (exists(node_modules)) return;`,一次瞬时失败会被固化成永久跳过。
  it("拷贝失败不留半个 node_modules,下一轮仍可重播种", async () => {
    await withTmp(async (root) => {
      const seed = await makeSeed(root);
      const target = path.join(root, "ws", ".mobile-coder");
      // 让 cp 必然失败:seed 的 node_modules 存在(通过前置检查),但里面塞一个
      // 指向不存在路径的链接,dereference 时 ENOENT。
      await symlink(
        path.join(root, "nowhere", "missing.js"),
        path.join(seed, "node_modules", ".bin", "broken"),
      );

      const failed = await ensureOpencodePluginSeed({ dir: target, seedDir: seed });

      assert.equal(failed.ok, false);
      assert.match(failed.diagnostic, /opencode plugin seed failed/);
      // 关键断言:node_modules 不存在(不是"存在但残缺"),tmp 也没留下。
      assert.equal(existsSync(path.join(target, "node_modules")), false);
      assert.deepEqual(
        readdirSync(target).filter((entry) => entry.startsWith(".node_modules.")),
        [],
      );

      // 修好 seed 后同一目录必须还能播种成功(证明没被永久跳过)。
      await rm(path.join(seed, "node_modules", ".bin", "broken"));
      const retried = await ensureOpencodePluginSeed({ dir: target, seedDir: seed });
      assert.equal(retried.ok, true);
      assert.equal(retried.seeded, true);
      assert.equal(existsSync(path.join(target, "node_modules", ".bin", "uuid")), true);
    });
  });

  it("已有 node_modules 时幂等跳过,不覆盖用户目录", async () => {
    await withTmp(async (root) => {
      const seed = await makeSeed(root);
      const target = path.join(root, "ws", ".mobile-coder");
      await mkdir(path.join(target, "node_modules"), { recursive: true });
      await writeFile(path.join(target, "node_modules", "mine.txt"), "keep\n", "utf8");

      const result = await ensureOpencodePluginSeed({ dir: target, seedDir: seed });

      assert.equal(result.ok, true);
      assert.equal(result.seeded, false);
      assert.equal(result.reason, "already-seeded");
      assert.equal(await readFile(path.join(target, "node_modules", "mine.txt"), "utf8"), "keep\n");
    });
  });

  it("没有 seed 目录时只写 .npmrc,不报错", async () => {
    await withTmp(async (root) => {
      const target = path.join(root, "ws", ".mobile-coder");
      const result = await ensureOpencodePluginSeed({ dir: target, seedDir: null });
      assert.equal(result.ok, true);
      assert.equal(result.reason, "no-seed-dir");
      assert.equal(existsSync(path.join(target, ".npmrc")), true);
      assert.equal(existsSync(path.join(target, "node_modules")), false);
    });
  });

  it("已存在的 .npmrc 不被覆盖", async () => {
    await withTmp(async (root) => {
      const target = path.join(root, "ws", ".mobile-coder");
      await mkdir(target, { recursive: true });
      await writeFile(path.join(target, ".npmrc"), "registry=https://example.test\n", "utf8");

      const result = await ensureOpencodePluginSeed({ dir: target, seedDir: null });

      assert.equal(result.npmrcCreated, false);
      assert.equal(await readFile(path.join(target, ".npmrc"), "utf8"), "registry=https://example.test\n");
    });
  });

  it("开头清扫上一轮硬杀留下的 .node_modules.*.tmp", async () => {
    await withTmp(async (root) => {
      const seed = await makeSeed(root);
      const target = path.join(root, "ws", ".mobile-coder");
      await mkdir(path.join(target, ".node_modules.999.stale.tmp"), { recursive: true });

      const result = await ensureOpencodePluginSeed({ dir: target, seedDir: seed });

      assert.equal(result.seeded, true);
      assert.deepEqual(
        readdirSync(target).filter((entry) => entry.startsWith(".node_modules.")),
        [],
      );
    });
  });

  it("seedDir 缺省时从 MOBILEWORK_OPENCODE_PLUGIN_SEED_DIR 解析", async () => {
    await withTmp(async (root) => {
      const seed = await makeSeed(root);
      const target = path.join(root, "ws", ".mobile-coder");
      const env = { MOBILEWORK_OPENCODE_PLUGIN_SEED_DIR: seed };

      assert.equal(resolveOpencodePluginSeedDir(env), seed);
      assert.equal(resolveOpencodePluginSeedDir({}), null);

      const result = await ensureOpencodePluginSeed({ dir: target, env });
      assert.equal(result.seeded, true);
    });
  });
});
