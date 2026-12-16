// soffice (LibreOffice) 入口解析：内嵌 openwork-server 把 ppt/pptx/pptm 转成 PDF
// 做保真预览时用（ServerConfig.officeConverterBin）。
//
// 解析顺序：env 覆盖（MOBILEWORK_SOFFICE_BIN，调试/企业自备，只判存在）→ 等首启组件
// 解压完成 → 随包组件目录 → 系统安装（PATH、/usr/bin、/opt/libreoffice*、各平台默认
// 安装路径）。候选必须能跑 `--version` 才算可用：统信 ARM（glibc 2.28）上随包 25.8.7
// 需要 GLIBC_2.29 以上，启动即失败，而系统装的 6.1.5 能正常转换；只判存在会选错。
//
// 首启的随包组件由 components-extraction.mjs 的 worker 解压到
// <componentsRoot>/libreoffice/program/soffice。解析早于解压完成时这个路径还不存在，
// 会误落到系统 LibreOffice；调用方通过 waitForExtraction 注入「等解压结束」，
// 本模块保证候选探测发生在其 resolve 之后。
//
// 本模块不 import electron，纯 Node 可测。

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";

import { componentEntryPath } from "./component-download.mjs";

const DEFAULT_PROBE_TIMEOUT_MS = 5000;

/** 从 `soffice --version` 首行里取版本号（如 25.8.7.3 / 6.1.5）。 */
export function parseSofficeVersion(output) {
  const line = String(output ?? "")
    .split(/\r?\n/)
    .map((value) => value.trim())
    .find(Boolean) ?? "";
  const match = line.match(/\b(\d+\.\d+\.\d+(?:\.\d+)?)\b/);
  return match ? match[1] : null;
}

/** probe 可能返回完整 `--version` 首行，也可能只返回版本号；统一成版本号。 */
function normalizeProbeVersion(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return parseSofficeVersion(trimmed) ?? trimmed;
}

function pathBinaryNames(platform) {
  return platform === "win32" ? ["soffice.exe"] : ["soffice", "libreoffice"];
}

function systemInstallCandidates(platform) {
  if (platform === "darwin") {
    return ["/Applications/LibreOffice.app/Contents/MacOS/soffice"];
  }
  if (platform === "win32") {
    return [
      "C:\\Program Files\\LibreOffice\\program\\soffice.exe",
      "C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe",
    ];
  }
  // /opt 下版本化安装（LibreOffice 官方 tar 包默认落这里）。
  const candidates = ["/usr/bin/soffice"];
  try {
    for (const name of readdirSync("/opt")) {
      if (name.startsWith("libreoffice")) {
        candidates.push(path.join("/opt", name, "program", "soffice"));
      }
    }
  } catch {
    // /opt 不存在或不可读：只剩固定路径。
  }
  return candidates;
}

/**
 * Windows 上 soffice.exe 是 GUI 启动器，无控制台时 `--version` 可能不返回，还留下 soffice.bin。
 * 因此探活改走同目录的 soffice.com（控制台启动器）与 soffice.bin，返回的 bin 仍是调用方
 * 解析到的路径。
 */
function probeBinaries(bin, platform) {
  if (platform !== "win32") return [bin];
  const lower = bin.toLowerCase();
  if (!lower.endsWith("soffice.exe")) return [bin];
  const dir = path.dirname(bin);
  return [
    path.join(dir, "soffice.com"),
    path.join(dir, "soffice.bin"),
    bin,
  ];
}

/**
 * 跑 `--version` 判定可用并取版本；跑不起来返回 null。
 * @returns {string | null}
 */
export function probeSofficeVersion(bin, { platform = process.platform, timeoutMs = DEFAULT_PROBE_TIMEOUT_MS, spawn = spawnSync, exists = existsSync } = {}) {
  for (const candidate of probeBinaries(bin, platform)) {
    if (candidate !== bin && !exists(candidate)) continue;
    try {
      const result = spawn(candidate, ["--version"], {
        encoding: "utf8",
        timeout: timeoutMs,
        windowsHide: true,
      });
      if (result?.status !== 0) continue;
      const version = parseSofficeVersion(result.stdout);
      if (version) return version;
      const line = String(result.stdout ?? "").trim().split(/\r?\n/)[0]?.trim();
      if (line) return line;
    } catch {
      // 继续下一个探测入口。
    }
  }
  return null;
}

