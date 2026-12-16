#!/usr/bin/env node
/**
 * Run electron-builder with productVersion baked into the native app metadata
 * (macOS About / Windows exe Properties). package.json keeps semver for tooling.
 */
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import {
  accessSync,
  constants as fsConstants,
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { delimiter as pathDelimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import YAML from "yaml";

import {
  LINUX_LAYOUT_ARG_PREFIX,
  buildLinuxPackagingConfig,
  planLinuxPackaging,
  readLinuxTargets,
} from "./linux-install-archives.mjs";
import {
  resolveProductVersionSnapshot,
  toLinuxPackageVersion,
  toWindowsBuildVersion,
} from "./resolve-product-version.mjs";
import { resolveBuildTarget } from "./build-target.mjs";
import { EXTERNALIZED_SIDECAR_ARCHIVES, SIDECAR_ARCHIVE_SPECS } from "../electron/mobilework/sidecar-archives.mjs";
import { resourceArchiveNamesForPlatform } from "../electron/mobilework/resource-archives.mjs";
import { resolveObfuscateConfig } from "./obfuscate-config.mjs";
import { applyMacUnsignedEnvironment, macUnsignedOverrides } from "./mac-unsigned.mjs";

applyMacUnsignedEnvironment();

const require = createRequire(import.meta.url);
const {
  resolveAppIdentity,
  electronBuilderIdentityOverrides,
  installerEnvNsh,
} = require("../electron/app-identity.cjs");
const { normalizeEnvName } = require("./desktop-env-file.cjs");

const scriptDir = dirname(fileURLToPath(import.meta.url));
const desktopRoot = resolve(scriptDir, "..");

/** 目录树里最新的文件 mtime，用于 staging 新鲜度校验。 */
function latestMtimeMs(dir) {
  let latest = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      latest = Math.max(latest, latestMtimeMs(path));
    } else if (entry.isFile()) {
      latest = Math.max(latest, statSync(path).mtimeMs);
    }
  }
  return latest;
}

const passthroughArgs = process.argv.slice(2);
// --layout 是入口自己的口径开关，不能透传给 electron-builder（它不认这个参数）。
const builderArgs = passthroughArgs.filter((arg) => !arg.startsWith(LINUX_LAYOUT_ARG_PREFIX));
const buildTarget = resolveBuildTarget(passthroughArgs);

const snapshot = resolveProductVersionSnapshot();
const buildVersion = toWindowsBuildVersion(snapshot);
const linuxPackageVersion = toLinuxPackageVersion(snapshot);
const productVersion = snapshot.productVersion;
const buildEnv = normalizeEnvName(process.env.MOBILEWORK_ENV);
process.env.MOBILEWORK_ENV = buildEnv;
const identity = resolveAppIdentity({ buildEnv });
const identityOverrides = electronBuilderIdentityOverrides(identity, productVersion);

// Windows 打包需下载 NSIS / winCodeSign（electron-builder-binaries）。本地构建默认走
// npmmirror；GitHub-hosted runner 使用 electron-builder 的官方默认源，确保 nsis-resources
//（包含 StdUtils.dll）与基础 NSIS 包按同一版本完整解压。两者都可由显式环境变量覆盖。
const isCi = process.env.CI === "true" || process.env.CI === "1";
const configuredMirror =
  process.env.ELECTRON_BUILDER_BINARIES_MIRROR?.trim() ||
  process.env.npm_config_electron_builder_binaries_mirror?.trim();
if (process.platform === "win32" && (!isCi || configuredMirror)) {
  if (!configuredMirror) {
    process.env.ELECTRON_BUILDER_BINARIES_MIRROR =
      "https://npmmirror.com/mirrors/electron-builder-binaries/";
  }
}

console.log(
  `[electron-builder] productVersion=${productVersion} linuxPackageVersion=${linuxPackageVersion} buildVersion=${buildVersion} env=${identity.env} appId=${identity.appId}`,
);

