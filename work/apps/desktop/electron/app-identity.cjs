/**
 * Prod / UAT / Dev 桌面应用身份的唯一事实来源。
 *
 * 本分支（develop_public，公众版）的用户级目录统一放在 `~/cmcc` 下：
 *
 *   prod: ~/cmcc/.mobilework      + ~/cmcc/MobileWork
 *   uat : ~/cmcc/.mobilework_uat  + ~/cmcc/MobileWork_uat
 *   dev : ~/cmcc/.mobilework_dev  + ~/cmcc/MobileWork_dev
 *
 * 目标：prod / uat 安装包可并排安装、并行运行（不同 appId / 产品名 / 协议 /
 * 安装目录 / 数据根 / OIDC 回调端口）。dev 沿用既有隔离（MOBILEWORK_DEV_MODE），
 * 并使用自己的持久数据根，不再写穿正式版数据。
 *
 * 放在 electron/ 以便运行时 main.mjs 与 electron-builder.yml 的 electron 白名单天然打包；
 * 构建脚本（electron-builder-run.mjs 等）从源码侧 require 同一份。
 * 不要在 yml / main 里再写死一份。
 */

// 应用内品牌与系统安装名称是不同概念；各公众版渠道的界面统一使用这一品牌名。
const IN_APP_PRODUCT_NAME = "MobileWork";

// Windows 与 Linux 默认安装目录的父目录；末段是各渠道的 executableName。
const INSTALL_PARENT_DIR = "CMCC";

// executableName 是 Windows exe 名和安装目录末段；Linux 的实际程序、desktop 与图标名
// 取 linuxExecutableName，/usr/bin 入口取 linuxCommandName，deb/rpm 包名取 linuxPackageName。
// packageName 只作内部 package.json name 与本地 appCode，不再决定系统可见名称。
const PROD_IDENTITY = Object.freeze({
  env: "prod",
  appId: "com.chinamobile.mobilework",
  productName: IN_APP_PRODUCT_NAME,
  packageName: "mobilework-public",
  executableName: "MobileWork",
  linuxExecutableName: "mobilework",
  linuxCommandName: "MobileWork",
  linuxPackageName: "com.chinamobile.mobilework",
  protocolScheme: "mobilework",
  protocolName: "MobileWork",
  dataDirName: "cmcc/.mobilework",
  defaultWorkspaceName: "cmcc/MobileWork",
  shortcutName: "MobileWork",
  uninstallDisplayName: "MobileWork",
  updateDirName: "MobileWorkUpdate",
  artifactPrefix: "MobileWork",
  oidcRedirectUri: "http://127.0.0.1:11456/callback",
  browserAutomationPort: 19222,
  innerBrowserCdpPort: 19333,
});

const UAT_IDENTITY = Object.freeze({
  env: "uat",
  appId: "com.chinamobile.mobilework.uat",
  productName: `${IN_APP_PRODUCT_NAME}_UAT`,
  packageName: "mobilework-public-uat",
  executableName: "MobileWork-UAT",
  linuxExecutableName: "mobilework-uat",
  linuxCommandName: "MobileWork-UAT",
  linuxPackageName: "com.chinamobile.mobilework.uat",
  protocolScheme: "mobilework-uat",
  protocolName: "MobileWork_UAT",
  dataDirName: "cmcc/.mobilework_uat",
  defaultWorkspaceName: "cmcc/MobileWork_uat",
  shortcutName: "MobileWork_UAT",
  uninstallDisplayName: "MobileWork_UAT",
  updateDirName: "MobileWorkUatUpdate",
  artifactPrefix: "MobileWork-UAT",
  oidcRedirectUri: "http://127.0.0.1:11457/callback",
  browserAutomationPort: 19223,
  innerBrowserCdpPort: 19334,
});

/** Dev 使用独立持久数据根；Electron userData 段仍用 electron-dev 区分未打包运行。 */
const DEV_IDENTITY = Object.freeze({
  env: "dev",
  appId: "com.chinamobile.mobilework.dev",
  productName: `${IN_APP_PRODUCT_NAME}_DEV`,
  packageName: "mobilework-public-dev",
  executableName: "MobileWork-Dev",
  linuxExecutableName: "mobilework-dev",
  linuxCommandName: "MobileWork-Dev",
  linuxPackageName: "com.chinamobile.mobilework.dev",
  // 未打包不注册默认协议客户端。
  protocolScheme: "mobilework-dev",
  protocolName: "MobileWork_DEV",
  dataDirName: "cmcc/.mobilework_dev",
  defaultWorkspaceName: "cmcc/MobileWork_dev",
  shortcutName: "MobileWork_DEV",
  uninstallDisplayName: "MobileWork_DEV",
  updateDirName: "MobileWorkDevUpdate",
  artifactPrefix: "MobileWork-Dev",
  oidcRedirectUri: "http://127.0.0.1:11458/callback",
  browserAutomationPort: 19224,
  innerBrowserCdpPort: 19335,
});

