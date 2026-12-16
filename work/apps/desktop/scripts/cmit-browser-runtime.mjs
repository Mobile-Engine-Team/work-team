import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BUNDLED_PYTHON_PACKAGES, ensureBundledPythonPackages, resolvePipIndexInstallArgs } from "./python-sidecar-dependencies.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const CMIT_BUILD_DIR = resolve(HERE, "../resources/python-wheels/cmit-browser");
export const UNIX_LAUNCHER = `#!/bin/sh
unset PYTHONHOME PYTHONPATH
export PYTHONDONTWRITEBYTECODE=1 PYTHONNOUSERSITE=1
exec "$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)/python3" -m cmit_browser "$@"
`;
export const WINDOWS_LAUNCHER = '@echo off\r\nsetlocal\r\nset "PYTHONHOME="\r\nset "PYTHONPATH="\r\nset "PYTHONDONTWRITEBYTECODE=1"\r\nset "PYTHONNOUSERSITE=1"\r\n"%~dp0..\\python.exe" -m cmit_browser %*\r\nexit /b %errorlevel%\r\n';

export function readCmitRuntime(buildDir = CMIT_BUILD_DIR) {
  const manifest = JSON.parse(readFileSync(join(buildDir, "runtime.json"), "utf8"));
  if (typeof manifest.wheel !== "string" || basename(manifest.wheel) !== manifest.wheel
    || /[/\\]/.test(manifest.wheel) || !manifest.wheel.endsWith(".whl")
    || typeof manifest.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(manifest.sha256)) {
    throw new Error("Invalid cmit-browser runtime.json");
  }
  const wheel = join(buildDir, manifest.wheel);
  const wheelBytes = readFileSync(wheel);
  if (createHash("sha256").update(wheelBytes).digest("hex") !== manifest.sha256) {
    throw new Error("cmit-browser wheel SHA-256 mismatch");
  }
  return { wheel, wheelBytes, requirements: join(buildDir, "requirements.lock") };
}

export function pythonPackageContract(buildDir = CMIT_BUILD_DIR) {
  const runtime = readCmitRuntime(buildDir);
  return createHash("sha256")
    .update(JSON.stringify(BUNDLED_PYTHON_PACKAGES))
    .update(runtime.wheelBytes)
    .update(readFileSync(runtime.requirements))
    .update(UNIX_LAUNCHER)
    .update(WINDOWS_LAUNCHER)
    .digest("hex").slice(0, 16);
}

const VERIFY_SCRIPT = String.raw`
import importlib
import importlib.metadata as metadata
import json
import re
import sys
from email.parser import Parser
from pathlib import Path
from zipfile import ZipFile
from pip._vendor.packaging.requirements import Requirement

wheel, lock, platform, common_packages = sys.argv[1:]
if sys.platform != platform:
    raise RuntimeError(f"Target Python platform mismatch: {sys.platform} != {platform}")
with ZipFile(wheel) as archive:
    paths = [name for name in archive.namelist() if name.endswith('.dist-info/METADATA')]
    if len(paths) != 1:
        raise RuntimeError("Expected one wheel METADATA")
    package = Parser().parsestr(archive.read(paths[0]).decode())
if package['Name'] != 'cmit-browser':
    raise RuntimeError("Unexpected wheel distribution")
expected = package['Version']
actual = metadata.version('cmit-browser')
if actual != expected:
    raise RuntimeError(f"cmit-browser version mismatch: {actual} != {expected}")
requirements = Path(lock).read_text().replace('\\\n', ' ')
count = 0
for line in requirements.splitlines():
    line = line.split('#', 1)[0].strip()
    if not line:
        continue
    requirement = Requirement(re.sub(r'\s+--hash=sha256:[0-9a-f]{64}', '', line))
    pins = list(requirement.specifier)
    if len(pins) != 1 or pins[0].operator != '==' or '*' in pins[0].version:
        raise RuntimeError(f"Unpinned requirement: {line}")
    if not re.search(r'--hash=sha256:[0-9a-f]{64}', line):
        raise RuntimeError(f"Unhashed requirement: {line}")
    count += 1
    if requirement.marker and not requirement.marker.evaluate():
        continue
    installed = metadata.version(requirement.name)
    if installed != pins[0].version:
        raise RuntimeError(f"{requirement.name} version mismatch: {installed} != {pins[0].version}")
if not count:
    raise RuntimeError("Empty requirements.lock")
for common in json.loads(common_packages):
    if 'platforms' in common and sys.platform not in common['platforms']:
        continue
    importlib.import_module(common['importName'])
    installed = metadata.version(common['distribution'])
    if installed != common['version']:
        raise RuntimeError(f"{common['distribution']} version mismatch: {installed} != {common['version']}")
for module in ['cmit_browser.cli.cli', 'cmit_browser.daemon.daemon_main', 'cdp_use', 'click', 'httpx', 'psutil', 'pydantic', 'websockets']:
    importlib.import_module(module)
print(expected)
`;