// ⚠️⚠️ 绝对不要用 `--config.<key>=<value>` 点号参数来覆盖配置。⚠️⚠️
//
// 实测（2026-08，electron-builder 25.1.8）这条路在 CI 上会被**静默忽略**，而在本地又会
// 因为 `version` 根本不是合法配置属性而 schema 硬报错 —— 要么悄悄失效、要么直接崩：
//   · 曾经的 `--config.version` / `--config.buildVersion`：从未生效。所有平台的安装包名
//     都是 package.json 的 semver（MobileWork-Setup-2026.1.1-1.exe、
//     mobilework-mac-arm64-1.0.1.dmg），而不是 MW-V*；Info.plist 同理。
//   · 曾经的 `--config.<platform>.icon`：从未生效，uat 包带着正式版图标发了出去。
//
// 现在改成两条都不经过命令行合并的确定性路径：
//   · 应用图标 → scripts/electron-build.mjs 按 MOBILEWORK_ENV 把对应那套物化到
//     resources/icons/app/，electron-builder.yml 只认这个固定路径。
//   · 版本号   → 解析 electron-builder.yml 并应用覆盖，生成完整 JSON 配置文件，
//     再用单个 `--config <file>` 传入；不使用会合并回已排除资源的 extends。
//
// 版本键的选择：electron-builder 没有顶层 `version` 配置项（schema 里就没这个键）。
// 应用版本取自 package.json，`extraMetadata.version` 会写入 deb/rpm control、AppImage
// 等 Linux 元数据 —— 必须是数字开头的 semver（dpkg 拒绝 MW-V*）。
// 安装包文件名与 mac About 仍展示 productVersion（MW-V*），通过 artifactName 字面量
// 与 mac.extendInfo.CFBundleShortVersionString 注入。
// `buildVersion` → mac CFBundleVersion / win FileVersion（四段数字）。
// Windows 还会在 signAndEditResources / NSIS VIProductVersion 里对 extraMetadata.version
// 调 getVersionInWeirdWindowsForm()（只认 x.y.z 四段整数）；MW-V* 会触发
// Invalid major number。extraMetadata.shortVersionWindows 可绕过 exe 资源编辑；
// NSIS 主安装包需 patches/app-builder-lib@25.1.8.patch 同样优先 shortVersionWindows。
// NSIS 卸载宏按环境清不同数据根；prod/uat 都必须生成，避免沿用上一次构建残留。
writeFileSync(
  resolve(desktopRoot, "build", "installer-env.nsh"),
  installerEnvNsh(identity),
  "utf8",
);

const generatedConfigName = "electron-builder.generated.json";
// 单次和分流构建都先应用版本/身份覆盖，再按发布策略过滤资源。
const builderOverrides = {
  ...identityOverrides,
  ...macUnsignedOverrides(),
  extraMetadata: {
    version: linuxPackageVersion,
    shortVersionWindows: buildVersion,
    ...(identityOverrides?.extraMetadata ?? {}),
  },
  buildVersion,
  mac: {
    ...identityOverrides.mac,
    ...macUnsignedOverrides().mac,
    extendInfo: {
      CFBundleShortVersionString: productVersion,
    },
  },
};

const runElectronBuilder = (configName, extraArgs) => {
  const result = spawnSync(
    "pnpm",
    [
      "exec",
      "electron-builder",
      "--config",
      configName,
      ...builderArgs,
      ...extraArgs,
    ],
    {
      cwd: desktopRoot,
      stdio: "inherit",
      shell: true,
      // 与 package-electron.mjs 同一口径：pnpm exec 前不要跑依赖校验（会触发 pnpm install，
      // 出包机器常常断网），这里显式传入，单独调用本脚本时也不受宿主 pnpm 配置影响。
      // MOBILEWORK_OBFUSCATE_STAGING 供 electron-before-pack.cjs fail-closed 使用：
      // 开启混淆时，只有本脚本会把 electron/**/* 映射到 .electron-dist。
      env: {
        ...process.env,
        pnpm_config_verify_deps_before_run: "false",
        MOBILEWORK_OBFUSCATE_STAGING: "1",
      },
    },
  );
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
};

// rpm 目标要求宿主装有 rpmbuild（部分发行版默认不带）。默认 Linux 分流里 rpm 只是 deb 的附带
// 产物，缺工具导致整次打包失败会连 deb 一起丢掉，因此缺 rpmbuild 时跳过并告警。显式点名
// `--linux rpm` 时反过来必须失败：少一个用户明确要的包属于配置错误，不能静默吞掉。
const RPM_TARGET = "rpm";
const RPMBUILD_INSTALL_HINT = "apt install rpm（或 dnf install rpm-build）";

