/**
 * LibreOffice 负载与复用判定：marker 生成/解析、树统计、清单校验、从预裁剪负载重铺、自检入口。
 *
 * 从 prepare-sidecar.mjs 抽出（该文件原本 1,671 行），只搬迁不改编排：
 * 判定链 evaluateLibreofficeReuse → loStageFromPayload 与打包路径调用的是同一组函数，
 * 自检入口 runLibreofficeReuseSelftest 仍由 prepare-sidecar.mjs 的
 * MOBILEWORK_LO_REUSE_SELFTEST=1 分支调用。
 */
import { createHash } from "crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "fs";
import { basename, join, resolve } from "path";

import { LIBREOFFICE_TRIM_REVISION } from "./libreoffice-trim.mjs";

export const LO_MANIFEST_NAME = ".mobilework-libreoffice-manifest.json";
export const LO_MARKER_NAME = ".mobilework-libreoffice-version";
export const LO_MARKER_PREFIX = "lo2|";
export const LO_REUSE_TOLERANCE = 0.02;
// --- LibreOffice 复用判定 ---------------------------------------------------
// 旧实现只比对 marker 字面量（`<constants.version>-<triple>-<trim>`），marker 里的
// 版本来自 constants.json，与随包的低版本负载（ARM 6.1.5.2）无关；目录内容变了、
// 或者根本是另一棵树，只要 marker 字面相同就继续复用（麒麟机上 4,896 文件 / 670 MB
// 的未裁剪树就这样被当成 2,448 文件 / 330 MiB 的裁剪树打进 deb）。
// 现在 marker 由负载自身生成（版本 + 三元组 + 裁剪模式 + 负载目录名 + 文件数 + 字节数），
// 复用前再按 文件数（±2%）/ 关键文件 / 清单 sha256 校验内容，任一项不符就整棵重铺。

export function loRootFor(loDir, options) {
  return options.isDarwinTarget ? join(loDir, "LibreOffice.app", "Contents") : loDir;
}

export function loKeyFileList(loDir, options) {
  const root = loRootFor(loDir, options);
  const programDir = join(root, "program");
  const registryDir = options.isDarwinTarget ? join(root, "Resources", "registry") : join(root, "share", "registry");
  const keys = [
    options.isWindowsTarget ? join(programDir, "soffice.exe") : join(programDir, "soffice"),
    join(registryDir, "main.xcd"),
  ];
  if (!options.isDarwinTarget) keys.push(join(programDir, "soffice.bin"));
  return keys;
}

