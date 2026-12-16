import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { cp, lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import tar from "tar-stream";

const ARCHIVE_NAME = "venusguard.tgz";
const MANIFEST_NAME = "venusguard.manifest.json";
const RECEIPT_NAME = ".mobilework-install.json";
const REQUIRED_FILES = ["package.json", "dist/index.js", "venusguard.json"];
const REQUIRED_DIRS = ["node_modules", "dashboard-dist/web"];
const MAX_ARCHIVE_ENTRIES = 20_000;
const MAX_EXTRACTED_BYTES = 512 * 1024 * 1024;

function asErrorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

async function pathKind(target) {
  try {
    const value = await lstat(target);
    if (value.isSymbolicLink()) return "link";
    if (value.isFile()) return "file";
    if (value.isDirectory()) return "directory";
    return "other";
  } catch (error) {
    if (error?.code === "ENOENT") return "missing";
    throw error;
  }
}

function parseManifest(text, manifestPath) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`VenusGuard manifest is invalid JSON: ${manifestPath}`);
  }
  const sha256 = String(value?.sha256 ?? "").trim().toLowerCase();
  const version = String(value?.version ?? "").trim();
  if (
    value?.schemaVersion !== 1
    || value?.pluginId !== "venusguard"
    || value?.archive !== ARCHIVE_NAME
    || !version
    || !/^[a-f0-9]{64}$/.test(sha256)
  ) {
    throw new Error(`VenusGuard manifest contract is invalid: ${manifestPath}`);
  }
  return Object.freeze({
    schemaVersion: 1,
    pluginId: "venusguard",
    version,
    archive: ARCHIVE_NAME,
    sha256,
  });
}

async function sha256File(filePath) {
  const hash = createHash("sha256");
  await pipeline(createReadStream(filePath), hash);
  return hash.digest("hex");
}

function safeArchiveTarget(stagingDir, entryName) {
  if (
    !entryName
    || entryName.includes("\0")
    || entryName.includes("\\")
    || entryName.startsWith("/")
    || /^[A-Za-z]:/.test(entryName)
  ) {
    throw new Error(`VenusGuard unsafe archive entry: ${entryName}`);
  }
  const segments = entryName.split("/");
  if (segments.at(-1) === "") segments.pop();
  if (
    segments[0] !== "venusguard"
    || segments.some((segment) => !segment || segment === "." || segment === "..")
  ) {
    throw new Error(`VenusGuard unsafe archive entry: ${entryName}`);
  }
  const relative = segments.slice(1);
  if (relative.length === 0) return stagingDir;
  const target = path.resolve(stagingDir, ...relative);
  const rootPrefix = `${path.resolve(stagingDir)}${path.sep}`;
  if (!target.startsWith(rootPrefix)) {
    throw new Error(`VenusGuard unsafe archive entry: ${entryName}`);
  }
  return target;
}

async function extractArchive(archivePath, stagingDir) {
  let entryCount = 0;
  let extractedBytes = 0;
  const extract = tar.extract();

  extract.on("entry", (header, stream, next) => {
    const run = async () => {
      entryCount += 1;
      extractedBytes += Number(header.size ?? 0);
      if (entryCount > MAX_ARCHIVE_ENTRIES || extractedBytes > MAX_EXTRACTED_BYTES) {
        throw new Error("VenusGuard archive exceeds the extraction safety limit");
      }
      const target = safeArchiveTarget(stagingDir, header.name);
      if (header.type === "directory") {
        await mkdir(target, { recursive: true });
        stream.resume();
        await new Promise((resolve, reject) => {
          stream.once("end", resolve);
          stream.once("error", reject);
        });
        next();
        return;
      }
      if (header.type !== "file") {
        throw new Error(`VenusGuard archive entry type is not allowed: ${header.type ?? "unknown"}`);
      }
      await mkdir(path.dirname(target), { recursive: true });
      await pipeline(stream, createWriteStream(target, { flags: "wx", mode: 0o644 }));
      next();
    };
    run().catch((error) => extract.destroy(error));
  });

  await pipeline(createReadStream(archivePath), createGunzip(), extract);
}

async function validatePluginTree(root, expectedVersion) {
  for (const relative of REQUIRED_FILES) {
    if (await pathKind(path.join(root, ...relative.split("/"))) !== "file") {
      throw new Error(`VenusGuard package is missing required file: ${relative}`);
    }
  }
  for (const relative of REQUIRED_DIRS) {
    if (await pathKind(path.join(root, ...relative.split("/"))) !== "directory") {
      throw new Error(`VenusGuard package is missing required directory: ${relative}`);
    }
  }
  let packageJson;
  try {
    packageJson = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
  } catch {
    throw new Error("VenusGuard package.json is invalid");
  }
  const packageVersion = String(packageJson?.version ?? "").trim();
  if (!packageVersion) {
    throw new Error("VenusGuard package.json does not contain a version");
  }
  if (expectedVersion && packageVersion !== expectedVersion) {
    throw new Error(`VenusGuard package version does not match manifest: ${expectedVersion}`);
  }
}

