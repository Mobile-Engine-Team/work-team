// 标准入口和直接调用 electron-builder 共用身份来源。
const { readFileSync } = require("node:fs");
const path = require("node:path");
const YAML = require("yaml");
const { resolveAppIdentity, electronBuilderIdentityOverrides } = require("./electron/app-identity.cjs");
const { normalizeEnvName } = require("./scripts/desktop-env-file.cjs");
const { resolveProductVersionSnapshot } = require("./scripts/resolve-product-version.mjs");
const identity = resolveAppIdentity({ buildEnv: normalizeEnvName(process.env.MOBILEWORK_ENV) });
const base = YAML.parse(readFileSync(path.join(__dirname, "electron-builder.yml"), "utf8"));
const overrides = electronBuilderIdentityOverrides(identity, resolveProductVersionSnapshot().productVersion);
module.exports = {
  ...base,
  ...overrides,
  // 身份覆盖只带少量字段；浅合并会丢掉 yml 里 linux/deb/rpm 的其余配置
  // （icon、extraResources、target、afterInstall、fpm 等），这里显式回填。
  linux: { ...base.linux, ...overrides.linux },
  deb: { ...base.deb, ...overrides.deb },
  rpm: { ...base.rpm, ...overrides.rpm },
  extraMetadata: { ...base.extraMetadata, ...overrides.extraMetadata },
  nsis: { ...base.nsis, ...overrides.nsis },
  mac: { ...base.mac, ...overrides.mac },
};
