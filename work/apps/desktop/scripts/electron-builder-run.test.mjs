import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";

import { materializeLinuxPreinstall, materializeLinuxPreremove } from "./linux-preinstall.mjs";

const { PROD_IDENTITY, UAT_IDENTITY } = createRequire(import.meta.url)("../electron/app-identity.cjs");
const desktopRoot = path.resolve(import.meta.dirname, "..");
const repoRoot = path.resolve(desktopRoot, "../..");
const artifacts = path.join(repoRoot, ".codex-artifacts/electron-builder-run-tests");

// runner 只操作隔离源码副本，pnpm 桩记录调用但不打包，不改真实 installer-env.nsh。
async function fixture(t, { omitArchives = [] } = {}) {
  await mkdir(artifacts, { recursive: true });
  const root = await mkdtemp(path.join(artifacts, "case-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const files = [
    "constants.json", "scripts/lib/mobilework-version.mjs", "packages/types/src/product-version.mjs", "apps/desktop/electron-builder.yml",
    ...["electron-builder-run.mjs", "obfuscate-config.mjs", "mac-unsigned.mjs", "linux-install-archives.mjs", "build-target.mjs", "resolve-product-version.mjs", "linux-preinstall.mjs", "desktop-env-file.cjs"].map((file) => `apps/desktop/scripts/${file}`),
    ...["linux-after-install.sh", "linux-preinstall.template.sh", "linux-before-remove.template.sh"].map((file) => `apps/desktop/build/${file}`),
    "apps/desktop/electron/app-identity.cjs",
    "apps/desktop/electron/mobilework/resource-archives.mjs", "apps/desktop/electron/mobilework/sidecar-archives.mjs",
    // sidecar-archives.mjs 拆出的三个模块：夹具按模块图复制，缺一个就 ERR_MODULE_NOT_FOUND。
    ...["archive-format.mjs", "archive-7z.mjs", "extract-state.mjs"].map((file) => `apps/desktop/electron/mobilework/${file}`),
  ];
  for (const file of files) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), await readFile(path.join(repoRoot, file)));
  }
  const desktop = path.join(root, "apps/desktop");
  const yamlRoot = path.dirname(createRequire(import.meta.url).resolve("yaml/package.json"));
  await cp(yamlRoot, path.join(root, "node_modules/yaml"), { recursive: true });
  // 归档清单：sidecar-archives 三个组件 + resource-archives 两个；另放过期 sop-recorder 归档验证不会被重新收包。
  // 缺归档时 runner 会 fail-fast，所以夹具默认给齐，个别用 omitArchives 制造缺口。
  const seedArchives = {
    "sidecar-archives": ["python", "node", "libreoffice"],
    "resource-archives": ["presets", "opencode-plugin-seed", "sop-recorder"],
  };
  for (const [dir, names] of Object.entries(seedArchives)) {
    const archiveDir = path.join(desktop, "resources", dir);
    await mkdir(archiveDir, { recursive: true });
    for (const name of names) {
      await writeFile(path.join(archiveDir, `${name}.7z`), `${name}-archive`);
      await writeFile(path.join(archiveDir, `${name}.meta`), `${name}-meta`);
    }
  }
  for (const relative of omitArchives) {
    await rm(path.join(desktop, "resources", relative), { force: true });
  }
  const bin = path.join(root, "bin");
  const out = path.join(root, "out");
  await mkdir(bin);
  await mkdir(out);
  await writeFile(path.join(bin, "pnpm"), '#!/bin/sh\nprintf "%s" "$MOBILEWORK_ENV" > "$MOBILEWORK_STUB_OUT/env"\nprintf "%s" "$ELECTRON_BUILDER_BINARIES_MIRROR" > "$MOBILEWORK_STUB_OUT/mirror"\nprintf "%s\\n" "$@" > "$MOBILEWORK_STUB_OUT/args"\nprintf "CALL\\n%s\\n" "$*" >> "$MOBILEWORK_STUB_OUT/calls"\nprintf "%s" "${pnpm_config_verify_deps_before_run:-}" > "$MOBILEWORK_STUB_OUT/depverify"\n');
  await chmod(path.join(bin, "pnpm"), 0o755);
  await writeFile(path.join(bin, "pnpm.cmd"), '@echo off\r\necho %MOBILEWORK_ENV%>"%MOBILEWORK_STUB_OUT%\\env"\r\nif defined ELECTRON_BUILDER_BINARIES_MIRROR (echo %ELECTRON_BUILDER_BINARIES_MIRROR%>"%MOBILEWORK_STUB_OUT%\\mirror") else (type nul>"%MOBILEWORK_STUB_OUT%\\mirror")\r\necho %*>"%MOBILEWORK_STUB_OUT%\\args"\r\necho CALL>>"%MOBILEWORK_STUB_OUT%\\calls"\r\necho %*>>"%MOBILEWORK_STUB_OUT%\\calls"\r\necho %pnpm_config_verify_deps_before_run%>"%MOBILEWORK_STUB_OUT%\\depverify"\r\nexit /b 0\r\n');
  function run({ environment, ci = false, args = ["--dir"], pathPrefixes = [], isolatedPath = false, extraEnv = {} } = {}) {
    const pathParts = [...pathPrefixes, bin];
    if (!isolatedPath && process.env.PATH) pathParts.push(process.env.PATH);
    const env = { ...process.env, PATH: pathParts.join(path.delimiter), MOBILEWORK_STUB_OUT: out, ...extraEnv };
    delete env.ELECTRON_BUILDER_BINARIES_MIRROR;
    delete env.npm_config_electron_builder_binaries_mirror;
    // 默认 on 会要求 .electron-dist staging；该夹具只验证 runner 参数，固定走基线。
    env.MOBILEWORK_OBFUSCATE = "off";
    if (environment === undefined) delete env.MOBILEWORK_ENV;
    else env.MOBILEWORK_ENV = environment;
    if (ci) env.CI = "true";
    else delete env.CI;
    return spawnSync(process.execPath, [path.join(desktop, "scripts/electron-builder-run.mjs"), ...args], { cwd: root, encoding: "utf8", timeout: 30_000, env });
  }
  /** 每次 pnpm 调用记一块；第一行 CALL，第二行是完整参数。 */
  async function calls() {
    const raw = (await readFile(path.join(out, "calls"), "utf8")).replace(/\r\n/g, "\n");
    return raw.split("\nCALL\n").map((block) => block.trim()).filter(Boolean);
  }
  return {
    root,
    desktop,
    run,
    calls,
    read: (file) => readFile(path.join(desktop, file), "utf8"),
    output: async (name) => (await readFile(path.join(out, name), "utf8")).trim(),
  };
}