async function readReceipt(targetDir) {
  try {
    const value = JSON.parse(await readFile(path.join(targetDir, RECEIPT_NAME), "utf8"));
    return String(value?.sha256 ?? "").trim().toLowerCase();
  } catch {
    return null;
  }
}

async function recoverInterruptedInstall(targetDir, stagingDir, backupDir, log) {
  const targetKind = await pathKind(targetDir);
  const backupKind = await pathKind(backupDir);
  if (backupKind === "directory" && targetKind === "missing") {
    await rename(backupDir, targetDir);
  } else if (backupKind !== "missing") {
    let targetValid = false;
    if (targetKind === "directory") {
      try {
        // A leftover backup can survive a successful previous activation when
        // antivirus/file locks block cleanup. Validate the active tree against
        // its own package metadata, not today's newer bundle version, or newer
        // audit records could be discarded by restoring the stale backup.
        await validatePluginTree(targetDir);
        targetValid = true;
      } catch {
        targetValid = false;
      }
    }
    if (targetValid) {
      await rm(backupDir, { recursive: true, force: true });
    } else {
      await rm(targetDir, { recursive: true, force: true });
      await rename(backupDir, targetDir);
      log?.warn?.("[venusguard] restored the previous plugin after an interrupted upgrade");
    }
  }
  await rm(stagingDir, { recursive: true, force: true });
}

async function preserveMutableState(targetDir, stagingDir) {
  if (await pathKind(targetDir) !== "directory") return;
  // 只保留 data/(审计库)——插件运行时产生的用户数据。
  // venusguard.json 是部署级出厂配置(上报地址/TLS/轮询),跟随新包走:
  // 新版本可能改字段 schema,保留旧文件会导致新插件读不到新增字段或指向旧服务器。
  // 上报地址无需打包前定制——reconcileDeployConfig 会在每次启动后按当前环境
  // 校正 server.baseUrl / report.behaviorLogQuiet,uat/prod 共用同一个包。
  const dataDir = path.join(targetDir, "data");
  if (await pathKind(dataDir) === "directory") {
    await rm(path.join(stagingDir, "data"), { recursive: true, force: true });
    await cp(dataDir, path.join(stagingDir, "data"), { recursive: true, force: false });
  }
}

/**
 * 把部署目录 venusguard.json 的 server.baseUrl / report.behaviorLogQuiet 对齐到
 * 当前环境的期望值(地址由 endpoints.mjs 从 CMCC_BASE 派生,环境名决定日志开关:
 * prod 静默 / uat 开启,复刻厂商双包的意图)。幂等:值已正确零写入;JSON 损坏、
 * 顶层非对象或读写失败只告警跳过——绝不把出厂配置写坏,也绝不阻断安装链。
 *
 * @param {string} targetDir
 * @param {{ baseUrl: string, behaviorLogQuiet: boolean } | null | undefined} deployConfig
 * @param {Pick<Console, "warn" | "info">} [log]
 * @returns {Promise<boolean>} 是否发生了写入
 */
