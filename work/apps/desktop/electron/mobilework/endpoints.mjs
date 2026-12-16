// 内网地址的唯一事实来源。
//
// LLM 网关 / 资产平台 / 门户 / 上报 / OIDC / 更新云 API 全都挂在**同一个网关
// origin** 上，只是路径不同。那个 origin 只有一个来源：env 文件
// （apps/desktop/.env.<prod|uat>，见 scripts/desktop-env-file.cjs）里的 `CMCC_BASE`。
// 这里集中派生，代码里不再出现任何写死的 IP —— 切环境只改 env 文件。
//
// 例外：需求 4.4（反馈）范围内的云端页面/接口使用独立 origin，origin 来自独立键
// `MOBILEWORK_CLOUD_WEB_ORIGIN`（见 `cloudWebOrigin()`）；取不到时回落到上面的
// 网关 origin，保持旧行为。4.6 的数据上报地址由 env `MW_REPORT_ENDPOINT` 显式配置，
// 不经本文件派生；4.5 云犀平台与 4.6 OTA 本阶段保持内网 IP + HTTP（下一阶段切换）。
//
// 取不到 origin 时一律返回 null，由调用方明确降级（禁用功能 / 报错），**绝不回落
// 到某个具体地址**：那会让「配置缺失」表现成「能用，但连的是另一个环境」，是最难
// 被发现的一类故障（测试包连生产、数据进生产库）。
//
// 读值口径与 oidc.mjs 一致：先 process.env（运行时注入 / 测试覆写优先），再回落
// env 文件。注意 env 文件的键要等到内嵌服务器启动、runtime.mjs 把 buildChildEnv
// 的结果 Object.assign 进 process.env 之后才会出现在 process.env 里，所以这里必须
// 自己读文件，不能只看 process.env。

import { loadDemoEnvFile } from "../demo-env.mjs";
import { parseDownloadHosts, UPDATE_DOWNLOAD_HOSTS_ENV } from "../update/download-hosts.mjs";

/** 网关 API 路径前缀的缺省值（老 UAT/老 PROD 网关）。PROD 新网关在 env 中配 `/mw2yunxi/api`。 */
const DEFAULT_GATEWAY_PATH_PREFIX = "/mw2yunxi";
const ASSETS_ADMIN_SUFFIX = "/asset/api/v1/admin";
const KF_FEEDBACK_PATH = "/pjcustomer/pjcust/order/billoflading.html";
const KF_FEEDBACK_SYSTEM = "mw";
const KF_FEEDBACK_PLATFORM_CODE = "mw";
/** 云犀 Web 平台标识与「我的用量」hash 路由（origin 由 CMCC_BASE 派生）。 */
const YUNXI_WEB_PLATFORM = "mobilework";
const YUNXI_MY_USAGE_HASH_PATH = "/agentCenter/myUsage";
export const ADMIN_CONSOLE_WEB_HASH = "/operationsMgr/productAnalysis";
/** 云犀 Web 前端目录：PROD 新网关为 `portalfront`（挂载在去掉 `/api` 的网关前缀下），
 *  UAT 老网关仍为 `bbsweb`。 */
const YUNXI_PORTAL_WEB_APP_DIR = "portalfront";
const YUNXI_LEGACY_WEB_APP_DIR = "bbsweb";
/** 网关 API 前缀尾部段：以 `/api` 结尾即新网关（接口与 Web 前端分开挂载）。 */
const GATEWAY_API_PATH_SEGMENT = "/api";
/** 与 yunxiMyUsageUrl / oidcWebLoginUrl 共用的「我的用量」hash（不含 #）。 */
export const YUNXI_MY_USAGE_WEB_HASH = YUNXI_MY_USAGE_HASH_PATH;
/** 用量管理：用户本月剩余可用**积分**额度（To-C 版接口；经网关 gatewayApiBase 派生，含 `MW_GATEWAY_PATH_PREFIX`）。 */
const REMAIN_TOKEN_POINT_SUFFIX = "/tokensmgr/api/tokensCheck/getRemainTokenPoint";
/** 单轮积分消耗：按 `x-msg-id` 查询该轮已消耗的积分（接口文档「查询单个会话的积分消耗量」）。 */
const POINT_USED_SUFFIX = "/tokensmgr/api/tokensCheck/getPointUsed";
/** 轮次结束确认：按 `x-msg-id` + `x-msg-status` 结算该轮，失败轮返还积分（接口文档「session会话状态确认」）。 */
const CHECK_MESSAGE_SUFFIX = "/tokensmgr/api/tokensCheck/checkMessage";
/** 网关上各子系统的固定路径（网关侧约定，与环境无关）。 */
const LLM_GATEWAY_SUFFIX = "/llm/v1";
const UPDATE_API_SUFFIX = "/ota/management/api/v1/app"; // 软件升级接口路径基准（云端 OTA 管理服务）：check-update / download / download/report

