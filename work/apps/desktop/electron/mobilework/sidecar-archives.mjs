/**
 * Sidecar / resource 组件归档的编排层：规格表、.meta 校验、创建、解压调度。
 *
 * 2026-10 按职责拆分，对外 import 路径与符号不变（本文件末尾 re-export），
 * 内部分三层：
 *   archive-format.mjs  格式常量、压缩参数表、扩展名推导（叶子，不 import 本项目）
 *   archive-7z.mjs      调用 7z / tar 做压缩与解压、符号链接处理、tar 命令解析
 *   extract-state.mjs   完成标记 / 失败标记 / 组件锁 / 内容哈希
 * 依赖单向：本文件 → 上面三个；三个之间互不 import（archive-7z 只依赖 archive-format，
 * extract-state 只依赖 archive-format），避免循环依赖。
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdir as mkdirPromise, rm as rmPromise, symlink as symlinkPromise } from "node:fs/promises";
import { join, resolve, sep } from "node:path";

import {
  ARCHIVE_FORMAT_7Z,
  ARCHIVE_FORMAT_TAR_GZ,
  ARCHIVE_FORMAT_XZ,
  ARCHIVE_COMPRESSION,
  archiveExtensionForComponent,
  archiveFileExtension,
  archiveParamsEnvKey,
  archiveParamsExtension,
  resolveArchiveFormat,
  resolveArchiveParams,
} from "./archive-format.mjs";
import {
  createArchiveSync,
  extractArchiveSync,
  resolve7zCommand,
  resolveTarCommand,
  restoreSkippedSymlinks,
  removeBytecodeCaches,
  run7zSync,
  runTarSync,
  DANGEROUS_SYMLINK_SOURCE,
} from "./archive-7z.mjs";
import {
  EXTRACT_LOCK_STALE_MS,
  EXTRACT_STATE_DIR,
  acquireExtractLock,
  clearExtractFailure,
  countExtractedFiles,
  emptyExtractResult,
  errorMessage,
  extractFailurePath,
  extractLockPath,
  extractStateMatches,
  readArchiveIdentity,
  readExtractCompleteMarker,
  readExtractFailures,
  readExtractLockInfo,
  resolveExtractParams,
  sha256FileSync,
  writeExtractCompleteMarker,
  writeExtractFailure,
} from "./extract-state.mjs";

/** @typedef {{ markerFile: string, packagesMarkerFile?: string }} SidecarArchiveSpec */

/** Large runtime sidecars shipped as tar.gz + .meta (see prepare-sidecar-archives.mjs). */
export const SIDECAR_ARCHIVE_SPECS = {
  python: {
    markerFile: ".mobilework-py-version",
    packagesMarkerFile: ".mobilework-py-packages",
  },
  node: {
    markerFile: ".mobilework-node-version",
  },
  libreoffice: {
    markerFile: ".mobilework-libreoffice-version",
  },
};

/** 外置组件：不随安装包分发，运行期按 MW_*_COMPONENT_URL 下载解压（见 component-download.mjs）。 */
export const EXTERNALIZED_SIDECAR_ARCHIVES = Object.freeze(["libreoffice"]);

/** 随包分发的组件（EXTERNALIZED_SIDECAR_ARCHIVES 之外的全部）。 */
export function bundledSidecarArchiveNames() {
  return Object.keys(SIDECAR_ARCHIVE_SPECS).filter((name) => !EXTERNALIZED_SIDECAR_ARCHIVES.includes(name));
}

/** 外置组件的归档不得留在产出目录：清掉上次构建留下的同名文件（含另一种格式）。 */
function removeExternalizedArchives(outDir, name) {
  for (const suffix of [".7z", ".tar.gz", ".meta"]) {
    rmSync(join(outDir, `${name}${suffix}`), { force: true });
  }
}

