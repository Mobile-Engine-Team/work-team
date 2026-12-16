import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const builderYml = readFileSync(join(root, "electron-builder.yml"), "utf8");

test("win.extraResources ships the PowerShell UTF-8 wrapper", () => {
  assert.match(
    builderYml,
    /from:\s*resources\/shell-wrappers\/win32[\s\S]*?to:\s*shell-wrappers\/win32/,
    "expected win.extraResources entry for shell-wrappers/win32",
  );
  assert.match(builderYml, /\*\*\/\*\.exe/);
});

test("Windows wrapper uses its real shell modules before inherited PowerShell 7 modules", {
  skip: process.platform !== "win32" || !["x64", "arm64"].includes(process.arch),
}, () => {
  const fixture = mkdtempSync(join(tmpdir(), "mobilework-powershell-modules-"));
  try {
    const modules = join(fixture, "foreign-powershell-7", "Modules");
    const foreignUtility = join(modules, "Microsoft.PowerShell.Utility");
    const extension = join(modules, "MobileworkModuleProbe");
    mkdirSync(foreignUtility, { recursive: true });
    mkdirSync(extension);
    writeFileSync(join(foreignUtility, "Microsoft.PowerShell.Utility.psd1"), `@{
      ModuleVersion = '7.0.0.0'
      PowerShellVersion = '3.0'
      CompatiblePSEditions = @('Core')
      RootModule = 'Microsoft.PowerShell.Utility.psm1'
      FunctionsToExport = @('Get-FileHash')
    }`);
    writeFileSync(join(foreignUtility, "Microsoft.PowerShell.Utility.psm1"), "function Get-FileHash { throw 'foreign_utility_loaded' }");
    writeFileSync(join(extension, "MobileworkModuleProbe.psm1"), "function Get-MobileworkModuleProbe { 'extension-preserved' }");
    const dataFile = join(fixture, "hash-input.txt");
    writeFileSync(dataFile, "readonly PowerShell module resolution probe\n");
    const expectedHash = createHash("sha256").update(readFileSync(dataFile)).digest("hex").toUpperCase();
    const systemShell = join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const systemModules = join(dirname(systemShell), "Modules");
    const wrapper = join(root, "resources", "shell-wrappers", "win32", process.arch, "powershell.exe");
    const env = { ...process.env };
    for (const key of Object.keys(env)) {
      if (key.toLowerCase() === "psmodulepath") delete env[key];
    }
    env.PSModulePath = `${modules};${systemModules}`;
    env.PSModuleAnalysisCachePath = join(fixture, "module-analysis-cache");
    const quote = value => `'${value.replaceAll("'", "''")}'`;
    const hashCommand = `$ErrorActionPreference = 'Stop'; [Console]::WriteLine((Get-FileHash -LiteralPath ${quote(dataFile)} -Algorithm SHA256).Hash)`;
    const command = `${hashCommand}; Import-Module MobileworkModuleProbe; [Console]::WriteLine((Get-MobileworkModuleProbe)); [Console]::WriteLine($env:PSModulePath)`;
    const run = (binary, args) => spawnSync(binary, ["-NoProfile", "-NonInteractive", ...args], {
      env, encoding: "utf8", windowsHide: true, timeout: 20_000,
    });
    // Prove the fixture reproduces the inherited PS7 -> Windows PS5 failure.
    const baseline = run(systemShell, ["-Command", hashCommand]);
    assert.notEqual(baseline.status, 0, "the polluted module order must reproduce the original failure");
    assert.match(baseline.stderr, /CommandNotFoundException|foreign_utility_loaded/);
    // Use -Command so the probe does not depend on the user's script-file
    // execution policy. The environment correction is outside argument rewriting.
    for (const args of [
      ["-Command", command],
      ["-Command", `[Console]::OutputEncoding = [Text.UTF8Encoding]::new(); ${command}`],
    ]) {
      const result = run(wrapper, args);
      assert.equal(result.error, undefined);
      assert.equal(result.status, 0, result.stderr);
      assert.ok(result.stdout.includes(expectedHash), "the real shell Get-FileHash must return the independently computed digest");
      assert.match(result.stdout, /extension-preserved/, "third-party module directories remain usable");
      const modulePath = result.stdout.trim().split(/\r?\n/).at(-1);
      const moduleDirs = modulePath.split(";").map(dir => dir.toLowerCase());
      // PowerShell may add its default user/Program Files directories on startup.
      // Its built-in modules must still win over the inherited foreign runtime.
      const systemIndex = moduleDirs.indexOf(systemModules.toLowerCase());
      const foreignIndex = moduleDirs.indexOf(modules.toLowerCase());
      assert.ok(systemIndex >= 0 && foreignIndex > systemIndex);
    }
  } finally {
    assert.equal(dirname(fixture), tmpdir());
    rmSync(fixture, { recursive: true, force: true });
  }
});

