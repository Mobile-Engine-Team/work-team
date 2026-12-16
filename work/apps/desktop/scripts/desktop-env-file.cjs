// 按环境（prod / uat）挑选 desktop 的运行时 env 源文件。
//
// 包内文件名刻意保持 `.env.demo.local` 不变（electron-builder extraResources /
// demo-env.mjs 的 packaged 分支都认这个名字），环境差异只体现在**构建机上的源文件**。
//
// 两套解析口径，别混用：
//
// - 打包（electron-build.mjs / electron-after-pack.cjs，resolvePackagedDesktopEnvFile）：
//   安装包里只允许出现仓库受控的基线文件，**绝不读取个人覆盖**：
//
//     MOBILEWORK_ENV=uat（缺省） → .env.uat
//     MOBILEWORK_ENV=prod         → .env.prod → .env.demo.local
//
// - dev（本文件 resolveDesktopEnvFile / readDesktopEnv、electron-dev.mjs、
//   electron/demo-env.mjs）：允许个人覆盖 `.env.<env>.local`（gitignored）：
//
//     MOBILEWORK_ENV=uat（缺省） → .env.uat.local  → .env.uat
//     MOBILEWORK_ENV=prod         → .env.prod.local → .env.prod → .env.demo.local
//
// `.env.demo.local` 只作为 prod 的向后兼容回落（与缺省环境无关，永远绑在 prod 上）。
//
// dev 的同一份优先级在 electron/demo-env.mjs 里内联了一份（Electron 主进程 dev 分支
// 不便 require 这个 cjs）—— 改动 dev 口径时记得同步那边；打包口径只在这里。

const fs = require("node:fs");
const path = require("node:path");

const DESKTOP_ROOT = path.join(__dirname, "..");
const SUPPORTED_ENVS = ["prod", "uat"];
/** 未设置 MOBILEWORK_ENV 时的缺省环境（本地 dev / 未显式指定的打包）。 */
const DEFAULT_ENV = "uat";
/** 包内（以及 prod 向后兼容回落）的固定文件名，不随环境变化。 */
const PACKAGED_ENV_FILENAME = ".env.demo.local";

/** 归一化环境名；空值取默认，非法值抛错（打包脚本据此 fail fast）。 */
function normalizeEnvName(raw) {
  const value = String(raw ?? "").trim().toLowerCase();
  if (!value) return DEFAULT_ENV;
  if (!SUPPORTED_ENVS.includes(value)) {
    throw new Error(`MOBILEWORK_ENV="${raw}" 不支持，只能是 ${SUPPORTED_ENVS.join(" | ")}`);
  }
  return value;
}

/** 该环境下按优先级排列的候选源文件（绝对路径），不判断是否存在。 */
function desktopEnvCandidates(envName, desktopRoot = DESKTOP_ROOT) {
  const env = normalizeEnvName(envName);
  const names = [`.env.${env}.local`, `.env.${env}`];
  // .env.demo.local 是改造前的唯一文件，仅对 prod 保留回落（不跟 DEFAULT_ENV 走，
  // 免得缺省改成 uat 后误把旧生产文件当成 uat 配置）。
  if (env === "prod") names.push(PACKAGED_ENV_FILENAME);
  return names.map((name) => path.join(desktopRoot, name));
}

/**
 * 解析出实际要用的源文件。
 * @returns {{ env: string, path: string | null, candidates: string[] }} path 为 null 表示都不存在。
 */
function resolveDesktopEnvFile(envName = process.env.MOBILEWORK_ENV, desktopRoot = DESKTOP_ROOT) {
  const env = normalizeEnvName(envName);
  const candidates = desktopEnvCandidates(env, desktopRoot);
  const found = candidates.find((candidate) => fs.existsSync(candidate)) ?? null;
  return { env, path: found, candidates };
}

/**
 * 打包专用候选源文件（绝对路径）：只含仓库受控的基线 env，个人覆盖
 * `.env.<env>.local` 永远不进安装包。
 */
function packagedDesktopEnvCandidates(envName, desktopRoot = DESKTOP_ROOT) {
  const env = normalizeEnvName(envName);
  const names = [`.env.${env}`];
  // .env.demo.local 是改造前的唯一文件，仅对 prod 保留回落。
  if (env === "prod") names.push(PACKAGED_ENV_FILENAME);
  return names.map((name) => path.join(desktopRoot, name));
}

/**
 * 解析打包要用的 env 源文件：只认 `.env.<env>` 基线（prod 另加 `.env.demo.local`
 * 回落），不读个人覆盖。打包脚本据此 fail fast，不能回落到 dev 口径。
 * @returns {{ env: string, path: string | null, candidates: string[] }}
 */
function resolvePackagedDesktopEnvFile(envName = process.env.MOBILEWORK_ENV, desktopRoot = DESKTOP_ROOT) {
  const env = normalizeEnvName(envName);
  const candidates = packagedDesktopEnvCandidates(env, desktopRoot);
  const found = candidates.find((candidate) => fs.existsSync(candidate)) ?? null;
  return { env, path: found, candidates };
}

/**
 * 解析选中的应用 env 文件，返回未经运行时过滤的 KEY→value，供构建校验与
 * vite dev proxy 读取（包括必须由构建校验的环境身份）。运行时另由
 * electron/demo-env.mjs 保护身份与宿主变量；本读取器不能用于用户 env.json。
 * @returns {Record<string, string>}
 */
function readDesktopEnv(envName = process.env.MOBILEWORK_ENV, desktopRoot = DESKTOP_ROOT) {
  const { path: envPath } = resolveDesktopEnvFile(envName, desktopRoot);
  return envPath ? readDesktopEnvFile(envPath) : {};
}

/**
 * 读取指定 env 文件的 KEY→value；文件缺失/不可读返回 {}。
 * @returns {Record<string, string>}
 */
function readDesktopEnvFile(envPath) {
  if (!envPath) return {};
  let raw;
  try {
    raw = fs.readFileSync(envPath, "utf8");
  } catch {
    return {};
  }
  const out = /** @type {Record<string, string>} */ ({});
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"'))
      || (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    if (!value) continue;
    out[key] = value;
  }
  return out;
}

module.exports = {
  DEFAULT_ENV,
  PACKAGED_ENV_FILENAME,
  SUPPORTED_ENVS,
  desktopEnvCandidates,
  normalizeEnvName,
  packagedDesktopEnvCandidates,
  readDesktopEnv,
  readDesktopEnvFile,
  resolveDesktopEnvFile,
  resolvePackagedDesktopEnvFile,
};
