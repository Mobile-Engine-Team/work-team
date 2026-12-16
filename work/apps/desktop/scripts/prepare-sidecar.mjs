import { spawnSync } from "child_process";
import { createHash } from "crypto";
import {
  chmodSync,
  closeSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "fs";
import { basename, dirname, join, resolve } from "path";
import { tmpdir } from "os";
import { fileURLToPath } from "url";
import { copySidecarBinary } from "./sidecar-binary-copies.mjs";
import { readDirectory } from "./read-directory.mjs";
import { resolveTargetTriple } from "./target-triple.mjs";
import { selectSidecarVersionMetadata } from "./sidecar-version-metadata.mjs";
import {
  BUNDLED_PYTHON_PACKAGES,
  ensureBundledPythonPackages,
  removePythonBytecodeCaches,
  requirementSpecifier,
} from "./python-sidecar-dependencies.mjs";
import { ensureBundledCmitBrowser, pythonPackageContract } from "./cmit-browser-runtime.mjs";
import {
  curlDownloadToFile,
  downloadAndExtract,
  downloadWindowsX64Ripgrep,
  isUsableRipgrep,
  WINDOWS_X64_RIPGREP_PREBUILT,
} from "./ripgrep-sidecar.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const readArg = (name) => {
  const raw = process.argv.slice(2);
  const direct = raw.find((arg) => arg.startsWith(`${name}=`));
  if (direct) return direct.split("=")[1];
  const index = raw.indexOf(name);
  if (index >= 0 && raw[index + 1]) return raw[index + 1];
  return null;
};

const hasFlag = (name) => process.argv.slice(2).includes(name);
const forceBuild = hasFlag("--force") || process.env.MOBILEWORK_SIDECAR_FORCE_BUILD === "1";
const sidecarOverride = process.env.MOBILEWORK_SIDECAR_DIR?.trim() || readArg("--outdir");
const sidecarDir = sidecarOverride ? resolve(sidecarOverride) : join(__dirname, "..", "src-tauri", "sidecars");
const constantsPath = resolve(__dirname, "..", "..", "..", "constants.json");

import {
  LO_MANIFEST_NAME,
  LO_MARKER_NAME,
  evaluateLibreofficeReuse,
  loBuildManifest,
  loMarkerText,
  loScanTree,
  runLibreofficeReuseSelftest,
} from "./libreoffice-payload.mjs";

// 单测探针：MOBILEWORK_LO_REUSE_SELFTEST=1 时只跑 LibreOffice 复用判定，不进入
// 后面的 sidecar 下载流程（那部分会联网、耗时以分钟计）。判定与重建走的是构建
// 路径同一组函数，所以测试断言的是真实行为，不是复制出来的一份逻辑。
if (process.env.MOBILEWORK_LO_REUSE_SELFTEST === "1") {
  const result = runLibreofficeReuseSelftest();
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
}

const normalizeVersion = (value) => {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  if (raw.toLowerCase() === "latest") return null;
  return raw.startsWith("v") ? raw.slice(1) : raw;
};

// Target triple for native platform binaries
const resolvedTargetTriple = resolveTargetTriple();
const isWindowsTarget = process.platform === "win32" || resolvedTargetTriple?.includes("windows") === true;

const bunTarget = (() => {
  switch (resolvedTargetTriple) {
    case "aarch64-apple-darwin":
      return "bun-darwin-arm64";
    case "x86_64-apple-darwin":
      return "bun-darwin-x64-baseline";
    case "aarch64-unknown-linux-gnu":
      return "bun-linux-arm64";
    case "x86_64-unknown-linux-gnu":
      return "bun-linux-x64-baseline";
    // Windows baseline artifacts intermittently fail to extract in CI
    // with Bun 1.3.6. Use the stable x64 target here for now.
    case "x86_64-pc-windows-msvc":
      return "bun-windows-x64";
    case "aarch64-pc-windows-msvc":
      return "bun-windows-arm64";
    default:
      return null;
  }
})();

