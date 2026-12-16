import * as endpoints from "../../endpoints.mjs";
import * as oidc from "../../oidc.mjs";

// 数智员工平台访问所需基础信息的统一入口。
// 云溪网关要求业务接口挂在环境前缀（UAT /mw2yunxi，PROD /mw2yunxi/api）下，
// 接口文档中的 /agent-devspace/employee 为服务内路径。
const EMPLOYEE_API_PATH = "/agent-devspace/employee";

/**
 * 创建数智员工平台访问基础能力。依赖可注入，以便调用层测试不接触真实配置和登录态。
 *
 * @param {object} [dependencies]
 * @param {() => string|null} [dependencies.gatewayOrigin]
 * @param {() => string} [dependencies.gatewayPathPrefix]
 * @param {() => Promise<string>} [dependencies.resolveOidcAccessToken]
 */
export function createDigitalEmployeePlatformBase({
  gatewayOrigin = endpoints.gatewayOrigin,
  gatewayPathPrefix = endpoints.gatewayPathPrefix,
  resolveOidcAccessToken = oidc.resolveOidcAccessToken,
} = {}) {
  return Object.freeze({
    baseUrl() {
      const origin = gatewayOrigin();
      if (!origin) throw new Error("数智员工平台地址未配置（缺少 CMCC_BASE）");
      return `${origin}${gatewayPathPrefix()}${EMPLOYEE_API_PATH}`;
    },

    async accessToken() {
      const accessToken = (await resolveOidcAccessToken()).trim();
      if (!accessToken) throw new Error("请先登录后再访问数智员工平台");
      return accessToken;
    },
  });
}

/** 主进程共享实例；地址与 token 均在每次请求时读取，避免缓存过期登录态。 */
export const digitalEmployeePlatformBase = createDigitalEmployeePlatformBase();