function execute(pythonExecutable, args, env, run) {
  return run(pythonExecutable, ["-B", "-I", ...args], {
    encoding: "utf8", env: { ...env, PYTHONDONTWRITEBYTECODE: "1", UV_PYTHON_DOWNLOADS: "never" },
  });
}

function requireSuccess(result, stage) {
  if (result.status !== 0) {
    throw new Error(`cmit-browser ${stage} failed: ${result.error?.message || result.stderr || result.stdout || result.status}`);
  }
}

function launcherPath(pythonDir, platform) {
  return join(pythonDir, platform === "win32" ? "Scripts" : "bin", platform === "win32" ? "cmit-browser.cmd" : "cmit-browser");
}

export function verifyCmitBrowser({ pythonDir, platform = process.platform, buildDir = CMIT_BUILD_DIR, env = process.env, run = spawnSync, checkLauncher = true }) {
  const runtime = readCmitRuntime(buildDir);
  const pythonExecutable = join(pythonDir, platform === "win32" ? "python.exe" : "bin/python3");
  const verification = execute(pythonExecutable, ["-c", VERIFY_SCRIPT, runtime.wheel, runtime.requirements, platform, JSON.stringify(BUNDLED_PYTHON_PACKAGES)], env, run);
  requireSuccess(verification, "verification");
  requireSuccess(execute(pythonExecutable, ["-m", "pip", "check"], env, run), "pip check");
  if (checkLauncher) {
    const launcher = launcherPath(pythonDir, platform);
    const expected = platform === "win32" ? WINDOWS_LAUNCHER : UNIX_LAUNCHER;
    if (!existsSync(launcher) || readFileSync(launcher, "utf8") !== expected
      || (platform !== "win32" && (statSync(launcher).mode & 0o111) !== 0o111)
      || (platform === "win32" && existsSync(join(pythonDir, "Scripts/cmit-browser.exe")))) {
      throw new Error("Missing or stale bundled cmit-browser launcher");
    }
  }
  return verification.stdout.trim();
}

export function ensureBundledCmitBrowser({ pythonDir, platform = process.platform, buildDir = CMIT_BUILD_DIR, env = process.env, run = spawnSync }) {
  const runtime = readCmitRuntime(buildDir);
  const pythonExecutable = join(pythonDir, platform === "win32" ? "python.exe" : "bin/python3");
  let installed = false;
  try {
    verifyCmitBrowser({ pythonDir, platform, buildDir, env, run, checkLauncher: false });
  } catch {
    const { pipIndexArgs } = resolvePipIndexInstallArgs(env);
    const install = ["-m", "pip", "install", "--isolated", "--disable-pip-version-check", "--no-input", "--no-cache-dir", "--only-binary", ":all:"];
    requireSuccess(execute(pythonExecutable, [...install, ...pipIndexArgs, "--require-hashes", "-r", runtime.requirements], env, run), "dependency installation");
    requireSuccess(execute(pythonExecutable, [...install, "--no-deps", "--force-reinstall", runtime.wheel], env, run), "wheel installation");
    installed = true;
  }
  const launcher = launcherPath(pythonDir, platform);
  mkdirSync(dirname(launcher), { recursive: true });
  if (platform === "win32") rmSync(join(pythonDir, "Scripts/cmit-browser.exe"), { force: true });
  writeFileSync(launcher, platform === "win32" ? WINDOWS_LAUNCHER : UNIX_LAUNCHER);
  if (platform !== "win32") chmodSync(launcher, 0o755);
  const version = verifyCmitBrowser({ pythonDir, platform, buildDir, env, run });
  return { installed, version };
}

// Shared CLI for the offline tarball builder; normal builds call the same functions.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === "--contract") {
    console.log(pythonPackageContract());
  } else {
    const pythonDir = process.argv[2];
    if (!pythonDir) throw new Error("Usage: cmit-browser-runtime.mjs <pythonDir> | --contract");
    /** @type {NodeJS.Platform} */
    const platform = /** @type {NodeJS.Platform} */ (process.argv[3] || process.platform);
    if (!["win32", "darwin", "linux"].includes(platform)) throw new Error(`Unsupported Python platform: ${platform}`);
    readCmitRuntime();
    const pythonExecutable = join(pythonDir, platform === "win32" ? "python.exe" : "bin/python3");
    ensureBundledPythonPackages({ pythonExecutable });
    console.log(ensureBundledCmitBrowser({ pythonDir, platform }));
  }
}