export function readArchiveMetaContent(metaPath) {
  return readFileSync(metaPath, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

export function buildArchiveMetaContent(srcDir, spec) {
  const markerPath = join(srcDir, spec.markerFile);
  if (!existsSync(markerPath)) {
    throw new Error(`Missing sidecar marker ${markerPath}`);
  }
  const lines = [readFileSync(markerPath, "utf8").trim()];
  if (spec.packagesMarkerFile) {
    const packagesPath = join(srcDir, spec.packagesMarkerFile);
    if (existsSync(packagesPath)) {
      lines.push(`${spec.packagesMarkerFile}=${readFileSync(packagesPath, "utf8").trim()}`);
    }
  }
  return lines.join("\n");
}

export function sidecarBundleMatchesMeta(destDir, spec, metaLines) {
  const markerPath = join(destDir, spec.markerFile);
  if (!existsSync(markerPath)) return false;
  const haveMarker = readFileSync(markerPath, "utf8").trim();
  if (haveMarker !== (metaLines[0] ?? "")) return false;
  for (let index = 1; index < metaLines.length; index += 1) {
    const line = metaLines[index];
    const separator = line.indexOf("=");
    if (separator <= 0) return false;
    const fileName = line.slice(0, separator);
    const want = line.slice(separator + 1);
    const filePath = join(destDir, fileName);
    if (!existsSync(filePath)) return false;
    if (readFileSync(filePath, "utf8").trim() !== want) return false;
  }
  return true;
}

/**
 * 按实际存在的文件挑归档与格式：运行期不依赖 MOBILEWORK_ARCHIVE_FORMAT
 * （那个变量只用于出包时决定产出哪种格式）。优先 7z，其次 xz，最后 tar.gz。
 */
export function pickArchive(rootDir, name) {
  for (const format of [ARCHIVE_FORMAT_7Z, ARCHIVE_FORMAT_XZ, ARCHIVE_FORMAT_TAR_GZ]) {
    const archivePath = join(rootDir, `${name}.${archiveFileExtension(format)}`);
    if (existsSync(archivePath)) return { archivePath, format };
  }
  return null;
}

/**
 * 删除同一归档的另一种格式文件（例如从 tar.gz 切到 7z 后留下的旧包）。
 * 打包配置会把归档目录下的文件全部打进安装包，两种格式并存时会一起入包。
 */
export function removeOtherFormatArchives(outDir, name, keptExtension) {
  for (const extension of [ARCHIVE_FORMAT_7Z, ARCHIVE_FORMAT_XZ, ARCHIVE_FORMAT_TAR_GZ]) {
    if (extension === keptExtension) continue;
    rmSync(join(outDir, `${name}.${extension}`), { force: true });
  }
}

export function createSidecarArchives({
  sidecarDir,
  outDir,
  tarCommand = resolveTarCommand(),
  archiveFormat = resolveArchiveFormat(),
  force = false,
  platform = process.platform,
  env = process.env,
  // 默认只产出随包组件；组件包构建入口（package:libreoffice）可显式索取外置组件。
  names = bundledSidecarArchiveNames(),
  cleanBytecodeCaches = true,
}) {
  mkdirSync(outDir, { recursive: true });
  const created = [];

  // 外置组件默认不产出归档；清掉上次构建可能留下的同名文件（显式索取时跳过清理）。
  for (const name of EXTERNALIZED_SIDECAR_ARCHIVES) {
    if (names.includes(name)) continue;
    removeExternalizedArchives(outDir, name);
  }

  for (const name of names) {
    const spec = SIDECAR_ARCHIVE_SPECS[name];
    if (!spec) {
      console.log(`[sidecar-archives] skip ${name} (unknown component)`);
      continue;
    }
    const srcDir = join(sidecarDir, name);
    if (!existsSync(srcDir)) {
      console.log(`[sidecar-archives] skip ${name} (not bundled)`);
      continue;
    }
    const metaValue = buildArchiveMetaContent(srcDir, spec);
    // 扩展名与压缩参数都按组件（+平台）取，两者必须一致：xz 档位的归档名是 <name>.xz。
    const params = archiveFormat === ARCHIVE_FORMAT_7Z ? resolveArchiveParams(name, { platform, env }) : null;
    const extension = archiveExtensionForComponent(name, { format: archiveFormat, platform, env });
    const archivePath = join(outDir, `${name}.${extension}`);
    const metaPath = join(outDir, `${name}.meta`);
    removeOtherFormatArchives(outDir, name, extension);
    const upToDate =
      !force
      && existsSync(archivePath)
      && existsSync(metaPath)
      && readFileSync(metaPath, "utf8").trim() === metaValue;
    if (upToDate) {
      console.log(`[sidecar-archives] up-to-date: ${name}`);
      continue;
    }
    createArchiveSync(archiveFormat, archivePath, srcDir, { tarCommand, params, cleanBytecodeCaches });
    writeFileSync(metaPath, `${metaValue}\n`, "utf8");
    created.push(name);
    console.log(`[sidecar-archives] archived ${name} (${extension})`);
  }

  return created;
}

export function extractSidecarArchives({
  archiveRoot,
  destSidecarRoot,
  tarCommand = resolveTarCommand(),
  archiveFormat = resolveArchiveFormat(),
  force = false,
  platform = process.platform,
  env = process.env,
  names = null,
}) {
  if (!existsSync(archiveRoot)) return emptyExtractResult();

  mkdirSync(destSidecarRoot, { recursive: true });
  const result = emptyExtractResult();
  // names 用于按组件重试（等锁超时后只重跑被锁的那几个），不给时跑全部。
  const entries = names
    ? names.filter((name) => Object.hasOwn(SIDECAR_ARCHIVE_SPECS, name))
    : Object.keys(SIDECAR_ARCHIVE_SPECS);

  for (const name of entries) {
    const spec = SIDECAR_ARCHIVE_SPECS[name];
    // 格式按包里实际存在的文件判断，不依赖环境变量（见 pickArchive）。
    const picked = pickArchive(archiveRoot, name);
    if (!picked) continue;
    const { archivePath, format } = picked;
    const metaPath = join(archiveRoot, `${name}.meta`);
    if (!existsSync(metaPath)) continue;

    const metaLines = readArchiveMetaContent(metaPath);
    const targetDir = join(destSidecarRoot, name);
    const params = resolveExtractParams(name, { format, platform, env });
    const isComplete = () => extractStateMatches(destSidecarRoot, name, { archivePath, format, params, targetDir })
      && sidecarBundleMatchesMeta(targetDir, spec, metaLines);
    // 复用判定 = 完成标记带校验信息命中（归档 size/内容 sha256/format/params 全一致）且组件目录还在；
    // 缺任一条都重解，半成品目录一律先删后解。
    if (!force && isComplete()) {
      // 复用即已完成：清掉上一次（或另一实例）留下的失败标记，避免下次启动把它算成失败项。
      clearExtractFailure(destSidecarRoot, name);
      result.skipped.push(name);
      continue;
    }
    const lock = acquireExtractLock(destSidecarRoot, name);
    if (!lock) {
      // 另一个实例正在解这个组件：不删目录、不解压，交给它写完 .done。
      result.locked.push(name);
      continue;
    }
    try {
      // 拿到锁后重判一次：等锁期间另一实例可能刚好解完并释放。
      if (!force && isComplete()) {
        clearExtractFailure(destSidecarRoot, name);
        result.skipped.push(name);
        continue;
      }
      if (existsSync(targetDir)) rmSync(targetDir, { recursive: true, force: true });
      mkdirSync(targetDir, { recursive: true });
      extractArchiveSync(format, archivePath, targetDir, { tarCommand });
      writeExtractCompleteMarker(destSidecarRoot, name, { archivePath, format, params, targetDir });
      // 同上：重解成功要清掉组件自己的旧失败标记，避免恢复轮仍被判失败。
      clearExtractFailure(destSidecarRoot, name);
      result.extracted.push(name);
    } catch (error) {
      // 单个组件失败不阻断其余组件；失败信息落盘，失败的下次启动会重试。
      writeExtractFailure(destSidecarRoot, name, error);
      result.failed.push({ name, message: errorMessage(error) });
    } finally {
      // 成功或失败都必须释放锁，否则下次启动要等 20 分钟陈旧判定。
      lock.release();
    }
  }

  return result;
}

/** Windows NSIS install-time fallback when archives ship but sidecars/ is not yet extracted. */
export function extractPackagedSidecarArchives({
  resourcesPath = process.resourcesPath,
  env = process.env,
  exists = existsSync,
  targetRoot = null,
  names = null,
} = {}) {
  if (env.MOBILEWORK_DEV_MODE === "1") return null;
  if (!resourcesPath) return null;
  const archiveRoot = join(resourcesPath, "sidecar-archives");
  if (!exists(archiveRoot)) return null;

  // 解压目标：默认落在随包 resources 下（旧行为）；传入 targetRoot 时改落到
  // 用户数据目录的组件目录，避免写入 Program Files，也不再受 macOS 签名封印限制。
  const destSidecarRoot = targetRoot ?? join(resourcesPath, "sidecars");

  const result = (() => {
    try {
      return extractSidecarArchives({
        archiveRoot,
        destSidecarRoot,
        archiveFormat: resolveArchiveFormat(env.MOBILEWORK_ARCHIVE_FORMAT),
        env,
        names,
      });
    } catch (error) {
      // 单个组件的错误已在 extractSidecarArchives 内落盘；这里兜的是目录/权限这类整体失败。
      // 整体失败同样落一条聚合记录：只打 warn 会让主进程读到空失败清单、把未就绪判成 ready。
      const aggregate = writeExtractFailure(destSidecarRoot, "sidecar-archives", error);
      console.warn(
        "[runtime] sidecar archive extract failed:",
        error instanceof Error ? error.message : String(error),
      );
      return { ...emptyExtractResult(), failed: [aggregate] };
    }
  })();
  // 同 resource-archives：本轮没有失败项时清掉上一轮留下的整体失败聚合记录。
  if (result.failed.length === 0) {
    clearExtractFailure(destSidecarRoot, "sidecar-archives");
  }
  return { targetRoot: destSidecarRoot, result };
}

/** 兼容入口：返回解压根（拿不到信息时返回 null），供调用方加入搜索路径。 */
export function ensurePackagedSidecarArchives(options = {}) {
  const extracted = extractPackagedSidecarArchives(options);
  if (!extracted) return null;
  const { targetRoot, result } = extracted;
  if (result.extracted.length === 0 && result.skipped.length === 0 && result.locked.length === 0) {
    return null;
  }
  // 只有解到自定义目录（用户组件目录）时才回传该根，供调用方加入搜索路径；
  // 默认解回 resources/sidecars 时沿用旧契约返回 null（该路径调用方已知）。
  return options.targetRoot ? targetRoot : null;
}

// 导出契约保持不变：拆出去的符号从本文件继续对外可用，调用方一行不用改。
export {
  ARCHIVE_FORMAT_7Z,
  ARCHIVE_FORMAT_TAR_GZ,
  ARCHIVE_FORMAT_XZ,
  ARCHIVE_COMPRESSION,
  archiveExtensionForComponent,
  archiveFileExtension,
  archiveParamsEnvKey,
  archiveParamsExtension,
  createArchiveSync,
  extractArchiveSync,
  removeBytecodeCaches,
  resolve7zCommand,
  resolveArchiveFormat,
  resolveArchiveParams,
  resolveTarCommand,
  restoreSkippedSymlinks,
  run7zSync,
  runTarSync,
  EXTRACT_LOCK_STALE_MS,
  EXTRACT_STATE_DIR,
  acquireExtractLock,
  clearExtractFailure,
  countExtractedFiles,
  extractFailurePath,
  extractLockPath,
  extractStateMatches,
  readArchiveIdentity,
  readExtractCompleteMarker,
  readExtractFailures,
  readExtractLockInfo,
  resolveExtractParams,
  sha256FileSync,
  writeExtractCompleteMarker,
  writeExtractFailure,
};

/** 供运行期下载组件时使用：异步执行 7z / tar，避免阻塞主进程事件循环。 */
function runCommand(command, args) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", rejectPromise);
    child.on("close", (status) => resolvePromise({ status: status ?? 1, stdout, stderr }));
  });
}