// openwork-server paths
const openworkServerBaseName = "openwork-server";
const openworkServerName = isWindowsTarget ? `${openworkServerBaseName}.exe` : openworkServerBaseName;
const openworkServerPath = join(sidecarDir, openworkServerName);
const openworkServerBuildName = bunTarget
  ? `${openworkServerBaseName}-${bunTarget}${bunTarget.includes("windows") ? ".exe" : ""}`
  : openworkServerName;
const openworkServerBuildPath = join(sidecarDir, openworkServerBuildName);
const openworkServerTargetTriple = resolvedTargetTriple;
const openworkServerTargetName = openworkServerTargetTriple
  ? `${openworkServerBaseName}-${openworkServerTargetTriple}${openworkServerTargetTriple.includes("windows") ? ".exe" : ""}`
  : null;
const openworkServerTargetPath = openworkServerTargetName ? join(sidecarDir, openworkServerTargetName) : null;

const openworkServerDir = resolve(__dirname, "..", "..", "server");

const resolveBuildScript = (dir) => {
  const scriptPath = resolve(dir, "script", "build.ts");
  if (existsSync(scriptPath)) return scriptPath;
  const scriptsPath = resolve(dir, "scripts", "build.ts");
  if (existsSync(scriptsPath)) return scriptsPath;
  return scriptPath;
};

const readHeader = (filePath, length = 256) => {
  const fd = openSync(filePath, "r");
  try {
    const buffer = Buffer.alloc(length);
    const bytesRead = readSync(fd, buffer, 0, length, 0);
    return buffer.subarray(0, bytesRead).toString("utf8");
  } finally {
    closeSync(fd);
  }
};

const isStubBinary = (filePath) => {
  try {
    const stat = statSync(filePath);
    if (!stat.isFile()) return true;
    if (stat.size < 1024) return true;
    const header = readHeader(filePath);
    if (header.startsWith("#!")) return true;
    if (header.includes("Sidecar missing") || header.includes("Bun is required")) return true;
  } catch {
    return true;
  }
  return false;
};


const readBinaryVersion = (filePath) => {
  try {
    const result = spawnSync(filePath, ["--version"], { encoding: "utf8" });
    if (result.status === 0 && result.stdout) return result.stdout.trim();
  } catch {
    // ignore
  }
  return null;
};

const sha256File = (filePath) => {
  const hash = createHash("sha256");
  hash.update(readFileSync(filePath));
  return hash.digest("hex");
};

const adHocSignDarwin = (filePath) => {
  if (process.platform !== "darwin" || !filePath || !existsSync(filePath)) return;
  const remove = spawnSync("codesign", ["--remove-signature", filePath], {
    encoding: "utf8",
  });
  if (remove.error && remove.error.code === "ENOENT") {
    throw new Error("codesign is required to prepare runnable macOS sidecars");
  }

  const sign = spawnSync("codesign", ["--force", "--sign", "-", filePath], {
    encoding: "utf8",
  });
  if (sign.error) {
    if (sign.error.code === "ENOENT") {
      throw new Error("codesign is required to prepare runnable macOS sidecars");
    }
    throw sign.error;
  }
  if (sign.status !== 0) {
    const stderr = sign.stderr?.trim();
    throw new Error(`Failed to codesign ${filePath}${stderr ? `: ${stderr}` : ""}`);
  }
};

const adHocSignDarwinSidecars = (paths) => {
  if (process.platform !== "darwin") return;
  for (const filePath of [...new Set(paths.filter(Boolean))]) {
    adHocSignDarwin(filePath);
  }
};

const parseChecksum = (content, assetName) => {
  const lines = content.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const [hash, name] = trimmed.split(/\s+/);
    if (name === assetName) return hash.toLowerCase();
    if (trimmed.endsWith(` ${assetName}`)) {
      return trimmed.split(/\s+/)[0]?.toLowerCase() ?? null;
    }
  }
  return null;
};

// openwork-server is no longer compiled as a sidecar binary — it runs
// in-process inside Electron via a direct import of the server library.
const didBuildOpenworkServer = false;

// Server binary copy/sign skipped — runs in-process.

adHocSignDarwinSidecars([
  // openwork-server runs in-process — no binary to sign.
]);

const openworkServerVersion = (() => {
  try {
    const raw = readFileSync(resolve(openworkServerDir, "package.json"), "utf8");
    return String(JSON.parse(raw).version ?? "").trim();
  } catch {
    return null;
  }
})();

