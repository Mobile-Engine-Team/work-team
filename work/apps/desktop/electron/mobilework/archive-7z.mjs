/**
 * 归档编解码：调用外部归档程序（随包 7z 或系统 tar）做压缩与解压，含符号链接处理。
 *
 * 依赖方向：本模块只 import archive-format.mjs（叶子），不 import sidecar-archives.mjs，
 * 也不 import extract-state.mjs，保证 sidecar-archives.mjs 拆分后无循环依赖。
 * `resolveTarCommand` / `runTarSync` 一并放在这里：它们是本模块 tar 路径与
 * sidecar-archives.mjs 共用的底层调用，留在同层可避免互相回指。
 */
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import {
  ARCHIVE_FORMAT_7Z,
  ARCHIVE_FORMAT_XZ,
  LZMA2_MAX_PARAMS,
  archiveParamsExtension,
} from "./archive-format.mjs";

// 仓库内随包 7z 的位置（出包脚本跑在仓库中、没有 process.resourcesPath，缺这条会回落到 PATH 上的 7zz）。
const BUNDLED_7Z_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "resources", "7z");

export function resolveTarCommand(platform = process.platform) {
  if (platform !== "win32") return "tar";
  const systemRoot = process.env.SystemRoot || process.env.windir || "C:\\Windows";
  return join(systemRoot, "System32", "tar.exe");
}

// Windows bsdtar 偶发 0xC0000005 崩溃（CI 归档 presets 时出现过；常见于杀软过滤驱动
// 与读取竞态，同内容重跑即恢复）。仅对这种瞬态崩溃重试一次，其余失败立即抛出。
const TAR_TRANSIENT_CRASH_EXIT = 0xc0000005;

export function runTarSync(tarCommand, args) {
  let result = spawnSync(tarCommand, args, {
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
  });
  if (!result.error && result.status === TAR_TRANSIENT_CRASH_EXIT) {
    console.warn(`[tar] 访问违例崩溃（exit ${result.status}），重试一次: ${args.join(" ")}`);
    result = spawnSync(tarCommand, args, {
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8",
    });
  }
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = result.stderr?.trim() || result.stdout?.trim() || `exit ${result.status}`;
    // 崩溃类失败不带任何 tar 自身输出，补上版本号供定位运行器镜像差异。
    const version = spawnSync(tarCommand, ["--version"], { encoding: "utf8", windowsHide: true });
    const versionDetail = version.status === 0 ? version.stdout.trim() : `version 查询失败 (exit ${version.status})`;
    throw new Error(`tar ${args.join(" ")} failed: ${detail}\n[tar] ${tarCommand}: ${versionDetail}`);
  }
  return result.stdout ?? "";
}

/**
 * 7z 解压程序：优先随包自带 resources/7z/，其次环境变量，最后 PATH。
 * 各平台随包文件名：
 *   Windows      7zr.exe（独立版，仅 7z 格式）
 *   Linux        7zz-linux-x64 / 7zz-linux-arm64
 *   macOS        7zz-mac-x64（官方包是 universal 二进制，同时覆盖 x64 与 arm64）
 * 非 Windows 平台首次使用时补一次可执行位：Windows 工作副本里签出的文件带不出 +x。
 */
export function resolve7zCommand({
  platform = process.platform,
  arch = process.arch,
  resourcesPath = process.resourcesPath,
  env = process.env,
  exists = existsSync,
} = {}) {
  if (env.MOBILEWORK_7Z) return env.MOBILEWORK_7Z;
  const bundledNames = (() => {
    if (platform === "win32") return ["7zr.exe", "7zz.exe", "7z-x64.exe", "7z-arm64.exe"];
    if (platform === "darwin") return ["7zz-mac-x64", "7zz-mac-arm64", "7zz"];
    if (platform === "linux") return arch === "arm64" ? ["7zz-linux-arm64", "7zz-linux-x64", "7zz"] : ["7zz-linux-x64", "7zz-linux-arm64", "7zz"];
    return ["7zz"];
  })();
  // 运行期先找包内 Resources/7z；构建期（拿不到 process.resourcesPath）找仓库内随包目录 BUNDLED_7Z_DIR。
  const searchDirs = [
    resourcesPath ? join(resourcesPath, "7z") : null,
    BUNDLED_7Z_DIR,
  ].filter(Boolean);
  for (const dir of searchDirs) {
    for (const name of bundledNames) {
      const bundled = join(dir, name);
      if (exists(bundled)) {
        if (platform !== "win32") {
          try {
            chmodSync(bundled, 0o755);
          } catch {
            // 权限补不上时继续尝试执行，失败会在 run7zSync 里报出来。
          }
        }
        return bundled;
      }
    }
  }
  return platform === "win32" ? "7zr.exe" : "7zz";
}

