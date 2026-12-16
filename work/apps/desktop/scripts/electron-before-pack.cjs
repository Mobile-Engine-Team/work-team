const fs = require("node:fs");
const path = require("node:path");
const { normalizeEnvName } = require("./desktop-env-file.cjs");

function buildEnvironment(desktopRoot) {
  const buildInfoPath = path.join(desktopRoot, "resources", "build-info.json");
  let buildInfo;
  try {
    buildInfo = JSON.parse(fs.readFileSync(buildInfoPath, "utf8"));
  } catch {
    throw new Error(`Missing or invalid packaged build metadata: ${buildInfoPath}`);
  }
  const environment = String(buildInfo?.buildEnv ?? "").trim().toLowerCase();
  if (environment !== "uat" && environment !== "prod") {
    throw new Error("Packaged build metadata must contain buildEnv=uat|prod");
  }
  return environment;
}

// electron-builder.yml chooses the file to copy from MOBILEWORK_ENV, while the
// installed runtime trusts build-info.json. Require both selectors to agree so
// a stale/direct electron-builder invocation cannot validate PROD but copy UAT
// (or the reverse).
function assertBuildSelectorMatches({
  desktopRoot = path.resolve(__dirname, ".."),
  selector = process.env.MOBILEWORK_ENV,
} = {}) {
  const metadataEnvironment = buildEnvironment(desktopRoot);
  if (!String(selector ?? "").trim()) {
    throw new Error("MOBILEWORK_ENV must be explicitly set to uat or prod for electron-builder");
  }
  const selectedEnvironment = normalizeEnvName(selector);
  if (selectedEnvironment !== metadataEnvironment) {
    throw new Error(
      `MOBILEWORK_ENV=${selectedEnvironment} does not match packaged buildEnv=${metadataEnvironment}`,
    );
  }
  return metadataEnvironment;
}

async function assertVenusguardBundleReady({
  desktopRoot = path.resolve(__dirname, ".."),
} = {}) {
  const {
    resolveVenusguardResourceBundle,
    verifyVenusguardBundle,
  } = await import("../electron/mobilework/venusguard-install.mjs");
  return verifyVenusguardBundle(
    resolveVenusguardResourceBundle({ desktopRoot, resourcesPath: null }),
  );
}

async function assertSkillConfigReady({ desktopRoot = path.resolve(__dirname, ".."), env = process.env } = {}) {
  const environment = assertBuildSelectorMatches({ desktopRoot, selector: env.MOBILEWORK_ENV });
  const { assertPackagedRuntimeEnv, assertSkillConfigResources } = await import("./skill-config-packaging.mjs");
  assertPackagedRuntimeEnv(desktopRoot);
  await assertSkillConfigResources({ desktopRoot });
  return { environment };
}

// 混淆开启时，只有 electron-builder-run.mjs 会把 electron/**/* 映射到 .electron-dist；
// 直接调用 electron-builder 会打包明文 electron/，且不会报错。这里统一 fail-closed。
async function assertObfuscateStagingReady({ env = process.env } = {}) {
  const { resolveObfuscateConfig } = await import("./obfuscate-config.mjs");
  const level = resolveObfuscateConfig(env).level;
  if (level !== "off" && env.MOBILEWORK_OBFUSCATE_STAGING !== "1") {
    throw new Error(
      `MOBILEWORK_OBFUSCATE=${level} 必须通过 electron-builder-run.mjs 打包；`
        + "直接调用 electron-builder 会打包明文 electron/，已阻止。",
    );
  }
}

// 配置来自身份源；生成的 Linux 钩子被 gitignore，残留时会把别的环境或旧路径打进包。
function assertPackagingIdentity(config, identity) {
  const { linuxInstallRelativeDir } = require("../electron/app-identity.cjs");
  const linux = config.extraMetadata?.mobileworkLinux;
  if (config.appId !== identity.appId || config.productName !== identity.productName
    || config.extraMetadata?.name !== identity.packageName
    || config.linux?.executableName !== identity.linuxExecutableName
    || config.deb?.packageName !== identity.linuxPackageName
    || config.rpm?.packageName !== identity.linuxPackageName
    || config.extraMetadata?.desktopName !== `${identity.linuxExecutableName}.desktop`
    || linux?.installDir !== linuxInstallRelativeDir(identity)
    || linux?.commandName !== identity.linuxCommandName) {
    throw new Error("公众版安装身份不一致，请使用 electron-builder.config.cjs 或 electron-builder-run.mjs 打包。");
  }
}

function assertLinuxHooksMatchIdentity({ desktopRoot = path.resolve(__dirname, ".."), identity }) {
  const { linuxInstallDir } = require("../electron/app-identity.cjs");
  const installDir = linuxInstallDir(identity);
  const expected = [
    ["linux-preinstall.sh", `MW_INSTALL_DIR="${installDir}"`],
    ["linux-before-remove.sh", `mw_install_dir='${installDir}'`],
  ];
  for (const [fileName, line] of expected) {
    const hookPath = path.join(desktopRoot, "build", fileName);
    if (!fs.existsSync(hookPath) || !fs.readFileSync(hookPath, "utf8").includes(line)) {
      throw new Error(`Linux 安装钩子与当前身份不一致：${hookPath} 应包含 ${line}，请先运行 electron-build.mjs。`);
    }
  }
}

async function beforePack(context) {
  await assertObfuscateStagingReady();
  const buildEnv = assertBuildSelectorMatches();
  const { resolveAppIdentity } = require("../electron/app-identity.cjs");
  const identity = resolveAppIdentity({ buildEnv });
  assertPackagingIdentity(context.packager.config, identity);
  if (context.electronPlatformName === "linux") assertLinuxHooksMatchIdentity({ identity });
  const arch = typeof context.arch === "string" ? context.arch : ["ia32", "x64", "armv7l", "arm64"][context.arch];
  const { assertMobileCoderBundle } = await import("./prepare-mobile-coder.mjs");
  assertMobileCoderBundle(path.resolve(__dirname, "../resources"), context.electronPlatformName, arch, buildEnv);
  const { materializeSandboxInstallerFlag } = await import("./prepare-mobile-coder-sandbox.mjs");
  materializeSandboxInstallerFlag({ desktopRoot: path.resolve(__dirname, ".."), platform: context.electronPlatformName, arch, buildEnv });
  await assertSkillConfigReady();
  await assertVenusguardBundleReady();
  console.log("[before-pack] Skill config verified (cloud only)");
}

module.exports = beforePack;
module.exports.default = beforePack;
module.exports.assertBuildSelectorMatches = assertBuildSelectorMatches;
module.exports.assertPackagingIdentity = assertPackagingIdentity;
module.exports.assertLinuxHooksMatchIdentity = assertLinuxHooksMatchIdentity;
module.exports.assertVenusguardBundleReady = assertVenusguardBundleReady;
module.exports.assertSkillConfigReady = assertSkillConfigReady;
module.exports.assertObfuscateStagingReady = assertObfuscateStagingReady;