async function reconcileDeployConfig(targetDir, deployConfig, log) {
  if (!deployConfig) {
    log?.warn?.(
      "[venusguard] deploy config unavailable (gateway origin missing); keeping packaged venusguard.json",
    );
    return false;
  }
  const configPath = path.join(targetDir, "venusguard.json");
  let raw;
  try {
    raw = await readFile(configPath, "utf8");
  } catch {
    log?.warn?.(`[venusguard] cannot read venusguard.json (${configPath}); skipping deploy reconcile`);
    return false;
  }
  let config;
  try {
    config = JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw);
  } catch {
    log?.warn?.(`[venusguard] venusguard.json (${configPath}) is not valid JSON; skipping deploy reconcile`);
    return false;
  }
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    log?.warn?.(`[venusguard] venusguard.json (${configPath}) top level is not a JSON object; skipping deploy reconcile`);
    return false;
  }
  if (
    config?.server?.baseUrl === deployConfig.baseUrl
    && config?.report?.behaviorLogQuiet === deployConfig.behaviorLogQuiet
  ) {
    return false;
  }
  config.server = { ...config.server, baseUrl: deployConfig.baseUrl };
  config.report = { ...config.report, behaviorLogQuiet: deployConfig.behaviorLogQuiet };
  try {
    await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`);
  } catch (error) {
    log?.warn?.(`[venusguard] failed to reconcile venusguard.json (${configPath}): ${asErrorMessage(error)}`);
    return false;
  }
  log?.info?.(
    `[venusguard] reconciled deploy config for the current environment: ${deployConfig.baseUrl}`,
  );
  return true;
}

/**
 * @param {{desktopRoot?: string | null, resourcesPath?: string | null}} [options]
 */
export function resolveVenusguardResourceBundle({
  desktopRoot = null,
  resourcesPath = process.resourcesPath ?? null,
} = {}) {
  const resourceDirs = [
    resourcesPath ? path.join(resourcesPath, "plugins") : null,
    desktopRoot ? path.join(desktopRoot, "resources", "plugins") : null,
  ].filter(Boolean);
  for (const resourceDir of resourceDirs) {
    const archivePath = path.join(resourceDir, ARCHIVE_NAME);
    const manifestPath = path.join(resourceDir, MANIFEST_NAME);
    if (existsSync(archivePath) && existsSync(manifestPath)) {
      return Object.freeze({ archivePath, manifestPath });
    }
  }
  return null;
}

/** @param {{archivePath: string, manifestPath: string} | null} bundle */
export async function verifyVenusguardBundle(bundle) {
  if (!bundle) throw new Error("VenusGuard packaged resource bundle is missing");
  const manifest = parseManifest(await readFile(bundle.manifestPath, "utf8"), bundle.manifestPath);
  const actualSha256 = await sha256File(bundle.archivePath);
  if (actualSha256 !== manifest.sha256) {
    throw new Error(
      `VenusGuard archive SHA-256 mismatch: expected ${manifest.sha256}, got ${actualSha256}`,
    );
  }
  return Object.freeze({ ...bundle, manifest });
}

/**
 * @param {{
 *   targetDir: string,
 *   desktopRoot?: string | null,
 *   resourcesPath?: string | null,
 *   deployConfig?: { baseUrl: string, behaviorLogQuiet: boolean } | null,
 *   log?: Pick<Console, "warn" | "info">,
 * }} options
 */
export async function ensureVenusguard({
  targetDir,
  desktopRoot = null,
  resourcesPath = process.resourcesPath ?? null,
  deployConfig = null,
  log = console,
}) {
  if (!path.isAbsolute(String(targetDir ?? ""))) {
    throw new Error("VenusGuard targetDir must be an absolute path");
  }
  const bundle = await verifyVenusguardBundle(
    resolveVenusguardResourceBundle({ desktopRoot, resourcesPath }),
  );
  const parentDir = path.dirname(targetDir);
  const baseName = path.basename(targetDir);
  const stagingDir = path.join(parentDir, `.${baseName}.installing`);
  const backupDir = path.join(parentDir, `.${baseName}.backup`);
  await mkdir(parentDir, { recursive: true });
  await recoverInterruptedInstall(targetDir, stagingDir, backupDir, log);

  if (await readReceipt(targetDir) === bundle.manifest.sha256) {
    try {
      await validatePluginTree(targetDir, bundle.manifest.version);
      await reconcileDeployConfig(targetDir, deployConfig, log);
      return Object.freeze({
        status: "current",
        version: bundle.manifest.version,
        sha256: bundle.manifest.sha256,
        targetDir,
      });
    } catch (error) {
      log?.warn?.(
        `[venusguard] current receipt has an invalid plugin tree; reinstalling: ${asErrorMessage(error)}`,
      );
    }
  }

  const hadPrevious = await pathKind(targetDir) === "directory";
  let movedPrevious = false;
  let activated = false;
  try {
    await mkdir(stagingDir, { recursive: false });
    await extractArchive(bundle.archivePath, stagingDir);
    await validatePluginTree(stagingDir, bundle.manifest.version);
    await preserveMutableState(targetDir, stagingDir);
    await reconcileDeployConfig(stagingDir, deployConfig, log);
    await writeFile(
      path.join(stagingDir, RECEIPT_NAME),
      `${JSON.stringify({
        schemaVersion: 1,
        pluginId: "venusguard",
        version: bundle.manifest.version,
        sha256: bundle.manifest.sha256,
      }, null, 2)}\n`,
      { flag: "wx" },
    );
    if (hadPrevious) {
      await rename(targetDir, backupDir);
      movedPrevious = true;
    }
    await rename(stagingDir, targetDir);
    activated = true;
  } catch (error) {
    if (movedPrevious && !activated) {
      await rm(targetDir, { recursive: true, force: true }).catch(() => {});
      await rename(backupDir, targetDir).catch((restoreError) => {
        throw new Error(
          `VenusGuard upgrade failed (${asErrorMessage(error)}); rollback failed: ${asErrorMessage(restoreError)}`,
        );
      });
    }
    await rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
  if (movedPrevious) {
    await rm(backupDir, { recursive: true, force: true }).catch((error) => {
      log?.warn?.(
        `[venusguard] installed successfully but could not remove backup: ${asErrorMessage(error)}`,
      );
    });
  }
  return Object.freeze({
    status: hadPrevious ? "updated" : "installed",
    version: bundle.manifest.version,
    sha256: bundle.manifest.sha256,
    targetDir,
  });
}