test("runner 保持产品身份与规范化环境，并使用完整发布配置", async (t) => {
  const f = await fixture(t);
  for (const [environment, expected] of [[" UAT ", "uat"], [undefined, "uat"], ["prod", "prod"]]) {
    const result = f.run({ environment });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(await f.output("env"), expected);
    assert.match(await f.output("args"), /electron-builder\.generated\.json/);
    const generated = JSON.parse(await f.read("electron-builder.generated.json"));
    assert.equal(generated.extends, undefined);
    assert.ok(generated.files.length > 0);
    assert.equal(generated.artifactName, undefined);
    const prefix = expected === "uat" ? "MobileWork-UAT" : "MobileWork";
    assert.match(generated.linux.artifactName, new RegExp(`^${prefix}-Setup-Linux-\\$\\{arch\\}-.+\\$\\{ext\\}$`));
    assert.match(generated.mac.artifactName, new RegExp(`^${prefix}-Setup-Mac-\\$\\{arch\\}-.+\\$\\{ext\\}$`));
    assert.match(generated.nsis.artifactName, new RegExp(`^${prefix}-Setup-win-.+\\$\\{ext\\}$`));
    assert.equal(generated.linux.executableName, expected === "uat" ? "mobilework-uat" : "mobilework");
    assert.equal(generated.deb.packageName, expected === "uat" ? "com.chinamobile.mobilework.uat" : "com.chinamobile.mobilework");
    assert.equal(generated.deb.afterInstall, "build/linux-after-install.sh", "身份覆盖不能冲掉 yml 的 deb 配置");
    assert.equal(generated.linux.icon, "resources/icons/app/icon.png", "身份覆盖不能冲掉 yml 的 linux 配置");
    assert.equal(typeof generated.extraMetadata.version, "string");
    assert.equal(typeof generated.extraMetadata.shortVersionWindows, "string");
    assert.ok(generated.mac.extendInfo.CFBundleShortVersionString);
    assert.equal(await f.output("mirror"), process.platform === "win32" ? "https://npmmirror.com/mirrors/electron-builder-binaries/" : "");
  }
  assert.equal(f.run({ environment: "uat", ci: true }).status, 0);
  assert.equal(await f.output("mirror"), "");
});

