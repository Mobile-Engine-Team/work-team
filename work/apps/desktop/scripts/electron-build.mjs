import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import { verifyCmitBrowser } from "./cmit-browser-runtime.mjs";
import { prepareSkillConfigResources, sanitizePackagedRuntimeEnv } from "./skill-config-packaging.mjs";
import { PACKAGE_TYPE_BY_PLATFORM } from "../electron/update/package-type.mjs";
import { removePythonBytecodeCaches } from "./python-sidecar-dependencies.mjs";
import { resolveBuildTarget } from "./build-target.mjs";
import { MATERIALIZED_WORKSPACE_PACKAGES, findMissingWorkspaceRuntimeDeps } from "./workspace-runtime-deps.mjs";
import { minifyJsTree, minifyServerDist } from "./minify-server.mjs";
import { obfuscateJsTree } from "./obfuscate-js-tree.mjs";
import { resolveObfuscateConfig } from "./obfuscate-config.mjs";
import { materializeLinuxPreinstall, materializeLinuxPreremove } from "./linux-preinstall.mjs";

const { readDesktopEnvFile, resolvePackagedDesktopEnvFile } = createRequire(import.meta.url)("./desktop-env-file.cjs");
const { resolveAppIdentity, installerEnvNsh } = createRequire(import.meta.url)("../electron/app-identity.cjs");
const buildTarget = resolveBuildTarget(process.argv.slice(2));

function fail(message) {
  console.error(`[build] ${message}`);
  process.exit(1);
}

/** 目录树里最新的文件 mtime，用于 staging 新鲜度校验。 */
function latestMtimeMs(dir) {
  let latest = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      latest = Math.max(latest, latestMtimeMs(path));
    } else if (entry.isFile()) {
      latest = Math.max(latest, statSync(path).mtimeMs);
    }
  }
  return latest;
}

/** pnpm symlinks workspace packages into apps/desktop/node_modules. electron-builder
 *  refuses paths outside apps/desktop when packing the asar ("must be under
 *  apps/desktop"). Replace the symlink with a real copy of the package's publish
 *  set (package.json `files` + package.json itself) so AGENTS.md and other repo-only
 *  files never enter the installer. */
function materializeWorkspacePackage(pkgSrc, pkgDest) {
  let destStat = null;
  try {
    destStat = lstatSync(pkgDest);
  } catch {
    /* missing — nothing to remove */
  }
  if (destStat?.isSymbolicLink()) unlinkSync(pkgDest);
  else if (destStat) rmSync(pkgDest, { recursive: true, force: true });
  mkdirSync(pkgDest, { recursive: true });

  const manifest = JSON.parse(readFileSync(resolve(pkgSrc, "package.json"), "utf8"));
  const publishFiles = [...new Set([...(manifest.files ?? []), "package.json"])];
  for (const fileName of publishFiles) {
    const srcPath = resolve(pkgSrc, fileName);
    if (!existsSync(srcPath)) continue;
    const destPath = resolve(pkgDest, fileName);
    if (lstatSync(srcPath).isDirectory()) cpSync(srcPath, destPath, { recursive: true });
    else copyFileSync(srcPath, destPath);
  }
}

/** Electron 内嵌 server（runtime.mjs → dist/embedded.js）在打包态通过 Node 裸 import
 *  解析依赖：walk-up 到 app.asar 根下的 apps/desktop/node_modules，不会单独装
 *  server/node_modules。因此 openwork-server 里「启动链上会 import 到的」prod 依赖必须
 *  出现在 @mobilework/desktop 的 dependencies 里，或在 mobilecoder-plugins 的 bun build
 *  产物里内联。漏掉会在安装包启动时报 ERR_MODULE_NOT_FOUND（如 node-cron、
 *  @openwork/maf-shield —— 后者曾被下面的 `@openwork/` 前缀豁免整体放过）。
 *  workspace 包（@openwork/*）走同一条规则：列进 dependencies 后，由构建校验前的
 *  materializeWorkspacePackage 把 pnpm 符号链接物化成实体目录，再由
 *  electron-builder.yml 的 node_modules/@openwork/* glob 打进 asar。 */