// 统计口径：普通文件数与字节数，软链单独计数（LibreOffice 负载里有 145 个相对软链，
// 用 statSync 跟随会把它们算成实体文件，与 tar 的文件数对不上）。marker 与清单自身
// 不算进统计，否则每次写清单都会让文件数加一，复用时永远差一个。
export function loScanTree(dir) {
  const stats = { files: 0, bytes: 0, symlinks: 0 };
  const walk = (current, depth) => {
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(current, entry.name);
      if (depth === 0 && (entry.name === LO_MARKER_NAME || entry.name === LO_MANIFEST_NAME)) continue;
      if (entry.isSymbolicLink()) {
        stats.symlinks += 1;
        continue;
      }
      if (entry.isDirectory()) {
        walk(full, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      stats.files += 1;
      try {
        stats.bytes += statSync(full).size;
      } catch {
        /* 统计用途，读不到就跳过 */
      }
    }
  };
  walk(dir, 0);
  return stats;
}

export function loIniValue(text, key) {
  const match = text.match(new RegExp(`^${key}=(.*)$`, "m"));
  return match ? match[1].trim() : "";
}

// 负载版本优先取负载自身：清单 > program/version.ini > 负载现有 marker > versionrc。
// 都取不到才回落 constants.json（旧行为，会把 ARM 负载标成 25.8.7）。
export function loVersionFromDir(dir, options) {
  const root = loRootFor(dir, options);
  const manifestPath = join(dir, LO_MANIFEST_NAME);
  if (existsSync(manifestPath)) {
    try {
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      if (typeof manifest.version === "string" && manifest.version.trim()) {
        return { version: manifest.version.trim(), source: "manifest" };
      }
    } catch {
      /* 清单坏了就当没有 */
    }
  }
  const versionIni = join(root, "program", "version.ini");
  if (existsSync(versionIni)) {
    try {
      const text = readFileSync(versionIni, "utf8");
      for (const key of ["ProductVersion", "Version"]) {
        const value = loIniValue(text, key);
        if (/^\d+(\.\d+){1,}$/.test(value)) return { version: value, source: `version.ini:${key}` };
      }
    } catch {
      /* 继续往下找 */
    }
  }
  const markerPath = join(dir, LO_MARKER_NAME);
  if (existsSync(markerPath)) {
    try {
      const first = readFileSync(markerPath, "utf8").trim().split(/[-\s|]/)[0];
      if (/^\d+(\.\d+){1,}$/.test(first)) return { version: first, source: "marker" };
    } catch {
      /* 继续往下找 */
    }
  }
  const versionRc = join(root, "program", "versionrc");
  if (existsSync(versionRc)) {
    try {
      const raw = loIniValue(readFileSync(versionRc, "utf8"), "BuildVersion");
      // BuildVersion 形如 1:6.1.5.1-4+deb10u7：去掉 epoch 与 debian 修订号。
      const cleaned = raw.replace(/^\d+:/, "").replace(/[-+].*$/, "");
      if (/^\d+(\.\d+){1,}$/.test(cleaned)) return { version: cleaned, source: "versionrc:BuildVersion" };
    } catch {
      /* 继续往下找 */
    }
  }
  return { version: "", source: "none" };
}

export function loMarkerText(state) {
  return `${LO_MARKER_PREFIX}${state.version}|${state.triple}|${state.mode}|${state.source}|f${state.files}|b${state.bytes}`;
}

export function loParseMarker(text) {
  const trimmed = (text ?? "").trim();
  if (!trimmed.startsWith(LO_MARKER_PREFIX)) return null;
  const fields = trimmed.split("|");
  if (fields.length < 7) return null;
  const [, version, triple, mode, source, files, bytes] = fields;
  if (!version || !triple || !mode || !source) return null;
  const fileCount = Number.parseInt(files.replace(/^f/, ""), 10);
  const byteCount = Number.parseInt(bytes.replace(/^b/, ""), 10);
  if (!Number.isFinite(fileCount) || fileCount < 0) return null;
  return { version, triple, mode, source, files: fileCount, bytes: Number.isFinite(byteCount) ? byteCount : 0 };
}

export function loWithinTolerance(actual, expected) {
  if (!Number.isFinite(expected) || expected <= 0) return true;
  return Math.abs(actual - expected) <= Math.max(2, Math.floor(expected * LO_REUSE_TOLERANCE));
}

export function loReadManifest(dir) {
  try {
    return JSON.parse(readFileSync(join(dir, LO_MANIFEST_NAME), "utf8"));
  } catch {
    return null;
  }
}

export function loBuildManifest(dir, state, options) {
  const keyFiles = {};
  for (const keyPath of loKeyFileList(dir, options)) {
    if (!existsSync(keyPath)) continue;
    const rel = keyPath.slice(dir.length + 1).split("\\").join("/");
    keyFiles[rel] = createHash("sha256").update(readFileSync(keyPath)).digest("hex");
  }
  return {
    schema: 1,
    version: state.version,
    triple: state.triple,
    mode: state.mode,
    source: state.source,
    files: state.files,
    bytes: state.bytes,
    keyFiles,
  };
}

// 返回不符项描述，null 表示与清单一致。清单来自侧车自己或负载目录都适用。
export function loManifestMismatch(dir, stats, options, manifest) {
  if (!manifest) return null;
  if (!loWithinTolerance(stats.files, Number(manifest.files))) return `files ${stats.files} != ${manifest.files}`;
  if (!loWithinTolerance(stats.bytes, Number(manifest.bytes))) return `bytes ${stats.bytes} != ${manifest.bytes}`;
  if (manifest.keyFiles && typeof manifest.keyFiles === "object") {
    for (const [rel, expected] of Object.entries(manifest.keyFiles)) {
      const full = join(dir, ...rel.split("/"));
      if (!existsSync(full)) return `missing ${rel}`;
      const actual = createHash("sha256").update(readFileSync(full)).digest("hex");
      if (actual !== expected) return `sha256 ${rel}`;
    }
  }
  return null;
}

// expected 描述"当前应该是什么树"：预裁剪负载在场时来自负载（版本/目录名/文件数/字节数），
// 否则来自 constants.json + 官方资产。返回 { reuse, reason, detail, stats }。
// reason 取值固定为 marker / file-count / key-files / manifest / missing，便于日志检索。
export function evaluateLibreofficeReuse({ loDir, loEntry, loMarker, expected, options, trustTree = false }) {
  if (!existsSync(loDir)) return { reuse: false, reason: "missing", detail: "no sidecar dir" };
  if (!existsSync(loEntry)) return { reuse: false, reason: "missing", detail: "soffice entry missing" };
  const stats = loScanTree(loDir);
  const parsed = existsSync(loMarker) ? loParseMarker(readFileSync(loMarker, "utf8")) : null;

  if (!parsed) {
    // 旧格式 marker（如 25.8.7-aarch64-...-trim2）或没有 marker：只有在显式
    // TRUST_TREE 且内容与负载逐项一致时才承认，否则一律重建。
    if (!(trustTree && expected.payloadDir)) {
      return { reuse: false, reason: "missing", detail: existsSync(loMarker) ? "legacy marker" : "no marker", stats };
    }
  } else {
    if (expected.version && parsed.version !== expected.version) {
      return { reuse: false, reason: "marker", detail: `version ${parsed.version} != ${expected.version}`, stats };
    }
    if (parsed.triple !== expected.triple) {
      return { reuse: false, reason: "marker", detail: `triple ${parsed.triple} != ${expected.triple}`, stats };
    }
    if (parsed.mode !== expected.mode) {
      return { reuse: false, reason: "marker", detail: `mode ${parsed.mode} != ${expected.mode}`, stats };
    }
    if (parsed.source !== expected.source) {
      return { reuse: false, reason: "marker", detail: `source ${parsed.source} != ${expected.source}`, stats };
    }
  }

  const expectedFiles = expected.files ?? parsed?.files ?? 0;
  if (!loWithinTolerance(stats.files, expectedFiles)) {
    return { reuse: false, reason: "file-count", detail: `${stats.files} != ${expectedFiles}`, stats };
  }
  const missingKey = loKeyFileList(loDir, options).find((keyPath) => !existsSync(keyPath));
  if (missingKey) return { reuse: false, reason: "key-files", detail: missingKey, stats };

  const manifestProblem =
    loManifestMismatch(loDir, stats, options, loReadManifest(loDir)) ??
    (expected.payloadDir ? loManifestMismatch(loDir, stats, options, loReadManifest(expected.payloadDir)) : null);
  if (manifestProblem) return { reuse: false, reason: "manifest", detail: manifestProblem, stats };

  return { reuse: true, reason: "marker", detail: parsed ? "" : "trust-tree content match", stats };
}

// 从预裁剪负载整棵重铺：先删干净再拷（不允许新旧文件混合），写完 marker 与清单。
export function loStageFromPayload({ payloadDir, loDir, loMarker, loEntry, expected, options }) {
  rmSync(loDir, { recursive: true, force: true });
  mkdirSync(loDir, { recursive: true });
  cpSync(payloadDir, loDir, { recursive: true, verbatimSymlinks: true });
  const stats = loScanTree(loDir);
  const state = { ...expected, files: stats.files, bytes: stats.bytes };
  if (!existsSync(loEntry)) throw new Error(`soffice entry not found at ${loEntry} after staging`);
  writeFileSync(loMarker, `${loMarkerText(state)}\n`, "utf8");
  writeFileSync(join(loDir, LO_MANIFEST_NAME), `${JSON.stringify(loBuildManifest(loDir, state, options), null, 2)}\n`, "utf8");
  return state;
}

export function runLibreofficeReuseSelftest() {
  const requireEnv = (name) => {
    const value = process.env[name]?.trim();
    if (!value) throw new Error(`missing ${name}`);
    return value;
  };
  try {
    const loDir = resolve(requireEnv("MOBILEWORK_LO_REUSE_DIR"));
    const payloadDir = resolve(requireEnv("MOBILEWORK_LO_REUSE_PAYLOAD"));
    const options = { isWindowsTarget: false, isDarwinTarget: false };
    const triple = process.env.MOBILEWORK_LO_REUSE_TRIPLE?.trim() || "aarch64-unknown-linux-gnu";
    const mode = process.env.MOBILEWORK_LO_REUSE_MODE?.trim() || `trim${LIBREOFFICE_TRIM_REVISION}`;
    const loEntry = join(loDir, "program", "soffice");
    const loMarker = join(loDir, LO_MARKER_NAME);
    const payloadStats = loScanTree(payloadDir);
    const version = loVersionFromDir(payloadDir, options);
    const expected = {
      version: version.version || "0.0.0",
      triple,
      mode,
      source: basename(payloadDir),
      files: payloadStats.files,
      bytes: payloadStats.bytes,
      payloadDir,
    };
    const verdict = evaluateLibreofficeReuse({ loDir, loEntry, loMarker, expected, options });
    let staged = false;
    if (!verdict.reuse) {
      loStageFromPayload({ payloadDir, loDir, loMarker, loEntry, expected, options });
      staged = true;
    }
    const finalStats = loScanTree(loDir);
    return {
      ok: true,
      reuse: verdict.reuse,
      reason: verdict.reason,
      detail: verdict.detail ?? "",
      staged,
      files: finalStats.files,
      expectedFiles: expected.files,
      versionSource: version.source,
      marker: readFileSync(loMarker, "utf8").trim(),
    };
  } catch (error) {
    return { ok: false, error: `${error?.message ?? error}` };
  }
}