/** 登录前强更「去更新」取下载链接+占队列接口路径（无需鉴权，请求不带 userId——
 * 由服务端生成并经响应下发 userId 与记录 id，端侧原样透传给 download/report 释放队列）。 */
const PRELOGIN_UPDATE_CHECK_SUFFIX = "/ota/management/api/v1/webversion/client/getdownurl";
/** 可见安装包列表查询接口路径（登录收尾的安装包合法性校验）：文档路径
 * `/management/api/v1/webversion/available`，经网关 `/ota` 前缀路由（与
 * PRELOGIN_UPDATE_CHECK_SUFFIX 的 webversion 前缀同款口径）。 */
const AVAILABLE_VERSIONS_SUFFIX = "/ota/management/api/v1/webversion/available";
/**
 * 意见箱日志上报提交接口路径（云端 mobilework-management 服务，初步设计方案 6.1）。
 * 服务端挂载点为方案原文 `/management/api/v1/feedback/submit`，经网关 `/ota`
 * 前缀路由（UPDATE_API_SUFFIX / CLOUD_CONFIG_RESOLVE_SUFFIX 同款口径）。
 * 20261009 对 UAT 网关实测：本路径 POST 空 body 返 415（要求 multipart）、
 * GET 返 405；带 `api/mobilework` 尾段返 404，不带 `/ota` 前缀会命中门户页
 * 假 200 回退，三处均不可用。
 */
const FEEDBACK_SUBMIT_SUFFIX = "/ota/management/api/v1/feedback/submit";
/** VenusGuard 安全采集端点路径（网关侧约定，与环境无关）。 */
const VENUSGUARD_INGEST_SUFFIX = "/safeguard-ingest";
/** 知识百科技能云端配置解析接口路径（客户端配置下发，网关侧约定，与环境无关）。 */
const CLOUD_CONFIG_RESOLVE_SUFFIX = "/ota/management/api/v1/api/mobilework/client-config/v1/resolve";

/** 读一个运行时配置项：process.env 优先，回落 env 文件。 */
export function readRuntimeEnv(key, env) {
  const source = env ?? loadDemoEnvFile();
  const value = process.env[key] ?? source[key];
  return typeof value === "string" ? value.trim() : "";
}

/**
 * 解析绝对 http(s) URL 的 origin；解析不出来返回 null。
 *
 * 不能只 try/catch：`new URL("host:9070/x")` 并不抛错，它的 `.origin` 是字符串
 * "null"（非空、truthy），不拦住的话会一路传到 fetch 才炸，且报错信息与配置无关。
 *
 * @param {string} raw
 * @returns {string|null}
 */
export function originOf(raw) {
  if (!raw) return null;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (!url.origin || url.origin === "null") return null;
  return url.origin;
}

/**
 * 范围内的云端 Web origin（本阶段仅需求 4.4 反馈使用）。
 *
 * 取值范围只有一把钥匙：env 文件键 `MOBILEWORK_CLOUD_WEB_ORIGIN`，形如
 * `https://mobilework.hq.cmcc:9070`（scheme + domain + port，只含 origin）。
 * 取不到/非法（无 scheme、带 path/search/hash、缺 host）→ null，由调用方回落到
 * `gatewayOrigin()`（保持旧行为）或明确降级；**不写死任何地址**。
 *
 * @param {Record<string, string>} [env]
 * @returns {string|null}
 */
