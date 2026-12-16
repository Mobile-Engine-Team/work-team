import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

export const WINDOWS_X64_RIPGREP_PREBUILT = Object.freeze({
  version: "15.1.0",
  archiveSha256: "124510b94b6baa3380d051fdf4650eaa80a302c876d611e9dba0b2e18d87493a",
  executableSha256: "decdd4992f3f1b9a5ef9898f1b40ab16886d579d6516b4efd3d5eaa19364e408",
});

export function fileSha256(filePath) {
  const hash = createHash("sha256"); const fd = openSync(filePath, "r");
  const buffer = Buffer.alloc(1024 * 1024);
  try { let count; while ((count = readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, count)); }
  finally { closeSync(fd); }
  return hash.digest("hex");
}

export function isUsableRipgrep(filePath, options = {}) {
  if (!existsSync(filePath)) return false;
  try {
    if (!statSync(filePath).isFile()) return false;
    const spawn = options.spawn ?? spawnSync;
    const probe = spawn(filePath, ["--version"], {
      encoding: "utf8",
      timeout: 5_000,
      windowsHide: true,
    });
    return probe.status === 0 && /^ripgrep\s+\d/u.test(String(probe.stdout ?? ""));
  } catch {
    return false;
  }
}

export function isVerifiedWindowsX64Ripgrep(filePath, options = {}) {
  const spec = options.spec ?? WINDOWS_X64_RIPGREP_PREBUILT;
  return existsSync(filePath)
    && fileSha256(filePath) === spec.executableSha256
    && isUsableRipgrep(filePath, options);
}

function readDirectory(directory) {
  let entries = [];
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.flatMap((entry) => {
    const next = join(directory, entry.name);
    if (entry.isDirectory()) return readDirectory(next);
    return entry.isFile() ? [next] : [];
  });
}

// Windows schannel may fail with CRYPT_E_REVOCATION_OFFLINE when CRL/OCSP is unreachable.
export function curlDownloadArgs() {
  const args = ["-fL", "--retry", "3", "--retry-delay", "2"];
  if (process.platform === "win32") {
    args.push("--ssl-no-revoke");
  }
  return args;
}

export function curlDownloadToFile(url, archivePath, options = {}) {
  const spawn = options.spawn ?? spawnSync;
  const args = [...curlDownloadArgs(), "-o", archivePath, url];
  // URL 包含版本和架构；只缓存完整下载，命中前验证 SHA256，缓存文件不参与后续修改。
  const cacheDir = options.cacheDir ?? (spawn === spawnSync ? process.env.MOBILEWORK_DOWNLOAD_CACHE : undefined);
  if (!cacheDir) return spawn("curl", args, { stdio: options.stdio ?? "inherit" });
  const cached = join(cacheDir, createHash("sha256").update(url).digest("hex"));
  const checksum = `${cached}.sha256`;
  if (existsSync(cached) && existsSync(checksum) && fileSha256(cached) === readFileSync(checksum, "utf8").trim()) {
    mkdirSync(dirname(archivePath), { recursive: true });
    copyFileSync(cached, archivePath);
    console.log(`[download] 复用已校验的下载缓存：${basename(archivePath)}`);
    return { status: 0 };
  }
  const result = spawn("curl", args, { stdio: options.stdio ?? "inherit" });
  if (result.status === 0 && existsSync(archivePath)) {
    mkdirSync(cacheDir, { recursive: true });
    const partial = `${cached}.${process.pid}.partial`;
    copyFileSync(archivePath, partial);
    renameSync(partial, cached);
    writeFileSync(`${checksum}.${process.pid}.partial`, fileSha256(archivePath));
    renameSync(`${checksum}.${process.pid}.partial`, checksum);
  }
  return result;
}

// Download `url` to a temporary archive and extract into `extractDir`. Uses
// curl + tar/unzip on every platform (no PowerShell): PowerShell's
// Invoke-WebRequest is slow and unreliable for large release assets, and
// Expand-Archive holds file locks. Windows 10+ ships bsdtar, which extracts
// both .zip and .tar.gz archives.
export function downloadAndExtract(url, extractDir, options = {}) {
  mkdirSync(extractDir, { recursive: true });
  const isZip = url.endsWith(".zip");
  const archivePrefix = options.archivePrefix ?? "mw-sidecar";
  const archivePath = join(tmpdir(), `${archivePrefix}-${Date.now()}-${url.split("/").pop()}`);
  const spawn = options.spawn ?? spawnSync;
  const dlr = curlDownloadToFile(url, archivePath, { spawn });
  if (dlr.status !== 0) {
    try {
      unlinkSync(archivePath);
    } catch {
      /* ignore */
    }
    return false;
  }
  const expectedArchiveSha256 = String(options.expectedArchiveSha256 ?? "").trim().toLowerCase();
  if (expectedArchiveSha256 && fileSha256(archivePath) !== expectedArchiveSha256) {
    console.error(`[prepare-sidecar] downloaded archive hash mismatch: ${url}`);
    unlinkSync(archivePath);
    return false;
  }
  let extraction;
  if (process.platform === "win32") {
    const winTar = join(process.env.SystemRoot || process.env.windir || "C:\\Windows", "System32", "tar.exe");
    extraction = spawn(winTar, [isZip ? "-xf" : "-xzf", archivePath, "-C", extractDir], { stdio: "inherit" });
  } else if (isZip) {
    extraction = spawn("unzip", ["-q", archivePath, "-d", extractDir], { stdio: "inherit" });
  } else {
    extraction = spawn("tar", ["-xzf", archivePath, "-C", extractDir], { stdio: "inherit" });
  }
  try {
    unlinkSync(archivePath);
  } catch {
    /* ignore */
  }
  return extraction.status === 0;
}

export function downloadWindowsX64Ripgrep(rgTarget, options = {}) {
  const spec = options.spec ?? WINDOWS_X64_RIPGREP_PREBUILT;
  const asset = `ripgrep-${spec.version}-x86_64-pc-windows-msvc.zip`;
  const url = `https://github.com/BurntSushi/ripgrep/releases/download/${spec.version}/${asset}`;
  const temporaryRoot = mkdtempSync(join(tmpdir(), "mobilework-ripgrep-"));
  try {
    const extractDir = join(temporaryRoot, "extract");
    const download = options.downloadAndExtract ?? downloadAndExtract;
    if (!download(url, extractDir, {
      archivePrefix: "mw-rg",
      expectedArchiveSha256: spec.archiveSha256,
    })) {
      return false;
    }
    const source = readDirectory(extractDir).find((candidate) => basename(candidate).toLowerCase() === "rg.exe");
    if (!source || !isVerifiedWindowsX64Ripgrep(source, { ...options, spec })) {
      console.error("[prepare-sidecar] official ripgrep executable verification failed");
      return false;
    }
    mkdirSync(dirname(rgTarget), { recursive: true });
    copyFileSync(source, rgTarget);
    return isVerifiedWindowsX64Ripgrep(rgTarget, { ...options, spec });
  } finally {
    rmSync(temporaryRoot, { recursive: true, force: true });
  }
}
