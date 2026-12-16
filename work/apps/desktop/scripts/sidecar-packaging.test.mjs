import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { chmod, link, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import YAML from "yaml";

import { createRuntimeManager } from "../electron/runtime.mjs";
import { buildLinuxPackagingConfig } from "./linux-install-archives.mjs";
import { copySidecarBinary } from "./sidecar-binary-copies.mjs";

const DESKTOP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const builderRequire = createRequire(require.resolve("electron-builder/package.json"));
const { FileMatcher, copyFiles } = builderRequire("app-builder-lib/out/fileMatcher.js");
const configs = [
  { key: "mac", suffix: "apple-darwin", ext: "" },
  { key: "linux", suffix: "unknown-linux-gnu", ext: "" },
  { key: "win", suffix: "pc-windows-msvc", ext: ".exe" },
];

async function fixture(t) {
  const root = await mkdtemp(path.join(DESKTOP_ROOT, ".sidecar-packaging-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

for (const { key, suffix, ext } of configs) {
  for (const arch of ["x64", "arm64"]) {
    for (const archives of key === "linux" ? [false, true] : [false]) {
      test(`${key}/${arch}${archives ? " deb/rpm" : ""} 打包只拷贝普通 sidecar 名称、版本清单和 Bun`, async (t) => {
        const root = await fixture(t);
        const source = path.join(root, "source");
        const destination = path.join(root, "resources", "sidecars");
        await mkdir(source);
        const names = [`rg${ext}`, "versions.json", `bun${ext}`];
        for (const name of names) await writeFile(path.join(source, name), `current ${arch}: ${name}`);
        // 模拟同一工作副本残留两种架构的缓存。
        for (const cpu of ["aarch64", "x86_64"]) {
          for (const name of ["rg", "versions.json"]) {
            await writeFile(path.join(source, `${name}-${cpu}-${suffix}${ext}`), "duplicate");
          }
        }
                const ymlConfig = YAML.parse(await readFile(path.join(DESKTOP_ROOT, "electron-builder.yml"), "utf8"));
        const config = buildLinuxPackagingConfig({ ymlConfig, overrides: {}, archives, arch });
        const entry = config[key].extraResources.find((item) => item.from === "resources/sidecars");
        // 使用真正的 electron-builder 拷贝器，覆盖 filter 的 glob 语义与最终文件集合。
        await copyFiles([new FileMatcher(source, destination, (value) => value, entry.filter)], null, false);
        assert.deepEqual((await readdir(destination)).sort(), [...names].sort());
        for (const name of names) {
          assert.equal(await readFile(path.join(destination, name), "utf8"), `current ${arch}: ${name}`);
        }
      });
    }
  }
}

test("复用目标缓存时替换旧普通名，保留源文件和执行权限", async (t) => {
  const root = await fixture(t);
  const source = path.join(root, "rg-aarch64-apple-darwin");
  const canonical = path.join(root, "rg");
  await writeFile(source, "cached arm64 build");
  await chmod(source, 0o755);
  await writeFile(canonical, "stale x64 build");
  copySidecarBinary(source, [canonical, canonical, null, source]);
  assert.equal(await readFile(canonical, "utf8"), "cached arm64 build");
  assert.equal(await readFile(source, "utf8"), "cached arm64 build");
  if (process.platform !== "win32") assert.equal((await stat(canonical)).mode & 0o777, 0o755);

  // 再次复用不同内容时仍须刷新，且普通名不能与源共享可变 inode。
  await rm(canonical);
  await link(source, canonical);
  copySidecarBinary(source, [canonical]);
  await writeFile(canonical, "independent packaged copy");
  assert.equal(await readFile(source, "utf8"), "cached arm64 build");
});

test("缺失普通名时从缓存重建，字节和 SHA-256 一致", async (t) => {
  const root = await fixture(t);
  const source = path.join(root, "mobilework-helper-bun-windows-x64-baseline.exe");
  const canonical = path.join(root, "mobilework-helper.exe");
  const target = path.join(root, "mobilework-helper-x86_64-pc-windows-msvc.exe");
  await writeFile(source, Buffer.from([0, 1, 2, 255]));
  copySidecarBinary(source, [canonical, target]);
  const hashes = await Promise.all([source, canonical, target].map(async (file) =>
    createHash("sha256").update(await readFile(file)).digest("hex")));
  assert.equal(new Set(hashes).size, 1);
  assert.throws(() => copySidecarBinary(path.join(root, "missing"), [target]), { code: "ENOENT" });
});

test("仅有普通名时开发态与打包态都解析为 bundled", async (t) => {
  const root = await fixture(t);
  const ext = process.platform === "win32" ? ".exe" : "";
  const oldResourcesPath = process.resourcesPath;
  const oldDevMode = process.env.MOBILEWORK_DEV_MODE;
  const oldMcEntry = process.env.MOBILEWORK_MC_SDK_ENTRY;
  const serveEntry = path.join(root, "serve.ts");
  await writeFile(serveEntry, "");
  t.after(() => {
    if (oldMcEntry === undefined) delete process.env.MOBILEWORK_MC_SDK_ENTRY;
    else process.env.MOBILEWORK_MC_SDK_ENTRY = oldMcEntry;
    if (oldResourcesPath === undefined) delete process.resourcesPath;
    else process.resourcesPath = oldResourcesPath;
    if (oldDevMode === undefined) delete process.env.MOBILEWORK_DEV_MODE;
    else process.env.MOBILEWORK_DEV_MODE = oldDevMode;
  });
  for (const dev of [true, false]) {
    const resources = path.join(root, dev ? "dev/resources" : "packaged/resources");
    const desktopRoot = dev ? path.dirname(resources) : path.join(resources, "app.asar");
    const sidecars = path.join(resources, "sidecars");
    await mkdir(sidecars, { recursive: true });
    for (const name of ["rg", "mobilework-helper"]) {
      await writeFile(path.join(sidecars, `${name}${ext}`), "fixture");
    }
    if (dev) delete process.resourcesPath;
    else process.resourcesPath = resources;
    process.env.MOBILEWORK_DEV_MODE = dev ? "1" : "0";
    process.env.MOBILEWORK_MC_SDK_ENTRY = serveEntry;
    const runtime = createRuntimeManager({
      app: { getPath: (name) => path.join(root, name) },
      desktopRoot,
    });
    for (const name of ["rg", "mobilework-helper"]) {
      assert.deepEqual(runtime.resolveBinaryInfo(name), {
        path: path.join(sidecars, `${name}${ext}`), source: "bundled",
      });
    }
  }
});
