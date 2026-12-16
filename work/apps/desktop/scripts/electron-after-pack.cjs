const fs = require("node:fs");
const path = require("node:path");
const { resolvePackagedDesktopEnvFile } = require("./desktop-env-file.cjs");

// 本钩子历史上还包含 sidecar 别名复制 / keep 裁剪 / macOS 嵌套签名，
// 但 targetTriple 拿字符串比对数值枚举的 context.arch，恒 null early-return，
// 全部是死代码（且 sidecarBases 里的 openwork-server / chrome-devtools-mcp 早已不再
// 产出二进制，修对类型反而会 throw）。各项职责的实际承担者：
//   - sidecar 别名（generic + triple 双名）→ prepare-sidecar.mjs 构建期直接写两份；
//   - 杂项裁剪 → electron-builder.yml 各平台 extraResources 的白名单 filter；
//   - macOS 嵌套 Mach-O 签名 → electron-builder/osx-sign 按内容嗅探全量签（公证全绿
//     而那段遍历从未运行，即实证）。

async function assertBundledCmitBrowser(sidecarsDir, platform = process.platform, archiveMode = platform === "win32", verifyRuntime) {
  const verify = verifyRuntime ?? (await import("./cmit-browser-runtime.mjs")).verifyCmitBrowser;
  let pythonDir = path.join(sidecarsDir, "python");
  let temporaryRoot;
  try {
    // 归档随包时校验用的是最终包内的归档；压缩格式随 MOBILEWORK_ARCHIVE_FORMAT（默认 7z），
    // 兼容旧的 tar.gz / xz 归档。
    if (archiveMode) {
      const archivesDir = path.join(sidecarsDir, "..", "sidecar-archives");
      const archive = ["python.7z", "python.tar.gz", "python.xz"]
        .map((name) => path.join(archivesDir, name))
        .find((candidate) => fs.existsSync(candidate));
      if (!archive) throw new Error(`Missing packaged Python archive under ${archivesDir}`);
      temporaryRoot = fs.mkdtempSync(path.join(__dirname, ".cmit-runtime-check-"));
      pythonDir = path.join(temporaryRoot, "python");
      fs.mkdirSync(pythonDir);
      const { extractArchiveSync } = await import("../electron/mobilework/archive-7z.mjs");
      // 格式按归档自身的扩展名判定：构建参数只决定产出哪种格式，判断解压方式要跟着文件走。
      const format = archive.endsWith(".7z") ? "7z" : archive.endsWith(".xz") ? "xz" : "tar.gz";
      extractArchiveSync(format, archive, pythonDir);
    }
    return await verify({ pythonDir, platform });
  } finally {
    if (temporaryRoot) fs.rmSync(temporaryRoot, { recursive: true, force: true });
  }
}

// 语言包裁剪：Electron 发行版带 55 个语言包（约 41 MB），产品面向中文场景，
// 只保留简中、繁中、英文三种，其余进包就是白占体积（约 40 MB）。
// electron-builder 的 files 过滤不作用于 Electron 发行目录，只能在打包后删，
// 因此在 afterPack 里做；两个平台的落点不同：Windows/Linux 是 locales/*.pak，
// macOS 是 Contents/Resources/*.lproj。
const KEPT_PAKS = new Set(["zh-CN.pak", "zh-TW.pak", "en-US.pak"]);
const KEPT_LPROJ = new Set(["zh_CN.lproj", "zh_TW.lproj", "en.lproj"]);

function pruneElectronLocales(context) {
  const candidates =
    context.electronPlatformName === "darwin"
      ? [path.join(resolveResourcesDir(context) ?? "", "")]
      : [path.join(context.appOutDir, "locales")];
  for (const dir of candidates) {
    if (!dir || !fs.existsSync(dir)) {
      console.log(`[after-pack] locales dir not found (${dir}) — skip pruning`);
      continue;
    }
    const kept = context.electronPlatformName === "darwin" ? KEPT_LPROJ : KEPT_PAKS;
    let removed = 0;
    let freed = 0;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() && !entry.isFile()) continue;
      if (kept.has(entry.name)) continue;
      const isLocale = context.electronPlatformName === "darwin" ? entry.name.endsWith(".lproj") : entry.name.endsWith(".pak");
      if (!isLocale) continue;
      const full = path.join(dir, entry.name);
      const size = entry.isFile() ? fs.statSync(full).size : directorySize(full);
      fs.rmSync(full, { recursive: true, force: true });
      removed += 1;
      freed += size;
    }
    console.log(
      `[after-pack] locales: 删除 ${removed} 项，释放 ${(freed / 1048576).toFixed(1)} MB（保留 ${[...kept].join("、")}）`,
    );
  }
}

function directorySize(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    total += entry.isDirectory() ? directorySize(full) : entry.isFile() ? fs.statSync(full).size : 0;
  }
  return total;
}