test("Linux preinst 和 postinst 保留环境隔离且不携带录制授权", async (t) => {
  const f = await fixture(t);
  for (const [identity, installDir] of [[PROD_IDENTITY, "/opt/CMCC/MobileWork"], [UAT_IDENTITY, "/opt/CMCC/MobileWork-UAT"]]) {
    const environment = identity.env;
    const result = f.run({ environment, args: ["--linux", "deb", "--x64", "--layout=loose"] });
    assert.equal(result.status, 0, result.stderr);
    materializeLinuxPreinstall(f.desktop, identity);
    materializeLinuxPreremove(f.desktop, identity);
    const pre = await f.read("build/linux-preinstall.sh");
    assert.ok(pre.includes(`MW_INSTALL_DIR="${installDir}"`));
    assert.match(pre, new RegExp(`MW_PACKAGE_NAME="${environment === "uat" ? "mobilework-public-uat" : "mobilework-public"}"`));
    assert.doesNotMatch(pre, /@MW_[A-Z_]+@/);
    const remove = await f.read("build/linux-before-remove.sh");
    assert.ok(remove.includes(`mw_install_dir='${installDir}'`));
    assert.doesNotMatch(remove, /@MW_[A-Z_]+@|\$\{installDir\}/);
    const post = await f.read("build/linux-after-install.sh");
    assert.doesNotMatch(post, /setup_mobilework_recorder_input|allow-local-users-fallback/);
    assert.match(post, /chmod 4755/);
  }
});

test("Linux 钩子由所有打包入口都会经过的 electron-build 物化，runner 不再写它们", async () => {
  const build = await readFile(path.join(desktopRoot, "scripts/electron-build.mjs"), "utf8");
  assert.match(build, /materializeLinuxPreinstall\(desktopRoot, packagingIdentity\)/);
  assert.match(build, /materializeLinuxPreremove\(desktopRoot, packagingIdentity\)/);
  const runner = await readFile(path.join(desktopRoot, "scripts/electron-builder-run.mjs"), "utf8");
  assert.doesNotMatch(runner, /materializeLinuxPre/);
});

test("显式 Linux 打包清理旧 unpacked 缓存并排除录制资源", async (t) => {
  const f = await fixture(t);
  const stale = path.join(f.desktop, "dist-electron/linux-unpacked/resources/sop-recorder/linux-x64");
  await mkdir(stale, { recursive: true });
  await writeFile(path.join(stale, "main.py"), "old payload");
  const result = f.run({ args: ["--linux", "deb", "--x64", "--layout=loose"] });
  assert.equal(result.status, 0, result.stderr);
  await assert.rejects(readFile(path.join(stale, "main.py")), { code: "ENOENT" });
  const config = JSON.parse(await f.read("electron-builder.generated.json"));
  assert.equal(config.linux.extraResources.some((entry) => entry.to?.startsWith("sop-recorder")), false);
  assert.equal(config.deb.afterInstall, "build/linux-after-install.sh");
});

test("多架构与多平台参数在写生成物和调用 builder 前失败", async (t) => {
  const f = await fixture(t);
  for (const args of [["--win", "--x64", "--arm64"], ["--win", "--arm64", "--x64"], ["--linux", "--win"], ["--win", "--linux"]]) {
    const result = f.run({ args });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /one platform and architecture/);
    await assert.rejects(f.read("electron-builder.generated.json"), { code: "ENOENT" });
    await assert.rejects(f.output("args"), { code: "ENOENT" });
  }
});

test("缺 rpmbuild 时默认分流跳过 rpm，deb/AppImage 照常并 exit 0", async (t) => {
  const f = await fixture(t);
  // --platform linux 固定目标平台，让默认分流在 Windows 上也能断言；isolatedPath 去掉宿主
  // PATH，保证探测不到真实 rpmbuild。
  const result = f.run({ args: ["--platform", "linux"], isolatedPath: true });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /跳过 rpm：未找到 rpmbuild（apt install rpm/);
  assert.doesNotMatch(result.stderr, /显式指定了 rpm 目标/);
  const calls = await f.calls();
  assert.equal(calls.length, 2, "AppImage 与 deb 两轮都要跑");
  assert.match(calls[0], /--linux AppImage/);
  assert.match(calls[1], /--linux deb\s*$/m);
  assert.doesNotMatch(calls[1], /rpm/);
  for (const file of ["electron-builder.generated.appimage.json", "electron-builder.generated.linux-packages.json"]) {
    assert.ok(JSON.parse(await f.read(file)).linux.extraResources.length > 0, `${file} 必须照常生成`);
  }
  assert.equal(await f.output("depverify"), "false", "调用 pnpm 时必须带 verify-deps-before-run=false");
});

test("显式 --linux rpm 且缺 rpmbuild 时失败，并给出可执行的安装命令", async (t) => {
  const f = await fixture(t);
  const result = f.run({ args: ["--linux", "rpm", "--layout=archives"], isolatedPath: true });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /显式指定了 rpm 目标，但未找到 rpmbuild/);
  assert.match(result.stderr, /apt install rpm/);
  await assert.rejects(f.calls(), { code: "ENOENT" }, "配置错误不得先起 electron-builder");
  await assert.rejects(f.read("electron-builder.generated.linux-packages.json"), { code: "ENOENT" });
});