// True when a Rust/cargo toolchain is available (needed to compile ripgrep from
// source). Absent → skip the build and try a prebuilt rg, so clean/CI builds
// without Rust still pass.
function cargoAvailable() {
  try {
    return spawnSync("cargo", ["--version"], { stdio: "ignore" }).status === 0;
  } catch {
    return false;
  }
}

// Environment for `cargo build` invocations. Rust crates pin a specific toolchain
// via rust-toolchain.toml (e.g. uv pins 1.95.0), which rustup fetches on demand.
// From China the default dist server (static.rust-lang.org) is slow/flaky, so we
// default RUSTUP_DIST_SERVER / RUSTUP_UPDATE_ROOT to the rsproxy.cn mirror — it
// serves the full dist tree (incl. version-pinned manifests like
// channel-rust-1.95.0.toml) at high speed. NOTE: the Tsinghua rustup mirror only
// mirrors rolling channels (404s on version-pinned manifests), and USTC has them
// but was measured ~1000x slower, so rsproxy is the default. Only set when the
// user hasn't already configured them, so a custom mirror / offline toolchain
// still wins. Override with RUSTUP_DIST_SERVER or MOBILEWORK_RUSTUP_MIRROR.
function cargoBuildEnv() {
  const rustupMirror = (process.env.MOBILEWORK_RUSTUP_MIRROR?.trim() || "https://rsproxy.cn").replace(/\/?$/, "");
  const env = { ...process.env };
  if (!env.RUSTUP_DIST_SERVER) env.RUSTUP_DIST_SERVER = rustupMirror;
  if (!env.RUSTUP_UPDATE_ROOT) env.RUSTUP_UPDATE_ROOT = `${rustupMirror}/rustup`;
  return env;
}

// ripgrep (rg) — engine grep/glob/ls/file-index and skill execution shell
// out to `rg`. the engine resolves it via `which("rg")` on PATH and, when absent,
// DOWNLOADS it from GitHub — which fails offline (the "Transport error … BurntSushi
// /ripgrep…zip" the user hit). We bundle `rg` as a sidecar so the engine finds it
// on PATH (runtime.mjs prepends sidecarDirs) and never downloads. Built from the
// Rust source (project/ripgrep) with cargo; falls back to a prebuilt rg when Rust
// is absent. No engine/env changes needed — PATH discovery is automatic.
{
  const rgName = isWindowsTarget ? "rg.exe" : "rg";
  const rgTarget = join(sidecarDir, rgName);
  const override = process.env.RIPGREP_BIN?.trim();
  const rgDir = process.env.RIPGREP_DIR?.trim() || resolve(__dirname, "..", "..", "..", "..", "ripgrep");
  const rgCargoToml = join(rgDir, "Cargo.toml");
  let source = override || join(rgDir, "target", "release", rgName);
  let prepared = false;

  if (existsSync(rgTarget) && !forceBuild) {
    if (isUsableRipgrep(rgTarget)) {
      console.log(`[prepare-sidecar] ripgrep already present -> ${rgTarget}`);
      prepared = true;
    } else {
      console.warn(`[prepare-sidecar] removing unusable ripgrep sidecar -> ${rgTarget}`);
      unlinkSync(rgTarget);
    }
  }

  if (!prepared && override && !isUsableRipgrep(override)) {
    throw new Error(`[prepare-sidecar] RIPGREP_BIN is not an executable ripgrep binary: ${override}`);
  }

  if (!prepared && !override && existsSync(rgCargoToml)) {
    if (cargoAvailable()) {
      const out = join(rgDir, "target", "release", rgName);
      try {
        // Host-target release build (matches wl/dolt's host-arch convention).
        const res = spawnSync("cargo", ["build", "--release", "--bin", "rg"], {
          cwd: rgDir,
          env: cargoBuildEnv(),
          stdio: "inherit",
        });
        if (res.status === 0 && existsSync(out)) {
          source = out;
          console.log(`[prepare-sidecar] built ripgrep -> ${out}`);
        } else {
          console.warn(
            `[prepare-sidecar] 'cargo build' for ripgrep failed (status ${res.status ?? res.error}); falling back to prebuilt`,
          );
        }
      } catch (error) {
        console.warn(`[prepare-sidecar] 'cargo build' for ripgrep errored: ${error}; falling back to prebuilt`);
      }
    } else {
      console.warn("[prepare-sidecar] Rust/cargo toolchain not found — skipping ripgrep compile, trying prebuilt");
    }
  } else if (!prepared && !override) {
    console.log(`[prepare-sidecar] no ripgrep source at ${rgDir} — skipping ripgrep compile`);
  }

  // Stage the built (or prebuilt) binary into the sidecar dir.
  if (!prepared && existsSync(source) && isUsableRipgrep(source)) {
    try {
      mkdirSync(sidecarDir, { recursive: true });
      if (resolve(source) !== resolve(rgTarget)) copyFileSync(source, rgTarget);
      if (!isWindowsTarget) {
        try {
          chmodSync(rgTarget, 0o755);
        } catch {
          // non-fatal on filesystems that ignore chmod
        }
      }
      if (!isUsableRipgrep(rgTarget)) {
        throw new Error(`${rgTarget} failed the ripgrep --version probe`);
      }
      console.log(`[prepare-sidecar] bundled ripgrep -> ${rgTarget}`);
      prepared = true;
    } catch (error) {
      throw new Error(`[prepare-sidecar] failed to stage ${rgName}: ${error}`);
    }
  }

  if (!prepared && resolvedTargetTriple === "x86_64-pc-windows-msvc") {
    console.log(`[prepare-sidecar] downloading verified ripgrep ${WINDOWS_X64_RIPGREP_PREBUILT.version} for Windows x64`);
    prepared = downloadWindowsX64Ripgrep(rgTarget);
  }

  if (!prepared && resolvedTargetTriple === "x86_64-pc-windows-msvc") {
    throw new Error(
      `[prepare-sidecar] trusted ${rgName} is required by OpenCode skill discovery. `
        + "Set RIPGREP_BIN to a working official binary and retry.",
    );
  }

  if (!prepared) {
    console.warn(
      `[prepare-sidecar] ripgrep binary not found (${source}) — ${rgName} not bundled (engine will fall back to downloading rg)`,
    );
  }
}

