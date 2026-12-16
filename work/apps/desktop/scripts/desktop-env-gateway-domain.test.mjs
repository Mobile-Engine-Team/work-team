// 范围守护：UAT 仍走老网关（172.21.159.16:9070，/mw2yunxi 前缀）；
// PROD 已切到公网新网关（36.137.202.167:8081，/mw2yunxi/api 前缀，HTTP）。
// 反馈（4.4）与数据上报（4.6）的显式 origin 按环境分别固定。
//
// 断言对象是入库的 apps/desktop/.env.prod / .env.uat（运行期与打包期共用的唯一配置
// 来源，见 scripts/desktop-env-file.cjs）。一旦环境地址或前缀写反，这里会失败。

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const ENV_FILES = [
  {
    file: "../.env.prod",
    environment: "prod",
    gatewayOrigin: "http://36.137.202.167:8081",
    gatewayPathPrefix: "/mw2yunxi/api",
    yunxiApiPrefix: "/mw2yunxi/api/rbacmgr/api",
    cloudWebOrigin: "http://36.137.202.167:8081",
    cloudWebProtocol: "http:",
    cloudWebIsDomain: false,
    reportPath: "/mw2yunxi/api/mobilework-collection/openapi/v1/unified/batch/report",
    otelEndpoint: "http://36.137.202.167:8081/otelops2",
    portalDomainName: "http://36.137.202.167:8081",
  },
  {
    file: "../.env.uat",
    environment: "uat",
    gatewayOrigin: "http://172.21.159.16:9070",
    gatewayPathPrefix: "/mw2yunxi",
    yunxiApiPrefix: "/mw2yunxi/rbacmgr/api",
    cloudWebOrigin: "https://mobileworkuat.hq.cmcc:9070",
    cloudWebProtocol: "https:",
    cloudWebIsDomain: true,
    reportPath: "/mw2yunxi/mobilework-collection/openapi/v1/unified/batch/report",
    otelEndpoint: "http://172.21.159.16:9070/otelops2",
    portalDomainName: "http://mobileworkuat.hq.cmcc:9070",
  },
];

/** 极简 env 解析：值里不含引号/转义，与 scripts/desktop-env-file.cjs 的取值口径一致。 */
function parseEnvFile(text) {
  /** @type {Record<string, string>} */
  const env = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const separator = line.indexOf("=");
    if (separator <= 0) continue;
    env[line.slice(0, separator).trim()] = line.slice(separator + 1).trim();
  }
  return env;
}

function isIpv4(host) {
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host);
}

describe("网关与环境：UAT 老网关 /mw2yunxi，PROD 新公网网关 /mw2yunxi/api", () => {
  for (const config of ENV_FILES) {
    const env = parseEnvFile(readFileSync(new URL(config.file, import.meta.url), "utf8"));

    it(`${config.environment}：网关 origin / API 前缀 / 云犀前缀与配置一致`, () => {
      assert.equal(new URL(env.CMCC_BASE).origin, config.gatewayOrigin);
      assert.equal(env.MW_GATEWAY_PATH_PREFIX, config.gatewayPathPrefix);
      assert.equal(env.YUNXI_API_PREFIX, config.yunxiApiPrefix);
      for (const key of ["OIDC_BASE_URL", "CMCC_BASE"]) {
        assert.ok(env[key], `${key} 未配置`);
        assert.equal(new URL(env[key]).protocol, "http:");
        assert.equal(isIpv4(new URL(env[key]).hostname), true);
      }
    });

    it(`${config.environment}：范围内 origin 与配置一致`, () => {
      assert.equal(env.MOBILEWORK_CLOUD_WEB_ORIGIN, config.cloudWebOrigin);
      const url = new URL(env.MOBILEWORK_CLOUD_WEB_ORIGIN);
      assert.equal(url.protocol, config.cloudWebProtocol);
      assert.equal(url.pathname, "/");
      assert.equal(url.search, "");
      assert.equal(url.hash, "");
      assert.equal(isIpv4(url.hostname), !config.cloudWebIsDomain);
    });

    it(`${config.environment}：数据上报端点同源且路径含本环境前缀`, () => {
      const endpoint = env.MW_REPORT_ENDPOINT;
      assert.ok(endpoint, "MW_REPORT_ENDPOINT 未配置");
      const url = new URL(endpoint);
      assert.equal(url.protocol, config.cloudWebProtocol);
      assert.equal(url.origin, config.cloudWebOrigin);
      assert.equal(url.pathname, config.reportPath);
    });

    it(`${config.environment}：OTEL / 门户域名保持本环境配置，移除录制专用配置`, () => {
      assert.equal(env.MW_OTEL_PLUGIN_ENDPOINT, config.otelEndpoint);
      assert.equal(Object.keys(env).some((key) => key.startsWith("MW_RECORDING_")), false);
      assert.equal(env.MOBILEWORK_DOMAIN_NAME, config.portalDomainName);
    });
  }
});
