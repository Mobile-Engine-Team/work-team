// 操作系统版本采集的单一实现。
//
// collectOsVersion（check-update 协议 osVersion 字段）：按 OS 各取「用户可见的
// 版本号」：
//   - macOS：读 /System/Library/CoreServices/SystemVersion.plist 的 ProductVersion
//     （如 15.6.0；os.release() 是 Darwin 内核号 24.6.0，不是营销版本号）；
//   - win/linux：os.release()（如 10.0.22631 / 6.18.38）。
//
// collectOsDisplayName：返回「系统名 + 版本」，
// 如 macOS 15.6.0 / Windows 11 Pro 10.0.22631 /
// UOS Desktop 20 Professional（/etc/os-release PRETTY_NAME）。
//
// 不 import electron（纯 node），readFile / release 均可注入便于测试；采集失败
// （plist 不可读等）回落 os.release()，再失败返回 null，不阻断检查流程。

import os from "node:os";
import { readFile } from "node:fs/promises";

/**
 * 读 macOS ProductVersion（营销版本号，如 15.6.1）；不可读/缺失返回 null。
 * @param {(filePath: string, encoding: "utf8") => Promise<string>} readFileImpl
 * @returns {Promise<string | null>}
 */
async function readMacProductVersion(readFileImpl) {
  try {
    const plist = await readFileImpl("/System/Library/CoreServices/SystemVersion.plist", "utf8");
    const match = plist.match(/<key>ProductVersion<\/key>\s*<string>([^<]+)<\/string>/);
    return match?.[1]?.trim() || null;
  } catch {
    return null;
  }
}

/**
 * @param {{
 *   platform?: string,
 *   readFileImpl?: (filePath: string, encoding: "utf8") => Promise<string>,
 *   releaseImpl?: () => string,
 * }} [options]
 * @returns {Promise<string | null>}
 */
export async function collectOsVersion({
  platform = process.platform,
  readFileImpl = readFile,
  releaseImpl = os.release,
} = {}) {
  if (platform === "darwin") {
    const productVersion = await readMacProductVersion(readFileImpl);
    if (productVersion) return productVersion;
  }
  const release = releaseImpl();
  return typeof release === "string" && release.trim() ? release.trim() : null;
}

/**
 * 「系统名 + 版本」展示用采集。逐层回落，全失败返回 null：
 *   - macOS：`macOS <ProductVersion>`（plist 不可读时只给 "macOS"，不拿 Darwin
 *     内核号冒充营销版本）；
 *   - win32：`os.version()`（注册表 ProductName + 构建号，如
 *     "Windows 11 Pro 10.0.22631"），取不到给 "Windows"；
 *   - linux 及其他：/etc/os-release 的 PRETTY_NAME（如 "UOS Desktop 20
 *     Professional"），读不到回落 `<os.type()> <os.release()>` 旧口径。
 *
 * @param {{
 *   platform?: string,
 *   readFileImpl?: (filePath: string, encoding: "utf8") => Promise<string>,
 *   versionImpl?: () => string,
 *   releaseImpl?: () => string,
 *   typeImpl?: () => string,
 * }} [options]
 * @returns {Promise<string | null>}
 */
export async function collectOsDisplayName({
  platform = process.platform,
  readFileImpl = readFile,
  versionImpl = os.version,
  releaseImpl = os.release,
  typeImpl = os.type,
} = {}) {
  if (platform === "darwin") {
    const productVersion = await readMacProductVersion(readFileImpl);
    return productVersion ? `macOS ${productVersion}` : "macOS";
  }
  if (platform === "win32") {
    try {
      const version = versionImpl().trim();
      if (version) return version;
    } catch {
      // fall through：os.version() 异常时只给平台名
    }
    return "Windows";
  }
  try {
    const content = await readFileImpl("/etc/os-release", "utf8");
    const match = content.match(/^PRETTY_NAME="?([^"\n]+)"?$/m);
    const name = match?.[1]?.trim();
    if (name) return name;
  } catch {
    // fall through：非 freedesktop 发行版等场景回落旧口径
  }
  const release = releaseImpl();
  return typeof release === "string" && release.trim() ? `${typeImpl()} ${release.trim()}` : null;
}
