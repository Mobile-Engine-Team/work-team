/**
 * 产品对外版本号（MW-Vx.y.z）读取。唯一事实来源：发版时 build-stamp 写入的
 * build-info.json，dev/未 stamp 时回落仓库根 constants.json。
 *
 * 提取自 main.mjs 的 readProductVersionSync()，供主进程其他模块（runtime.mjs
 * 注入 MW_REPORT_APP_VERSION 等）复用。本模块刻意不 import electron：
 * runtime.test.mjs 等在纯 Node 下跑 node --test，electron 包在 Node 下不可加载。
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * build-info.json 候选路径。打包态优先包内 stamp，其次仓库 resources 下那份。
 *
 * @param {{ isPackaged?: boolean, candidates?: string[] }} options
 *   主进程传 app.isPackaged；isPackaged 缺省按「process.resourcesPath 下存在
 *   app.asar」推断 —— resourcesPath 恒指向打包安装的 resources 目录本身，
 *   app.asar 是其内的文件，故不能对路径串做子串匹配（dev 的 electron/dist/resources
 *   无 app.asar，正确判为非打包态）。
 */
function buildInfoCandidates(options) {
  if (options.candidates) return options.candidates;
  const isPackaged =
    options.isPackaged ??
    (typeof process.resourcesPath === "string" &&
      existsSync(path.join(process.resourcesPath, "app.asar")));
  return [
    isPackaged && process.resourcesPath
      ? path.join(process.resourcesPath, "build-info.json")
      : null,
    // apps/desktop/resources/build-info.json（本文件在 electron/mobilework/ 下）
    path.resolve(__dirname, "..", "..", "resources", "build-info.json"),
  ].filter(Boolean);
}

/** 逐个候选取第一个非空字段值；JSON 损坏或字段空白则试下一个。 */
function readBuildInfoFieldSync(candidates, field) {
  for (const file of candidates) {
    try {
      const info = JSON.parse(readFileSync(file, "utf8"));
      const value = info[field]?.trim();
      if (value) return value;
    } catch {
      /* try next candidate */
    }
  }
  return null;
}

/**
 * User-visible MW-Vx.y.z version for native About / diagnostics / engine env.
 *
 * @param {{ isPackaged?: boolean, candidates?: string[], constantsPath?: string }} [options]
 *   candidates / constantsPath 仅供测试注入，生产调用不要传。
 */
export function readProductVersionSync(options = {}) {
  const stamped = readBuildInfoFieldSync(buildInfoCandidates(options), "productVersion");
  if (stamped) return stamped;
  const constantsPath =
    options.constantsPath ?? path.resolve(__dirname, "..", "..", "..", "..", "constants.json");
  try {
    const constants = JSON.parse(readFileSync(constantsPath, "utf8"));
    return constants.productVersion?.trim() || null;
  } catch {
    return null;
  }
}

/**
 * 打包身份 `{productVersion}-{shortSha}`（build-stamp.mjs 的 formatBuildId）。
 *
 * 比 productVersion 更细：同一版本号重新出包时 shortSha 不同，因此能识别「同版本
 * 覆盖重装」。dev / 未 stamp 的 checkout 没有这个字段，返回 null，由调用方回落到
 * productVersion —— 刻意不回落到 constants.json，那里没有构建身份可言。
 *
 * @param {{ isPackaged?: boolean, candidates?: string[] }} [options]
 */
export function readBuildIdSync(options = {}) {
  return readBuildInfoFieldSync(buildInfoCandidates(options), "buildId");
}

/** 安装渠道与产品版本读取同一份构建标记。 */
export function readBuildEnvSync(options = {}) {
  return readBuildInfoFieldSync(buildInfoCandidates(options), "buildEnv");
}