/** 异步解压：语义与 extractArchiveSync 一致（7z 危险链接按根内校验重建）。 */
/**
 * @param {string} format
 * @param {string} archivePath
 * @param {string} targetDir
 * @param {{ tarCommand?: string, sevenZipCommand?: string }} [options]
 */
export async function extractArchive(format, archivePath, targetDir, { tarCommand, sevenZipCommand } = {}) {
  if (format === ARCHIVE_FORMAT_7Z) {
    const result = await runCommand(sevenZipCommand ?? resolve7zCommand(), ["x", archivePath, `-o${targetDir}`, "-y"]);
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
    await restoreSkippedSymlinksAsync(stderr, targetDir);
    return;
  }
  const result = await runCommand(tarCommand ?? resolveTarCommand(), ["-xzf", archivePath, "-C", targetDir]);
  if (result.status !== 0) {
    throw new Error(`tar xzf ${archivePath} failed (exit ${result.status}): ${(result.stderr || result.stdout).trim()}`);
  }
}

/** 异步重建 7z 跳过的符号链接（根外的不重建，保留 7z 的保护意图）。 */
export async function restoreSkippedSymlinksAsync(stderr, targetDir, { symlink = symlinkPromise, mkdir = mkdirPromise, rm = rmPromise } = {}) {
  const restored = [];
  const root = resolve(targetDir);
  for (const match of String(stderr ?? "").matchAll(new RegExp(DANGEROUS_SYMLINK_SOURCE, "gm"))) {
    const relPath = match[1].trim();
    const target = match[2].trim();
    const linkPath = join(targetDir, relPath);
    const resolvedTarget = resolve(resolve(linkPath, ".."), target);
    if (resolvedTarget !== root && !resolvedTarget.startsWith(root + sep)) continue;
    try {
      await rm(linkPath, { force: true });
      await mkdir(resolve(linkPath, ".."), { recursive: true });
      await symlink(target, linkPath);
      restored.push(relPath);
    } catch {
      // 单个链接失败不阻断整体解压
    }
  }
  return restored;
}
