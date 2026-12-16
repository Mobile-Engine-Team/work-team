// 安装包类型（check-update 协议 packageType 字段）的单一事实源。
//
// mac/win 包型在打包期即确定（dmg/exe）；linux 同一次构建产 AppImage + deb + rpm
// 三种安装包且共享同一份 build-info.json，包型无法在打包期区分，只能运行时探测：
//   - AppImage 运行时必给主进程注入 APPIMAGE 环境变量（最可靠信号）；
//   - deb/rpm 依据发行版包管理数据库存在性判断（dpkg 系 → deb，rpm 系 → rpm）；
//   - 都探测不到（dev / 未知安装方式）回落 deb，可用 MOBILEWORK_UPDATE_PACKAGE_TYPE
//     覆盖（本地联调指向 mock 时用）。
//
// 本模块不 import electron（纯 node），构建脚本 electron-build.mjs 回填 build-info
// 时共用 PACKAGE_TYPE_BY_PLATFORM，避免两份映射漂移。

import { existsSync } from "node:fs";

/** 平台固定包型（linux 多包型见 LINUX_PACKAGE_TYPES，运行时探测）。 */
export const PACKAGE_TYPE_BY_PLATFORM = Object.freeze({
  darwin: "dmg",
  win32: "exe",
});

/** linux 三种安装包类型（协议允许值，也是落盘文件后缀）。 */
export const LINUX_PACKAGE_TYPES = Object.freeze(["deb", "rpm", "AppImage"]);

/**
 * linux 运行时包型探测；探测不到返回 null（回落由 resolvePackageType 决定）。
 * @param {{ env?: NodeJS.ProcessEnv, existsImpl?: (path: string) => boolean }} [options]
 * @returns {"deb" | "rpm" | "AppImage" | null}
 */
export function detectLinuxPackageType({ env = process.env, existsImpl = existsSync } = {}) {
  if (env.APPIMAGE) return "AppImage";
  if (existsImpl("/var/lib/dpkg/status")) return "deb";
  if (existsImpl("/var/lib/rpm")) return "rpm";
  return null;
}

/**
 * 解析安装包类型：mac/win 按平台固定；linux 依次取 env 覆盖（联调）→ 打包期
 * baked 值（预留：若未来 linux 按包型分构建）→ 运行时探测 → 回落 deb。
 * @param {string} platform process.platform（darwin|win32|linux）
 * @param {{ baked?: string | null, env?: NodeJS.ProcessEnv, existsImpl?: (path: string) => boolean }} [options]
 * @returns {string}
 */
export function resolvePackageType(platform, { baked = null, env = process.env, existsImpl = existsSync } = {}) {
  const fixed = PACKAGE_TYPE_BY_PLATFORM[platform];
  if (fixed) return fixed;
  const override = String(env.MOBILEWORK_UPDATE_PACKAGE_TYPE ?? "").trim();
  if (LINUX_PACKAGE_TYPES.includes(override)) return override;
  if (LINUX_PACKAGE_TYPES.includes(baked)) return baked;
  return detectLinuxPackageType({ env, existsImpl }) ?? "deb";
}
