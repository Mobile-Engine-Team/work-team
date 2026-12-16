// dev 启动期的 OIDC 版本覆盖（dev 默认启用，无需传参）。
//
// 背景：UAT 环境按 OIDC authorize 请求的 version 参数做强制更新拦截，dev 真实
// 版本（constants.json 的 MW-V1.0.x）低于强更线时会被挡在登录，开发期
// 不得不手改版本号。dev 启动（pnpm dev / pnpm dev:windows）默认注入高版本：
//
//   默认         MW-V99.99.99
//   自定义/验证   MOBILEWORK_DEV_OIDC_VERSION=MW-V9.99.99 pnpm dev
//   关闭         MOBILEWORK_DEV_OIDC_VERSION=off pnpm dev（用真实版本验证强更行为）
//
// electron-dev.mjs 把解析结果写进 Electron 子进程的 MOBILEWORK_DEV_OIDC_VERSION；
// oidc.mjs 仅在 MOBILEWORK_DEV_MODE=1（dev）时消费该 env，打包态一律用真实产品
// 版本，不受任何注入影响。
//
// 「关闭」语义（off/false/0）由 isDisabledDevOidcVersion 统一判定，写入方与
// 消费方共用：electron-dev.mjs 解析后会把透传进来的该 env 删除（用户 shell 里
// export 的值会经 process.env 进子进程），oidc.mjs 消费时再兜底一次——两条路
// 都挡住，"off" 才不会作为版本号发出去。

/** 注入/消费的 dev 覆盖版本环境变量名（electron-dev.mjs 写入，oidc.mjs 读取）。 */
export const MOBILEWORK_DEV_OIDC_VERSION_ENV = "MOBILEWORK_DEV_OIDC_VERSION";

/** dev 默认使用的高版本号（env 未设置时）。 */
export const MOBILEWORK_DEV_OIDC_VERSION_DEFAULT = "MW-V99.99.99";

const DISABLE_VALUES = new Set(["off", "false", "0"]);

/**
 * 判断注入值是否是「关闭覆盖」语义（off/false/0，不区分大小写，忽略首尾空白）。
 *
 * @param {string | undefined} value - env 原始值。
 * @returns {boolean} true 表示关闭覆盖，用真实产品版本。
 */
export function isDisabledDevOidcVersion(value) {
  return DISABLE_VALUES.has(String(value ?? "").trim().toLowerCase());
}

/**
 * 解析 dev 启动生效的 OIDC 覆盖版本。
 *
 * @param {Record<string, string | undefined>} [env] - 环境变量（默认 process.env）。
 * @returns {string} 生效的覆盖版本号；空串表示不覆盖（用真实版本）。
 */
export function resolveDevOidcVersion(env = process.env) {
  const injected = (env[MOBILEWORK_DEV_OIDC_VERSION_ENV] ?? "").trim();
  if (!injected) return MOBILEWORK_DEV_OIDC_VERSION_DEFAULT;
  if (isDisabledDevOidcVersion(injected)) return "";
  return injected;
}
