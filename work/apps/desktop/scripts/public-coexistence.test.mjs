import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { linuxAutostartFilePath } from "../electron/login-item.mjs";
import { resolveUpdateRecoveryPaths } from "../electron/update/recovery-paths.mjs";
import { createDesktopPathContext } from "../electron/desktop-path-context.mjs";

const require = createRequire(import.meta.url);
const {
  ALL_IDENTITIES, IN_APP_PRODUCT_NAME, PROD_IDENTITY, artifactNames, electronBuilderIdentityOverrides, installerEnvNsh,
} = require("../electron/app-identity.cjs");
const builderRequire = createRequire(require.resolve("electron-builder/package.json"));
const libraryRequire = createRequire(builderRequire.resolve("app-builder-lib/package.json"));
const { AppInfo } = libraryRequire("./out/appInfo.js");
const { PlatformPackager } = libraryRequire("./out/index.js");
const { Arch } = libraryRequire("builder-util");
const desktopRoot = path.resolve(import.meta.dirname, "..");

test("应用内品牌与正式版系统名称都是 MobileWork，测试和开发渠道另有标记", () => {
  assert.equal(IN_APP_PRODUCT_NAME, "MobileWork");
  assert.deepEqual(ALL_IDENTITIES.map((id) => id.productName), ["MobileWork", "MobileWork_UAT", "MobileWork_DEV"]);
});

test("各公众版渠道的安装、协议、数据和监听身份互不重叠", () => {
  for (const key of ["appId", "packageName", "executableName", "linuxExecutableName", "linuxCommandName", "linuxPackageName",
    "protocolScheme", "dataDirName", "defaultWorkspaceName", "updateDirName", "artifactPrefix",
    "oidcRedirectUri", "browserAutomationPort", "innerBrowserCdpPort"]) {
    assert.equal(new Set(ALL_IDENTITIES.map((id) => id[key])).size, ALL_IDENTITIES.length, key);
  }
  const ports = ALL_IDENTITIES.flatMap((id) => [
    Number(new URL(id.oidcRedirectUri).port), id.browserAutomationPort, id.innerBrowserCdpPort,
  ]);
  assert.equal(new Set(ports).size, ports.length);
  for (const port of [1456, 9222, 9333, 18002]) assert.ok(!ports.includes(port));
  for (const id of ALL_IDENTITIES) {
    assert.ok(id.appId.startsWith("com.chinamobile.mobilework"));
    assert.ok(id.packageName.startsWith("mobilework-public"));
    assert.ok(id.linuxPackageName.startsWith("com.chinamobile.mobilework"));
    const autostart = linuxAutostartFilePath("/home/tester", id.appId);
    assert.notEqual(autostart, linuxAutostartFilePath("/home/tester", "com.mobilework.app"));
    for (const dev of [false, true]) {
      const ctx = createDesktopPathContext({
        systemHomeDir: "/home/tester",
        userDataDir: path.join("/home/tester", id.dataDirName, "electron"),
        dev, dataDirName: id.dataDirName, defaultWorkspaceName: id.defaultWorkspaceName,
      });
      assert.equal(ctx.persistent.rootDir, path.join("/home/tester", id.dataDirName));
      assert.ok(!ctx.persistent.rootDir.startsWith("/home/tester/.mobilework/"));
    }
    assert.equal(
      resolveUpdateRecoveryPaths({ updateDirName: id.updateDirName, platform: "linux", env: {} }).downloadDir,
      `/tmp/${id.updateDirName}`,
    );
  }
});

for (const id of ALL_IDENTITIES.filter((id) => id.env !== "dev")) {
  test(`${id.env} 在真实打包器中生成独立的三平台安装身份`, () => {
    const config = electronBuilderIdentityOverrides(id, "MW-V1.0.1");
    const info = { metadata: { name: id.packageName, version: "1.0.0" }, config };
    const mac = new AppInfo(info, undefined, config.mac);
    const win = new AppInfo(info);
    const linux = new AppInfo(info, undefined, config.linux);
    assert.equal(mac.id, id.appId);
    assert.equal(mac.productFilename, id.productName, "macOS 应用文件名使用系统名称");
    assert.equal(win.productFilename, id.executableName, "Windows 使用 executableName");
    assert.equal(linux.productFilename, id.linuxExecutableName, "Linux 程序、desktop、图标使用小写程序名");
    assert.equal(config.nsis.shortcutName, id.productName);
    assert.equal(config.nsis.uninstallDisplayName, id.productName);
    assert.deepEqual(config.protocols[0].schemes, [id.protocolScheme]);
    const result = spawnSync(process.execPath, ["-e", "console.log(JSON.stringify(require('./electron-builder.config.cjs')))"], {
      cwd: desktopRoot, encoding: "utf8", env: { ...process.env, MOBILEWORK_ENV: id.env },
    });
    assert.equal(result.status, 0, result.stderr);
    const direct = JSON.parse(result.stdout);
    assert.equal(direct.appId, id.appId);
    assert.equal(direct.mac.executableName, id.productName);
    assert.equal(direct.extraMetadata.name, id.packageName);
    assert.equal(direct.extraMetadata.desktopName, `${id.linuxExecutableName}.desktop`);
    assert.equal(direct.linux.executableName, id.linuxExecutableName);
    assert.equal(direct.linux.icon, "resources/icons/app/icon.png", "linux 其余配置不能被浅合并丢掉");
    assert.ok(direct.linux.extraResources.length, "linux.extraResources 不能丢");
    assert.equal(direct.deb.packageName, id.linuxPackageName);
    assert.equal(direct.deb.afterInstall, "build/linux-after-install.sh", "deb 其余配置不能丢");
    assert.equal(direct.rpm.packageName, id.linuxPackageName);
    assert.ok(direct.rpm.fpm.length, "rpm.fpm 不能丢");
    assert.equal(direct.artifactName, undefined);
    for (const name of [direct.nsis.artifactName, direct.mac.artifactName, direct.linux.artifactName]) {
      assert.match(name, new RegExp(`^${id.artifactPrefix}-Setup-.+-MW-V\\d+\\.\\d+\\.\\d+\\.\\$\\{ext\\}$`));
    }
    assert.ok(direct.mac.target.length);
  });
}