// Python 3.13 runtime sidecar (uv + relocatable CPython + python/python3 shim).
// Skills shell out to bare `python`/`python3`; we bundle a python-build-standalone
// CPython so users need no system Python, plus `uv` for fast dep installs. The
// interpreter is pre-fetched OFFLINE here at build time (via the NJU mirror) and
// never downloaded at runtime (runtime.mjs sets UV_PYTHON_DOWNLOADS=never). Only
// third-party deps are fetched online at runtime, via the Tsinghua PyPI mirror.
{
  const PY_VERSION = process.env.MOBILEWORK_PY_VERSION?.trim() || "3.13.14";
  const PBS_TAG = process.env.MOBILEWORK_PBS_TAG?.trim() || "20260623";
  // CPython download source (python-build-standalone). NJU mirror by default;
  // structure is <mirror>/<tag>/<asset>. Overridable via UV_PYTHON_INSTALL_MIRROR.
  const pbsMirror = (
    process.env.UV_PYTHON_INSTALL_MIRROR?.trim() ||
    "https://mirror.nju.edu.cn/github-release/astral-sh/python-build-standalone/"
  ).replace(/\/?$/, "/");
  // uv is compiled from source (project/uv, a Cargo workspace) — same host-build
  // convention as ripgrep/wl/dolt. Override the source dir with UV_DIR, or point
  // UV_BIN at an already-built uv binary to skip compiling.
  const uvDir = process.env.UV_DIR?.trim() || resolve(__dirname, "..", "..", "..", "..", "uv");
  const triple = resolvedTargetTriple;

  if (!triple) {
    console.warn("[prepare-sidecar] no target triple — skipping python/uv sidecar");
  } else {
    const uvName = isWindowsTarget ? "uv.exe" : "uv";
    const uvTarget = join(sidecarDir, uvName);
    const pythonDir = join(sidecarDir, "python");
    const interpreter = isWindowsTarget ? join(pythonDir, "python.exe") : join(pythonDir, "bin", "python3");
    const pyMarker = join(pythonDir, ".mobilework-py-version");
    const packageContract = pythonPackageContract();
    const wantMarker = `${PY_VERSION}+${PBS_TAG}-${triple}-packages-${packageContract}`;

    mkdirSync(sidecarDir, { recursive: true });

    // ---- uv binary (compiled from source: project/uv) ----
    const uvOverride = process.env.UV_BIN?.trim();
    if (existsSync(uvTarget) && !forceBuild) {
      console.log(`[prepare-sidecar] uv already present -> ${uvTarget}`);
    } else {
      let uvSource = uvOverride || join(uvDir, "target", "release", uvName);
      if (!uvOverride && existsSync(join(uvDir, "Cargo.toml"))) {
        if (cargoAvailable()) {
          const out = join(uvDir, "target", "release", uvName);
          try {
            // Host-target release build (matches ripgrep/wl/dolt's host-arch convention).
            const res = spawnSync("cargo", ["build", "--release", "--bin", "uv"], {
              cwd: uvDir,
              env: cargoBuildEnv(),
              stdio: "inherit",
            });
            if (res.status === 0 && existsSync(out)) {
              uvSource = out;
              console.log(`[prepare-sidecar] built uv -> ${out}`);
            } else {
              console.warn(
                `[prepare-sidecar] 'cargo build' for uv failed (status ${res.status ?? res.error}); falling back to prebuilt`,
              );
            }
          } catch (error) {
            console.warn(`[prepare-sidecar] 'cargo build' for uv errored: ${error}; falling back to prebuilt`);
          }
        } else {
          console.warn("[prepare-sidecar] Rust/cargo toolchain not found — skipping uv compile, trying prebuilt");
        }
      } else if (!uvOverride) {
        console.log(`[prepare-sidecar] no uv source at ${uvDir} — skipping uv compile`);
      }

      // Stage the built (or prebuilt/override) binary into the sidecar dir.
      if (existsSync(uvSource)) {
        try {
          copyFileSync(uvSource, uvTarget);
          if (!isWindowsTarget) {
            try {
              chmodSync(uvTarget, 0o755);
            } catch {
              /* non-fatal */
            }
          }
          console.log(`[prepare-sidecar] bundled uv -> ${uvTarget}`);
        } catch (error) {
          console.warn(`[prepare-sidecar] failed to copy ${uvName}: ${error}`);
        }
      } else {
        console.warn(`[prepare-sidecar] uv binary not found (${uvSource}) — ${uvName} not bundled`);
      }
    }

    // ---- CPython interpreter (offline pre-fetch via mirror) ----
    const pythonOk = existsSync(interpreter) && existsSync(pyMarker) && readFileSync(pyMarker, "utf8").trim() === wantMarker;
    if (pythonOk) {
      console.log(`[prepare-sidecar] CPython already present (${wantMarker})`);
    } else {
      try {
        if (existsSync(pythonDir)) rmSync(pythonDir, { recursive: true, force: true });
        const pyAsset = `cpython-${PY_VERSION}+${PBS_TAG}-${triple}-install_only.tar.gz`;
        const pyUrl = `${pbsMirror}${PBS_TAG}/${pyAsset}`;
        const pyExtract = join(tmpdir(), `mw-cpython-${Date.now()}`);
        if (downloadAndExtract(pyUrl, pyExtract)) {
          // install_only tarball has a top-level `python/` dir.
          const extractedPython = join(pyExtract, "python");
          if (existsSync(extractedPython)) {
            // verbatimSymlinks: keep relative symlinks (e.g. bin/python3 ->
            // python3.13) as-is. Without it cpSync resolves them to ABSOLUTE paths
            // inside the temp extract dir, which is then rmSync'd → dangling links
            // that break electron-builder packaging on macOS/Linux.
            cpSync(extractedPython, pythonDir, { recursive: true, verbatimSymlinks: true });
            if (!isWindowsTarget) {
              try {
                chmodSync(interpreter, 0o755);
              } catch {
                /* non-fatal */
              }
            }
            console.log(`[prepare-sidecar] bundled CPython -> ${pythonDir} (${wantMarker})`);
          } else {
            console.warn(`[prepare-sidecar] extracted CPython 'python/' dir not found under ${pyExtract}`);
          }
        } else {
          console.warn(`[prepare-sidecar] CPython download/extract failed (${pyUrl}) — python not bundled`);
        }
        rmSync(pyExtract, { recursive: true, force: true });
      } catch (error) {
        console.warn(`[prepare-sidecar] CPython setup errored: ${error} — python not bundled`);
      }
    }

    // ---- bare python / python3 resolution ----
    // Windows: PATHEXT includes .CMD → write python.cmd/python3.cmd shims in the
    // sidecar root (+ copy .exe aliases) since the dir is `python\` and names
    // don't collide.
    // Unix: DO NOT write shims named `python`/`python3` in the sidecar root — that
    // collides with the CPython dir `sidecars/python/` (EISDIR). Instead rely on
    // runtime.mjs adding `python/bin` to PATH, and just ensure both `python` and
    // `python3` exist inside `python/bin` (python-build-standalone ships python3;
    // symlink `python` → `python3` if missing).
    if (existsSync(interpreter)) {
      try {
        if (isWindowsTarget) {
          const cmd = `@echo off\r\n"%~dp0python\\python.exe" %*\r\n`;
          writeFileSync(join(sidecarDir, "python.cmd"), cmd);
          writeFileSync(join(sidecarDir, "python3.cmd"), cmd);
          copyFileSync(interpreter, join(sidecarDir, "python.exe"));
          copyFileSync(interpreter, join(sidecarDir, "python3.exe"));
          // pip 也要 shim：python-build-standalone 的 Windows 包**不带 pip console script**
          // （`python\Scripts\` 实测只有一个 .empty 占位），所以不能像 unix 那样靠
          // 「把 pip 所在目录加进 PATH」—— 那个目录里根本没有 pip.exe。
          // 走 `python -m pip`：pip 作为**模块**是在的（打包脚本自己就用这条路，见
          // python-sidecar-dependencies.mjs），不依赖 console script 是否生成。
          const pipCmd = `@echo off\r\n"%~dp0python\\python.exe" -m pip %*\r\n`;
          writeFileSync(join(sidecarDir, "pip.cmd"), pipCmd);
          writeFileSync(join(sidecarDir, "pip3.cmd"), pipCmd);
          console.log("[prepare-sidecar] wrote python/python3/pip/pip3 shim(s)");
        } else {
          const pyBinDir = join(pythonDir, "bin");
          const pyAlias = join(pyBinDir, "python");
          if (!existsSync(pyAlias)) {
            // relative symlink so it stays valid after the dir is packaged/moved.
            symlinkSync("python3", pyAlias);
          }
          console.log("[prepare-sidecar] ensured python/python3 on python/bin");
        }
      } catch (error) {
        console.warn(`[prepare-sidecar] failed to set up python shim: ${error}`);
      }
    }

    // ---- build-time Python dependencies ----
    // The expert-manager validator imports PyYAML directly. Install its exact
    // wheel into the relocatable interpreter now so packaged apps never depend
    // on a developer's system Python or a runtime network request.
    if (!existsSync(interpreter)) {
      throw new Error(
        `[prepare-sidecar] bundled CPython is required for ${BUNDLED_PYTHON_PACKAGES.map(requirementSpecifier).join(", ")}`,
      );
    }
    rmSync(pyMarker, { force: true });
    const pythonDependencies = ensureBundledPythonPackages({
      pythonExecutable: interpreter,
      uvExecutable: existsSync(uvTarget) ? uvTarget : undefined,
    });
    console.log(
      `[prepare-sidecar] bundled Python requirements checked (${pythonDependencies.installed ? "installed" : "already present"}): ${BUNDLED_PYTHON_PACKAGES.map(requirementSpecifier).join(", ")}`,
    );
    const browserRuntime = ensureBundledCmitBrowser({ pythonDir, platform: isWindowsTarget ? "win32" : triple.includes("apple-darwin") ? "darwin" : "linux" });
    console.log(`[prepare-sidecar] bundled cmit-browser ${browserRuntime.version} (${browserRuntime.installed ? "installed" : "already present"})`);
    writeFileSync(pyMarker, wantMarker, "utf8");
    // 构建期用过这个解释器（依赖校验、解析冒烟），会留下 __pycache__：既白占几十 MB，
    // 也会破坏 macOS 的签名封印。运行期由 PYTHONPYCACHEPREFIX 在用户目录重建缓存。
    // 随包 Python 自带的库一律保留（不做模块裁剪）。
    const pycacheMB = removePythonBytecodeCaches([pythonDir, join(__dirname, "..", "resources", "script")]);
    if (pycacheMB > 0) {
      console.log(`[prepare-sidecar] removed __pycache__: ${pycacheMB.toFixed(1)} MB`);
    }

    // ---- macOS ad-hoc sign (dev) for uv + interpreter ----
    adHocSignDarwinSidecars([existsSync(uvTarget) ? uvTarget : null, existsSync(interpreter) ? interpreter : null]);
  }
}

