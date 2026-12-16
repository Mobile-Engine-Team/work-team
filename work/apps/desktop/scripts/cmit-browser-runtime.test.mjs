import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  CMIT_BUILD_DIR, UNIX_LAUNCHER, WINDOWS_LAUNCHER,
  ensureBundledCmitBrowser, pythonPackageContract, readCmitRuntime, verifyCmitBrowser,
} from "./cmit-browser-runtime.mjs";
import { runTarSync, resolveTarCommand } from "../electron/mobilework/sidecar-archives.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const afterPack = require("./electron-after-pack.cjs");
const { assertBundledCmitBrowser } = afterPack;
const success = { status: 0, stdout: "0.5.4+mw\n", stderr: "" };
const failure = { status: 1, stdout: "", stderr: "missing or incorrect dependency" };

function temporary(t) {
  const root = mkdtempSync(join(HERE, ".cmit-runtime-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("checks wheel integrity before executing Python and hashes lock content", (t) => {
  const buildDir = join(temporary(t), "skill");
  cpSync(CMIT_BUILD_DIR, buildDir, { recursive: true });
  const original = pythonPackageContract(buildDir);
  const manifestPath = join(buildDir, "runtime.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const wheelPath = join(buildDir, manifest.wheel);
  const updatedWheel = Buffer.concat([readFileSync(wheelPath), Buffer.from("wheel update")]);
  writeFileSync(wheelPath, updatedWheel);
  manifest.sha256 = createHash("sha256").update(updatedWheel).digest("hex");
  writeFileSync(manifestPath, JSON.stringify(manifest));
  assert.notEqual(pythonPackageContract(buildDir), original);
  const updatedContract = pythonPackageContract(buildDir);
  writeFileSync(join(buildDir, "requirements.lock"), "changed lock");
  assert.notEqual(pythonPackageContract(buildDir), updatedContract);
  const { wheel } = readCmitRuntime(buildDir);
  writeFileSync(wheel, "corrupt wheel");
  assert.throws(() => ensureBundledCmitBrowser({ pythonDir: "unused", buildDir, run: () => assert.fail("must not execute") }), /SHA-256 mismatch/);
  assert.throws(() => pythonPackageContract(buildDir), /SHA-256 mismatch/);
});

for (const platform of ["darwin", "linux", "win32"]) {
  test(`reuses offline dependencies and replaces non-portable launchers on ${platform}`, {
    skip: process.platform === "win32" && platform !== "win32",
  }, (t) => {
    const pythonDir = temporary(t);
    const bin = join(pythonDir, platform === "win32" ? "Scripts" : "bin");
    mkdirSync(bin);
    const launcher = join(bin, platform === "win32" ? "cmit-browser.cmd" : "cmit-browser");
    writeFileSync(launcher, "build-machine absolute path");
    if (platform === "win32") writeFileSync(join(bin, "cmit-browser.exe"), "stale");
    const calls = [];
    assert.deepEqual(ensureBundledCmitBrowser({ pythonDir, platform, env: {}, run: (command, args, options) => {
      calls.push({ command, args, options }); return success;
    } }), { installed: false, version: "0.5.4+mw" });
    assert.equal(calls.length, 4);
    assert.ok(calls.every(({ args }) => !args.includes("install")));
    assert.equal(readFileSync(launcher, "utf8"), platform === "win32" ? WINDOWS_LAUNCHER : UNIX_LAUNCHER);
    if (platform === "win32") assert.equal(existsSync(join(bin, "cmit-browser.exe")), false);
    else assert.equal(statSync(launcher).mode & 0o111, 0o111);
    assert.ok(calls.every(({ options }) => options.env.UV_PYTHON_DOWNLOADS === "never"));
  });
}

test("installs hashed binary dependencies before the local wheel, then rechecks", (t) => {
  const calls = [];
  const results = [failure, success, success, success, success];
  const pythonDir = temporary(t);
  const result = ensureBundledCmitBrowser({ pythonDir, env: {}, run: (command, args) => {
    calls.push({ command, args }); return results.shift();
  } });
  assert.equal(result.installed, true);
  assert.ok(calls[1].args.includes("--require-hashes"));
  assert.ok(calls[1].args.includes("--only-binary"));
  assert.equal(calls[1].args.at(-1), join(CMIT_BUILD_DIR, "requirements.lock"));
  assert.ok(calls[2].args.includes("--no-deps"));
  assert.equal(calls[2].args.at(-1), readCmitRuntime().wheel);
  assert.ok(calls.at(-1).args.includes("check"));
});

for (const [name, results] of [
  ["dependency installation", [failure, failure]],
  ["wheel installation", [failure, success, failure]],
  ["verification", [failure, success, success, failure]],
  ["pip check", [failure, success, success, success, failure]],
]) {
  test(`fails the build on ${name} failure`, (t) => {
    const pending = [...results];
    assert.throws(() => ensureBundledCmitBrowser({ pythonDir: temporary(t), env: {}, run: () => pending.shift() }), new RegExp(`${name} failed`));
  });
}

test("packaging rejects missing Python and launcher", async (t) => {
  const root = temporary(t);
  await assert.rejects(assertBundledCmitBrowser(root, "linux", false), /verification failed/);
  await assert.rejects(assertBundledCmitBrowser(root, "win32"), /Missing packaged Python archive/);
  assert.throws(() => verifyCmitBrowser({ pythonDir: root, run: () => success }), /Missing or stale/);
});

test("缓存契约 CLI 支持中文、空格、单引号和井号路径", (t) => {
  const root = join(temporary(t), "安装 路径's #runtime");
  const scripts = join(root, "scripts");
  const buildDir = join(root, "resources/python-wheels/cmit-browser");
  mkdirSync(scripts, { recursive: true });
  mkdirSync(buildDir, { recursive: true });
  // 不用目录 cpSync：Windows 上目标路径含 # 时，递归复制可能返回成功但 runtime.json 没有落在子进程解析出的位置。
  const wheelName = "fixture.whl";
  const wheelBytes = Buffer.from("fixture-wheel");
  const manifest = {
    wheel: wheelName,
    sha256: createHash("sha256").update(wheelBytes).digest("hex"),
  };
  writeFileSync(join(buildDir, "runtime.json"), JSON.stringify(manifest));
  writeFileSync(join(buildDir, wheelName), wheelBytes);
  writeFileSync(join(buildDir, "requirements.lock"), "fixture-lock\n");
  for (const name of ["cmit-browser-runtime.mjs", "python-sidecar-dependencies.mjs"]) {
    cpSync(join(HERE, name), join(scripts, name));
  }
  // 脚本会从 scripts/../electron/app-identity.cjs 取三套身份的数据根目录名，fixture 必须保留同一层相对布局，
  // 否则子进程在加载 python-sidecar-dependencies.mjs 时就 MODULE_NOT_FOUND，测不到路径契约本身。
  mkdirSync(join(root, "electron"), { recursive: true });
  cpSync(join(HERE, "../electron/app-identity.cjs"), join(root, "electron/app-identity.cjs"));
  const runtimeJson = join(buildDir, "runtime.json");
  assert.equal(existsSync(runtimeJson), true, `fixture missing before spawn: ${runtimeJson}`);
  const result = spawnSync(process.execPath, [join(scripts, "cmit-browser-runtime.mjs"), "--contract"], { encoding: "utf8" });
  assert.equal(result.status, 0, `${result.stderr}\nparentStillSeesFixture=${existsSync(runtimeJson)}`);
  assert.equal(result.stdout.trim(), pythonPackageContract(buildDir));
});

for (const platform of ["win32", "linux"]) {
  test(`${platform} 归档校验使用最终包，成功和失败都清理暂存目录`, async (t) => {
    const root = temporary(t);
    const sidecars = join(root, "sidecars");
    const source = join(root, "source");
    const archives = join(root, "sidecar-archives");
    mkdirSync(source);
    mkdirSync(archives);
    writeFileSync(join(source, "fixture"), "packaged Python");
    runTarSync(resolveTarCommand(), ["-czf", join(archives, "python.tar.gz"), "-C", source, "."]);
    let staged;
    const verify = async ({ pythonDir, platform: target }) => {
      staged = pythonDir;
      assert.equal(target, platform);
      assert.equal(readFileSync(join(pythonDir, "fixture"), "utf8"), "packaged Python");
      assert.equal(pythonDir.startsWith(root), false, "不能使用源码或产物目录里的 Python");
      return "verified";
    };
    assert.equal(await assertBundledCmitBrowser(sidecars, platform, true, verify), "verified");
    assert.equal(existsSync(staged), false);
    await assert.rejects(assertBundledCmitBrowser(sidecars, platform, true, async (input) => {
      await verify(input);
      throw new Error("fixture verification failure");
    }), /fixture verification failure/);
    assert.equal(existsSync(staged), false);
    const before = readdirSync(HERE).filter((name) => name.startsWith(".cmit-runtime-check-"));
    writeFileSync(join(archives, "python.tar.gz"), "corrupt archive");
    await assert.rejects(assertBundledCmitBrowser(sidecars, platform, true, () => assert.fail("不得校验损坏的归档")), /tar .*failed/);
    assert.deepEqual(readdirSync(HERE).filter((name) => name.startsWith(".cmit-runtime-check-")), before);
    rmSync(join(archives, "python.tar.gz"));
    await assert.rejects(assertBundledCmitBrowser(sidecars, platform, true, () => assert.fail("不得回退到散文件")), /Missing packaged Python archive/);
  });
}

test("散文件制品直接校验包内 Python", async (t) => {
  const sidecars = temporary(t);
  const result = await assertBundledCmitBrowser(sidecars, "linux", false, (input) => {
    assert.deepEqual(input, { pythonDir: join(sidecars, "python"), platform: "linux" });
    return "verified";
  });
  assert.equal(result, "verified");
});

test("afterPack 所有架构仍校验配置和浏览器，并遵循 Linux 归档配置", async (t) => {
  const root = temporary(t);
  const resources = join(root, "resources");
  mkdirSync(resources);
  const context = { appOutDir: root, electronPlatformName: "linux", arch: 1, packager: { config: { linux: { extraResources: [] } } } };
  const skillConfig = join(resources, "skill-config");
  mkdirSync(skillConfig);
  writeFileSync(join(skillConfig, "unexpected.bin"), "fixture");
  await assert.rejects(afterPack(context), /must not contain local/);
  rmSync(skillConfig, { recursive: true });
  for (const arch of [1, 3]) {
    context.arch = arch;
    await assert.rejects(afterPack(context), /cmit-browser verification failed/);
  }
  context.packager.config.linux.extraResources.push({ from: "resources/sidecar-archives", to: "sidecar-archives" });
  await assert.rejects(afterPack(context), /Missing packaged Python archive/);
});
