import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ARCHIVE_FORMAT_7Z,
  acquireExtractLock,
  archiveExtensionForComponent,
  clearExtractFailure,
  createArchiveSync,
  extractArchiveSync,
  extractStateMatches,
  pickArchive,
  removeOtherFormatArchives,
  resolveArchiveParams,
  resolveExtractParams,
  writeExtractCompleteMarker,
  writeExtractFailure,
  readArchiveMetaContent,
  resolveArchiveFormat,
  resolveTarCommand,
} from "./sidecar-archives.mjs";

/** Bundled resource trees shipped as archives (format from resolveArchiveFormat). */
export const RESOURCE_ARCHIVE_SPECS = {
  "opencode-plugin-seed": {
    markerFile: ".mobilework-plugin-seed-version",
    resourcesSubdir: "opencode-plugin-seed",
  },
  presets: {
    markerFile: ".mobilework-presets-bundle",
    resourcesSubdir: "presets",
  },
};

/** Names of resource archives relevant to a build host platform (specs may be platform-gated). */
export function resourceArchiveNamesForPlatform(platform = process.platform) {
  return Object.keys(RESOURCE_ARCHIVE_SPECS).filter((name) => {
    const platforms = RESOURCE_ARCHIVE_SPECS[name].platforms;
    return !platforms || platforms.includes(platform);
  });
}

function readBundleStamp(dir, spec) {
  const markerPath = join(dir, spec.markerFile);
  if (!existsSync(markerPath)) return null;
  return readFileSync(markerPath, "utf8").trim();
}

export function bundleMatchesMeta(destDir, spec, metaLines) {
  const haveStamp = readBundleStamp(destDir, spec);
  if (haveStamp === null) return false;
  if (haveStamp !== (metaLines[0] ?? "")) return false;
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

export function buildResourceArchiveMetaContent(srcDir, spec) {
  const stamp = readBundleStamp(srcDir, spec);
  if (!stamp) {
    throw new Error(`Missing resource marker ${join(srcDir, spec.markerFile)}`);
  }
  return stamp;
}

export function createResourceArchives({
  resourcesDir,
  outDir,
  tarCommand = resolveTarCommand(),
  archiveFormat = resolveArchiveFormat(),
  force = false,
  names = null,
  platform = process.platform,
  env = process.env,
}) {
  mkdirSync(outDir, { recursive: true });
  const created = [];
  const entries = names
    ? names.filter((name) => RESOURCE_ARCHIVE_SPECS[name])
    : Object.keys(RESOURCE_ARCHIVE_SPECS);

  for (const name of entries) {
    const spec = RESOURCE_ARCHIVE_SPECS[name];
    const srcDir = join(resourcesDir, spec.srcSubdir ?? spec.resourcesSubdir);
    if (!existsSync(srcDir)) {
      console.log(`[resource-archives] skip ${name} (not bundled)`);
      continue;
    }
    const metaValue = buildResourceArchiveMetaContent(srcDir, spec);
    // 与 sidecar 归档同一张参数表（同名键）：扩展名必须与参数一致。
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
      console.log(`[resource-archives] up-to-date: ${name}`);
      continue;
    }
    createArchiveSync(archiveFormat, archivePath, srcDir, { tarCommand, params });
    writeFileSync(metaPath, `${metaValue}\n`, "utf8");
    created.push(name);
    console.log(`[resource-archives] archived ${name} (${extension})`);
  }

  return created;
}