function assertEmbeddedServerRuntimeDeps(desktopRoot, serverPackageJsonPath) {
  const serverPkg = JSON.parse(readFileSync(serverPackageJsonPath, "utf8"));
  const desktopPkg = JSON.parse(readFileSync(resolve(desktopRoot, "package.json"), "utf8"));
  const desktopDepNames = new Set([
    ...Object.keys(desktopPkg.dependencies ?? {}),
    ...Object.keys(desktopPkg.optionalDependencies ?? {}),
  ]);
  /** 已由 bun build 打进 dist/mobilecoder-plugins/*.js，不走 asar node_modules。
   *  注意「打进插件产物」不等于「server.js 启动链不需要」：同一个包可能两头都要
   *  （如 @openwork/maf-shield 既被插件内联，又被 dist/server.js 裸 import），
   *  这种情况仍必须列进 @mobilework/desktop 的 dependencies。 */
  const bundledInOpencodePlugins = new Set([
    "@devtheops/opencode-plugin-otel",
    "cfb",
    "fflate",
    "mammoth",
    "pdfjs-dist",
    "word-extractor",
    "xlsx",
  ]);
  const missing = Object.keys(serverPkg.dependencies ?? {}).filter((dep) => {
    if (desktopDepNames.has(dep)) return false;
    if (bundledInOpencodePlugins.has(dep)) return false;
    return true;
  });
  if (missing.length > 0) {
    fail(
      `Embedded server deps missing from @mobilework/desktop package.json: ${missing.join(", ")}. `
        + "Add them to apps/desktop/package.json so electron-builder bundles node_modules.",
    );
  }
}

/** 打包必需的运行时配置项。CMCC_BASE 是所有内网地址（模型网关 / 资产平台 / 门户 /
 *  上报）的唯一来源，缺了它包就是残的；OIDC_* 缺了登录直接不可用。 */
const REQUIRED_RUNTIME_ENV_KEYS = [
  "CMCC_BASE",
  "MOBILEWORK_ENV_NAME",
  "OIDC_BASE_URL",
  "OIDC_CLIENT_ID",
];

function assertRuntimeEnvUsable(demoEnv) {
  // 校验与拷贝必须读同一个文件：demoEnv.path 来自打包 resolver，若这里走 dev
  // resolver，存在 .env.<env>.local 时会校验个人覆盖、却拷贝仓库基线。
  const values = readDesktopEnvFile(demoEnv.path);
  const missing = REQUIRED_RUNTIME_ENV_KEYS.filter((key) => !values[key]);
  if (missing.length > 0) {
    fail(`${demoEnv.path} 缺少必填项：${missing.join(", ")}（空值等同缺失）。补全后重新打包。`);
  }
  if (values.MOBILEWORK_ENV_NAME.trim().toLowerCase() !== demoEnv.env) {
    fail(
      `${demoEnv.path} 的 MOBILEWORK_ENV_NAME="${values.MOBILEWORK_ENV_NAME}"`
      + ` 与构建环境 ${demoEnv.env} 不一致。`,
    );
  }
  // 绝对 http(s) URL 才能取出 origin；写成 `10.0.0.1:9070` 这类会在运行时静默失效。
  for (const key of ["CMCC_BASE", "OIDC_BASE_URL"]) {
    let origin = null;
    try {
      const url = new URL(values[key]);
      if (url.protocol === "http:" || url.protocol === "https:") origin = url.origin;
    } catch {
      origin = null;
    }
    if (!origin || origin === "null") {
      fail(`${demoEnv.path} 的 ${key}="${values[key]}" 不是合法的绝对 http(s) 地址（需带 http:// 前缀）。`);
    }
  }
}

