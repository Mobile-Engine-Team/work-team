import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { preparePluginRuntimeSeed } from "./plugin-seed-runtime.mjs";
import { buildResourceArchiveMetaContent, RESOURCE_ARCHIVE_SPECS } from "../electron/mobilework/resource-archives.mjs";

async function fixture(t) {
  const base = resolve(import.meta.dirname, "../../../outputs/plugin-runtime-tests");
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, "原生 预置-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const runtimeDir = join(root, "runtime");
  const engine = join(runtimeDir, "node_modules/@mobile-coder/engine");
  const zod = join(runtimeDir, "node_modules/zod");
  await mkdir(engine, { recursive: true });
  await mkdir(zod, { recursive: true });
  await writeFile(join(engine, "package.json"), JSON.stringify({ name: "@mobile-coder/engine", version: "0.1.2", dependencies: { zod: "4.1.8" } }));
  await writeFile(join(zod, "package.json"), JSON.stringify({ name: "zod", version: "4.1.8", type: "module", exports: { ".": "./index.js", "./package.json": "./package.json" } }));
  await writeFile(join(zod, "index.js"), "export const value = 42;");
  await writeFile(join(zod, "index.d.ts"), "export declare const value: number;");
  return { root, runtimeDir, zod, outDir: join(root, "output") };
}

test("仅预置当前引擎的完整 zod，保留入口、声明及资源归档标记", async t => {
  const f = await fixture(t);
  const result = await preparePluginRuntimeSeed(f);
  assert.equal(result.changed, true);
  assert.deepEqual(await readdir(join(f.outDir, "node_modules")), ["zod"]);
  assert.equal((await import(pathToFileURL(join(f.outDir, "node_modules/zod/index.js")))).value, 42);
  assert.equal(await readFile(join(f.outDir, "node_modules/zod/index.d.ts"), "utf8"), await readFile(join(f.zod, "index.d.ts"), "utf8"));
  assert.deepEqual(JSON.parse(await readFile(join(f.outDir, "package.json"), "utf8")).dependencies, { zod: "4.1.8" });
  assert.equal(existsSync(join(f.outDir, "package-lock.json")), false);
  assert.equal(buildResourceArchiveMetaContent(f.outDir, RESOURCE_ARCHIVE_SPECS["opencode-plugin-seed"]), result.stamp);
  assert.equal((await preparePluginRuntimeSeed(f)).changed, false);
});

test("同版本原包内容变化会重建，不能被版本标记掩盖", async t => {
  const f = await fixture(t);
  const first = await preparePluginRuntimeSeed(f);
  await writeFile(join(f.zod, "index.js"), "export const value = 43;");
  const second = await preparePluginRuntimeSeed(f);
  assert.equal(second.changed, true);
  assert.notEqual(second.stamp, first.stamp);
  assert.equal(await readFile(join(f.outDir, "node_modules/zod/index.js"), "utf8"), "export const value = 43;");
});

test("源版本不匹配或新增依赖时拒绝发布，原制品保持可用", async t => {
  const f = await fixture(t);
  const first = await preparePluginRuntimeSeed(f);
  const file = join(f.zod, "package.json"), manifest = JSON.parse(await readFile(file, "utf8"));
  await writeFile(file, JSON.stringify({ ...manifest, version: "4.3.6" }));
  await assert.rejects(preparePluginRuntimeSeed(f), /固定版本一致/);
  await writeFile(file, JSON.stringify({ ...manifest, dependencies: { unexpected: "1.0.0" } }));
  await assert.rejects(preparePluginRuntimeSeed(f), /新增运行依赖/);
  assert.equal((await readFile(join(f.outDir, ".mobilework-plugin-seed-version"), "utf8")).trim(), first.stamp);
});

test("缺失依赖不得向上混用仓库的另一个 zod，链接也不能逃出引擎安装目录", async t => {
  const f = await fixture(t);
  const outside = join(f.root, "node_modules/zod");
  await mkdir(outside, { recursive: true });
  for (const name of ["package.json", "index.js"]) await writeFile(join(outside, name), await readFile(join(f.zod, name)));
  await rm(f.zod, { recursive: true });
  await assert.rejects(preparePluginRuntimeSeed(f), /越出当前引擎安装目录/);
  if (process.platform !== "win32") {
    await symlink(outside, f.zod);
    await assert.rejects(preparePluginRuntimeSeed(f), /越出当前引擎安装目录/);
  }
});

test("命令行无包管理器与网络也能在中文空格路径生成原生预置", async t => {
  const f = await fixture(t);
  const result = spawnSync(process.execPath, [join(import.meta.dirname, "prepare-opencode-plugin-seed.mjs"),
    "--runtime-dir", f.runtimeDir, "--outdir", f.outDir, "--force"], { env: { ...process.env, PATH: "" }, encoding: "utf8", timeout: 15000 });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /zod@4.1.8/);
  assert.deepEqual(await readdir(join(f.outDir, "node_modules")), ["zod"]);
});
