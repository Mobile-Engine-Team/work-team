// ── Update identity (single source of truth) ────────────────────────────
// 更新检查 / 事务 / 恢复目录的身份单一来源:appCode + productVersion +
// versionCode + platform + arch + packageType + env(方案 §2.1:版本检查使用构建期
// 固化的 appCode、展示版本、versionCode、平台、架构、包型和环境;prod/UAT 的接口
// 地址、缓存、事务和恢复目录必须隔离)。
//
// 打包态:读 build-info.json(build-stamp.mjs 写入 productVersion / versionCode /
// appCode / os / arch,electron-build.mjs 按构建平台回填 os/arch/appCode/buildEnv,
// 并回填 mac/win 的 packageType;linux 一次构建产三种包型,运行时探测,见
// package-type.mjs)。
// dev 态:读仓库 constants.json 的 productVersion 与
// mobileworkVersion.releaseSequence(作 versionCode);appCode 取
// app-identity.cjs#resolveAppIdentity({ buildEnv: MOBILEWORK_ENV }).packageName
// (dev 身份仍按 MOBILEWORK_ENV 区分 prod/uat 数据根)。
//
// 本模块不 import electron:build-info 定位规则与 main.mjs#readBuildInfo 一致
// (process.resourcesPath 优先,回落 <electron>/../resources/build-info.json),
// 但「读取 build-info」与「读取 constants」均为可注入参数,默认实现才读文件,
// 测试注入假值(参考 desktop-path-context.mjs 的可注入风格)。app-identity.cjs
// 是 CJS,按 main.mjs 的 createRequire 用法导入。

import path from "node:path";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";

import { resolvePackageType } from "./package-type.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { resolveAppIdentity } = require("../app-identity.cjs");

/**
 * 默认 build-info 读取:process.resourcesPath 优先,回落仓库 resources/
 * build-info.json(与 main.mjs#readBuildInfo 同定位规则)。全部候选缺失返回
 * null(dev 环境常见),由 resolveUpdateIdentity 决策。
 * @returns {Promise<object | null>}
 */
