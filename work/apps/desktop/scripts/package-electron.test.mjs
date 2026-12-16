import assert from "node:assert/strict";
import test from "node:test";

test("package-electron.mjs exists and is executable entry", async () => {
  const { readFileSync } = await import("node:fs");
  const { resolve, dirname } = await import("node:path");
  const { fileURLToPath } = await import("node:url");

  const scriptDir = dirname(fileURLToPath(import.meta.url));
  const source = readFileSync(resolve(scriptDir, "package-electron.mjs"), "utf8");
  assert.match(source, /MOBILEWORK_SKIP_BUILD_STAMP/);
  assert.match(source, /build-stamp\.mjs/);
  assert.match(source, /test:python-sidecar-dependencies/);
  assert.match(source, /test:cmit-browser-skill/);
  const targetCheck = source.indexOf("resolveBuildTarget(builderArgs)");
  assert.ok(targetCheck >= 0 && targetCheck < source.indexOf("const run ="), "多目标参数必须在测试、升版和构建产生副作用前拒绝");
});

test("出包入口关闭 pnpm 依赖校验，不会在预检阶段触发 pnpm install", async () => {
  const { readFileSync } = await import("node:fs");
  const { resolve, dirname } = await import("node:path");
  const { fileURLToPath } = await import("node:url");

  const scriptDir = dirname(fileURLToPath(import.meta.url));
  const source = readFileSync(resolve(scriptDir, "package-electron.mjs"), "utf8");
  assert.match(source, /pnpm_config_verify_deps_before_run: "false"/);
  assert.match(source, /npm_config_verify_deps_before_run: "false"/);
  assert.match(source, /env: \{ \.\.\.process\.env, \.\.\.PNPM_NO_DEP_VERIFY_ENV \}/,
    "每次 spawn 都要显式带上，不能只改 process.env");
  assert.match(source, /跳过 pnpm 依赖校验（pnpm_config_verify_deps_before_run=false）/,
    "preflight 日志要说明跳过依赖校验");
  assert.doesNotMatch(source, /pnpm", \["install/);
  // 环境变量必须在第一次 spawn 之前写入 process.env，子进程（electron-build / electron-builder）才会继承。
  const envIndex = source.indexOf("Object.assign(process.env, PNPM_NO_DEP_VERIFY_ENV)");
  assert.ok(envIndex > 0 && envIndex < source.indexOf("const run ="), "环境注入必须早于 run 定义");
});

test("--env 转为 MOBILEWORK_ENV 且不向下透传", async () => {
  const { parsePackageElectronArgs } = await import("./package-electron-args.mjs");
  const parsed = parsePackageElectronArgs(["--no-tag", "--version-mode=keep", "--dir", "--env=prod"]);
  assert.equal(parsed.envName, "prod");
  assert.deepEqual(parsed.stampArgs, ["--no-tag", "--version-mode=keep"]);
  assert.deepEqual(parsed.builderArgs, ["--dir"], "--env 不得传给 electron-build/electron-builder");
  assert.equal(parsePackageElectronArgs(["--dir"]).envName, null, "未指定时保持本地缺省（uat）");
});

test("非法 --env 直接报错", async () => {
  const { parsePackageElectronArgs } = await import("./package-electron-args.mjs");
  assert.throws(() => parsePackageElectronArgs(["--env=staging"]), /不支持/);
});

test("按环境补齐 DevTools/CDP 缺省，且不覆盖显式设置", async () => {
  const { applyPackageEnvDefaults } = await import("./package-electron-args.mjs");

  const prod = {};
  assert.deepEqual(applyPackageEnvDefaults("prod", prod), [
    "MOBILEWORK_ENV=prod", "MOBILEWORK_DISABLE_DEVTOOLS=1", "MOBILEWORK_ENABLE_CDP=0",
  ]);
  assert.equal(prod.MOBILEWORK_ENV, "prod");

  const uat = {};
  assert.deepEqual(applyPackageEnvDefaults("uat", uat), [
    "MOBILEWORK_ENV=uat", "MOBILEWORK_DISABLE_DEVTOOLS=0", "MOBILEWORK_ENABLE_CDP=1",
  ]);

  const explicit = { MOBILEWORK_ENABLE_CDP: "1" };
  const applied = applyPackageEnvDefaults("prod", explicit);
  assert.equal(explicit.MOBILEWORK_ENABLE_CDP, "1", "显式设置不得被缺省覆盖");
  assert.deepEqual(applied, ["MOBILEWORK_ENV=prod", "MOBILEWORK_DISABLE_DEVTOOLS=1"]);

  assert.deepEqual(applyPackageEnvDefaults(null, {}), [], "未指定环境时不写入任何变量");
});