const __dirname = dirname(fileURLToPath(import.meta.url));
const desktopRoot = resolve(__dirname, "..");
const repoRoot = resolve(desktopRoot, "../..");
const electronSidecarDir = resolve(desktopRoot, "resources", "sidecars");
const electronSidecarArchiveDir = resolve(desktopRoot, "resources", "sidecar-archives");
const electronResourceArchiveDir = resolve(desktopRoot, "resources", "resource-archives");
const electronHelperDir = resolve(desktopRoot, "resources", "helpers");
const electronRoot = resolve(desktopRoot, "electron");
const packagedServerRoot = resolve(desktopRoot, "server");
const electronStagingDir = resolve(desktopRoot, ".electron-dist");
const electronStampPath = resolve(desktopRoot, ".electron-dist.stamp");
// 任何失败都不能留下上一次的 stamp/staging；提前清掉，避免 builder 接受旧产物。
rmSync(electronStampPath, { force: true });
const buildInfoPath = resolve(desktopRoot, "resources", "build-info.json");
const packagedDemoEnvDest = resolve(desktopRoot, "resources", ".env.demo.local");

// `package:electron` runs `build-stamp` first (real Build ID + git tag), then
// `build:electron --keep-build-info`, so this script must NOT clobber a
// build-stamp-produced build-info.json. A raw `build:electron` (dev / renderer
// build) has no stamp, so we always write a fresh fallback there — never a stale
// one — guaranteeing electron-builder's extraResources entry never dangles.
const keepBuildInfo = process.argv.includes("--keep-build-info");
// 打包路径（package:electron）传入，要求运行时配置齐全；dev 构建不传，缺配置只 warn。
const strictEnv = process.argv.includes("--strict-env");

const pnpmCmd = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
const nodeCmd = process.execPath;

function gitOut(gitArgs) {
  try {
    return execFileSync("git", gitArgs, { cwd: repoRoot, encoding: "utf8" }).trim();
  } catch {
    return "";
  }
}

// Fallback build-info: enough for the settings "版本信息" card to show a real
// Build ID even for un-stamped dev builds. tagName stays null (no tag was cut).
function writeFallbackBuildInfo() {
  const version = JSON.parse(readFileSync(resolve(desktopRoot, "package.json"), "utf8")).version ?? "0.0.0";
  let productVersion = null;
  let releaseSequence = null;
  try {
    const constants = JSON.parse(readFileSync(resolve(repoRoot, "constants.json"), "utf8"));
    productVersion = constants.productVersion?.trim() || null;
    releaseSequence = constants.mobileworkVersion?.releaseSequence ?? null;
  } catch {
    productVersion = null;
  }
  const shaFull = gitOut(["rev-parse", "HEAD"]);
  const shortSha = gitOut(["rev-parse", "--short", "HEAD"]) || "unknown";
  const dirty = Boolean(gitOut(["status", "--porcelain"]));
  const displayVersion = productVersion ?? version;
  const info = {
    productVersion,
    version,
    releaseSequence,
    gitSha: shortSha,
    gitShaFull: shaFull || null,
    buildEpoch: String(Date.now()),
    buildId: `${displayVersion}+${shortSha}`,
    tagName: null,
    dirty,
    os: process.platform,
    arch: process.arch,
    source: "electron-build",
    // env MOBILEWORK_DISABLE_DEVTOOLS → 运行时 electron/main.mjs isDevToolsDisabled 据此禁用 DevTools。
    disableDevTools:
      process.env.MOBILEWORK_DISABLE_DEVTOOLS === "1" || process.env.MOBILEWORK_DISABLE_DEVTOOLS === "true",
    // env MOBILEWORK_PRESET_MODEL → 运行时 electron/main.mjs isPresetModelEnabled 据此预置模型。
    presetModel:
      process.env.MOBILEWORK_PRESET_MODEL === "1" || process.env.MOBILEWORK_PRESET_MODEL === "true",
    // 由 CI 参数 enable_cdp 经 env MOBILEWORK_ENABLE_CDP 传入。**仅诊断包使用**:
    // 打包版据此允许开启裸 Electron CDP(运行时 main.mjs isPackagedCdpAllowed)。
    // 常规发布包必须为 false —— 裸 CDP 连上即可在用户机器执行任意代码。
    packagedCdpAllowed:
      process.env.MOBILEWORK_ENABLE_CDP === "1" || process.env.MOBILEWORK_ENABLE_CDP === "true",
  };
  mkdirSync(dirname(buildInfoPath), { recursive: true });
  writeFileSync(buildInfoPath, JSON.stringify(info, null, 2) + "\n", "utf8");
}

