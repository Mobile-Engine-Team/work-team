// 外置组件版本：解析、比较、本地版本落盘。
//
// 需求（《客户端瘦身-libreoffice加载 v1.0》4.1/4.2）要求「本地版本与云端版本比对」：
// 本地同版本或更高 → 直接用；本地更低 → 走更新；本地没有 → 走下载。比较口径与落盘
// 位置都收在这个文件里，主进程的地址解析（component-download.mjs）和状态面只调用它，
// 不各自再写一份。
//
// 两个刻意的取舍：
// - 解析不了就返回 null（= 版本未知），调用方按「未知」处理，不猜、也不倒向「必须更新」。
//   预置组件（一阶段随包解压出来的那份）本来就没有版本文件，若把未知当成"低于云端"，
//   每个老用户一升级就会被要求重下几百 MB。
// - 版本文件写在组件目录内部（<componentsRoot>/libreoffice/.component-version），随暂存目录
//   一起原子改名，不会出现「目录换了版本没换」的两份事实。

import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** 版本文件名（相对组件目录 libreoffice/）。 */
export const COMPONENT_VERSION_FILE = ".component-version";

/**
 * 归一化版本串：去空白、去前导 v/V，只接受数字点段（可带 -/+ 后缀）。
 * 其它写法（含空格、中文、路径片段）一律返回 null，避免把脏数据当版本比。
 * @param {unknown} raw
 * @returns {string | null}
 */
export function normalizeVersion(raw) {
  if (typeof raw !== "string") return null;
  const value = raw.trim().replace(/^[vV]/u, "");
  if (!value || value.length > 64) return null;
  return /^\d+(?:\.\d+)*(?:[-+][0-9A-Za-z.]+)?$/u.test(value) ? value : null;
}

/** 取数字段（后缀不参与比较）。@returns {number[]} */
function numericSegments(version) {
  const core = version.split(/[-+]/u, 1)[0];
  return core.split(".").map((part) => Number.parseInt(part, 10));
}

/**
 * 比较两个版本号：a > b → 1，a < b → 0 之下 -1，相等 0，任一不可解析 → null。
 * 缺段按 0 补齐（25.2 与 25.2.0 视为相同）。
 * @returns {number | null}
 */
export function compareVersions(a, b) {
  const left = normalizeVersion(a);
  const right = normalizeVersion(b);
  if (!left || !right) return null;
  const leftSegments = numericSegments(left);
  const rightSegments = numericSegments(right);
  const length = Math.max(leftSegments.length, rightSegments.length);
  for (let index = 0; index < length; index += 1) {
    const leftValue = leftSegments[index] ?? 0;
    const rightValue = rightSegments[index] ?? 0;
    if (leftValue > rightValue) return 1;
    if (leftValue < rightValue) return -1;
  }
  return 0;
}

/**
 * 本地是否落后于云端。本地或云端任一版本未知时返回 false（不催促更新）。
 * @returns {boolean}
 */
export function isVersionOutdated(localVersion, cloudVersion) {
  return compareVersions(localVersion, cloudVersion) === -1;
}

/**
 * 读已安装组件的版本（无版本文件 / 读失败 / 内容不合法都返回 null）。
 * @param {string | null | undefined} targetDir 组件目录（<componentsRoot>/libreoffice）
 * @param {{ readFileImpl?: typeof readFile }} [options]
 * @returns {Promise<string | null>}
 */
export async function readInstalledVersion(targetDir, { readFileImpl = readFile } = {}) {
  if (!targetDir) return null;
  try {
    return normalizeVersion(await readFileImpl(join(targetDir, COMPONENT_VERSION_FILE), "utf8"));
  } catch {
    return null;
  }
}

/**
 * 写组件版本文件；版本不可解析时什么都不写（不落一份假版本）。
 * @param {string | null | undefined} targetDir
 * @param {unknown} version
 * @param {{ writeFileImpl?: typeof writeFile }} [options]
 * @returns {Promise<string | null>} 实际写入的版本，没写返回 null
 */
export async function writeInstalledVersion(targetDir, version, { writeFileImpl = writeFile } = {}) {
  const normalized = normalizeVersion(version);
  if (!targetDir || !normalized) return null;
  await writeFileImpl(join(targetDir, COMPONENT_VERSION_FILE), `${normalized}\n`, "utf8");
  return normalized;
}
