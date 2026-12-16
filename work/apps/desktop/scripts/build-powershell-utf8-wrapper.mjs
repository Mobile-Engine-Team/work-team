#!/usr/bin/env node
/**
 * Cross-compile the Windows PowerShell UTF-8 wrapper for x64 + arm64.
 *
 * Output:
 *   resources/shell-wrappers/win32/x64/{powershell,pwsh}.exe
 *   resources/shell-wrappers/win32/arm64/{powershell,pwsh}.exe
 *
 * Requires Go on PATH. Run from repo via:
 *   node apps/desktop/scripts/build-powershell-utf8-wrapper.mjs
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const wrapperDir = join(__dirname, "..", "resources", "shell-wrappers");
const outRoot = join(wrapperDir, "win32");

const go = spawnSync("go", ["version"], { encoding: "utf8" });
if (go.status !== 0) {
  console.error("[powershell-utf8] go is required to build the Windows wrapper");
  process.exit(1);
}

const targets = [
  { goarch: "amd64", outArch: "x64" },
  { goarch: "arm64", outArch: "arm64" },
];

for (const target of targets) {
  const outDir = join(outRoot, target.outArch);
  mkdirSync(outDir, { recursive: true });
  const primary = join(outDir, "powershell.exe");
  const alias = join(outDir, "pwsh.exe");
  rmSync(primary, { force: true });
  rmSync(alias, { force: true });

  const result = spawnSync(
    "go",
    ["build", "-trimpath", "-ldflags=-s -w", "-o", primary, "."],
    {
      cwd: wrapperDir,
      encoding: "utf8",
      env: {
        ...process.env,
        GOOS: "windows",
        GOARCH: target.goarch,
        CGO_ENABLED: "0",
      },
    },
  );
  if (result.status !== 0) {
    console.error(result.stderr || result.stdout);
    console.error(`[powershell-utf8] go build failed for windows/${target.goarch}`);
    process.exit(result.status ?? 1);
  }
  if (!existsSync(primary)) {
    console.error(`[powershell-utf8] missing output ${primary}`);
    process.exit(1);
  }
  copyFileSync(primary, alias);
  console.log(`[powershell-utf8] built ${primary}`);
  console.log(`[powershell-utf8] copied ${alias}`);
}
