// ── 更新恢复目录布局（单一事实源） ──────────────────────────────────────
// 客户端更新链路的本地目录:根目录、事务文件、安装包目录与版本目录名全部在本模块
// 推导,main.mjs 与 coordinator.mjs 只消费结果,不各自拼路径。
//
// 布局(Windows 根为 %LOCALAPPDATA%\Temp,Mac/Linux 根为 /tmp;目录名取自 app-identity.cjs):
//   <系统临时目录>/<updateDirName>/
//   ├── control/update-transaction.json      # 更新事务
//   └── <版本号缩写>/                         # 每目标版本一个专属子目录
//       ├── package.part                     # 下载中的临时包(断点续传)
//       └── MobileWork-<目标版本>-<平台>.<包型>  # 校验通过后的最终安装包
//
// 目录层级保持很浅:安装包管理工具对过深路径下的安装包识别不稳定。
//
// 信任边界:Mac/Linux 的 /tmp 由所有系统账号共用、路径可预测,读事务或复用安装包前
// 必须先过 assertTrustedDownloadRoot,否则别的账号抢先建的目录里的内容会被当真。
//
// 版本目录保留策略:本地只保留最新一版的安装包。每轮下载成功后由
// removeStaleVersionDirs 清掉其余版本目录,历史版本不再逐版积累(单份全量包
// 可达数百 MB)。
//
// 本模块不 import electron:路径推导是纯函数,目录清理的 fs 依赖注入,便于单测。

import path from "node:path";
import { lstat, mkdir, readdir, rm } from "node:fs/promises";

/** 更新目录只允许当前系统用户访问;事务与下载建目录共用,避免中途重建后校验失败。 */
export const UPDATE_PRIVATE_DIR_MODE = 0o700;

/** 布局根下的事务子目录名。清理版本目录时必须跳过它(单一事实源,见 resolveUpdateRecoveryPaths)。 */
export const UPDATE_CONTROL_DIR_NAME = "control";

/** 版本号的品牌前缀。 */
const PRODUCT_VERSION_PREFIX = "MW-V";

/** 目录名允许的字符;其余替换为 _,避免版本串里的分隔符或相对路径段改变目录层级。 */
const UNSAFE_DIR_CHARS = /[^A-Za-z0-9._-]/g;

/**
 * @typedef {{ transactionPath: string, downloadDir: string }} UpdateRecoveryPaths
 */

/**
 * 取非空路径段。空段必须报错:path.join 会把空段当没有,缺段时路径回退到父目录,
 * removeStaleVersionDirs 的递归删除就会波及父目录里的其他内容。
 */
function requiredSegment(value, name) {
  const segment = String(value ?? "").trim();
  if (!segment) throw new Error(`update recovery: ${name} is required`);
  return segment;
}

/**
 * 版本号 → 安装包目录名(缩写 + 路径安全清洗)。
 * @param {string} productVersion 目标版本字符串(云端 manifest 下发)
 * @returns {string}
 */
export function buildVersionDirName(productVersion) {
  const raw = String(productVersion ?? "").trim();
  if (!raw) {
    throw new Error("update recovery: product version is required for the package directory");
  }
  // MW-V1.0.1 → 1.0.1;其它写法保留原串并做路径安全清洗。
  const withoutPrefix = raw.startsWith(PRODUCT_VERSION_PREFIX)
    ? raw.slice(PRODUCT_VERSION_PREFIX.length)
    : raw;
  const safe = withoutPrefix.replace(UNSAFE_DIR_CHARS, "_");
  if (!safe || safe === "." || safe === "..") {
    throw new Error(`update recovery: product version "${raw}" has no usable directory name`);
  }
  return safe;
}

/**
 * 更新恢复目录布局。
 * @param {{ updateDirName: string, platform?: string, env?: Record<string, string | undefined> }} options
 * @returns {UpdateRecoveryPaths}
 */
export function resolveUpdateRecoveryPaths({ updateDirName, platform = process.platform, env = process.env }) {
  const paths = platform === "win32" ? path.win32 : path.posix;
  // 不用 os.tmpdir():macOS 上它返回 /var/folders/…,和产品约定的 /tmp 不符。
  const tempRoot = platform === "win32"
    ? paths.join(requiredSegment(env.LOCALAPPDATA, "LOCALAPPDATA"), "Temp")
    : "/tmp";
  // 协调器的安装包根目录即布局根:每个目标版本在其下建专属子目录(见 buildVersionDirName)。
  const downloadDir = paths.join(tempRoot, requiredSegment(updateDirName, "updateDirName"));
  return {
    transactionPath: paths.join(downloadDir, UPDATE_CONTROL_DIR_NAME, "update-transaction.json"),
    downloadDir,
  };
}

/**
 * 确认更新目录只属于当前系统用户,不可信时抛错。Windows 的用户临时目录本身私有,直接通过。
 * 宽权限也按不可信处理,不删除重建:应用自己建的目录都是 0700,宽权限只会来自外部,
 * 而删除会连带清掉已下载的安装包。
 * @param {{
 *   downloadDir: string,
 *   create?: boolean,
 *   platform?: string,
 *   lstatImpl?: typeof lstat,
 *   mkdirImpl?: typeof mkdir,
 *   getuid?: () => number,
 * }} options
 */