function isExecutableFile(candidate) {
  try {
    if (!statSync(candidate).isFile()) return false;
    if (process.platform !== "win32") accessSync(candidate, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * 等价 `command -v rpmbuild`：按 PATH 逐目录探测可执行文件。不启 shell（模板测试的 Windows
 * 侧没有 `command -v`），也不读 alias —— electron-builder 自己用 PATH 找 fpm 的 rpm 工具链。
 */
function findRpmbuild({ env = process.env, platform = process.platform } = {}) {
  const directories = (env.PATH ?? env.Path ?? "").split(pathDelimiter).filter(Boolean);
  const names = platform === "win32"
    ? ["rpmbuild.exe", "rpmbuild.cmd", "rpmbuild"]
    : ["rpmbuild"];
  for (const directory of directories) {
    for (const name of names) {
      const candidate = resolve(directory, name);
      if (isExecutableFile(candidate)) return candidate;
    }
  }
  return null;
}

/** 把某次运行里的 rpm 目标摘掉；摘完没有目标了就连这次运行一起去掉。 */
function withoutRpmTargets(plan) {
  const stripped = [];
  for (const run of plan) {
    if (!run.targetArgs.includes(RPM_TARGET)) {
      stripped.push(run);
      continue;
    }
    const [flag, ...targets] = run.targetArgs;
    const remaining = targets.filter((target) => target !== RPM_TARGET);
    if (remaining.length > 0) stripped.push({ ...run, targetArgs: [flag, ...remaining] });
  }
  return stripped;
}

let linuxPlan;
try {
  linuxPlan = planLinuxPackaging({ platform: buildTarget.platform, args: passthroughArgs });
} catch (error) {
  // 口径错误是配置问题，不该在 electron-builder 起来之后才炸：直接给一行可执行的提示。
  console.error(`[electron-builder] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

const explicitLinuxTargets = readLinuxTargets(passthroughArgs).targets;
const rpmRequestedExplicitly = explicitLinuxTargets.includes(RPM_TARGET);
if (linuxPlan && (rpmRequestedExplicitly || linuxPlan.some((run) => run.targetArgs.includes(RPM_TARGET)))) {
  const rpmbuild = findRpmbuild();
  if (!rpmbuild && rpmRequestedExplicitly) {
    console.error(
      `[electron-builder] 显式指定了 rpm 目标，但未找到 rpmbuild。请先安装后重试：${RPMBUILD_INSTALL_HINT}。`,
    );
    process.exit(1);
  }
  if (!rpmbuild) {
    console.warn(
      `[electron-builder] 警告：跳过 rpm：未找到 rpmbuild（${RPMBUILD_INSTALL_HINT}）；`
        + "deb 与 AppImage 照常构建，本次不产出 rpm，退出码不受影响。",
    );
    linuxPlan = withoutRpmTargets(linuxPlan);
  } else {
    console.log(`[electron-builder] rpm 目标使用 ${rpmbuild}`);
  }
}
const ymlConfig = YAML.parse(readFileSync(resolve(desktopRoot, "electron-builder.yml"), "utf8"));

// 混淆（on）：主进程从 staging 取文件，asar 内路径仍是 electron/**。
const obfuscate = resolveObfuscateConfig();
const effectiveYmlConfig = structuredClone(ymlConfig);
if (obfuscate.level !== "off") {
  const electronEntryIndex = effectiveYmlConfig.files.indexOf("electron/**/*");
  if (electronEntryIndex < 0) {
    console.error("[electron-builder] 混淆需要 files 中的 electron/**/* 条目，但未找到。");
    process.exit(1);
  }
  if (!existsSync(resolve(desktopRoot, ".electron-dist", "main.mjs"))) {
    console.error(
      "[electron-builder] 混淆需要 .electron-dist，但目录不存在；请先运行 electron-build.mjs。",
    );
    process.exit(1);
  }
  const stampPath = resolve(desktopRoot, ".electron-dist.stamp");
  const electronSourceRoot = resolve(desktopRoot, "electron");
  let stamp;
  try {
    stamp = JSON.parse(readFileSync(stampPath, "utf8"));
  } catch {
    stamp = null;
  }
  if (
    !stamp
    || stamp.level !== obfuscate.level
    || !Number.isFinite(stamp.sourceMtimeMs)
    || stamp.sourceMtimeMs < latestMtimeMs(electronSourceRoot)
  ) {
    console.error(
      "[electron-builder] .electron-dist 不是本次构建产物（stamp 缺失、开关不符或源码已更新），请重新运行 electron-build.mjs。",
    );
    process.exit(1);
  }
  effectiveYmlConfig.files[electronEntryIndex] = {
    from: ".electron-dist",
    to: "electron",
    // FileSet 不受 yml 顶层 files 的负向规则影响；这里补上同一份排除，
    // 防止 staging 里未来新增的 test/map 绕过 L0 清理。
    filter: ["**/*", "!**/*.test.*", "!**/*.map"],
  };
}

const distDir = resolve(desktopRoot, "dist-electron");
const clearLinuxUnpackedCache = () => {
  if (!existsSync(distDir)) return;
  for (const entry of readdirSync(distDir)) {
    if (!/^linux.*-unpacked$/.test(entry)) continue;
    const target = resolve(distDir, entry);
    if (dirname(target) !== distDir) throw new Error("Linux unpacked cache escaped output directory");
    rmSync(target, { recursive: true, force: true });
  }
};

const ARCHIVE_EXTENSIONS = [".7z", ".xz", ".tar.gz"];

/** 该份配置是否随包发行压缩包（yml 里的 from/to 两种写法都认；平台段与顶层都看）。 */
function shipsArchives(config) {
  const entries = [
    ...(config.extraResources ?? []),
    ...(config.linux?.extraResources ?? []),
    ...(config.win?.extraResources ?? []),
    ...(config.mac?.extraResources ?? []),
  ];
  return entries.some(
    (entry) => entry?.from === "resources/sidecar-archives" || entry?.to === "sidecar-archives",
  );
}

/**
 * 归档清单断言：归档目录在 electron-build 里先清空再重建，只跑部分构建步骤会打出缺
 * presets.7z / opencode-plugin-seed.7z 的安装包，且 exit 0、无告警。因此在调
 * electron-builder 前校验「组件归档 + 同名 .meta」齐全，缺一个就 fail-fast。
 */
function assertArchiveInventory({ platform, env = process.env }) {
  if (env.MOBILEWORK_SKIP_ARCHIVE_ASSERT?.trim() === "1") {
    console.log("[electron-builder] 归档清单断言已按 MOBILEWORK_SKIP_ARCHIVE_ASSERT=1 跳过");
    return;
  }
  const required = [
    // 外置组件（EXTERNALIZED_SIDECAR_ARCHIVES）本来就不随包，断言只校验随包的那几个；
    // 否则外置后每次打包都会因为"缺 libreoffice.7z"直接失败。
    {
      dir: "sidecar-archives",
      names: Object.keys(SIDECAR_ARCHIVE_SPECS).filter((name) => !EXTERNALIZED_SIDECAR_ARCHIVES.includes(name)),
    },
    { dir: "resource-archives", names: resourceArchiveNamesForPlatform(platform) },
  ];
  const missing = [];
  let present = 0;
  for (const { dir, names } of required) {
    const root = resolve(desktopRoot, "resources", dir);
    for (const name of names) {
      const hasArchive = ARCHIVE_EXTENSIONS.some((extension) => existsSync(resolve(root, `${name}${extension}`)));
      if (hasArchive) present += 1;
      else missing.push(`${dir}/${name}{${ARCHIVE_EXTENSIONS.join("|")}}`);
      if (!existsSync(resolve(root, `${name}.meta`))) missing.push(`${dir}/${name}.meta`);
    }
  }
  if (missing.length > 0) {
    console.error(
      `[electron-builder] 归档清单不完整，缺失：${missing.join("、")}；`
        + "可能只跑了部分构建步骤（prepare-sidecar-archives / prepare-resource-archives），"
        + "请用完整 package-electron 重跑；确认要跳过断言可设 MOBILEWORK_SKIP_ARCHIVE_ASSERT=1。",
    );
    process.exit(1);
  }
  console.log(`[electron-builder] 归档清单完整：${present} 个组件归档（sidecar-archives + resource-archives，含 .meta）`);
}

if (!linuxPlan) {
  const config = buildLinuxPackagingConfig({ ymlConfig: effectiveYmlConfig, overrides: builderOverrides, archives: false, arch: buildTarget.arch });
  writeFileSync(
    resolve(desktopRoot, generatedConfigName),
    JSON.stringify(config, null, 2) + "\n",
    "utf8",
  );
  if (buildTarget.platform === "linux") clearLinuxUnpackedCache();
  if (shipsArchives(config)) assertArchiveInventory({ platform: buildTarget.platform });
  runElectronBuilder(generatedConfigName, []);
  process.exit(0);
}

// Linux 分流：AppImage（散文件，挂载只读无法安装期解压）与 deb/rpm（压缩包 + postinst
// 解压）的文件集不同，而 electron-builder 的 Linux target 共享同一份 app dir，只能分两次
// 完整跑。两轮之间必须清掉 dist-electron/linux*-unpacked 中间目录 —— electron-builder
// 不保证清空，上一轮的散文件残留会原样混进本轮的 deb/rpm。
for (const run of linuxPlan) {
  const config = buildLinuxPackagingConfig({
    ymlConfig: effectiveYmlConfig,
    overrides: builderOverrides,
    archives: run.archives,
    arch: buildTarget.arch,
  });
  writeFileSync(
    resolve(desktopRoot, run.configFile),
    JSON.stringify(config, null, 2) + "\n",
    "utf8",
  );
  clearLinuxUnpackedCache();
  console.log(
    `[electron-builder] linux split run: ${run.name} (${run.archives ? "archives -> postinst extract" : "loose files"}) targets=${run.targetArgs.slice(1).join(",")}`,
  );
  if (shipsArchives(config)) assertArchiveInventory({ platform: buildTarget.platform });
  runElectronBuilder(run.configFile, run.targetArgs);
}
process.exit(0);