export function run7zSync(sevenZipCommand, args) {
  const result = spawnSync(sevenZipCommand, args, {
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = result.stderr?.trim() || result.stdout?.trim() || `exit ${result.status}`;
    throw new Error(`7z ${args.join(" ")} failed: ${detail}`);
  }
  return result.stdout ?? "";
}

/**
 * 删除源树里的 Python 字节码缓存（__pycache__），返回删除的目录数。
 * 构建期调用过 bundled 解释器就会生成：白占几十 MB，也会破坏 macOS 的签名封印；
 * 运行期由 PYTHONPYCACHEPREFIX 在用户目录重建。
 * ⚠️ 必须在「签名之前」调用：签名完成后归档期再清理会破坏 macOS 封存（组件包走 package:libreoffice 时见该脚本）。
 */
export function removeBytecodeCaches(rootDir) {
  let removed = 0;
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const full = join(dir, entry.name);
      if (entry.name === "__pycache__") {
        rmSync(full, { recursive: true, force: true });
        removed += 1;
        continue;
      }
      walk(full);
    }
  };
  walk(rootDir);
  return removed;
}

/**
 * 压缩：把 srcDir 的内容打进 archivePath（params 缺省时用参数表的 7z 默认档）。
 * @param {string} format
 * @param {string} archivePath
 * @param {string} srcDir
 * @param {{ tarCommand?: string, sevenZipCommand?: string, params?: readonly string[], platform?: NodeJS.Platform, cleanBytecodeCaches?: boolean }} [options]
 */
export function createArchiveSync(format, archivePath, srcDir, { tarCommand, sevenZipCommand, params, platform = process.platform, cleanBytecodeCaches = true } = {}) {
  // 7z 的 a 是新增/更新：旧归档不先删掉，重建时会留下已从源树删除的文件。
  rmSync(archivePath, { force: true });
  // 组件包路径是「签名后才归档」：归档期改动源树会破坏签名封存，调用方须传 false。
  if (cleanBytecodeCaches) removeBytecodeCaches(srcDir);
  if (format === ARCHIVE_FORMAT_7Z) {
    const sevenZip = sevenZipCommand ?? resolve7zCommand();
    const sevenZipParams = params ?? LZMA2_MAX_PARAMS;
    if (archiveParamsExtension(sevenZipParams) === ARCHIVE_FORMAT_XZ) {
      createXzArchiveSync(sevenZip, sevenZipParams, archivePath, srcDir, tarCommand ?? resolveTarCommand());
      return;
    }
    // -snl：符号链接按链接入档，不复制目标内容（Windows 版 7zr.exe 无此开关，按平台追加）。
    // 不要摘掉「指向目录的符号链接」：摘了归档会缺条目，解压后 macOS 签名封存（sealed
    // resource）失效、组件包无法公证（LibreOffice 的 Contents/MacOS/urelibs -> ../Frameworks 即一例）。
    const args = [...sevenZipParams];
    if (platform !== "win32") args.push("-snl");
    run7zSync(sevenZip, ["a", ...args, archivePath, join(srcDir, "*")]);
    return;
  }
  runTarSync(tarCommand ?? resolveTarCommand(), ["-czf", archivePath, "-C", srcDir, "."]);
}

/**
 * xz 档位的压缩：GNU tar 先打包（保留符号链接，与 tar.gz 档位同一个生产者），再整体 xz。
 * 必须用 GNU tar —— 7-Zip 打 tar 会解引用符号链接，载荷翻倍后 xz 反而比 7z 大（见参数表注释）。
 * 中间 tar 落在归档目录下的临时子目录里，成功后立即删除；构建期 electron-build.mjs 每轮
 * 归档前还会清空整个归档目录，异常退出留下的残片不会进包。
 */
function createXzArchiveSync(sevenZipCommand, params, archivePath, srcDir, tarCommand) {
  const stageDir = mkdtempSync(join(dirname(archivePath), ".mobilework-xz-stage-"));
  try {
    const tarPath = join(stageDir, "payload.tar");
    runTarSync(tarCommand, ["-cf", tarPath, "-C", srcDir, "."]);
    run7zSync(sevenZipCommand, ["a", ...params, archivePath, tarPath]);
  } finally {
    rmSync(stageDir, { recursive: true, force: true });
  }
}

/** 7z 判为「危险」并跳过的符号链接，其 stderr 行形态（解压侧据此重建）。 */
export const DANGEROUS_SYMLINK_SOURCE = "Dangerous symbolic link path was ignored\\s*:\\s*(.+?)\\s*:\\s*(.+)$";