test("宿主有 rpmbuild 时保留默认分流的 rpm 目标", async (t) => {
  const f = await fixture(t);
  const tools = path.join(f.root, "tools");
  await mkdir(tools, { recursive: true });
  const stub = path.join(tools, process.platform === "win32" ? "rpmbuild.cmd" : "rpmbuild");
  await writeFile(stub, process.platform === "win32" ? "@echo off\r\nexit /b 0\r\n" : "#!/bin/sh\nexit 0\n");
  if (process.platform !== "win32") await chmod(stub, 0o755);
  const result = f.run({ args: ["--platform", "linux"], pathPrefixes: [tools] });
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stderr, /跳过 rpm/);
  assert.match(result.stdout, /rpm 目标使用/);
  const calls = await f.calls();
  assert.equal(calls.length, 2);
  assert.match(calls[1], /--linux deb rpm/);
});

test("缺 presets 归档时 fail-fast，不调 electron-builder", async (t) => {
  const f = await fixture(t, { omitArchives: ["resource-archives/presets.7z"] });
  const result = f.run({ args: ["--platform", "linux"], isolatedPath: true });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /归档清单不完整/);
  assert.match(result.stderr, /resource-archives\/presets\{/);
  assert.match(result.stderr, /package-electron 重跑/);
  await assert.rejects(f.calls(), { code: "ENOENT" }, "缺归档时必须在 electron-builder 起之前失败");
});

test("外置组件（libreoffice）不随包：缺它的归档不算清单不完整", async (t) => {
  const f = await fixture(t, {
    omitArchives: ["sidecar-archives/libreoffice.7z", "sidecar-archives/libreoffice.meta"],
  });
  const result = f.run({ args: ["--platform", "linux"], isolatedPath: true });
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stderr, /归档清单不完整/);
});

test("归档齐全时继续；缺 .meta 也算缺，可用 MOBILEWORK_SKIP_ARCHIVE_ASSERT 显式跳过", async (t) => {
  const complete = await fixture(t);
  const ok = complete.run({ args: ["--platform", "linux"], isolatedPath: true });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /归档清单完整/);

  const noMeta = await fixture(t, { omitArchives: ["resource-archives/presets.meta"] });
  const missingMeta = noMeta.run({ args: ["--platform", "linux"], isolatedPath: true });
  assert.equal(missingMeta.status, 1);
  assert.match(missingMeta.stderr, /resource-archives\/presets\.meta/);

  const skipped = noMeta.run({
    args: ["--platform", "linux"],
    isolatedPath: true,
    extraEnv: { MOBILEWORK_SKIP_ARCHIVE_ASSERT: "1" },
  });
  assert.equal(skipped.status, 0, skipped.stderr);
  assert.match(skipped.stdout, /归档清单断言已按 MOBILEWORK_SKIP_ARCHIVE_ASSERT=1 跳过/);
});

test("Linux 默认分流的两份完整配置均关闭录制资源", { skip: process.platform !== "linux" }, async (t) => {
  const f = await fixture(t);
  const result = f.run({ args: [] });
  assert.equal(result.status, 0, result.stderr);
  for (const file of ["electron-builder.generated.appimage.json", "electron-builder.generated.linux-packages.json"]) {
    const config = JSON.parse(await f.read(file));
    assert.equal(config.extends, undefined);
    assert.equal(config.linux.extraResources.some((entry) => entry.to?.startsWith("sop-recorder")), false);
    assert.equal(config.rpm.afterInstall, "build/linux-after-install.sh");
  }
});

test("显式 --linux 未给口径时入口直接报错，不写配置也不调 electron-builder", async (t) => {
  const f = await fixture(t);
  const result = f.run({ args: ["--linux", "deb", "--x64"] });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /没指定打包口径/);
  assert.match(result.stderr, /--layout=loose/);
  await assert.rejects(f.read("electron-builder.generated.json"), { code: "ENOENT" });
  await assert.rejects(f.output("args"), { code: "ENOENT" });
});

test("--layout=loose 保留旧的单次散件调用，且不透传给 electron-builder", async (t) => {
  const f = await fixture(t);
  const result = f.run({ args: ["--linux", "deb", "--x64", "--layout=loose"] });
  assert.equal(result.status, 0, result.stderr);
  const builderArgs = await f.output("args");
  assert.match(builderArgs, /electron-builder\.generated\.json/);
  assert.doesNotMatch(builderArgs, /--layout/);
  const config = JSON.parse(await f.read("electron-builder.generated.json"));
  assert.ok(config.linux.extraResources.find((entry) => entry.from === "resources/sidecars").filter.includes("python/**"));
});