export function extractResourceArchives({
  archiveRoot,
  resourcesPath,
  tarCommand = resolveTarCommand(),
  archiveFormat = resolveArchiveFormat(),
  extractRoot = null,
  force = false,
  names = null,
  platform = process.platform,
  env = process.env,
}) {
  if (!existsSync(archiveRoot)) return { extracted: [], skipped: [], locked: [], failed: [] };

  const result = { extracted: [], skipped: [], locked: [], failed: [] };
  const targetRoot = extractRoot ?? resourcesPath;
  const entries = names
    ? names.filter((name) => RESOURCE_ARCHIVE_SPECS[name])
    : Object.keys(RESOURCE_ARCHIVE_SPECS);

  for (const name of entries) {
    const spec = RESOURCE_ARCHIVE_SPECS[name];
    // 格式按包里实际存在的文件判断，不依赖环境变量（见 pickArchive）。
    const picked = pickArchive(archiveRoot, name);
    if (!picked) continue;
    const { archivePath, format } = picked;
    const metaPath = join(archiveRoot, `${name}.meta`);
    if (!existsSync(metaPath)) continue;

    const metaLines = readArchiveMetaContent(metaPath);
    const targetDir = join(targetRoot, spec.resourcesSubdir);
    const params = resolveExtractParams(name, { format, platform, env });
    // 复用判定：完成标记的归档校验信息（size/mtime/format/params）与当前一致 + 目录存在，
    // 再叠加原有的内容标记判定；缺任一条都重解，避免半成品被误判成已解好。
    const isComplete = () => extractStateMatches(targetRoot, name, { archivePath, format, params, targetDir })
      && bundleMatchesMeta(targetDir, spec, metaLines);
    if (!force && isComplete()) {
      // 复用即已完成：清掉上一次留下的失败标记，避免下次启动把它算成失败项。
      clearExtractFailure(targetRoot, name);
      result.skipped.push(name);
      continue;
    }
    const lock = acquireExtractLock(targetRoot, name);
    if (!lock) {
      // 另一个实例正在解这个组件：不删目录、不解压。
      result.locked.push(name);
      continue;
    }
    try {
      // 拿到锁后重判一次：等锁期间另一实例可能刚好解完并释放。
      if (!force && isComplete()) {
        clearExtractFailure(targetRoot, name);
        result.skipped.push(name);
        continue;
      }
      if (existsSync(targetDir)) rmSync(targetDir, { recursive: true, force: true });
      mkdirSync(targetDir, { recursive: true });
      extractArchiveSync(format, archivePath, targetDir, { tarCommand });
      writeExtractCompleteMarker(targetRoot, name, { archivePath, format, params, targetDir });
      // 重解成功同样要清掉这个组件上一次留下的失败标记，否则本轮收尾仍会把它算成失败项，
      // 直到下一次启动走「跳过」分支才会自愈。
      clearExtractFailure(targetRoot, name);
      result.extracted.push(name);
    } catch (error) {
      writeExtractFailure(targetRoot, name, error);
      result.failed.push({
        name,
        message: error instanceof Error ? error.message : String(error),
      });
      // 与 sidecar 侧不同：资源归档解压失败必须让调用方感知（首启解压要停下重试），
      // 记录完 failed 后照旧抛出，保持 release 线上的原有语义。
      throw error;
    } finally {
      lock.release();
    }
  }

  return result;
}

/**
 * 运行期解压入口：安装包里只有压缩包（安装期不解压，macOS 签名与 deb/rpm 逐文件校验
 * 都不允许安装期改包内结构），首次运行解到目标目录。
 */
export function ensurePackagedResourceArchives({
  resourcesPath = process.resourcesPath,
  env = process.env,
  exists = existsSync,
  targetRoot = null,
  names = null,
} = {}) {
  if (env.MOBILEWORK_DEV_MODE === "1") return { extracted: [], skipped: [], locked: [], failed: [] };
  if (!resourcesPath) return { extracted: [], skipped: [], locked: [], failed: [] };
  const archiveRoot = join(resourcesPath, "resource-archives");
  if (!exists(archiveRoot)) return { extracted: [], skipped: [], locked: [], failed: [] };

  try {
    // targetRoot 给定时解到用户数据目录的组件目录；未给定时保持旧行为（解回 resources）。
    const result = extractResourceArchives({
      archiveRoot,
      resourcesPath,
      extractRoot: targetRoot,
      archiveFormat: resolveArchiveFormat(env.MOBILEWORK_ARCHIVE_FORMAT),
      env,
      names,
    });
    // 上一轮整体失败写下的聚合记录（.extract-state/resource-archives.failed）
    // 只代表那一次的结果；本轮各组件都解成后必须清掉，否则它会一直参与
    // components-extraction 的 ready 判定，导致"解压成功仍报失败"。
    if (result.failed.length === 0) {
      clearExtractFailure(targetRoot ?? resourcesPath, "resource-archives");
    }
    return result;
  } catch (error) {
    // 整体失败（建目录、权限、磁盘满）也要落盘：只打 warn 会让主进程读到空失败清单、
    // 把未就绪判成 ready，用户侧看不到任何提示。
    const root = targetRoot ?? resourcesPath;
    const aggregate = writeExtractFailure(root, "resource-archives", error);
    console.warn(
      "[runtime] resource archive extract failed:",
      error instanceof Error ? error.message : String(error),
    );
    return { extracted: [], skipped: [], locked: [], failed: [aggregate] };
  }
}