function needsShell(command) {
  return process.platform === "win32" && /\.(cmd|bat)$/i.test(command);
}

function run(command, args, cwd, env) {
  const result = spawnSync(command, args, {
    cwd,
    stdio: "inherit",
    shell: needsShell(command),
    env: env ? { ...process.env, ...env } : process.env,
  });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

// 换行符检查不在打包入口阻断：检出环境的 core.autocrlf 会把整棵树转成 CRLF，
// 在共用仓库里由构建脚本强制这个口径会挡住其他人的流水线。
// 需要自查时手动跑 apps/desktop/scripts/check-lf.mjs（支持 --fix / --staged / --json）。
// 已知风险：deb/rpm 的 preinst / postrm 由 build/ 下的脚本生成，脚本带 CRLF 会让包内首行
// 变成 `#!/bin/bash\r`，dpkg 找不到解释器，表现为安装看似成功、升级与卸载失败。

// Ensure a build-info.json exists for electron-builder's extraResources. Keep a
// build-stamp-produced one (package:electron); otherwise write a fresh fallback.
if (!(keepBuildInfo && existsSync(buildInfoPath))) {
  writeFallbackBuildInfo();
}

// Validate reused metadata before changing any packaged resources.
JSON.parse(readFileSync(buildInfoPath, "utf8"));

// Bundle the OIDC/runtime config into the packaged app's resources so end users do
// not need to create it after installation. 源文件按 MOBILEWORK_ENV（prod|uat，缺省
// uat）从仓库受控基线挑选（scripts/desktop-env-file.cjs 的打包 resolver，不读
// .env.<env>.local 个人覆盖），包内文件名固定 .env.demo.local。
//
// `--strict-env`（package:electron 传）时缺配置直接失败：所有内网地址都由 CMCC_BASE
// 派生，缺了它的安装包会「模型列表为空 + 资产库报错」，出厂前就该拦住，而不是等
// 用户装上才发现。纯 dev 的 build:electron 仍只 warn。
{
  // MOBILEWORK_ENV 拼错(sit/test/…)必须当场报错：默默回落缺省会打出连错环境的包。
  let demoEnv;
  try {
    // 打包 resolver：只认仓库受控基线，个人覆盖 .env.<env>.local 不进安装包。
    demoEnv = resolvePackagedDesktopEnvFile();
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
  if (demoEnv.path) {
    // 先校验再拷贝：校验不过就直接退出，不在 resources/ 里留下一份坏配置。
    if (strictEnv) assertRuntimeEnvUsable(demoEnv);
    writeFileSync(packagedDemoEnvDest, sanitizePackagedRuntimeEnv(readFileSync(demoEnv.path, "utf8")), "utf8");
    console.log(`[build] runtime env (${demoEnv.env}) <- ${demoEnv.path}`);
  } else if (strictEnv) {
    fail(
      `未找到 ${demoEnv.env} 环境的 env 文件。试过：\n  ${demoEnv.candidates.join("\n  ")}\n`
      + `补上该文件后重新打包（切环境用 MOBILEWORK_ENV=prod|uat）。`,
    );
  } else {
    // 缺文件不阻断 dev 构建（clean checkout / 无配置的机器照旧能构建，只是不带配置）。
    console.warn(
      `[build] 未找到 ${demoEnv.env} 环境的 env 文件（试过：${demoEnv.candidates.join(", ")}）——包内不带运行时配置`,
    );
    rmSync(packagedDemoEnvDest, { force: true });
  }

  // 搜索凭据只从云端获取，清除旧构建残留的搜索配置。
  rmSync(resolve(desktopRoot, "resources", "mobilework-search.config.json"), { force: true });
  await prepareSkillConfigResources({ desktopRoot });
  console.log("[build] Skill config: cloud only");

  // NSIS 安装脚本（build/installer.nsh:48）会 !include 这个文件；build:electron
  // 与 package:electron 都必须先物化，v* tag 的 Release App 工作流直接调 electron-builder。
  const packagingIdentity = resolveAppIdentity({ buildEnv: demoEnv.env });
  writeFileSync(
    resolve(desktopRoot, "build", "installer-env.nsh"),
    installerEnvNsh(packagingIdentity),
    "utf8",
  );

  // Linux 安装钩子按环境物化：fpm 的 --before-install 是原始参数透传，不走
  // electron-builder 的模板替换，路径必须在构建期写死（详见 linux-preinstall.mjs）。
  // 放在这里是因为灵畿等入口不经 electron-builder-run.mjs，残留的生成脚本会把旧路径打进包。
  materializeLinuxPreinstall(desktopRoot, packagingIdentity);
  materializeLinuxPreremove(desktopRoot, packagingIdentity);

  // 按环境物化「应用包图标」三件套到固定路径 resources/icons/app/。
  // electron-builder.yml 的 mac|win|linux.icon 只认这个路径，环境差异只体现在这里挑
  // 哪份源文件 —— 与 .env.demo.local 完全同一套路数。
  //
  // 为什么不用 electron-builder 的 `--config.<platform>.icon` 命令行覆盖：实测那条路
  // 在 CI 上会被静默忽略（同机制的既有 --config.version / --config.buildVersion 也一样
  // 从未生效，安装包名和 Info.plist 一直是 package.json 的版本号），结果是 uat 包带着
  // 正式版图标发出去。物化成文件后不经过 electron-builder 的配置合并，无从静默失败。
  {
    const iconsDir = resolve(desktopRoot, "resources", "icons");
    // prod 用顶层正式版三件套；其余环境用 icons/<env>/（文件名与顶层一一对应）。
    const iconSrcDir = demoEnv.env === "prod" ? iconsDir : resolve(iconsDir, demoEnv.env);
    const iconDestDir = resolve(iconsDir, "app");
    mkdirSync(iconDestDir, { recursive: true });
    for (const iconName of ["icon.icns", "icon.png", "icon.ico"]) {
      const iconSrc = resolve(iconSrcDir, iconName);
      if (!existsSync(iconSrc)) {
        // 缺图标就停：静默回落会打出「看着像生产、其实连测试环境」的包。
        fail(
          `缺少 ${demoEnv.env} 环境的应用图标 ${iconSrc}。\n`
          + `  生成命令：node apps/desktop/scripts/build-app-icons.mjs`
          + `（详见 apps/desktop/resources/icons/README.md）`,
        );
      }
      copyFileSync(iconSrc, resolve(iconDestDir, iconName));
    }
    console.log(`[build] app icons (${demoEnv.env}) <- ${iconSrcDir}`);
  }

  // build-info.json 回填「只有本平台/本环境构建 job 才知道」的字段。CI 上 stamp job
  // 在固定 ubuntu 主机产出后由各平台 job 下载复用：os/arch 是 stamp 主机的值、
  // appCode 按无 MOBILEWORK_ENV 解析（恒 prod），必须在这里按本 job 平台/环境纠正，
  // 否则运行时 update identity（打包态读 build-info）会把 mac/win 包认成 linux/x64、
  // uat 包认成 prod appCode，check-update 的 osPlatform/osArch 全错。
  // packageType：mac→dmg、win→exe 打包期即可确定并回填；linux 同一次构建产
  // AppImage/deb/rpm 三种包且共享同一份 build-info，包型只能运行时探测
  // （electron/update/package-type.mjs），故 linux 不写该字段。
  // build-stamp 不认识环境，所以 buildEnv 也在这里回填（原有职责，保持不变）。
  try {
    const info = JSON.parse(readFileSync(buildInfoPath, "utf8"));
    info.buildEnv = demoEnv.env;
    info.os = process.platform;
    info.arch = process.arch;
    info.appCode = resolveAppIdentity({ buildEnv: demoEnv.env }).packageName;
    const fixedPackageType = PACKAGE_TYPE_BY_PLATFORM[process.platform];
    if (fixedPackageType) info.packageType = fixedPackageType;
    else delete info.packageType;
    writeFileSync(buildInfoPath, JSON.stringify(info, null, 2) + "\n", "utf8");
  } catch (error) {
    fail(
      `回填 build-info.json 失败：${error?.message ?? error}。` +
        `缺 buildEnv 的包会在运行时整份回落 prod identity，禁止出厂。`,
    );
  }
}

run(nodeCmd, [resolve(__dirname, "prepare-mobile-coder.mjs")], desktopRoot);
const sidecarPrepareArgs = [resolve(__dirname, "prepare-sidecar.mjs"), "--outdir", electronSidecarDir];
// 默认 --force（CI / 普通 build:electron）。仅 package-windows-oneclick 等显式设
// MOBILEWORK_REUSE_SIDECARS=1 时复用 resources/sidecars（与 pnpm prepare:sidecar 一致）。
if (process.env.MOBILEWORK_SIDECAR_FORCE_BUILD === "1" || process.env.MOBILEWORK_REUSE_SIDECARS !== "1") {
  sidecarPrepareArgs.push("--force");
}
run(nodeCmd, sidecarPrepareArgs, desktopRoot);
// 归档前确认预装版本、依赖和可迁移启动器，防止复用缺包或过期的 Python。
verifyCmitBrowser({ pythonDir: resolve(electronSidecarDir, "python") });
// Python 字节码缓存（__pycache__/*.pyc）是构建期中间物，运行时在用户目录重建，清掉只减体积。
run(nodeCmd, [resolve(__dirname, "trim-python-cache.mjs"), "--dir", resolve(desktopRoot, "resources", "sidecars", "python")], desktopRoot);

// bundled Python 被构建期调用会留下 __pycache__（白占体积、破坏 macOS 签名封印），
// 运行期由 PYTHONPYCACHEPREFIX 重建，故归档与打包前清掉。
const pycacheMB = removePythonBytecodeCaches([electronSidecarDir, resolve(desktopRoot, "resources", "script")]);
if (pycacheMB > 0) console.log(`[electron-build] removed __pycache__: ${pycacheMB.toFixed(1)} MB`);
// 生成归档前先清空归档目录：换过压缩格式后旧格式（例如 tar.gz）残留会与新的 7z 同时进包，
// 体积异常增大。清空是幂等的，且在归档生成之前执行，不影响归档内容。
for (const archiveDir of [electronSidecarArchiveDir, electronResourceArchiveDir]) {
  if (!archiveDir || !existsSync(archiveDir)) continue;
  for (const entry of readdirSync(archiveDir)) {
    rmSync(join(archiveDir, entry), { recursive: true, force: true });
  }
  console.log(`[build] 已清空归档目录 ${archiveDir}`);
}// Linux 的 deb/rpm 走「压缩包 + 安装期解压」，归档格式在这里缺省钉成 7z（同内容下比 tar.gz 小）。
// 只补缺省值：显式 MOBILEWORK_ARCHIVE_FORMAT（例如 tar.gz）不覆盖 —— 那是排障与回退通道。
// AppImage 仍走散文件，不受这里影响。
if (buildTarget.platform === "linux") {
  const requestedFormat = process.env.MOBILEWORK_ARCHIVE_FORMAT?.trim();
  if (requestedFormat) {
    console.log(`[build] linux 归档格式沿用 MOBILEWORK_ARCHIVE_FORMAT=${requestedFormat}`);
  } else {
    process.env.MOBILEWORK_ARCHIVE_FORMAT = "7z";
    console.log("[build] linux 归档格式缺省钉为 7z（覆盖用 MOBILEWORK_ARCHIVE_FORMAT）");
  }
}
// 三平台统一产出 sidecar 压缩包：mac 的 extraResources 同样收 sidecar-archives（大件走归档 +
// 首启解压到用户 components/，macOS 签名后不能再改 .app 内结构），因此不能按平台裁剪这一步。
run(
  nodeCmd,
  [resolve(__dirname, "prepare-sidecar-archives.mjs"), "--outdir", electronSidecarArchiveDir],
  desktopRoot,
);
run(nodeCmd, [resolve(__dirname, "prepare-computer-use-helper.mjs"), "--force", "--outdir", electronHelperDir], desktopRoot);
// 原生依赖预置已随 prepare-mobile-coder.mjs 从本次引擎原包生成。
// 插件与预设资源使用同一套归档流程。
run(
  nodeCmd,
  [resolve(__dirname, "prepare-resource-archives.mjs"), "--outdir", electronResourceArchiveDir, "--platform", buildTarget.platform, "--arch", buildTarget.arch],
  desktopRoot,
);
// Build the server TS → JS so Electron can import it in-process.
run(pnpmCmd, ["--filter", "openwork-server", "build"], repoRoot);
// MOBILEWORK_ELECTRON_BUILD tells Vite to emit relative asset paths so
// index.html resolves /assets/* correctly when loaded via file:// from
// inside the packaged .app bundle.
run(pnpmCmd, ["--filter", "@mobilework/app", "build"], repoRoot, {
  MOBILEWORK_ELECTRON_BUILD: "1",
});
// Copy constants.json next to server dist so the packaged asar can resolve it.
// Also patch the compiled import path so it works from both dev and packaged layouts.
const serverDistDir = resolve(repoRoot, "apps", "server", "dist");
const constantsSrc = resolve(repoRoot, "constants.json");
copyFileSync(constantsSrc, resolve(serverDistDir, "constants.json"));
// server/dist is flat (apps/server/src/*.ts → dist/*.js), so every module's import
// of the repo-root constants.json compiles to the same `../../../constants.json`,
// which does NOT resolve in the packaged asar. Patch EVERY dist module (not just
// server.js) to `./constants.json` — a module missing this patch throws
// ERR_MODULE_NOT_FOUND at import and crashes the embedded server on startup.
for (const fileName of readdirSync(serverDistDir).filter((name) => name.endsWith(".js"))) {
  const jsPath = resolve(serverDistDir, fileName);
  const src = readFileSync(jsPath, "utf8");
  const patched = src.replace(
    /from\s+["']\.\.\/\.\.\/\.\.\/constants\.json["']/g,
    'from "./constants.json"',
  );
  if (patched !== src) {
    writeFileSync(jsPath, patched, "utf8");
  }
}
rmSync(packagedServerRoot, { recursive: true, force: true });
cpSync(serverDistDir, resolve(packagedServerRoot, "dist"), { recursive: true });
copyFileSync(resolve(repoRoot, "apps", "server", "package.json"), resolve(packagedServerRoot, "package.json"));

// 先验证并物化工作区依赖，再检查打包副本；此前构建留下的实体目录也必须更新。
// 物化目录不携带自己的 node_modules，第三方运行时依赖必须由桌面包提供。
{
  const desktopPkg = JSON.parse(readFileSync(resolve(desktopRoot, "package.json"), "utf8"));
  const missing = findMissingWorkspaceRuntimeDeps({
    desktopDependencies: desktopPkg.dependencies ?? {},
    packages: MATERIALIZED_WORKSPACE_PACKAGES.map(({ dir }) =>
      JSON.parse(readFileSync(resolve(repoRoot, "packages", dir, "package.json"), "utf8")),
    ),
  });
  if (missing.length > 0) {
    fail(
      `Runtime deps of bundled workspace packages missing from @mobilework/desktop package.json: ${missing
        .map(({ packageName, dependency }) => `${dependency} (needed by ${packageName})`)
        .join(", ")}. Add them to apps/desktop/package.json so electron-builder bundles node_modules.`,
    );
  }
}
for (const { scope, name, dir } of MATERIALIZED_WORKSPACE_PACKAGES) {
  materializeWorkspacePackage(
    resolve(repoRoot, "packages", dir),
    resolve(desktopRoot, "node_modules", scope, name),
  );
}

// 混淆（on）：只处理打包副本；apps/server/dist 保持明文，供 dev、bun test 与 verify:node-runtime 使用。
const obfuscate = resolveObfuscateConfig();
if (obfuscate.level !== "off") {
  try {
    const result = minifyServerDist(resolve(packagedServerRoot, "dist"));
    const mb = (bytes) => (bytes / 1024 / 1024).toFixed(1);
    console.log(
      `[build] server minify: ${result.files} files, ${mb(result.bytesBefore)} MB -> ${mb(result.bytesAfter)} MB`,
    );
    const pluginResult = minifyJsTree(resolve(packagedServerRoot, "dist", "mobilecoder-plugins"), {
      extensions: [".js"],
      skip: (relativePath) => relativePath.endsWith(".test.js"),
    });
    console.log(
      `[build] opencode plugins minify: ${pluginResult.files} files, `
        + `${mb(pluginResult.bytesBefore)} MB -> ${mb(pluginResult.bytesAfter)} MB`,
    );
    if (obfuscate.enabled) {
      const obfuscated = obfuscateJsTree(resolve(packagedServerRoot, "dist"), {
        extensions: [".js"],
        skip: (relativePath) => relativePath.includes("mobilecoder-plugins/")
          || relativePath.endsWith("service/prompt-enhancement-entry.js")
          || relativePath.endsWith(".test.js"),
      });
      console.log(
        `[build] server obfuscate: ${obfuscated.files} files, `
          + `${mb(obfuscated.bytesBefore)} MB -> ${mb(obfuscated.bytesAfter)} MB`,
      );
    }
  } catch (error) {
    fail(`server 混淆失败：${error instanceof Error ? error.message : String(error)}`);
  }

  // 压缩/混淆后的 server 副本必须能被 Node 加载；失败即打包失败，不拖到发版。
  console.log("[build] verify-node-runtime: 检查混淆后的 server 副本");
  run(
    nodeCmd,
    [
      resolve(repoRoot, "apps", "server", "script", "verify-node-runtime.mjs"),
      "--dist",
      resolve(packagedServerRoot, "dist"),
    ],
    repoRoot,
  );
}

// 主进程源码直接进包，不能原地压缩：复制到 staging，压缩后由 electron-builder
// 映射回 asar 的 electron/ 目录（见 electron-builder-run.mjs）。
if (obfuscate.level !== "off") {
  rmSync(electronStagingDir, { recursive: true, force: true });
  cpSync(electronRoot, electronStagingDir, {
    recursive: true,
    filter: (source) => !source.endsWith(".test.mjs") && !source.endsWith(".test.cjs"),
  });
  try {
    const result = minifyJsTree(electronStagingDir, {
      extensions: [".mjs", ".cjs"],
      skip: (relativePath) => relativePath.endsWith(".test.mjs") || relativePath.endsWith(".test.cjs"),
      formatFor: (relativePath) => (relativePath.endsWith(".cjs") ? "cjs" : "esm"),
    });
    const mb = (bytes) => (bytes / 1024 / 1024).toFixed(1);
    console.log(
      `[build] electron main minify: ${result.files} files, ${mb(result.bytesBefore)} MB -> ${mb(result.bytesAfter)} MB`,
    );
    if (obfuscate.enabled) {
      const obfuscated = obfuscateJsTree(electronStagingDir, {
        extensions: [".mjs", ".cjs"],
        skip: (relativePath) => relativePath.endsWith(".test.mjs")
          || relativePath.endsWith(".test.cjs"),
      });
      console.log(
        `[build] electron main obfuscate: ${obfuscated.files} files, `
          + `${mb(obfuscated.bytesBefore)} MB -> ${mb(obfuscated.bytesAfter)} MB`,
      );
    }
    writeFileSync(
      electronStampPath,
      JSON.stringify({
        level: obfuscate.level,
        builtAt: new Date().toISOString(),
        sourceMtimeMs: latestMtimeMs(electronRoot),
      }),
      "utf8",
    );
  } catch (error) {
    fail(`electron main 混淆失败：${error instanceof Error ? error.message : String(error)}`);
  }
} else {
  rmSync(electronStagingDir, { recursive: true, force: true });
}

assertEmbeddedServerRuntimeDeps(desktopRoot, resolve(repoRoot, "apps", "server", "package.json"));
for (const fileName of readdirSync(electronRoot).filter((name) => name.endsWith(".mjs")).sort()) {
  run(nodeCmd, ["--check", resolve(electronRoot, fileName)], repoRoot);
}
run(nodeCmd, [resolve(__dirname, "check-electron-bridge.mjs")], repoRoot);


process.stdout.write(
  `${JSON.stringify(
    {
      ok: true,
      renderer: "apps/app/dist",
      electronMain: "apps/desktop/electron/main.mjs",
      electronPreload: "apps/desktop/electron/preload.mjs",
    },
    null,
    2,
  )}\n`,
);