/**
 * 7z 把「相对上级」的符号链接（如 LibreOffice Contents/MacOS/urelibs -> ../Frameworks）判为危险链接，
 * 解压时跳过并置退出码 2；但这类链接解析后仍在解压根内。跳过会让 macOS 签名封存（sealed resource）
 * 失效、组件包无法公证，故按根内校验通过后原样重建。
 * @returns {string[]} 已重建的链接相对路径
 */
export function restoreSkippedSymlinks(stderr, targetDir, { symlink = symlinkSync, mkdir = mkdirSync } = {}) {
  const restored = [];
  const root = resolve(targetDir);
  for (const match of String(stderr ?? "").matchAll(new RegExp(DANGEROUS_SYMLINK_SOURCE, "gm"))) {
    const relPath = match[1].trim();
    const target = match[2].trim();
    const linkPath = join(targetDir, relPath);
    const resolvedTarget = resolve(resolve(linkPath, ".."), target);
    // 只在解压根内重建；根外的一律不动，保留 7z 原始保护意图。
    if (resolvedTarget !== root && !resolvedTarget.startsWith(root + sep)) continue;
    try {
      rmSync(linkPath, { force: true });
      mkdir(resolve(linkPath, ".."), { recursive: true });
      symlink(target, linkPath);
      restored.push(relPath);
    } catch {
      // 单个链接失败不阻断整体解压
    }
  }
  return restored;
}

/**
 * 解压：把 archivePath 解到 targetDir（7z 就地覆盖，清空由调用方负责）。
 * @param {string} format
 * @param {string} archivePath
 * @param {string} targetDir
 * @param {{ tarCommand?: string, sevenZipCommand?: string }} [options]
 */
export function extractArchiveSync(format, archivePath, targetDir, { tarCommand, sevenZipCommand } = {}) {
  if (format === ARCHIVE_FORMAT_XZ) {
    extractXzArchiveSync(
      sevenZipCommand ?? resolve7zCommand(),
      tarCommand ?? resolveTarCommand(),
      archivePath,
      targetDir,
    );
    return;
  }
  if (format === ARCHIVE_FORMAT_7Z) {
    // 自己 spawn 而不是 run7zSync：需要拿到 stderr 才能识别「危险符号链接被跳过」并重建它。
    const result = spawnSync(sevenZipCommand ?? resolve7zCommand(), ["x", archivePath, `-o${targetDir}`, "-y"], {
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8",
    });
    if (result.error) throw result.error;
    const stderr = result.stderr ?? "";
    if (result.status !== 0) {
      // 仅"危险符号链接被跳过"时可恢复（随后重建）；其余错误照旧抛。
      const blocking = stderr
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .filter((line) => !line.includes("Dangerous symbolic link path was ignored") && line !== "Sub items Errors: 1");
      if (blocking.length > 0) {
        throw new Error(`7z x ${archivePath} failed (exit ${result.status}): ${blocking.join(" | ")}`);
      }
    }
    restoreSkippedSymlinks(stderr, targetDir);
    return;
  }
  runTarSync(tarCommand ?? resolveTarCommand(), ["-xzf", archivePath, "-C", targetDir]);
}

/**
 * xz 档位的解压：xz 里装的是整棵树的 tar，`.tar.xz` 要两步解——`7zz x` 只解出内部
 * tar，再解 tar 才拿到目录树。
 * 7-Zip 不记录 xz 内原始文件名，解出来是以归档名去扩展名命名的单文件，按目录内容取即可。
 * 两者都用 GNU tar（保留符号链接与权限位），临时目录放在目标目录同级（同一文件系统、
 * 与目标同权限），两步都成功后删除；完成标记由调用方在两步都成功之后才写，
 * 中断留下的半成品会被下次重解覆盖。
 */
function extractXzArchiveSync(sevenZipCommand, tarCommand, archivePath, targetDir) {
  const stageDir = mkdtempSync(join(dirname(targetDir), ".mobilework-xz-stage-"));
  try {
    run7zSync(sevenZipCommand, ["x", archivePath, `-o${stageDir}`, "-y"]);
    const payloads = readdirSync(stageDir);
    if (payloads.length !== 1) {
      throw new Error(`xz archive ${archivePath} must contain exactly one tar payload, found ${payloads.length}`);
    }
    runTarSync(tarCommand, ["-xf", join(stageDir, payloads[0]), "-C", targetDir]);
  } finally {
    rmSync(stageDir, { recursive: true, force: true });
  }
}