async function afterPack(context) {
  // 语言包裁剪：越早越好，后面的校验与产物生成都按裁完的树走。
  pruneElectronLocales(context);
  // 过滤本地 Skill 配置并校验最终资源，所有平台都执行。
  await stageDemoEnvFile(context);
  const resourcesDir = resolveResourcesDir(context);
  if (!resourcesDir) throw new Error("Packaged resources directory is missing");
  const { verifyPackagedSkillConfig } = await import("./skill-config-packaging.mjs");
  await verifyPackagedSkillConfig(resourcesDir);
  const platform = context.electronPlatformName;
  // 归档随包（sidecar-archives）时 Python 不以散目录存在，校验必须从归档取；
  // 三平台口径一致：看该平台 extraResources 是否收 sidecar-archives。
  const platformConfig = platform === "linux"
    ? context.packager.config.linux
    : platform === "darwin" ? context.packager.config.mac : context.packager.config.win;
  const archiveMode = platform === "win32"
    || platformConfig?.extraResources?.some((entry) => entry.to === "sidecar-archives") === true;
  await assertBundledCmitBrowser(path.join(resourcesDir, "sidecars"), platform, archiveMode);
  trimElectronFrameworkLocales(context);
}

// Electron 在 macOS 上把 Chromium 语言资源放在 Framework 内部
// （Frameworks/Electron Framework.framework/Versions/A/Resources/<locale>.lproj/locale.pak，
// 单个约 0.75 MB、共 55 个），electron-builder 的 electronLanguages 管不到这里。只留中英文，
// 其余在签名之前删掉（afterPack 早于 osx-sign，签名后删会破坏封印）。
const KEPT_ELECTRON_LOCALES = ["en", "zh_CN", "zh_TW"];

function trimElectronFrameworkLocales(context) {
  if (context.electronPlatformName !== "darwin") return;
  const entries = fs.existsSync(context.appOutDir) ? fs.readdirSync(context.appOutDir) : [];
  const appName = entries.find((entry) => entry.endsWith(".app"));
  if (!appName) return;
  const dir = path.join(
    context.appOutDir, appName, "Contents", "Frameworks",
    "Electron Framework.framework", "Versions", "A", "Resources",
  );
  if (!fs.existsSync(dir)) return;
  const keep = new Set(KEPT_ELECTRON_LOCALES);
  let removed = 0;
  let bytes = 0;
  for (const entry of fs.readdirSync(dir)) {
    if (!entry.endsWith(".lproj")) continue;
    if (keep.has(entry.slice(0, -".lproj".length))) continue;
    const full = path.join(dir, entry);
    bytes += directorySize(full);
    fs.rmSync(full, { recursive: true, force: true });
    removed += 1;
  }
  console.log(
    `[after-pack] trimmed Electron locales: -${removed} 个 / -${(bytes / 1048576).toFixed(1)} MB`,
  );
}

function directorySize(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) total += directorySize(full);
    else if (entry.isFile()) total += fs.statSync(full).size;
  }
  return total;
}

// MobileWork demo seam: 构建时按 MOBILEWORK_ENV（prod|uat，缺省 uat）从仓库受控基线
// 选出 apps/desktop/.env.<env>（见 scripts/desktop-env-file.cjs 的打包 resolver，不读
// .env.<env>.local 个人覆盖），拷进打包 resources/，
// 供运行时 loadDemoEnvFile() 读取（process.resourcesPath/.env.demo.local —— 包内
// 文件名不随环境变化）。都不存在 → ship nothing，clean/CI 构建照旧不带配置。
// Resolves resources/ from context.appOutDir directly so it does not depend on
// any sidecar resolution / early-returns.
function resolveResourcesDir(context) {
  if (context.electronPlatformName === "darwin") {
    const entries = fs.existsSync(context.appOutDir) ? fs.readdirSync(context.appOutDir) : [];
    const appName = entries.find((entry) => entry.endsWith(".app"));
    return appName ? path.join(context.appOutDir, appName, "Contents", "Resources") : null;
  }
  return path.join(context.appOutDir, "resources");
}

async function stageDemoEnvFile(context) {
  // 打包 resolver：只认仓库受控基线，个人覆盖 .env.<env>.local 不能被打进安装包。
  const resolved = resolvePackagedDesktopEnvFile();
  const source = resolved.path;
  if (!source) {
    console.log(
      `[after-pack] no ${resolved.env} env file at build root (tried: ${resolved.candidates
        .map((candidate) => path.basename(candidate))
        .join(", ")}) — not bundling a demo key`,
    );
    return;
  }
  const resourcesDir = resolveResourcesDir(context);
  if (!resourcesDir || !fs.existsSync(resourcesDir)) {
    console.warn(`[after-pack] resources dir not found (${resourcesDir}) — demo key not bundled`);
    return;
  }
  const dest = path.join(resourcesDir, ".env.demo.local");
  const { sanitizePackagedRuntimeEnv } = await import("./skill-config-packaging.mjs");
  fs.writeFileSync(dest, sanitizePackagedRuntimeEnv(fs.readFileSync(source, "utf8")), "utf8");
  console.log(`[after-pack] bundled demo env (${resolved.env}) ${source} -> ${dest}`);
}

module.exports = afterPack;
module.exports.default = afterPack;
module.exports.assertBundledCmitBrowser = assertBundledCmitBrowser;