export function cloudWebOrigin(env) {
  const source = env ?? loadDemoEnvFile();
  const raw = readRuntimeEnv("MOBILEWORK_CLOUD_WEB_ORIGIN", source);
  const origin = originOf(raw);
  if (!origin) return null;
  const url = new URL(raw);
  if (url.pathname !== "/" && url.pathname !== "") return null;
  if (url.search || url.hash) return null;
  return origin;
}

/**
 * 网关 origin。优先 `CMCC_BASE`；缺失时回落 `OIDC_BASE_URL` 的 origin —— 历史上
 * 这两者同机，回落能让只配了 OIDC 的老配置继续可用。两者都取不到 → null。
 * @returns {string|null} 形如 http://10.0.0.1:9070
 */
export function gatewayOrigin(env) {
  const source = env ?? loadDemoEnvFile();
  return (
    originOf(readRuntimeEnv("CMCC_BASE", source))
    ?? originOf(readRuntimeEnv("OIDC_BASE_URL", source))
  );
}

/**
 * 网关 API 路径前缀。UAT（老网关）为 `/mw2yunxi`，PROD 新网关为
 * `/mw2yunxi/api`；由 env `MW_GATEWAY_PATH_PREFIX` 唯一定义，缺省老前缀。
 * @param {Record<string, string>} [env]
 * @returns {string} 以 `/` 开头、无尾斜杠
 */
export function gatewayPathPrefix(env) {
  const source = env ?? loadDemoEnvFile();
  const raw = readRuntimeEnv("MW_GATEWAY_PATH_PREFIX", source) || DEFAULT_GATEWAY_PATH_PREFIX;
  const withLeading = raw.startsWith("/") ? raw : `/${raw}`;
  return withLeading.replace(/\/+$/, "") || DEFAULT_GATEWAY_PATH_PREFIX;
}

/** 网关 API 基址（origin + 环境前缀）。未配置 origin → null。 */
export function gatewayApiBase(env) {
  const origin = gatewayOrigin(env);
  return origin ? `${origin}${gatewayPathPrefix(env)}` : null;
}

/**
 * 云犀 Web 前端（门户）的挂载路径（含尾斜杠）。Web 前端与 API 的挂载前缀不同：
 * - PROD 新网关：API 前缀 `/mw2yunxi/api`，前端挂在 `/mw2yunxi/portalfront/`（去掉 `/api` 段）；
 * - UAT 老网关：API 前缀 `/mw2yunxi`，前端仍是 `/mw2yunxi/bbsweb/`（保持原样）。
 * 新旧网关以 API 前缀是否以 `/api` 结尾唯一判定，不额外引入配置项。
 *
 * @param {Record<string, string>} [env]
 * @returns {string} 形如 `/mw2yunxi/portalfront/` 或 `/mw2yunxi/bbsweb/`
 */
export function yunxiWebAppPath(env) {
  const prefix = gatewayPathPrefix(env);
  if (!prefix.endsWith(GATEWAY_API_PATH_SEGMENT)) {
    return `${prefix}/${YUNXI_LEGACY_WEB_APP_DIR}/`;
  }
  const mount = prefix.slice(0, -GATEWAY_API_PATH_SEGMENT.length);
  return `${mount}/${YUNXI_PORTAL_WEB_APP_DIR}/`;
}

/** 模型网关直接挂在 origin 下，不继承云犀 API 前缀。未配置 → null。 */
export function llmGatewayBaseUrl(env) {
  const origin = gatewayOrigin(env);
  return origin ? `${origin}${LLM_GATEWAY_SUFFIX}` : null;
}

/** 官方模型目录与资产等服务共用当前环境的网关 origin。 */
export function officialModelCatalogUrl(env) {
  const origin = gatewayOrigin(env);
  return origin ? `${origin}/ota/management/api/v1/model/listEnabled` : null;
}

