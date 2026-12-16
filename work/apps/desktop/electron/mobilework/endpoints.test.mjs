// endpoints.mjs：内网地址派生的唯一事实来源。
//
// 这里主要盯两类回归：
//   1) 派生不出来时必须返回 null，绝不能回落到某个具体地址（回落 = 测试包静默连生产）；
//   2) `new URL("host:9070/x")` 这类不抛错但 origin 为字符串 "null" 的输入必须被拦住。
//
// 所有用例都显式传入 env 对象并清掉同名 process.env，避免读到构建机上的 .env.prod。

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import desktopEnvFile from "../../scripts/desktop-env-file.cjs";
import { parseDemoEnv } from "../demo-env.mjs";
import { createDownloadHostAllowlist, evaluateDownloadUrlPolicy } from "../update/download-hosts.mjs";
import { resolveTrustedMobileworkContext } from "./trusted-mobilework-context.mjs";

import {
  assetsAdminBaseUrl,
  availableVersionsUrl,
  checkMessageUrl,
  cloudConfigResolveUrl,
  cloudWebOrigin,
  feedbackSubmitUrl,
  gatewayOrigin,
  gatewayApiBase,
  gatewayPathPrefix,
  isTrustedAccountExternalUrl,
  kfFeedbackUrl,
  llmGatewayBaseUrl,
  officeProbeTarget,
  oidcWebLoginUrl,
  originOf,
  portalBaseUrl,
  portalDomainNameBase,
  pointUsedUrl,
  runtimeEndpoints,
  remainTokenPointUrl,
  venusguardIngestBaseUrl,
  yunxiMyUsageUrl,
  yunxiWebAppPath,
  updateApiBaseUrl,
  preloginUpdateCheckUrl,
  updateDownloadHosts,
} from "./endpoints.mjs";

const MANAGED_KEYS = [
  "CMCC_BASE",
  "MW_GATEWAY_PATH_PREFIX",
  "OIDC_BASE_URL",
  "MOBILEWORK_ASSETS_API_BASE",
  "VITE_MOBILEWORK_ASSETS_API_BASE",
  "MOBILEWORK_UPDATE_API_BASE",
  "MOBILEWORK_UPDATE_PRELOGIN_CHECK_URL",
  "MOBILEWORK_UPDATE_AVAILABLE_VERSIONS_URL",
  "MOBILEWORK_UPDATE_DOWNLOAD_HOSTS",
  "MOBILEWORK_CLOUD_WEB_ORIGIN",
  "MOBILEWORK_FEEDBACK_SUBMIT_URL",
  "MOBILEWORK_CLOUD_CONFIG_API_BASE",
  "MOBILEWORK_VENUSGUARD_API_BASE",
  "MOBILEWORK_ENV_NAME",
  "MOBILEWORK_GATEWAY_BASE",
  "MOBILEWORK_DOMAIN_NAME",
];

let saved = {};

beforeEach(() => {
  saved = {};
  for (const key of MANAGED_KEYS) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
});