test("Windows wrapper exits while a redirected background grandchild is still alive", {
  skip: process.platform !== "win32" || !["x64", "arm64"].includes(process.arch),
}, () => {
  // Regression for the 2026-10 production hang: a script starting a service via
  // Start-Process -RedirectStandardOutput leaves grandchild processes holding
  // the wrapper's inherited stdout/stderr write ends. The engine's shell tool
  // waits for pipe EOF, so forwarding inherited handles hangs the tool until
  // the service exits. The wrapper must shuttle stdio through its own pipes
  // and exit once the script itself is done.
  const fixture = mkdtempSync(join(tmpdir(), "mobilework-powershell-bg-"));
  const wrapper = join(root, "resources", "shell-wrappers", "win32", process.arch, "powershell.exe");
  // Odd duration doubles as a unique marker so the finally-block sweep only
  // ever matches processes this test created.
  const command = [
    "$ErrorActionPreference = 'Stop'",
    `$p = Start-Process -FilePath powershell -ArgumentList '-Command','Start-Sleep 47' -RedirectStandardOutput ${join(fixture, "bg.log").replaceAll("'", "''")} -RedirectStandardError ${join(fixture, "bg.err.log").replaceAll("'", "''")} -WindowStyle Hidden -PassThru`,
    `[Console]::WriteLine("PID=$($p.Id)")`,
    "Start-Sleep -Seconds 2",
    "[Console]::WriteLine('script done')",
  ].join("; ");
  let backgroundPid;
  try {
    const started = Date.now();
    const result = spawnSync(wrapper, ["-NoProfile", "-NonInteractive", "-Command", command], {
      encoding: "utf8", windowsHide: true, timeout: 20_000,
    });
    const elapsed = Date.now() - started;
    assert.equal(result.error, undefined, `wrapper must exit on its own instead of timing out: ${result.error}`);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /PID=\d+/);
    assert.match(result.stdout, /script done/);
    backgroundPid = Number(result.stdout.match(/PID=(\d+)/)?.[1]);
    assert.ok(elapsed < 10_000, `wrapper must exit while the grandchild lives, took ${elapsed}ms`);
  } finally {
    if (backgroundPid) {
      spawnSync("taskkill", ["/PID", String(backgroundPid), "/T", "/F"], { windowsHide: true });
    }
    // taskkill on a detached Start-Process child is occasionally denied; sweep
    // by the unique Start-Sleep 47 marker so no process outlives the test.
    spawnSync("powershell", [
      "-NoProfile", "-NonInteractive", "-Command",
      "Get-CimInstance Win32_Process -Filter \"Name='powershell.exe'\" | Where-Object { $_.CommandLine -like '*Start-Sleep 47*' } | ForEach-Object { taskkill /PID $_.ProcessId /T /F }",
    ], { windowsHide: true });
    // The killed grandchild may briefly keep bg.log open (antivirus scan etc.);
    // cleanup is best effort and must not fail the behavioral assertions.
    try {
      rmSync(fixture, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch {
      // Left behind in %TEMP% if a handle lingers; the OS reclaims it later.
    }
  }
});