/**
 * 资产平台 admin 基址。允许用 `MOBILEWORK_ASSETS_API_BASE` 覆盖（绝对 URL 直接用；
 * `/` 开头的相对路径挂到网关 origin 上），供本地联调指向 mock/代理。未配置 → null。
 */
export function assetsAdminBaseUrl(env) {
  const source = env ?? loadDemoEnvFile();
  const override =
    readRuntimeEnv("MOBILEWORK_ASSETS_API_BASE", source)
    || readRuntimeEnv("VITE_MOBILEWORK_ASSETS_API_BASE", source);
  if (override && /^https?:\/\//i.test(override)) return trimTrailingSlash(override);
  const origin = gatewayOrigin(source);
  if (!origin) return null;
  if (override && override.startsWith("/")) return trimTrailingSlash(`${origin}${override}`);
  const base = gatewayApiBase(source);
  return base ? `${base}${ASSETS_ADMIN_SUFFIX}` : null;
}

/** 门户/协议页/管理控制台的基址（就是网关 origin）。未配置 → null。 */
export function portalBaseUrl(env) {
  return gatewayOrigin(env);
}

/**
 * 门户域名基址（独立 SSOT：`MOBILEWORK_DOMAIN_NAME`），与 `portalBaseUrl()` 派生
 * 的网关 origin（`CMCC_BASE` → `OIDC_BASE_URL`）不同源——历史原因：服务条款 /
 * 隐私政策页挂在独立域名下，与内网网关不在同一 origin。
 *
 * 取值口径：env 文件键 `MOBILEWORK_DOMAIN_NAME`，形如
 * `https://mobilework.hq.cmcc`（含 scheme、不含路径），直接 trim 去尾斜杠；非法
 * （无 scheme / 非 http(s)）→ null，调用方据此降级（提示「未配置」），**绝不回落
 * 到 `CMCC_BASE`**——避免把协议页静默切到内网 origin。
 *
 * @param {Record<string, string>} [env]
 * @returns {string|null}
 */
export function portalDomainNameBase(env) {
  const source = env ?? loadDemoEnvFile();
  const raw = readRuntimeEnv("MOBILEWORK_DOMAIN_NAME", source);
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.pathname && url.pathname !== "/") return null; // 仅允许 origin 形态
    if (url.search || url.hash) return null;
    return url.origin;
  } catch {
    return null;
  }
}

/**
 * `account:openExternal` 是否允许把 access_token 拼到该地址上再打开。
 *
 * 这是渲染层唯一能指定“拼 token 的跳转目标”的入口（查看明细 / 官网），因此目标
 * origin 必须属于主进程 SSOT 派生集合，不能是渲染层任意字符串：
 * - 网关 origin（`CMCC_BASE` → `portalBaseUrl()`）：我的用量 / 查看明细；
 * - 云端 Web origin（`MOBILEWORK_CLOUD_WEB_ORIGIN`）：反馈与官网同域；
 * - 门户域名 origin（`MOBILEWORK_DOMAIN_NAME`）：官网/协议页由渲染层在域名后追加
 *   固定端口（见 apps/app 的 portal-links.ts），因此同 host 的 http(s) 均放行。
 *
 * 解析失败、非 http(s)、带 userinfo 的地址一律拒绝。
 *
 * @param {string} value 渲染层传入的目标地址
 * @param {Record<string, string>} [env]
 * @returns {boolean}
 */
export function isTrustedAccountExternalUrl(value, env) {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) return false;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  if (url.username || url.password) return false;
  for (const origin of [portalBaseUrl(env), cloudWebOrigin(env)]) {
    if (origin && url.origin === origin) return true;
  }
  const portalDomain = portalDomainNameBase(env);
  return Boolean(portalDomain) && url.hostname === new URL(portalDomain).hostname;
}

