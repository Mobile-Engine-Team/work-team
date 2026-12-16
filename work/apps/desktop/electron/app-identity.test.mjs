import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  PROD_IDENTITY,
  UAT_IDENTITY,
  DEV_IDENTITY,
  ALL_IDENTITIES,
  resolveAppIdentity,
  linuxInstallDir,
  artifactNames,
  electronBuilderIdentityOverrides,
  installerEnvNsh,
} = require("./app-identity.cjs");

describe("app-identity", () => {
  it("enumerates every exported channel identity so all-ids consumers cannot drop a channel", () => {
    assert.deepEqual(ALL_IDENTITIES.map((identity) => identity.env), ["prod", "uat", "dev"]);
    // 新增渠道只要导出 *_IDENTITY 就必须进 ALL_IDENTITIES，否则沙箱运行目录、残留清理等
    // 「全渠道」消费者会静默漏掉它。
    const exportedIdentities = Object.entries(require("./app-identity.cjs"))
      .filter(([key]) => key.endsWith("_IDENTITY"))
      .map(([, identity]) => identity);
    for (const identity of exportedIdentities) {
      assert.ok(ALL_IDENTITIES.includes(identity), `${identity.env} 未加入 ALL_IDENTITIES`);
    }
    assert.equal(ALL_IDENTITIES.length, exportedIdentities.length);
    // 各渠道数据根互不相同：任一渠道的 dataDirName 被复制会让沙箱运行目录少登记一个根。
    assert.equal(
      new Set(ALL_IDENTITIES.map((identity) => identity.dataDirName)).size,
      ALL_IDENTITIES.length,
    );
    for (const identity of ALL_IDENTITIES) {
      assert.ok(
        identity.dataDirName.startsWith("cmcc/.mobilework"),
        `${identity.env} 的数据根应在 cmcc 下：${identity.dataDirName}`,
      );
    }
  });

  it("generates prod installation identity under cmcc", () => {
    const id = resolveAppIdentity({ buildEnv: "prod" });
    assert.equal(id, PROD_IDENTITY);
    assert.equal(resolveAppIdentity({}), PROD_IDENTITY);
    assert.equal(id.appId, "com.chinamobile.mobilework");
    assert.equal(id.productName, "MobileWork");
    assert.equal(id.protocolScheme, "mobilework");
    assert.equal(id.executableName, "MobileWork");
    assert.equal(id.linuxExecutableName, "mobilework");
    assert.equal(id.linuxCommandName, "MobileWork");
    assert.equal(id.linuxPackageName, "com.chinamobile.mobilework");
    assert.equal(id.dataDirName, "cmcc/.mobilework");
    assert.equal(id.defaultWorkspaceName, "cmcc/MobileWork");
    assert.equal(id.updateDirName, "MobileWorkUpdate");
    assert.equal(linuxInstallDir(id), "/opt/CMCC/MobileWork");
    assert.equal(Object.hasOwn(id, "automationsDirName"), false);
    assert.equal(electronBuilderIdentityOverrides(PROD_IDENTITY, "MW-V1.0.1").appId, id.appId);
    assert.deepEqual(artifactNames(id, "MW-V1.0.1"), {
      nsis: "MobileWork-Setup-win-MW-V1.0.1.${ext}",
      mac: "MobileWork-Setup-Mac-${arch}-MW-V1.0.1.${ext}",
      linux: "MobileWork-Setup-Linux-${arch}-MW-V1.0.1.${ext}",
    });
  });

  it("splits uat install identity from prod", () => {
    const id = resolveAppIdentity({ buildEnv: "uat" });
    assert.equal(id, UAT_IDENTITY);
    assert.equal(id.appId, "com.chinamobile.mobilework.uat");
    assert.equal(id.productName, "MobileWork_UAT");
    assert.equal(id.packageName, "mobilework-public-uat");
    assert.equal(id.protocolScheme, "mobilework-uat");
    assert.equal(id.dataDirName, "cmcc/.mobilework_uat");
    assert.equal(id.defaultWorkspaceName, "cmcc/MobileWork_uat");
    assert.equal(id.updateDirName, "MobileWorkUatUpdate");
    assert.equal(linuxInstallDir(id), "/opt/CMCC/MobileWork-UAT");
    assert.equal(Object.hasOwn(id, "automationsDirName"), false);
    assert.equal(id.oidcRedirectUri, "http://127.0.0.1:11457/callback");

    const overrides = electronBuilderIdentityOverrides(id, "MW-V1.0.1");
    assert.ok(overrides);
    assert.equal(overrides.appId, id.appId);
    assert.equal(overrides.productName, id.productName);
    assert.equal(overrides.extraMetadata.name, id.packageName);
    assert.deepEqual(overrides.protocols[0].schemes, ["mobilework-uat"]);
    assert.equal(overrides.nsis.shortcutName, "MobileWork_UAT");
    assert.equal(overrides.nsis.uninstallDisplayName, "MobileWork_UAT");
    assert.equal(overrides.mac.executableName, "MobileWork_UAT");
    assert.equal(overrides.linux.executableName, "mobilework-uat");
    assert.equal(overrides.deb.packageName, "com.chinamobile.mobilework.uat");
    assert.equal(overrides.rpm.packageName, "com.chinamobile.mobilework.uat");
    assert.equal(overrides.extraMetadata.desktopName, "mobilework-uat.desktop");
    assert.deepEqual(overrides.extraMetadata.mobileworkLinux, {
      installDir: "CMCC/MobileWork-UAT",
      commandName: "MobileWork-UAT",
    });
    assert.equal(overrides.nsis.artifactName, "MobileWork-UAT-Setup-win-MW-V1.0.1.${ext}");
  });

  it("keeps dev isolation with its own data root", () => {
    const id = resolveAppIdentity({ dev: true, buildEnv: "uat" });
    assert.equal(id, DEV_IDENTITY);
    assert.equal(id.appId, "com.chinamobile.mobilework.dev");
    assert.equal(id.productName, "MobileWork_DEV");
    assert.equal(id.dataDirName, "cmcc/.mobilework_dev");
    assert.equal(id.defaultWorkspaceName, "cmcc/MobileWork_dev");
    assert.equal(id.updateDirName, "MobileWorkDevUpdate");
    assert.equal(Object.hasOwn(id, "automationsDirName"), false);
    assert.equal(electronBuilderIdentityOverrides(id), null);
  });

  it("emits NSIS defines for the active identity", () => {
    const nsh = installerEnvNsh(UAT_IDENTITY);
    assert.ok(nsh.includes('!define MW_WORKSPACE_DIR "cmcc\\MobileWork_uat"'));
    assert.ok(nsh.includes('!define MW_DATA_DIR "cmcc\\.mobilework_uat"'));
    assert.ok(nsh.includes('!define MW_INSTALL_PARENT "CMCC"'));
    assert.match(nsh, /!define MW_APP_ID "com\.chinamobile\.mobilework\.uat"/);
    assert.match(nsh, /!define MW_PRODUCT_FAMILY "MobileWork"/);
    assert.doesNotMatch(nsh, /MW_AUTOMATIONS_DIR/);
  });
});