test("真实打包器按 G 列展开各格式的安装包文件名", () => {
  const names = artifactNames(PROD_IDENTITY, "MW-V1.0.1");
  const expand = (buildKey, artifactName, ext, arch) => {
    const packager = Object.create(PlatformPackager.prototype);
    Object.assign(packager, {
      appInfo: new AppInfo({ metadata: { name: PROD_IDENTITY.packageName, version: "1.0.0" }, config: {} }),
      platform: { buildConfigurationKey: buildKey },
      info: { config: {} },
      platformSpecificBuildOptions: { artifactName },
    });
    return packager.expandArtifactNamePattern(undefined, ext, arch);
  };
  assert.equal(expand("win", names.nsis, "exe", Arch.x64), "MobileWork-Setup-win-MW-V1.0.1.exe");
  assert.equal(expand("mac", names.mac, "dmg", Arch.arm64), "MobileWork-Setup-Mac-arm64-MW-V1.0.1.dmg");
  assert.equal(expand("mac", names.mac, "zip", Arch.x64), "MobileWork-Setup-Mac-x64-MW-V1.0.1.zip");
  assert.equal(expand("linux", names.linux, "deb", Arch.x64), "MobileWork-Setup-Linux-amd64-MW-V1.0.1.deb");
  assert.equal(expand("linux", names.linux, "rpm", Arch.x64), "MobileWork-Setup-Linux-x86_64-MW-V1.0.1.rpm");
  assert.equal(expand("linux", names.linux, "AppImage", Arch.x64), "MobileWork-Setup-Linux-x86_64-MW-V1.0.1.AppImage");
  assert.equal(expand("linux", names.linux, "deb", Arch.arm64), "MobileWork-Setup-Linux-arm64-MW-V1.0.1.deb");
});

test("NSIS 两种安装模式都放在 CMCC 父目录下，卸载时只收尾空的父目录", () => {
  const multiUser = readFileSync(libraryRequire.resolve("./templates/nsis/multiUser.nsh"), "utf8");
  assert.equal(multiUser.match(/\$0\\\$\{MW_INSTALL_PARENT\}\\\$\{APP_FILENAME\}/g)?.length, 2);
  assert.doesNotMatch(multiUser, /\$0\\\$\{APP_FILENAME\}/);
  assert.ok(installerEnvNsh(PROD_IDENTITY).includes('!define MW_INSTALL_PARENT "CMCC"'));
  const installer = readFileSync(path.join(desktopRoot, "build/installer.nsh"), "utf8");
  // 只收尾「默认安装路径」的空父目录：末两级必须分别是应用目录与安装父目录，
  // 且 RMDir 不带 /r（父目录里还有别的内容时自动失败）。自定义路径不匹配就不动。
  const uninstall = installer.match(/!macro customUnInstall[\s\S]*?!macroend/)[0];
  assert.match(uninstall, /\$\{un\.GetFileName\} "\$INSTDIR" \$0/);
  assert.match(uninstall, /\$\{un\.GetParent\} "\$INSTDIR" \$1/);
  assert.match(uninstall, /StrCmp \$0 "\$\{APP_FILENAME\}"/);
  assert.match(uninstall, /StrCmp \$2 "\$\{MW_INSTALL_PARENT\}"/);
  assert.match(uninstall, /RMDir "\$1"/);
  assert.doesNotMatch(uninstall, /RMDir \/r "\$1"/);
});

test("内网公共临时目录不再由公众版卸载器删除", () => {
  const installer = readFileSync(path.join(desktopRoot, "build/installer.nsh"), "utf8");
  assert.doesNotMatch(installer, /RMDir[^\n]*\$TEMP\\mobilework-(?:case-resources|engine-warm)/);
});