async function defaultReadBuildInfoFile() {
  const candidates = [
    process.resourcesPath ? path.join(process.resourcesPath, "build-info.json") : null,
    path.resolve(__dirname, "..", "resources", "build-info.json"),
  ].filter(Boolean);
  for (const file of candidates) {
    try {
      const parsed = JSON.parse(await readFile(file, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch {
      /* try next candidate */
    }
  }
  return null;
}

/**
 * 默认 constants 读取:仓库根 constants.json(update/ → electron/ → desktop/ →
 * apps/ → 仓库根,共 4 级)。
 * @returns {Promise<object>}
 */
async function defaultReadConstantsFile() {
  const file = path.resolve(__dirname, "..", "..", "..", "..", "constants.json");
  const parsed = JSON.parse(await readFile(file, "utf8"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`update identity: invalid constants.json at ${file}`);
  }
  return parsed;
}

/**
 * 解析更新身份。
 * @param {{
 *   dev?: boolean,
 *   readBuildInfoFile?: () => Promise<object | null>,
 *   readConstantsFile?: () => Promise<object>,
 *   resolvePackageType?: (platform: string, baked: string | null) => string,
 * }} [options] 读取/解析函数均可注入(测试注入假值);dev 缺省按 MOBILEWORK_DEV_MODE
 * @returns {Promise<{ appCode: string, productVersion: string, versionCode: number, platform: string, arch: string, packageType: string, env: string }>}
 */
export async function resolveUpdateIdentity(options = {}) {
  const dev = options.dev ?? (process.env.MOBILEWORK_DEV_MODE === "1");
  const readBuildInfoFile = options.readBuildInfoFile ?? defaultReadBuildInfoFile;
  const readConstantsFile = options.readConstantsFile ?? defaultReadConstantsFile;
  const resolvePackageTypeImpl = options.resolvePackageType
    ?? ((platform, baked) => resolvePackageType(platform, { baked, env: process.env }));

  if (dev) {
    const constants = await readConstantsFile();
    const productVersion = String(constants.productVersion ?? "").trim();
    if (!productVersion) {
      throw new Error("update identity: constants.json productVersion is empty");
    }
    const releaseSequence = constants.mobileworkVersion?.releaseSequence;
    if (!Number.isInteger(releaseSequence) || releaseSequence <= 0) {
      throw new Error(
        "update identity: constants.json mobileworkVersion.releaseSequence is invalid",
      );
    }
    const appCode = resolveAppIdentity({ buildEnv: process.env.MOBILEWORK_ENV }).packageName;
    return {
      appCode,
      productVersion,
      versionCode: releaseSequence,
      platform: process.platform,
      arch: process.arch,
      packageType: resolvePackageTypeImpl(process.platform, null),
      env: "dev",
    };
  }

  const buildInfo = await readBuildInfoFile();
  if (!buildInfo) {
    throw new Error("update identity: build-info.json missing in packaged mode");
  }
  const appCode = String(buildInfo.appCode ?? "").trim();
  const productVersion = String(buildInfo.productVersion ?? "").trim();
  const versionCode = Number(buildInfo.versionCode);
  const platform = String(buildInfo.os ?? "").trim();
  const arch = String(buildInfo.arch ?? "").trim();
  if (!appCode || !productVersion || !Number.isInteger(versionCode) || versionCode <= 0 || !platform || !arch) {
    throw new Error(
      "update identity: build-info.json misses appCode/productVersion/versionCode/os/arch",
    );
  }
  const buildEnv = String(buildInfo.buildEnv ?? "").trim();
  const bakedPackageType = typeof buildInfo.packageType === "string" ? buildInfo.packageType : null;
  return {
    appCode,
    productVersion,
    versionCode,
    platform,
    arch,
    packageType: resolvePackageTypeImpl(platform, bakedPackageType),
    env: buildEnv || "prod", // 缺 buildEnv 按 prod 处理(与 main.mjs readBuildEnvSync→resolveAppIdentity 一致)
  };
}

// ── 版本检测请求体组装（最新云端协议，widdershins 导出） ──────────────────
// check-update 请求体除了 identity 的版本/平台信息，还需要登录态 userId 与设备
// deviceId。这两者分别来自 OIDC 会话（store.currentSession）与本机持久化，属 main.mjs
// 装配层职责；本模块只提供纯函数把「identity + 补充字段」拼成协议请求体，保持
// 不 import electron、不读 store 的约束。

/** 客户端类型（协议字段 appType：终端形态，区别于 reporting 的 appType="MobileWork"）。 */
export const UPDATE_APP_TYPE = "pc_client";

/**
 * 协议 osPlatform 映射（follow 协议示例大小写，如 macOS）。
 * 注意与 reporting 的 osSystem 映射（darwin→MacOS）大小写不同，见 PRD §8 待确认项。
 * @type {Readonly<Record<string, string>>}
 */
export const OS_PLATFORM_MAP = Object.freeze({
  darwin: "macOS",
  win32: "Windows",
  linux: "Linux",
});

/**
 * 协议 osArch 映射：Node 架构 → 云协议架构（协议按 Go 风格，如 Windows x64 记为
 * amd64，见版本新增接口示例 osArch:"amd64"）。未收录的架构原样透传。
 * @type {Readonly<Record<string, string>>}
 */
export const OS_ARCH_MAP = Object.freeze({
  x64: "amd64",
  arm64: "arm64",
  ia32: "386",
  arm: "arm",
});

/**
 * 更新身份（单一事实源，见 resolveUpdateIdentity）。
 * @typedef {{ appCode: string, productVersion: string, versionCode: number, platform: string, arch: string, packageType: string, env: string }} UpdateIdentity
 */

/**
 * 把更新身份 + 登录态/设备/系统版本补充字段组装为 check-update 请求体（纯函数）。
 * 最新协议请求体（字段驼峰）：
 *   userId/deviceId/appType/osPlatform/osArch/osVersion/packageType/currentVersion
 * @param {UpdateIdentity} identity
 * @param {{ userId: string | null, deviceId: string | null, osVersion?: string | null }} extras
 * @returns {import("./cloud-client.mjs").UpdateRequester}
 */
export function buildUpdateRequest(identity, { userId, deviceId, osVersion = null }) {
  return {
    userId,
    deviceId,
    appType: UPDATE_APP_TYPE,
    osPlatform: OS_PLATFORM_MAP[identity.platform] ?? identity.platform,
    osArch: OS_ARCH_MAP[identity.arch] ?? identity.arch,
    osVersion,
    packageType: identity.packageType,
    currentVersion: identity.productVersion,
  };
}