/**
 * 意见反馈工单页。origin 优先取范围内的云端域名 origin `MOBILEWORK_CLOUD_WEB_ORIGIN`
 * （需求 4.4：PROD 域名 + HTTPS，UAT 公网 IP + HTTP），未配置时回落老网关 origin `CMCC_BASE`；
 * `kfToken` 是 `/gm/user/kf/info` 返回的加密用户信息，不是 OIDC access token。
 * origin 或 token 缺失 → null，调用方不得回落到某个写死 IP。
 *
 * @param {string} kfToken
 * @param {Record<string, string>} [env]
 * @returns {string|null}
 */
export function kfFeedbackUrl(kfToken, env) {
  const origin = cloudWebOrigin(env) ?? portalBaseUrl(env);
  const token = typeof kfToken === "string" ? kfToken.trim() : "";
  if (!origin || !token) return null;
  const url = new URL(KF_FEEDBACK_PATH, `${origin}/`);
  url.searchParams.set("token", token);
  url.searchParams.set("system", KF_FEEDBACK_SYSTEM);
  url.searchParams.set("platformCode", KF_FEEDBACK_PLATFORM_CODE);
  return url.toString();
}

/**
 * 云犀平台「我的用量 / 用量余额」页。origin 来自 `CMCC_BASE`（uat/prod 随 env 分流），
 * Web 前端挂载路径由 `yunxiWebAppPath()` 按网关新旧给出（PROD `portalfront` / UAT `bbsweb`）。
 * 未配置 → null，调用方不得回落到写死 IP。
 *
 * @param {Record<string, string>} [env]
 * @returns {string|null}
 */
export function yunxiMyUsageUrl(env) {
  const origin = gatewayOrigin(env);
  if (!origin) return null;
  return `${origin}${yunxiWebAppPath(env)}#${YUNXI_MY_USAGE_HASH_PATH}?platform=${YUNXI_WEB_PLATFORM}`;
}

/**
 * 用量余额（积分）查询接口。base 来自 `gatewayApiBase`（CMCC_BASE origin + `MW_GATEWAY_PATH_PREFIX`）。
 * 未配置 → null，调用方不得回落到写死 IP。
 *
 * @param {Record<string, string>} [env]
 * @returns {string|null}
 */
export function remainTokenPointUrl(env) {
  const base = gatewayApiBase(env);
  if (!base) return null;
  return `${base}${REMAIN_TOKEN_POINT_SUFFIX}`;
}

/**
 * 单轮积分消耗查询接口。base 来自 `gatewayApiBase`（CMCC_BASE origin + `MW_GATEWAY_PATH_PREFIX`）。
 * 未配置 → null，调用方不得回落到写死 IP。
 *
 * @param {Record<string, string>} [env]
 * @returns {string|null}
 */
export function pointUsedUrl(env) {
  const base = gatewayApiBase(env);
  if (!base) return null;
  return `${base}${POINT_USED_SUFFIX}`;
}

/**
 * 轮次结束确认接口。base 来自 `gatewayApiBase`（CMCC_BASE origin + `MW_GATEWAY_PATH_PREFIX`）。
 * 未配置 → null，调用方不得回落到写死 IP。
 *
 * @param {Record<string, string>} [env]
 * @returns {string|null}
 */
export function checkMessageUrl(env) {
  const base = gatewayApiBase(env);
  if (!base) return null;
  return `${base}${CHECK_MESSAGE_SUFFIX}`;
}

/**
 * 构造云溪 WEB 跳转地址。origin 取自 `params.baseUrl`（即
 * `oidc.openOidcWebLogin()` 返回的 `baseUrl`，OIDC_BASE_URL / CMCC_BASE
 * 同源）；前端 hash 路由由 `targetHash` 指定（我的用量 = `#/agentCenter/myUsage`，
 * 管理控制台 = 其他 hash）。
 *
 * 参数拼接顺序（hash-router 门户约定）：参数跟在 hash 路由**之后**，形如
 * `{origin}/mw2yunxi/portalfront/#/agentCenter/myUsage?state=…&code_verifier=…&code=…&grant_type=…&platform=mobilework`，
 * 而非放在 `?` 与 `#` 之间。前端挂载路径由 `yunxiWebAppPath()` 决定（PROD 新网关
 * `portalfront`、UAT 老网关 `bbsweb`）。`params.baseUrl` 或任一凭证为空 → null。
 *
 * @param {string} targetHash - 前端 hash 路由（如 `#/agentCenter/mobileWorkExpert`）。
 * @param {{ baseUrl: string, state: string, code_verifier: string, code: string, grant_type: string }} params - oidc.openOidcWebLogin() 的返回值。
 * @returns {string|null} 完整跳转 URL，构造失败返回 null。
 */
