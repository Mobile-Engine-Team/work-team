import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Windows desktop dev launcher.
//
// The app migrated from Tauri to Electron; this script used to run `tauri dev`
// (which fails now that src-tauri/ is gone). It now loads the Visual Studio
// Build Tools environment (needed if any native module rebuilds), clears stale
// dev sidecars, then delegates to the shared Electron dev runner
// (electron-dev.mjs) — the same flow macOS/Linux use.

const scriptDir = dirname(fileURLToPath(import.meta.url));
const electronDev = resolve(scriptDir, "electron-dev.mjs");
const nodeCmd = process.execPath;

const requestedTarget = process.argv[2] === "x64" ? "x64" : null;
const hostArch = process.arch === "arm64" ? "arm64" : "x64";
const targetArch = requestedTarget ?? hostArch;
const llvmBin = process.env.LLVM_BIN || "C:\\Program Files\\LLVM\\bin";

/** Kill leftover dev sidecars from a previous run so ports/files are free. */
const stopStaleSidecars = () => {
  if (process.platform !== "win32") return;
  const names = "@('opencode.exe','openwork-server.exe')";
  const command = [
    `$names = ${names}`,
    "Get-CimInstance Win32_Process | Where-Object {",
    "  $_.ExecutablePath -and $names.Contains([System.IO.Path]::GetFileName($_.ExecutablePath))",
    "} | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }",
  ].join("; ");
  spawnSync("powershell.exe", ["-NoProfile", "-Command", command], { stdio: "ignore" });
};

/** Load the VS Build Tools env (cl.exe/link.exe on PATH) for native rebuilds. */
const loadWindowsBuildEnv = () => {
  if (process.platform !== "win32") return {};
  const vsDevCmd =
    process.env.VSDEVCMD_PATH ||
    "C:\\Program Files (x86)\\Microsoft Visual Studio\\2022\\BuildTools\\Common7\\Tools\\VsDevCmd.bat";
  if (!existsSync(vsDevCmd)) return {};
  const command = `\"${vsDevCmd}\" -arch=${targetArch} -host_arch=${hostArch} >nul && set`;
  const result = spawnSync(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", command], {
    encoding: "utf8",
  });
  if (result.status !== 0 || !result.stdout) return {};
  return Object.fromEntries(
    result.stdout
      .split(/\r?\n/)
      .filter((line) => line.includes("="))
      .map((line) => {
        const index = line.indexOf("=");
        return [line.slice(0, index), line.slice(index + 1)];
      }),
  );
};

const windowsBuildEnv = loadWindowsBuildEnv();
stopStaleSidecars();

const mergedPath = [
  existsSync(llvmBin) ? llvmBin : null,
  windowsBuildEnv.Path || windowsBuildEnv.PATH || process.env.Path || process.env.PATH || null,
]
  .filter(Boolean)
  .join(";");

const env = {
  ...process.env,
  ...windowsBuildEnv,
  MOBILEWORK_DEV_MODE: process.env.MOBILEWORK_DEV_MODE || "1",
};
if (mergedPath) {
  env.PATH = mergedPath;
  env.Path = mergedPath;
}

const child = spawn(nodeCmd, [electronDev], { stdio: "inherit", env });
child.on("exit", (code) => process.exit(code ?? 0));