/**
 * @typedef {typeof PROD_IDENTITY | typeof UAT_IDENTITY | typeof DEV_IDENTITY} AppIdentity
 */

/**
 * 全部渠道身份。「全渠道」类枚举从这里派生，新增渠道只改本文件：沙箱运行目录要把
 * 三套数据根都登记（同机并存的另一套渠道数据根也会被任务或插件触达，见
 * docs/designs/sandbox-runtime-dirs-and-whitelist.md §2.2）。
 */
const ALL_IDENTITIES = Object.freeze([PROD_IDENTITY, UAT_IDENTITY, DEV_IDENTITY]);

/**
 * @param {{ buildEnv?: string | null, dev?: boolean }} [options]
 * @returns {AppIdentity}
 */
function resolveAppIdentity(options = {}) {
  if (options.dev) return DEV_IDENTITY;
  const env = String(options.buildEnv ?? "").trim().toLowerCase();
  if (env === "uat") return UAT_IDENTITY;
  return PROD_IDENTITY;
}

/** 相对 /opt 的 Linux 安装路径，经 extraMetadata 传给 app-builder-lib 补丁。 */
function linuxInstallRelativeDir(identity) {
  return `${INSTALL_PARENT_DIR}/${identity.executableName}`;
}

function linuxInstallDir(identity) {
  return `/opt/${linuxInstallRelativeDir(identity)}`;
}

/** 安装包文件名的唯一来源；`${arch}`、`${ext}` 由 electron-builder 按目标格式展开。 */
function artifactNames(identity, productVersion) {
  const setup = `${identity.artifactPrefix}-Setup`;
  return {
    nsis: `${setup}-win-${productVersion}.\${ext}`,
    mac: `${setup}-Mac-\${arch}-${productVersion}.\${ext}`,
    linux: `${setup}-Linux-\${arch}-${productVersion}.\${ext}`,
  };
}

/** 身份源的路径用 `/` 分隔，NSIS 的 RMDir 需要反斜杠。 */
function nsisPath(value) {
  return value.replaceAll("/", "\\");
}

/** 所有安装渠道均由身份源生成配置，不依赖 yml 的旧内网版身份。 */
function electronBuilderIdentityOverrides(identity, productVersion) {
  if (!identity || identity.env === "dev") return null;
  const artifacts = artifactNames(identity, productVersion);
  return {
    appId: identity.appId,
    productName: identity.productName,
    executableName: identity.executableName,
    // electron-builder 用 linux.executableName 命名程序、desktop 和图标。麒麟安装器
    // 按 Debian 包名查已安装图标，包名与程序名不同，由 app-builder-lib 补丁在包内
    // 再放一份以包名命名的图标。
    linux: { executableName: identity.linuxExecutableName, artifactName: artifacts.linux },
    deb: { packageName: identity.linuxPackageName },
    rpm: { packageName: identity.linuxPackageName },
    mac: { executableName: identity.productName, artifactName: artifacts.mac },
    extraMetadata: {
      name: identity.packageName,
      // 否则 Electron 按 <package name>.desktop 登记默认协议，和实际安装的文件对不上。
      desktopName: `${identity.linuxExecutableName}.desktop`,
      mobileworkLinux: {
        installDir: linuxInstallRelativeDir(identity),
        commandName: identity.linuxCommandName,
      },
    },
    protocols: [
      {
        name: identity.protocolName,
        schemes: [identity.protocolScheme],
      },
    ],
    nsis: {
      shortcutName: identity.shortcutName,
      uninstallDisplayName: identity.uninstallDisplayName,
      artifactName: artifacts.nsis,
    },
  };
}

/** NSIS 卸载路径宏；构建期写入 build/installer-env.nsh。 */
function installerEnvNsh(identity) {
  const id = identity ?? PROD_IDENTITY;
  return [
    "; Generated by scripts/electron-builder-run.mjs — do not edit.",
    `!define MW_WORKSPACE_DIR "${nsisPath(id.defaultWorkspaceName)}"`,
    `!define MW_DATA_DIR "${nsisPath(id.dataDirName)}"`,
    `!define MW_INSTALL_PARENT "${INSTALL_PARENT_DIR}"`,
    `!define MW_APP_ID "${id.appId}"`,
    `!define MW_PACKAGE_NAME "${id.packageName}"`,
    `!define MW_PRODUCT_FAMILY "${PROD_IDENTITY.productName}"`,
    "",
  ].join("\n");
}

module.exports = {
  IN_APP_PRODUCT_NAME,
  PROD_IDENTITY,
  UAT_IDENTITY,
  DEV_IDENTITY,
  ALL_IDENTITIES,
  INSTALL_PARENT_DIR,
  resolveAppIdentity,
  linuxInstallRelativeDir,
  linuxInstallDir,
  artifactNames,
  electronBuilderIdentityOverrides,
  installerEnvNsh,
};