// Node.js runtime sidecar (bundled node + npm + npx). Skills shell out to bare
// `node script.js` (~28 bundled) and several MCP presets use `npx <pkg>`
// (edgeone-pages, sequential-thinking, playwright). Electron embeds Node but
// exposes neither a `node` command nor npm/npx on PATH, and Electron-as-node has
// child-respawn footguns — so we bundle a standalone Node LTS. The runtime is
// pre-fetched OFFLINE here (npmmirror). Third-party npm packages install online
// at runtime via the npmmirror registry (runtime.mjs sets npm_config_registry).
// The dist already ships correctly-named node/npm/npx, so no shims are needed —
// runtime.mjs just prepends the node bin dir to PATH.
{
  const NODE_VERSION = process.env.MOBILEWORK_NODE_VERSION?.trim() || "22.23.1";
  const nodeMirror = (process.env.MOBILEWORK_NODE_MIRROR?.trim() || "https://cdn.npmmirror.com/binaries/node/").replace(
    /\/?$/,
    "/",
  );
  // Map our build target triple → Node's <platform>-<arch> dist naming.
  const NODE_ARCH = {
    "aarch64-apple-darwin": "darwin-arm64",
    "x86_64-apple-darwin": "darwin-x64",
    "aarch64-unknown-linux-gnu": "linux-arm64",
    "x86_64-unknown-linux-gnu": "linux-x64",
    "aarch64-pc-windows-msvc": "win-arm64",
    "x86_64-pc-windows-msvc": "win-x64",
  };
  const triple = resolvedTargetTriple;
  const platArch = triple ? NODE_ARCH[triple] : null;

  if (!platArch) {
    console.warn(`[prepare-sidecar] no Node arch mapping for triple '${triple}' — skipping node sidecar`);
  } else {
    // Download `url` to a temp archive and extract into `extractDir` (curl + tar /
    // system bsdtar on Windows), mirroring the python block's helper.
    const downloadAndExtract = (url, extractDir) => {
      mkdirSync(extractDir, { recursive: true });
      const isZip = url.endsWith(".zip");
      const archivePath = join(tmpdir(), `mw-node-${Date.now()}-${url.split("/").pop()}`);
      const dlr = curlDownloadToFile(url, archivePath);
      if (dlr.status !== 0) {
        try {
          unlinkSync(archivePath);
        } catch {
          /* ignore */
        }
        return false;
      }
      let ex;
      if (process.platform === "win32") {
        const winTar = join(process.env.SystemRoot || process.env.windir || "C:\\Windows", "System32", "tar.exe");
        ex = spawnSync(winTar, [isZip ? "-xf" : "-xzf", archivePath, "-C", extractDir], { stdio: "inherit" });
      } else if (isZip) {
        ex = spawnSync("unzip", ["-q", archivePath, "-d", extractDir], { stdio: "inherit" });
      } else {
        ex = spawnSync("tar", ["-xzf", archivePath, "-C", extractDir], { stdio: "inherit" });
      }
      try {
        unlinkSync(archivePath);
      } catch {
        /* ignore */
      }
      return ex.status === 0;
    };

    const nodeDir = join(sidecarDir, "node");
    const nodeBin = isWindowsTarget ? join(nodeDir, "node.exe") : join(nodeDir, "bin", "node");
    const nodeMarker = join(nodeDir, ".mobilework-node-version");
    const wantMarker = `${NODE_VERSION}-${triple}`;

    mkdirSync(sidecarDir, { recursive: true });

    const nodeOk = existsSync(nodeBin) && existsSync(nodeMarker) && readFileSync(nodeMarker, "utf8").trim() === wantMarker;
    if (nodeOk && !forceBuild) {
      console.log(`[prepare-sidecar] Node already present (${wantMarker})`);
    } else {
      try {
        if (existsSync(nodeDir)) rmSync(nodeDir, { recursive: true, force: true });
        const ext = isWindowsTarget ? "zip" : "tar.gz";
        const base = `node-v${NODE_VERSION}-${platArch}`;
        const url = `${nodeMirror}v${NODE_VERSION}/${base}.${ext}`;
        const extractRoot = join(tmpdir(), `mw-node-${Date.now()}`);
        if (downloadAndExtract(url, extractRoot)) {
          // The archive has a single top-level `node-v<ver>-<platArch>/` dir.
          const inner = join(extractRoot, base);
          if (existsSync(inner)) {
            // verbatimSymlinks: preserve the relative symlinks Node ships (bin/npm
            // -> ../lib/node_modules/npm/bin/npm-cli.js, bin/npx, etc.). Without it
            // cpSync resolves them to ABSOLUTE paths inside the temp extract dir,
            // which is then rmSync'd → dangling links (the reported
            // "npm -> /private/var/folders/.../T/mw-node-*" failure that breaks
            // electron-builder packaging on macOS).
            cpSync(inner, nodeDir, { recursive: true, verbatimSymlinks: true });
            writeFileSync(nodeMarker, wantMarker, "utf8");
            if (!isWindowsTarget) {
              for (const b of ["node", "npm", "npx"]) {
                try {
                  chmodSync(join(nodeDir, "bin", b), 0o755);
                } catch {
                  /* npm/npx are symlinks; non-fatal */
                }
              }
            }
            console.log(`[prepare-sidecar] bundled Node -> ${nodeDir} (${wantMarker})`);
          } else {
            console.warn(`[prepare-sidecar] extracted Node dir '${base}' not found under ${extractRoot}`);
          }
        } else {
          console.warn(`[prepare-sidecar] Node download/extract failed (${url}) — node not bundled`);
        }
        rmSync(extractRoot, { recursive: true, force: true });
      } catch (error) {
        console.warn(`[prepare-sidecar] Node setup errored: ${error} — node not bundled`);
      }
    }

    // macOS ad-hoc sign (dev) for the node binary.
    adHocSignDarwinSidecars([existsSync(nodeBin) ? nodeBin : null]);
  }
}
// LibreOffice 已外置，不进安装包：准备/裁剪/烟测都在 scripts/libreoffice-sidecar.mjs，
// 由 LibreOffice 组件包构建入口（package:libreoffice）调用；本脚本不再准备它。

// Git runtime sidecar (dugite-native) intentionally NOT bundled for now — the
// installer ships without it to reduce size. Optional git-using features (git-mcp
// preset, git-workflow-expert, fbs-bookwriter change-tracking) fall back to the
// user's system git. To restore: re-add the dugite-native download block here and
// re-add `git/**` + `git` to each per-OS sidecar filter in electron-builder.yml.

const versionCandidates = {
  "openwork-server": {
    version: openworkServerVersion,
    sha256: "in-process",
  },
};

let versions;
try {
  versions = selectSidecarVersionMetadata(versionCandidates);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

const versionsPath = join(sidecarDir, "versions.json");
try {
  mkdirSync(sidecarDir, { recursive: true });
  const content = JSON.stringify(versions, null, 2) + "\n";
  writeFileSync(versionsPath, content, "utf8");
  if (resolvedTargetTriple) {
    const targetSuffix = isWindowsTarget ? ".exe" : "";
    const targetVersionsPath = join(sidecarDir, `versions.json-${resolvedTargetTriple}${targetSuffix}`);
    writeFileSync(targetVersionsPath, content, "utf8");
  }
} catch (error) {
  console.error(`Failed to write versions.json: ${error}`);
  process.exit(1);
}