afterEach(() => {
  for (const key of MANAGED_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

describe("gatewayPathPrefix / gatewayApiBase", () => {
  it("缺省老前缀，可按环境覆盖为 PROD 新前缀", () => {
    assert.equal(gatewayPathPrefix({}), "/mw2yunxi");
    assert.equal(gatewayPathPrefix({ MW_GATEWAY_PATH_PREFIX: "/mw2yunxi/api/" }), "/mw2yunxi/api");
    assert.equal(gatewayApiBase({ CMCC_BASE: "http://gw.example.test:8081" }), "http://gw.example.test:8081/mw2yunxi");
    assert.equal(
      gatewayApiBase({ CMCC_BASE: "http://gw.example.test:8081", MW_GATEWAY_PATH_PREFIX: "/mw2yunxi/api" }),
      "http://gw.example.test:8081/mw2yunxi/api",
    );
    assert.equal(gatewayApiBase({}), null);
  });
});

describe("originOf", () => {
  it("解析绝对 http(s) 地址的 origin", () => {
    assert.equal(originOf("http://10.0.0.1:9070"), "http://10.0.0.1:9070");
    assert.equal(originOf("https://gw.example.com/api/v1/userInfo/"), "https://gw.example.com");
  });

  it("拒绝漏掉协议头的写法", () => {
    assert.equal(originOf("10.0.0.1:9070"), null);
    assert.equal(originOf("gw.example.com"), null);
  });

  it("拒绝 origin 为字符串 \"null\" 的输入（new URL 不抛错，但地址不可用）", () => {
    assert.equal(new URL("host:9070/x").origin, "null"); // 前提成立才有这条防线
    assert.equal(originOf("host:9070/x"), null);
  });

  it("拒绝非 http(s) 协议与空值", () => {
    assert.equal(originOf("ftp://gw.example.com"), null);
    assert.equal(originOf("file:///etc/hosts"), null);
    assert.equal(originOf(""), null);
    assert.equal(originOf(undefined), null);
  });
});

describe("gatewayOrigin", () => {
  it("优先取 CMCC_BASE", () => {
    const env = { CMCC_BASE: "http://gw.example.com:9070", OIDC_BASE_URL: "http://idp.example.com/api/" };
    assert.equal(gatewayOrigin(env), "http://gw.example.com:9070");
  });

  it("CMCC_BASE 缺失时回落 OIDC_BASE_URL 的 origin", () => {
    assert.equal(gatewayOrigin({ OIDC_BASE_URL: "http://idp.example.com:9070/api/v1/userInfo/" }), "http://idp.example.com:9070");
  });

  it("CMCC_BASE 格式非法时也回落，而不是把非法值传下去", () => {
    const env = { CMCC_BASE: "gw.example.com:9070", OIDC_BASE_URL: "http://idp.example.com:9070/api/" };
    assert.equal(gatewayOrigin(env), "http://idp.example.com:9070");
  });

  it("process.env 覆盖 env 文件的值", () => {
    process.env.CMCC_BASE = "http://from-process-env.example.com";
    assert.equal(gatewayOrigin({ CMCC_BASE: "http://from-file.example.com" }), "http://from-process-env.example.com");
  });

  it("都取不到时返回 null（不回落任何具体地址）", () => {
    assert.equal(gatewayOrigin({}), null);
  });
});

describe("portalDomainNameBase", () => {
  it("读取合法 https 域名并 trim 尾斜杠", () => {
    assert.equal(
      portalDomainNameBase({ MOBILEWORK_DOMAIN_NAME: "https://mobilework.hq.cmcc/" }),
      "https://mobilework.hq.cmcc",
    );
    assert.equal(
      portalDomainNameBase({ MOBILEWORK_DOMAIN_NAME: "http://mobileworkuat.hq.cmcc" }),
      "http://mobileworkuat.hq.cmcc",
    );
  });

  it("未配置时返回 null（不向 CMCC_BASE 回落）", () => {
    assert.equal(portalDomainNameBase({}), null);
    assert.equal(
      portalDomainNameBase({ CMCC_BASE: "http://36.137.202.167:8081" }),
      null,
    );
  });

  it("拒绝漏掉协议头 / 非 http(s) / 含路径或 query", () => {
    for (const value of [
      "mobilework.hq.cmcc",
      "ftp://mobilework.hq.cmcc",
      "https://mobilework.hq.cmcc/legal",
      "https://mobilework.hq.cmcc?tab=terms",
    ]) {
      assert.equal(portalDomainNameBase({ MOBILEWORK_DOMAIN_NAME: value }), null);
    }
  });

  it("process.env 覆盖 env 文件的值", () => {
    process.env.MOBILEWORK_DOMAIN_NAME = "https://override.example.test";
    assert.equal(
      portalDomainNameBase({ MOBILEWORK_DOMAIN_NAME: "https://from-file.example.test" }),
      "https://override.example.test",
    );
  });
});

describe("派生地址", () => {
  const env = { CMCC_BASE: "http://gw.example.com:9070" };

  it("模型网关 / 资产平台 / 门户都挂在同一个 origin 上", () => {
    assert.equal(llmGatewayBaseUrl(env), "http://gw.example.com:9070/llm/v1");
    assert.equal(assetsAdminBaseUrl(env), "http://gw.example.com:9070/mw2yunxi/asset/api/v1/admin");
    assert.equal(portalBaseUrl(env), "http://gw.example.com:9070");
    assert.equal(updateApiBaseUrl(env), "http://gw.example.com:9070/ota/management/api/v1/app");
    assert.equal(availableVersionsUrl(env), "http://gw.example.com:9070/ota/management/api/v1/webversion/available");
  });

  it("未配置时全部为 null", () => {
    assert.equal(llmGatewayBaseUrl({}), null);
    assert.equal(assetsAdminBaseUrl({}), null);
    assert.equal(portalBaseUrl({}), null);
    assert.equal(updateApiBaseUrl({}), null);
    assert.equal(availableVersionsUrl({}), null);
    assert.deepEqual(runtimeEndpoints({}), {
      portal: null,
      llmGateway: null,
      assetsAdmin: null,
      yunxiMyUsage: null,
    });
  });

  it("runtimeEndpoints 一次性给出渲染层要的地址", () => {
    assert.deepEqual(runtimeEndpoints(env), {
      portal: "http://gw.example.com:9070",
      llmGateway: "http://gw.example.com:9070/llm/v1",
      assetsAdmin: "http://gw.example.com:9070/mw2yunxi/asset/api/v1/admin",
      yunxiMyUsage:
        "http://gw.example.com:9070/mw2yunxi/bbsweb/#/agentCenter/myUsage?platform=mobilework",
    });
  });

  for (const prefix of ["/mw2yunxi", "/mw2yunxi/api"]) {
    it(`云犀前缀 ${prefix} 不改变模型调用地址`, () => {
      const configured = { ...env, MW_GATEWAY_PATH_PREFIX: prefix };
      assert.equal(llmGatewayBaseUrl(configured), `${env.CMCC_BASE}/llm/v1`);
      assert.equal(runtimeEndpoints(configured).llmGateway, `${env.CMCC_BASE}/llm/v1`);
      assert.equal(assetsAdminBaseUrl(configured), `${env.CMCC_BASE}${prefix}/asset/api/v1/admin`);
    });
  }
});

describe("云端配置的实际环境地址", () => {
  for (const environment of ["prod", "uat"]) {
    it(`${environment} 打包配置经运行时过滤后仍可打开门户、反馈并下载授权安装包`, () => {
      const selected = desktopEnvFile.resolvePackagedDesktopEnvFile(environment);
      assert.ok(selected.path);
      const raw = readFileSync(selected.path, "utf8");
      const configured = parseEnv(raw);
      const runtime = parseDemoEnv(raw);
      assert.equal(portalDomainNameBase(runtime), configured.MOBILEWORK_DOMAIN_NAME);
      assert.equal(cloudWebOrigin(runtime), configured.MOBILEWORK_CLOUD_WEB_ORIGIN);
      assert.equal(new URL(kfFeedbackUrl("test-ticket", runtime)).origin, configured.MOBILEWORK_CLOUD_WEB_ORIGIN);
      assert.equal(new URL(feedbackSubmitUrl(runtime)).origin, configured.MOBILEWORK_CLOUD_WEB_ORIGIN);
      const hosts = configured.MOBILEWORK_UPDATE_DOWNLOAD_HOSTS.split(",");
      assert.deepEqual(updateDownloadHosts(runtime), hosts);
      const allowlist = createDownloadHostAllowlist({
        endpointUrls: [updateApiBaseUrl(runtime), preloginUpdateCheckUrl(runtime)],
        hosts: updateDownloadHosts(runtime),
      });
      assert.equal(evaluateDownloadUrlPolicy(`https://${hosts[0]}/package.exe`, allowlist).ok, true);
      assert.equal(evaluateDownloadUrlPolicy("https://untrusted.example.test/package.exe", allowlist).ok, false);
      // 环境身份仍由可信上下文产生，不能通过普通变量注入。
      assert.equal(runtime.MOBILEWORK_ENV_NAME, undefined);
    });
  }

  it("运行时解析保留应用文件里的接口覆盖，进程环境仍优先", () => {
    const env = parseDemoEnv("CMCC_BASE=https://gateway.example.test\nMOBILEWORK_UPDATE_API_BASE=https://override.example.test/ota\nMOBILEWORK_CLOUD_CONFIG_API_BASE=/custom-config");
    assert.equal(updateApiBaseUrl(env), "https://override.example.test/ota");
    assert.equal(cloudConfigResolveUrl(env), "https://gateway.example.test/custom-config");
    process.env.MOBILEWORK_UPDATE_API_BASE = "https://process.example.test/ota";
    assert.equal(updateApiBaseUrl(env), "https://process.example.test/ota");
  });

  for (const { label, selector, environment, expectedUrl } of [
    { label: "PROD", selector: "prod", environment: "prod", expectedUrl: "http://36.137.202.167:8081/ota/management/api/v1/api/mobilework/client-config/v1/resolve" },
    { label: "UAT", selector: "uat", environment: "uat", expectedUrl: "http://172.21.159.16:9070/ota/management/api/v1/api/mobilework/client-config/v1/resolve" },
    { label: "默认 DEV", selector: undefined, environment: "uat", expectedUrl: "http://172.21.159.16:9070/ota/management/api/v1/api/mobilework/client-config/v1/resolve" },
  ]) {
    it(`${label} 的仓库配置为桌面与 Skill 引擎提供同一环境的地址`, () => {
      const selected = desktopEnvFile.normalizeEnvName(selector);
      assert.equal(selected, environment);
      const env = parseEnv(readFileSync(new URL(`../../.env.${selected}`, import.meta.url), "utf8"));
      assert.equal(cloudConfigResolveUrl(env), expectedUrl);
      const context = resolveTrustedMobileworkContext({ environmentHint: selected, trustedDemoEnv: env });
      assert.equal(context.MOBILEWORK_ENV_NAME, environment);
      assert.equal(context.MOBILEWORK_GATEWAY_BASE, new URL(expectedUrl).origin);
    });
  }
});

describe("availableVersionsUrl 的覆盖口径", () => {
  it("绝对 URL 覆盖直接生效，与网关无关", () => {
    process.env.MOBILEWORK_UPDATE_AVAILABLE_VERSIONS_URL = "http://mock.example.com/available/";
    assert.equal(availableVersionsUrl({}), "http://mock.example.com/available");
  });

  it("相对路径覆盖挂到网关 origin 上", () => {
    process.env.MOBILEWORK_UPDATE_AVAILABLE_VERSIONS_URL = "/custom/available";
    assert.equal(
      availableVersionsUrl({ CMCC_BASE: "http://gw.example.com:9070" }),
      "http://gw.example.com:9070/custom/available",
    );
  });
});

describe("assetsAdminBaseUrl 的覆盖口径", () => {
  it("绝对 URL 覆盖直接生效，与网关无关", () => {
    process.env.MOBILEWORK_ASSETS_API_BASE = "http://mock.example.com/assets/";
    assert.equal(assetsAdminBaseUrl({}), "http://mock.example.com/assets");
  });

  it("相对路径覆盖挂到网关 origin 上", () => {
    process.env.MOBILEWORK_ASSETS_API_BASE = "/custom/admin";
    assert.equal(
      assetsAdminBaseUrl({ CMCC_BASE: "http://gw.example.com:9070" }),
      "http://gw.example.com:9070/custom/admin",
    );
  });

  it("相对路径覆盖 + 网关未配置 → null（不猜地址）", () => {
    process.env.MOBILEWORK_ASSETS_API_BASE = "/custom/admin";
    assert.equal(assetsAdminBaseUrl({}), null);
  });
});

describe("kfFeedbackUrl", () => {
  it("挂在网关 origin 上，并带上 kf token 与固定查询参数", () => {
    assert.equal(
      kfFeedbackUrl("kf-token-abc", { CMCC_BASE: "http://gw.example.com:9070" }),
      "http://gw.example.com:9070/pjcustomer/pjcust/order/billoflading.html?token=kf-token-abc&system=mw&platformCode=mw",
    );
  });

  it("范围内独立 origin 优先（需求 4.4 反馈页）", () => {
    assert.equal(
      kfFeedbackUrl("kf-token-abc", {
        CMCC_BASE: "http://gw.example.com:9070",
        MOBILEWORK_CLOUD_WEB_ORIGIN: "http://36.137.202.167:8081",
      }),
      "http://36.137.202.167:8081/pjcustomer/pjcust/order/billoflading.html?token=kf-token-abc&system=mw&platformCode=mw",
    );
  });

  it("origin 或 token 缺失时返回 null，不回落任何具体地址", () => {
    assert.equal(kfFeedbackUrl("kf-token-abc", {}), null);
    assert.equal(kfFeedbackUrl("", { CMCC_BASE: "http://gw.example.com:9070" }), null);
    assert.equal(kfFeedbackUrl("  ", { CMCC_BASE: "http://gw.example.com:9070" }), null);
  });
});

describe("cloudWebOrigin（需求 4.4 范围内 origin）", () => {
  it("只接受纯 origin（scheme + host + 可选 port）", () => {
    assert.equal(
      cloudWebOrigin({ MOBILEWORK_CLOUD_WEB_ORIGIN: "http://36.137.202.167:8081" }),
      "http://36.137.202.167:8081",
    );
    assert.equal(cloudWebOrigin({ MOBILEWORK_CLOUD_WEB_ORIGIN: "http://36.137.202.167:8081/" }), "http://36.137.202.167:8081");
  });

  it("非法值返回 null（不猜地址）", () => {
    for (const raw of ["", "   ", "36.137.202.167:8081", "://bad", "https://host/path", "https://host/?q=1", "https://host/#h"]) {
      assert.equal(cloudWebOrigin({ MOBILEWORK_CLOUD_WEB_ORIGIN: raw }), null, raw);
    }
    assert.equal(cloudWebOrigin({}), null);
  });
});

describe("feedbackSubmitUrl（需求 4.4 反馈上报接口）", () => {
  it("范围内独立 origin 优先，路径不变", () => {
    assert.equal(
      feedbackSubmitUrl({
        CMCC_BASE: "http://gw.example.com:9070",
        MOBILEWORK_CLOUD_WEB_ORIGIN: "http://36.137.202.167:8081",
      }),
      "http://36.137.202.167:8081/ota/management/api/v1/feedback/submit",
    );
  });

  it("未配置域名 origin 时回落网关 origin", () => {
    assert.equal(
      feedbackSubmitUrl({ CMCC_BASE: "http://gw.example.com:9070" }),
      "http://gw.example.com:9070/ota/management/api/v1/feedback/submit",
    );
  });

  it("两个 origin 都缺失 → null（不猜地址）", () => {
    assert.equal(feedbackSubmitUrl({}), null);
  });

  it("绝对 URL / 相对路径覆盖口径", () => {
    process.env.MOBILEWORK_FEEDBACK_SUBMIT_URL = "http://mock.example.com/submit/";
    assert.equal(feedbackSubmitUrl({}), "http://mock.example.com/submit");
    process.env.MOBILEWORK_FEEDBACK_SUBMIT_URL = "/custom/submit";
    assert.equal(
      feedbackSubmitUrl({ CMCC_BASE: "http://gw.example.com:9070" }),
      "http://gw.example.com:9070/custom/submit",
    );
  });
});

describe("yunxiWebAppPath", () => {
  it("PROD 新网关去掉 /api 段后挂 portalfront，UAT 老网关保持 bbsweb", () => {
    assert.equal(yunxiWebAppPath({ MW_GATEWAY_PATH_PREFIX: "/mw2yunxi/api" }), "/mw2yunxi/portalfront/");
    assert.equal(yunxiWebAppPath({}), "/mw2yunxi/bbsweb/");
    assert.equal(yunxiWebAppPath({ MW_GATEWAY_PATH_PREFIX: "/mw2yunxi" }), "/mw2yunxi/bbsweb/");
  });
});

describe("yunxiMyUsageUrl", () => {
  it("PROD 挂 portalfront、UAT 仍挂 bbsweb 的用量页", () => {
    assert.equal(
      yunxiMyUsageUrl({ CMCC_BASE: "http://36.137.202.167:8081", MW_GATEWAY_PATH_PREFIX: "/mw2yunxi/api" }),
      "http://36.137.202.167:8081/mw2yunxi/portalfront/#/agentCenter/myUsage?platform=mobilework",
    );
    assert.equal(
      yunxiMyUsageUrl({ CMCC_BASE: "http://172.16.251.159:9070" }),
      "http://172.16.251.159:9070/mw2yunxi/bbsweb/#/agentCenter/myUsage?platform=mobilework",
    );
  });

  it("origin 缺失时返回 null，不回落任何具体地址", () => {
    assert.equal(yunxiMyUsageUrl({}), null);
  });
});

describe("oidcWebLoginUrl", () => {
  const params = {
    state: "st-1",
    code_verifier: "cv-1",
    code: "code-1",
    grant_type: "authorization_code",
  };

  it("PROD 新网关跳转 portalfront，凭证跟在 hash 路由之后", () => {
    process.env.MW_GATEWAY_PATH_PREFIX = "/mw2yunxi/api";
    assert.equal(
      oidcWebLoginUrl("#/operationsMgr/productAnalysis", {
        ...params,
        baseUrl: "http://36.137.202.167:8081/mw2yunxi/api",
      }),
      "http://36.137.202.167:8081/mw2yunxi/portalfront/#/operationsMgr/productAnalysis?state=st-1&code_verifier=cv-1&code=code-1&grant_type=authorization_code&platform=mobilework",
    );
  });

  it("UAT 老网关保持 bbsweb 前端", () => {
    // 钉住老网关前缀而非 delete：delete 会回落 loadDemoEnvFile()，本机
    // `.env.uat.local`（/mw2yunxi/api）会把它读成新网关；显式给值恒等 CI 条件
    // （仓库 `.env.uat` 即 `/mw2yunxi`），测试自足、不随本机 env 文件漂移。
    process.env.MW_GATEWAY_PATH_PREFIX = "/mw2yunxi";
    assert.equal(
      oidcWebLoginUrl("#/agentCenter/myUsage", {
        ...params,
        baseUrl: "http://172.16.251.159:9070/mw2yunxi",
      }),
      "http://172.16.251.159:9070/mw2yunxi/bbsweb/#/agentCenter/myUsage?state=st-1&code_verifier=cv-1&code=code-1&grant_type=authorization_code&platform=mobilework",
    );
  });
});

describe("remainTokenPointUrl", () => {
  it("挂在网关 origin 的用量余额接口", () => {
    assert.equal(
      remainTokenPointUrl({ CMCC_BASE: "http://36.137.202.167:8081", MW_GATEWAY_PATH_PREFIX: "/mw2yunxi/api" }),
      "http://36.137.202.167:8081/mw2yunxi/api/tokensmgr/api/tokensCheck/getRemainTokenPoint",
    );
    assert.equal(
      remainTokenPointUrl({ CMCC_BASE: "http://172.16.251.159:9070" }),
      "http://172.16.251.159:9070/mw2yunxi/tokensmgr/api/tokensCheck/getRemainTokenPoint",
    );
  });

  it("origin 缺失时返回 null，不回落任何具体地址", () => {
    assert.equal(remainTokenPointUrl({}), null);
  });
});

describe("pointUsedUrl", () => {
  it("挂在网关 origin 的单轮积分消耗接口", () => {
    assert.equal(
      pointUsedUrl({ CMCC_BASE: "http://172.21.159.16:9070" }),
      "http://172.21.159.16:9070/mw2yunxi/tokensmgr/api/tokensCheck/getPointUsed",
    );
    assert.equal(
      pointUsedUrl({ CMCC_BASE: "http://172.16.251.159:9070" }),
      "http://172.16.251.159:9070/mw2yunxi/tokensmgr/api/tokensCheck/getPointUsed",
    );
  });

  it("origin 缺失时返回 null，不回落任何具体地址", () => {
    assert.equal(pointUsedUrl({}), null);
  });
});

describe("checkMessageUrl", () => {
  it("挂在网关 origin 的轮次结束确认接口", () => {
    assert.equal(
      checkMessageUrl({ CMCC_BASE: "http://172.21.159.16:9070" }),
      "http://172.21.159.16:9070/mw2yunxi/tokensmgr/api/tokensCheck/checkMessage",
    );
    assert.equal(
      checkMessageUrl({ CMCC_BASE: "http://172.16.251.159:9070" }),
      "http://172.16.251.159:9070/mw2yunxi/tokensmgr/api/tokensCheck/checkMessage",
    );
  });

  it("origin 缺失时返回 null，不回落任何具体地址", () => {
    assert.equal(checkMessageUrl({}), null);
  });
});

describe("updateApiBaseUrl 的覆盖口径", () => {
  it("绝对 URL 覆盖直接生效，与网关无关", () => {
    process.env.MOBILEWORK_UPDATE_API_BASE = "http://mock.example.com/update/";
    assert.equal(updateApiBaseUrl({}), "http://mock.example.com/update");
  });

  it("相对路径覆盖挂到网关 origin 上", () => {
    process.env.MOBILEWORK_UPDATE_API_BASE = "/custom/update";
    assert.equal(
      updateApiBaseUrl({ CMCC_BASE: "http://gw.example.com:9070" }),
      "http://gw.example.com:9070/custom/update",
    );
  });

  it("未配置时默认挂网关的 /ota/management/api/v1/app 前缀", () => {
    assert.equal(updateApiBaseUrl({ CMCC_BASE: "http://gw.example.com:9070" }), "http://gw.example.com:9070/ota/management/api/v1/app");
  });

  it("相对路径覆盖 + 网关未配置 → null（不猜地址）", () => {
    process.env.MOBILEWORK_UPDATE_API_BASE = "/custom/update";
    assert.equal(updateApiBaseUrl({}), null);
  });

  it("未配置 + 网关未配置 → null", () => {
    assert.equal(updateApiBaseUrl({}), null);
  });
});

describe("updateDownloadHosts（下载地址预设白名单）", () => {
  it("逗号分隔的预设清单原样切分（去空白、丢空项）", () => {
    process.env.MOBILEWORK_UPDATE_DOWNLOAD_HOSTS =
      " mobileworkuat.hq.cmcc , 172.21.157.200:9080 ,, ";
    assert.deepEqual(updateDownloadHosts({}), [
      "mobileworkuat.hq.cmcc",
      "172.21.157.200:9080",
    ]);
  });

  it("未配置 → 空数组（只放行更新接口自身主机，不回落到某个地址）", () => {
    assert.deepEqual(updateDownloadHosts({}), []);
  });
});

describe("venusguardIngestBaseUrl", () => {
  it("derives from CMCC_BASE origin + fixed suffix, never the business path prefix", () => {
    // safeguard-ingest 是厂商旁挂服务，挂网关根下；MW_GATEWAY_PATH_PREFIX 只作用于
    // 业务 API。2026-11-02 实测：带前缀路径网关回云犀「系统异常」，根路径才是
    // safeguard 业务响应（signature_missing）。
    assert.equal(
      venusguardIngestBaseUrl({ CMCC_BASE: "http://36.137.202.167:8081", MW_GATEWAY_PATH_PREFIX: "/mw2yunxi/api" }),
      "http://36.137.202.167:8081/safeguard-ingest",
    );
  });

  it("falls back to OIDC_BASE_URL origin like gatewayOrigin", () => {
    assert.equal(
      venusguardIngestBaseUrl({ OIDC_BASE_URL: "http://172.16.251.159:9070/mw2yunxi/rbacmgr/api" }),
      "http://172.16.251.159:9070/safeguard-ingest",
    );
  });

  it("returns null when no gateway origin is configured (never a literal address)", () => {
    assert.equal(venusguardIngestBaseUrl({}), null);
  });

  it("honors absolute MOBILEWORK_VENUSGUARD_API_BASE override for local debugging", () => {
    assert.equal(
      venusguardIngestBaseUrl({
        CMCC_BASE: "http://36.137.202.167:8081",
        MOBILEWORK_VENUSGUARD_API_BASE: "http://127.0.0.1:10656/safeguard-ingest/",
      }),
      "http://127.0.0.1:10656/safeguard-ingest",
    );
  });
});

describe("officeProbeTarget", () => {
  it("先看 OIDC —— 登录是启动的第一跳", () => {
    const env = { CMCC_BASE: "http://gw.example.com:9070", OIDC_BASE_URL: "http://idp.example.com:9070/api/" };
    assert.equal(officeProbeTarget(env), "http://idp.example.com:9070");
  });

  it("没有 OIDC 时回落网关", () => {
    assert.equal(officeProbeTarget({ CMCC_BASE: "http://gw.example.com:9070" }), "http://gw.example.com:9070");
  });

  it("都没有则 null —— 由调用方 fail-open 跳过门禁", () => {
    assert.equal(officeProbeTarget({}), null);
  });
});

describe("isTrustedAccountExternalUrl", () => {
  const env = {
    CMCC_BASE: "http://36.137.202.167:8081",
    MOBILEWORK_CLOUD_WEB_ORIGIN: "http://36.137.202.167:8081",
    MOBILEWORK_DOMAIN_NAME: "http://mobileworkuat.hq.cmcc",
  };

  it("放行主进程 SSOT 派生出的网关/云端/门户域名地址（含 UAT http）", () => {
    // 网关 origin（CMCC_BASE）：我的用量 / 查看明细
    assert.equal(isTrustedAccountExternalUrl("http://36.137.202.167:8081/mw2yunxi/api/bbsweb/#/agentCenter/myUsage?platform=mobilework", env), true);
    // 云端 Web origin：官网/反馈
    assert.equal(isTrustedAccountExternalUrl("http://36.137.202.167:8081/#/p/portal/manual", env), true);
    // 门户域名（渲染层在域名后追加固定端口，见 apps/app portal-links.ts）
    assert.equal(isTrustedAccountExternalUrl("http://36.137.202.167:8081/", env), true);
    assert.equal(isTrustedAccountExternalUrl("http://mobileworkuat.hq.cmcc/", env), true);
  });

  it("拒绝渲染层任意 origin、非 http(s)、带 userinfo 与畸形输入", () => {
    for (const value of [
      "https://evil.example.com/portal",
      "https://mobileworkuat.hq.cmcc.evil.example/",
      "http://172.16.251.159:9070/", // 另一环境的网关 origin
      "file:///C:/Windows/notepad.exe",
      "javascript:alert(1)",
      "mailto:help@example.com",
      "http://user:pass@mobileworkuat.hq.cmcc/",
      "not a url",
      "",
    ]) {
      assert.equal(isTrustedAccountExternalUrl(value, env), false, value);
    }
  });

  it("SSOT 未配置时一律拒绝（不回落任何写死地址）", () => {
    assert.equal(isTrustedAccountExternalUrl("https://mobilework.hq.cmcc/", {}), false);
    assert.equal(
      isTrustedAccountExternalUrl("https://mobilework.hq.cmcc:9070/", { MOBILEWORK_CLOUD_WEB_ORIGIN: "https://mobilework.hq.cmcc:9070" }),
      true,
      "仅云端 Web origin 已配置时仍按该 origin 放行",
    );
  });
});