export async function assertTrustedDownloadRoot({
  downloadDir,
  create = false,
  platform = process.platform,
  lstatImpl = lstat,
  mkdirImpl = mkdir,
  getuid = () => process.getuid(),
}) {
  if (platform === "win32") return;
  if (create) {
    try {
      await mkdirImpl(downloadDir, { mode: UPDATE_PRIVATE_DIR_MODE });
    } catch (err) {
      if (err?.code !== "EEXIST") throw err;
    }
  }
  const info = await lstatImpl(downloadDir);
  if (!info.isDirectory()) throw new Error(`update recovery: "${downloadDir}" is not a real directory`);
  if (info.uid !== getuid()) throw new Error(`update recovery: "${downloadDir}" is owned by another user`);
  if ((info.mode & 0o077) !== 0) throw new Error(`update recovery: "${downloadDir}" is accessible by other users`);
}

/**
 * 事务里的路径不可盲信:只接受「版本目录/文件名」形态的普通文件。
 * @param {{ downloadDir: string, packagePath: string, lstatImpl?: (file: string) => Promise<{ isFile: () => boolean }> }} options
 * @returns {Promise<boolean>}
 */
export async function isPackageInsideDownloadRoot({ downloadDir, packagePath, lstatImpl = lstat }) {
  const relative = path.relative(downloadDir, packagePath);
  const segments = relative.split(path.sep);
  if (path.isAbsolute(relative) || segments.length !== 2 || segments.includes("..")
    || segments[0] === UPDATE_CONTROL_DIR_NAME) {
    return false;
  }
  try {
    return (await lstatImpl(packagePath)).isFile();
  } catch {
    return false;
  }
}

/**
 * 清理安装包根下的过期版本目录:只保留 keepDir 指向的这一版(最新一版),
 * 其余版本子目录整体删除。供协调器在本轮下载成功(或确认已下载)后调用。
 *
 * 安全边界(宁可漏删,不可误删):
 *   - 只删 downloadDir 的直接子目录;control(事务目录)与非目录条目一律不动;
 *   - keepDir 必须解析为 downloadDir 的直接子目录,否则整体跳过清理;
 *   - downloadDir 不存在视为无需清理;单个目录删除失败只记日志并继续删其余。
 * @param {{
 *   downloadDir: string,
 *   keepDir: string,
 *   readdirImpl?: (dir: string, options: { withFileTypes: true }) => Promise<import("node:fs").Dirent[]>,
 *   rmImpl?: (target: string, options: { recursive: boolean, force: boolean }) => Promise<unknown>,
 *   log?: (message: string) => void,
 * }} options
 * @returns {Promise<{ ok: boolean, removed: string[], detail?: string }>}
 *   ok=false 表示整体跳过(keepDir 不可信/目录列举失败)或部分删除失败,
 *   此时 removed 仍是已删成功的部分,detail 为首个失败原因。
 */
export async function removeStaleVersionDirs({
  downloadDir,
  keepDir,
  readdirImpl = readdir,
  rmImpl = rm,
  log = () => {},
}) {
  const base = requiredSegment(downloadDir, "downloadDir");
  const keep = requiredSegment(keepDir, "keepDir");
  // path.relative 把 keepDir 折算成相对 base 的位置:是直接子目录时结果就是
  // 目录名本身(无路径分隔、不越出 base)。其余形态(等于 base、越出 base、
  // 绝对路径、嵌套子目录)都说明 keepDir 不可信,整体跳过,绝不按名字盲删。
  const keepDirName = path.relative(base, keep);
  const keepIsDirectChild =
    keepDirName !== "" &&
    !path.isAbsolute(keepDirName) &&
    keepDirName !== ".." &&
    !keepDirName.startsWith(`..${path.sep}`) &&
    !keepDirName.includes(path.sep);
  if (!keepIsDirectChild) {
    const detail = `keep dir "${keep}" is not a direct child of "${base}", skip stale version cleanup`;
    log(`update recovery: ${detail}`);
    return { ok: false, removed: [], detail };
  }

  let entries;
  try {
    entries = await readdirImpl(base, { withFileTypes: true });
  } catch (err) {
    if (err && typeof err === "object" && err.code === "ENOENT") {
      return { ok: true, removed: [] };
    }
    const detail = err instanceof Error ? err.message : String(err);
    log(`update recovery: list "${base}" failed (${detail}), skip stale version cleanup`);
    return { ok: false, removed: [], detail };
  }

  const removed = [];
  let ok = true;
  let firstFailure;
  for (const entry of entries) {
    if (!entry.isDirectory()) continue; // 布局外文件不属版本目录,不动
    if (entry.name === UPDATE_CONTROL_DIR_NAME || entry.name === keepDirName) continue;
    const target = path.join(base, entry.name);
    try {
      await rmImpl(target, { recursive: true, force: true });
      removed.push(entry.name);
    } catch (err) {
      ok = false;
      firstFailure ??= err instanceof Error ? err.message : String(err);
      log(`update recovery: remove stale version dir "${target}" failed (${firstFailure})`);
    }
  }
  if (removed.length > 0) {
    log(`update recovery: stale version dirs removed: ${removed.join(", ")}`);
  }
  return ok ? { ok, removed } : { ok, removed, detail: firstFailure };
}
