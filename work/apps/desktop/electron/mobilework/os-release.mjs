// /etc/os-release 的唯一读取与解析实现（录制器的 UOS 判定、组件下发地址的发行版判定共用）。
//
// 只把文件当数据解析，绝不当 shell 执行；解析失败（超长、含 NUL、重复键、ID 不合法）返回 null，
// 调用方据此按「系统身份未知」处理，而不是猜测一个发行版。

import { readFileSync } from "node:fs";

/** Parse os-release as data, never as shell input. @returns {Record<string, string> | null} */
export function parseOsRelease(text) {
  if (typeof text !== "string" || text.length > 65536 || text.includes("\0")) return null;
  /** @type {Record<string, string>} */
  const result = {};
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^([A-Z][A-Z0-9_]*)=(?:"((?:[^"\\]|\\["\\$`])*)"|'([^']*)'|([A-Za-z0-9_./:+-]*))$/u.exec(line);
    if (!match || Object.hasOwn(result, match[1])) return null;
    result[match[1]] = match[2] !== undefined ? match[2].replace(/\\(["\\$`])/gu, "$1") : (match[3] ?? match[4]);
  }
  return typeof result.ID === "string" && /^[a-z0-9._-]+$/iu.test(result.ID) ? result : null;
}

/** Only absence of /etc/os-release permits the standard /usr/lib fallback. */
export function readOsRelease(readText = (file) => readFileSync(file, "utf8")) {
  try { return parseOsRelease(readText("/etc/os-release")); }
  catch (error) {
    if (error?.code !== "ENOENT") return null;
    try { return parseOsRelease(readText("/usr/lib/os-release")); }
    catch { return null; }
  }
}

/** 读 os-release 原始文本（读文件仍按同一回退规则）；读不到返回空串。 */
export function readOsReleaseText(readText = (file) => readFileSync(file, "utf8")) {
  try { return readText("/etc/os-release"); }
  catch (error) {
    if (error?.code !== "ENOENT") return "";
    try { return readText("/usr/lib/os-release"); }
    catch { return ""; }
  }
}