export function oidcWebLoginUrl(targetHash, params) {
  const origin = originOf(params?.baseUrl);
  const state = typeof params?.state === "string" ? params.state.trim() : "";
  const codeVerifier = typeof params?.code_verifier === "string" ? params.code_verifier.trim() : "";
  const code = typeof params?.code === "string" ? params.code.trim() : "";
  const grantType = typeof params?.grant_type === "string" ? params.grant_type.trim() : "";
  const hash = String(targetHash || "").trim();
  if (!origin || !hash || !state || !codeVerifier || !code || !grantType) return null;
  const base = new URL(yunxiWebAppPath(), `${origin}/`);
  const normalizedHash = hash.startsWith("#") ? hash : `#${hash}`;
  const hashQuery = new URLSearchParams({
    state,
    code_verifier: codeVerifier,
    code,
    grant_type: grantType,
    platform: YUNXI_WEB_PLATFORM
  }).toString();
  base.hash = `${normalizedHash}?${hashQuery}`;
  return base.toString();
}

/**
 * 更新云 API base。允许用 `MOBILEWORK_UPDATE_API_BASE` 覆盖（绝对 URL 直接用；
 * `/` 开头的相对路径挂到网关 origin 上），供本地联调指向 mock/代理。未配置 → null。
 */
export function updateApiBaseUrl(env) {
  const source = env ?? loadDemoEnvFile();
  const override = readRuntimeEnv("MOBILEWORK_UPDATE_API_BASE", source);
  if (override && /^https?:\/\//i.test(override)) return trimTrailingSlash(override);
  const origin = gatewayOrigin(source);
  if (!origin) return null;
  if (override && override.startsWith("/")) return trimTrailingSlash(`${origin}${override}`);
  return `${origin}${UPDATE_API_SUFFIX}`;
}

/**
 * OTA 安装包下载地址的预设主机白名单（env 文件键
 * `MOBILEWORK_UPDATE_DOWNLOAD_HOSTS`，逗号分隔，条目为域名或 host[:port]）。
 *
 * downloadUrl 由云端清单下发、属于不可信输入；协调器只允许清单里出现在本集合
 * 或更新接口自身主机（同源）上的地址下载，其余一律拒绝（策略与匹配规则见
 * `update/download-hosts.mjs`）。未配置 → 空数组（只放行更新接口自身主机）。
 * @param {Record<string, string>} [env]
 * @returns {string[]}
 */
export function updateDownloadHosts(env) {
  const source = env ?? loadDemoEnvFile();
  return parseDownloadHosts(readRuntimeEnv(UPDATE_DOWNLOAD_HOSTS_ENV, source));
}

/**
 * 登录前强更「去更新」取下载链接的接口地址（getdownurl，无需鉴权；请求不带 userId，
 * 响应下发 userId 与记录 id 供 download/report 回传；契约见登录改造接口文档）。
 * 允许用 `MOBILEWORK_UPDATE_PRELOGIN_CHECK_URL` 覆盖（绝对 URL 直接用；
 * `/` 开头的相对路径挂到网关 origin 上），供本地联调指向 mock/代理。未配置 → null。
 */
export function preloginUpdateCheckUrl(env) {
  const source = env ?? loadDemoEnvFile();
  const override = readRuntimeEnv("MOBILEWORK_UPDATE_PRELOGIN_CHECK_URL", source);
  if (override && /^https?:\/\//i.test(override)) return trimTrailingSlash(override);
  const origin = gatewayOrigin(source);
  if (!origin) return null;
  if (override && override.startsWith("/")) return trimTrailingSlash(`${origin}${override}`);
  return `${origin}${PRELOGIN_UPDATE_CHECK_SUFFIX}`;
}

/**
 * 可见安装包列表查询接口地址（登录收尾的安装包合法性校验用，需鉴权 Bearer token；
 * 契约：POST { versionName } → ApiResponse<List<AvailableVersionResp>>，返回 ≥
 * 请求版本的已发布包列表，data=[] 表示没有符合条件的包）。
 * 允许用 `MOBILEWORK_UPDATE_AVAILABLE_VERSIONS_URL` 覆盖（绝对 URL 直接用；
 * `/` 开头的相对路径挂到网关 origin 上），供本地联调指向 mock/代理。未配置 → null。
 */
export function availableVersionsUrl(env) {
  const source = env ?? loadDemoEnvFile();
  const override = readRuntimeEnv("MOBILEWORK_UPDATE_AVAILABLE_VERSIONS_URL", source);
  if (override && /^https?:\/\//i.test(override)) return trimTrailingSlash(override);
  const origin = gatewayOrigin(source);
  if (!origin) return null;
  if (override && override.startsWith("/")) return trimTrailingSlash(`${origin}${override}`);
  return `${origin}${AVAILABLE_VERSIONS_SUFFIX}`;
}

/**
 * 意见箱日志上报提交接口地址（云端 mobilework-management 服务，初步设计方案 6.1）。
 * 需求 4.4 范围内：origin 优先 `MOBILEWORK_CLOUD_WEB_ORIGIN`（PROD 域名 + HTTPS，UAT 公网 IP + HTTP），
 * 未配置时回落老网关 origin。允许用 `MOBILEWORK_FEEDBACK_SUBMIT_URL` 覆盖：绝对 URL（http/https）直接用；
 * `/` 开头的相对路径挂到网关 origin 上（trimTrailingSlash 去尾斜杠），供本地联调
 * 指向 mock/代理。未配置 → `${origin}${FEEDBACK_SUBMIT_SUFFIX}`；网关 origin
 * 缺失 → null，调用方必须明确降级（禁用一键上报），不得回落写死地址。
 *
 * @param {Record<string, string>} [env]
 * @returns {string|null}
 */
export function feedbackSubmitUrl(env) {
  const source = env ?? loadDemoEnvFile();
  const override = readRuntimeEnv("MOBILEWORK_FEEDBACK_SUBMIT_URL", source);
  if (override && /^https?:\/\//i.test(override)) return trimTrailingSlash(override);
  const origin = cloudWebOrigin(source) ?? gatewayOrigin(source);
  if (!origin) return null;
  if (override && override.startsWith("/")) return trimTrailingSlash(`${origin}${override}`);
  return `${origin}${FEEDBACK_SUBMIT_SUFFIX}`;
}

/**
 * VenusGuard 安全采集（心跳/审计/清单上报）基址。origin 由 CMCC_BASE 派生
 * （uat/prod 随 env 文件分流）；允许用 `MOBILEWORK_VENUSGUARD_API_BASE` 覆盖
 * （绝对 URL 直接用；`/` 开头的相对路径挂到网关 origin 上），供本地联调指向
 * 厂商旁挂演示服务。未配置 → null，调用方必须明确降级，不得回落写死地址。
 *
 * safeguard-ingest 是厂商旁挂服务，直接挂在网关 origin 根下，**不挂云犀业务
 * 前缀**（`MW_GATEWAY_PATH_PREFIX` 只作用于 rbacmgr/积分等业务 API；public
 * 线 prod 曾被拼出 `/mw2yunxi/api/safeguard-ingest`，网关对未知业务路由回
 * 「系统异常」，审计上报全部打空——2026-11-02 实测，见 fix-record）。
 */
export function venusguardIngestBaseUrl(env) {
  const source = env ?? loadDemoEnvFile();
  const override = readRuntimeEnv("MOBILEWORK_VENUSGUARD_API_BASE", source);
  if (override && /^https?:\/\//i.test(override)) return trimTrailingSlash(override);
  const origin = gatewayOrigin(source);
  if (!origin) return null;
  if (override && override.startsWith("/")) return trimTrailingSlash(`${origin}${override}`);
  return trimTrailingSlash(`${origin}${VENUSGUARD_INGEST_SUFFIX}`);
}

/**
 * 知识百科技能（mobilework-knowledge）云端配置解析接口。允许用
 * `MOBILEWORK_CLOUD_CONFIG_API_BASE` 覆盖（绝对 URL 直接用作完整接口地址；
 * `/` 开头的相对路径挂到网关 origin 上），供本地联调指向 mock/代理。
 * 未配置 → null，调用方必须明确降级（跳过本轮同步），不得回落写死地址。
 */
export function cloudConfigResolveUrl(env) {
  const source = env ?? loadDemoEnvFile();
  const override = readRuntimeEnv("MOBILEWORK_CLOUD_CONFIG_API_BASE", source);
  if (override && /^https?:\/\//i.test(override)) return trimTrailingSlash(override);
  const origin = gatewayOrigin(source);
  if (!origin) return null;
  if (override && override.startsWith("/")) return trimTrailingSlash(`${origin}${override}`);
  return `${origin}${CLOUD_CONFIG_RESOLVE_SUFFIX}`;
}

/** 文件服务：下载服务（S3 直连 / 预签名代理）在网关下的固定前缀。 */
const FILE_DOWNLOAD_PATH_PREFIX = "/management/api/v1/download";

/**
 * 一个可覆盖的服务根地址：优先用 `overrideKey` 的绝对地址；`/` 开头挂到网关 origin；
 * 都没有则回落网关 origin。取不到网关 → null（调用方必须显式降级）。
 * @param {Record<string, string>} env
 * @param {string} overrideKey
 * @returns {string | null}
 */
function serviceRoot(env, overrideKey) {
  const override = readRuntimeEnv(overrideKey, env);
  if (override && /^https?:\/\//i.test(override)) return trimTrailingSlash(override);
  const origin = gatewayOrigin(env);
  if (!origin) return null;
  if (override && override.startsWith("/")) return `${origin}${trimTrailingSlash(override)}`;
  return origin;
}

/**
 * 文件下载服务基础地址（`/management/api/v1/download`，实测部署在 9080，不带 `/ota`）。
 * 用 `MOBILEWORK_FILE_SERVICE_BASE` 覆盖；未配置时按网关 origin 派生。
 * @param {Record<string, string>} [env]
 * @returns {string|null}
 */
export function fileDownloadBaseUrl(env) {
  const root = serviceRoot(env ?? loadDemoEnvFile(), "MOBILEWORK_FILE_SERVICE_BASE");
  return root ? `${root}${FILE_DOWNLOAD_PATH_PREFIX}` : null;
}

/**
 * 启动网络门禁的探测目标。这里**先看 OIDC** 再回落网关：登录是启动的第一跳，
 * 探不通 OIDC 主机就等于用不了，比网关更贴近「是否接入办公网」这个问题。
 * @returns {string|null}
 */
export function officeProbeTarget(env) {
  const source = env ?? loadDemoEnvFile();
  return (
    originOf(readRuntimeEnv("OIDC_BASE_URL", source))
    ?? originOf(readRuntimeEnv("CMCC_BASE", source))
  );
}

/**
 * 一次性打包给渲染层的地址集合（经 `runtimeEndpoints` IPC）。渲染进程读不到 env
 * 文件，凡是需要拼内网地址的地方都从这里取，不再各自写死。
 * @returns {{ portal: string|null, llmGateway: string|null, assetsAdmin: string|null, yunxiMyUsage: string|null }}
 */
export function runtimeEndpoints(env) {
  const source = env ?? loadDemoEnvFile();
  return {
    portal: portalBaseUrl(source),
    llmGateway: llmGatewayBaseUrl(source),
    assetsAdmin: assetsAdminBaseUrl(source),
    yunxiMyUsage: yunxiMyUsageUrl(source),
  };
}

function trimTrailingSlash(value) {
  return String(value || "").replace(/\/+$/, "");
}