function dedupeCandidates(candidates) {
  const seen = new Set();
  const result = [];
  for (const candidate of candidates) {
    if (!candidate || seen.has(candidate)) continue;
    seen.add(candidate);
    result.push(candidate);
  }
  return result;
}

/**
 * 解析 soffice 入口。
 *
 * @param {{
 *   waitForExtraction?: () => Promise<unknown>,
 *   probe?: (bin: string) => string | null | Promise<string | null>,
 *   env?: Record<string, string | undefined>,
 *   platform?: NodeJS.Platform,
 *   componentsRoot?: string,
 *   bundledRoots?: string[],
 *   exists?: (candidate: string) => boolean,
 *   logger?: (line: string) => void,
 * }} [options]
 * @returns {Promise<{ bin: string | null, source: "env" | "bundled" | "system" | "none", version: string | null }>}
 */
export async function resolveSofficeBinAsync({
  waitForExtraction = async () => {},
  probe = (bin) => probeSofficeVersion(bin),
  env = process.env,
  platform = process.platform,
  componentsRoot = env.MOBILEWORK_COMPONENTS_ROOT,
  bundledRoots = [],
  exists = existsSync,
  logger = (line) => console.log(line),
} = {}) {
  const report = (result, reason) => {
    const version = result.version ?? "unknown";
    const suffix = reason ? ` reason=${reason}` : "";
    // 找不到时单独给一句人话（用户/客服第一眼要能看懂），来源与版本仍带在后面便于排查。
    if (!result.bin) logger(`[runtime] LibreOffice 未安装（source=${result.source} version=${version}${suffix}）`);
    else logger(`[runtime] soffice resolved: ${result.bin} source=${result.source} version=${version}${suffix}`);
    return result;
  };

  const envBin = typeof env.MOBILEWORK_SOFFICE_BIN === "string" ? env.MOBILEWORK_SOFFICE_BIN.trim() : "";
  if (envBin) {
    if (exists(envBin)) {
      // 显式覆盖只判存在；版本探不到也照样用（企业自备的包装器可能不认 --version）。
      let version = null;
      try {
        version = normalizeProbeVersion(await probe(envBin));
      } catch {
        version = null;
      }
      return report({ bin: envBin, source: "env", version });
    }
    return report({ bin: null, source: "none", version: null }, `MOBILEWORK_SOFFICE_BIN 不存在: ${envBin}`);
  }

  // 首启解压未完成时随包路径还不存在，必须等 worker 落盘再探。
  await waitForExtraction();

  // 组件目录内的入口布局由 component-download.mjs#componentEntryPath 单点定义：
  // 界面判定「组件是否可用」与这里「转换器在哪」必须用同一份推导，否则会出现
  // 界面说可用、转换侧却定位不到的情况（技术方案 2.1）。
  const roots = dedupeCandidates([componentsRoot, ...bundledRoots]);
  const bundled = dedupeCandidates(roots.map((root) => componentEntryPath(root, platform)));

  const system = [];
  for (const entryDir of String(env.PATH ?? "").split(path.delimiter).filter(Boolean)) {
    for (const name of pathBinaryNames(platform)) {
      system.push(path.join(entryDir, name));
    }
  }
  system.push(...systemInstallCandidates(platform));

  const tryCandidates = async (candidates, source) => {
    for (const candidate of dedupeCandidates(candidates)) {
      if (!exists(candidate)) continue;
      let version = null;
      try {
        version = normalizeProbeVersion(await probe(candidate));
      } catch {
        version = null;
      }
      if (version) return { bin: candidate, source, version };
    }
    return null;
  };

  const bundledResult = await tryCandidates(bundled, "bundled");
  if (bundledResult) return report(bundledResult);

  const systemResult = await tryCandidates(system, "system");
  if (systemResult) return report(systemResult);

  const tried = [...bundled, ...system].filter((candidate) => exists(candidate));
  const reason = tried.length > 0
    ? `候选均无法执行 --version: ${tried.join(", ")}`
    : "随包组件与系统安装均不存在";
  return report({ bin: null, source: "none", version: null }, reason);
}
