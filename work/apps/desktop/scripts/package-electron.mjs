#!/usr/bin/env node
/**
 * Desktop packaging entry — runs preflight tests, optional build-stamp, then
 * electron-build + electron-builder.
 *
 * CI: set MOBILEWORK_SKIP_BUILD_STAMP=1 when stamp job already produced
 * build-info.json (prod/uat must share the same productVersion).
 *
 * 打包目标同时传给资源准备与 electron-builder，确保资源与构建目标一致。
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveBuildTarget } from "./build-target.mjs";
import { applyPackageEnvDefaults, parsePackageElectronArgs } from "./package-electron-args.mjs";
import { resolveObfuscateConfig } from "./obfuscate-config.mjs";
import { applyMacUnsignedEnvironment } from "./mac-unsigned.mjs";

applyMacUnsignedEnvironment();

const scriptDir = dirname(fileURLToPath(import.meta.url));
const desktopRoot = resolve(scriptDir, "..");

// pnpm 10/11 的 verify-deps-before-run 在 node_modules 与锁文件/配置不一致时会先跑一次
// `pnpm install`：出包机器常处断网或镜像超时，卡在镜像校验后整次失败，
// 而预检只需要跑已装好的测试、构建只需要
// 已装好的依赖。入口进程统一关掉这项校验，所有子进程（build-stamp / electron-build /
// electron-builder）都继承同一份环境。
const PNPM_NO_DEP_VERIFY_ENV = Object.freeze({
  pnpm_config_verify_deps_before_run: "false",
  npm_config_verify_deps_before_run: "false",
});
Object.assign(process.env, PNPM_NO_DEP_VERIFY_ENV);

const { envName, stampArgs, builderArgs } = parsePackageElectronArgs(process.argv.slice(2));
const appliedEnv = applyPackageEnvDefaults(envName);
if (appliedEnv.length > 0) {
  console.log(`[package-electron] ${appliedEnv.join(" ")}`);
}

resolveBuildTarget(builderArgs);

const run = (command, args, { allowFail = false } = {}) => {
  const result = spawnSync(command, args, {
    cwd: desktopRoot,
    stdio: "inherit",
    shell: command === "pnpm",
    env: { ...process.env, ...PNPM_NO_DEP_VERIFY_ENV },
  });
  if (result.status !== 0 && !allowFail) {
    process.exit(result.status ?? 1);
  }
  return result.status ?? 0;
};

const skipStamp = process.env.MOBILEWORK_SKIP_BUILD_STAMP === "1";
const buildInfoPath = resolve(desktopRoot, "resources", "build-info.json");

console.log(
  "[package-electron] 预检：跳过 pnpm 依赖校验（pnpm_config_verify_deps_before_run=false），"
    + "本链路不会触发 pnpm install；依赖缺失请先手动 pnpm install",
);

// 混淆开关：缺省 on；off/on 的含义见 obfuscate-config.mjs 顶部注释。
// on 会一次跑完 L1 压缩与 L2 字符串数组/标识符重命名，构建时由 electron-build.mjs 执行。
const obfuscate = resolveObfuscateConfig();
console.log(
  `[package-electron] obfuscate=${obfuscate.level}（${obfuscate.description}）seed=${obfuscate.seed}`,
);

run("pnpm", ["run", "test:mac-local-package"]);
run("pnpm", ["run", "test:public-coexistence"]);
run("pnpm", ["run", "test:osx-sign-walk-concurrency"]);
run("pnpm", ["run", "test:nsis-windows-product-version"]);
// NSIS 编译期命令只认 makensis 那 34 个 !xxx：写错只有 Windows 打包才报错，
// macOS/Linux 打包根本不碰 NSIS，所以把静态检查放进每次打包预检。
run("pnpm", ["run", "test:nsis-compile-time-commands"]);
run("pnpm", ["run", "test:libreoffice-trim"]);
run("pnpm", ["run", "test:electron-after-sign"]);
run("pnpm", ["run", "test:python-sidecar-dependencies"]);
// 随包 workspace 包的第三方运行时依赖须在 desktop 声明，否则安装包启动即 ERR_MODULE_NOT_FOUND。
run("pnpm", ["run", "test:workspace-runtime-deps"]);
run("pnpm", ["run", "test:cmit-browser-skill"]);
// Linux deb/rpm 的压缩包分流配置错了会静默打出缺 sidecar 的包，打包前必须过。
run("pnpm", ["run", "test:linux-install-archives"]);
run("pnpm", ["run", "test:sidecar-packaging"]);
// 图标是提交进仓库的静态产物：打包前校验账号/安装包图标齐全、dev/uat 角标与分档没被漏换。
run("pnpm", ["run", "test:app-icons"]);
run("pnpm", ["run", "test:coder-sandbox-packaging"]);
// Linux vendor archives are validated by Linux packaging jobs, not Windows/macOS builds.
if (process.platform === "linux") {
  run("pnpm", ["run", "test:coder-sandbox-linux-packaging"]);
}
// 混淆链路的开关/压缩/混淆/staging/fail-closed 单测都放进每次打包预检，
// 避免只改构建脚本时 CI 不跑测试、回归拖到发版才发现。
run("pnpm", ["run", "test:obfuscation"]);

if (skipStamp) {
  if (!existsSync(buildInfoPath)) {
    console.error(
      "[package-electron] MOBILEWORK_SKIP_BUILD_STAMP=1 但缺少 resources/build-info.json — "
        + "CI 应先由 stamp job 产出并下载该文件。",
    );
    process.exit(1);
  }
  console.log("[package-electron] 跳过 build-stamp，沿用已有 build-info.json");
} else {
  const defaultStampArgs =
    process.env.CI === "true" || process.env.CI === "1"
      ? ["--version-mode=keep", "--no-tag"]
      : [];
  const resolvedStampArgs = stampArgs.length > 0 ? stampArgs : defaultStampArgs;
  run("node", [resolve(desktopRoot, "../../scripts/release/build-stamp.mjs"), ...resolvedStampArgs]);
}

run("node", [resolve(scriptDir, "electron-build.mjs"), "--keep-build-info", "--strict-env", ...builderArgs]);
run("node", [resolve(scriptDir, "electron-builder-run.mjs"), ...builderArgs]);
