import { createRequire } from "node:module";

const { normalizeEnvName } = createRequire(import.meta.url)("./desktop-env-file.cjs");

/**
 * 拆分 package:electron 的参数。
 * --env=<prod|uat> 决定构建环境（转为 MOBILEWORK_ENV，不再向下传）；
 * --version-mode= / --no-tag / --dry-run 交给 build-stamp；其余透传给 electron-build 与 electron-builder。
 */
export function parsePackageElectronArgs(argv) {
  const stampArgs = [];
  const builderArgs = [];
  let envName = null;
  for (const arg of argv) {
    if (arg.startsWith("--env=")) {
      envName = normalizeEnvName(arg.slice("--env=".length));
      continue;
    }
    if (arg.startsWith("--version-mode=") || arg === "--no-tag" || arg === "--dry-run") {
      stampArgs.push(arg);
    } else {
      builderArgs.push(arg);
    }
  }
  return { envName, stampArgs, builderArgs };
}

/**
 * 按环境补齐缺省值（与 CI 的 auto 口径一致：prod 禁用 DevTools 且不开裸 CDP，
 * uat 启用 DevTools 并解锁裸 CDP）。已显式设置的环境变量不覆盖。
 * @returns {string[]} 本次实际下发的 KEY=value，供构建日志核对。
 */
export function applyPackageEnvDefaults(envName, env = process.env) {
  if (envName === null) return [];
  env.MOBILEWORK_ENV = envName;
  const applied = [`MOBILEWORK_ENV=${envName}`];
  const defaults = envName === "prod"
    ? { MOBILEWORK_DISABLE_DEVTOOLS: "1", MOBILEWORK_ENABLE_CDP: "0" }
    : { MOBILEWORK_DISABLE_DEVTOOLS: "0", MOBILEWORK_ENABLE_CDP: "1" };
  for (const [key, value] of Object.entries(defaults)) {
    if (env[key] !== undefined) continue;
    env[key] = value;
    applied.push(`${key}=${value}`);
  }
  return applied;
}
