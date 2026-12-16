import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { MOBILE_CODER_SANDBOX_VERSION } from "./prepare-mobile-coder-sandbox.mjs";
import { sandboxProduct } from "./sandbox-product.mjs";

test("Windows PowerShell 5.1 校验新版沙箱，保留 UNC 并拒绝不完整路径", { skip: process.platform !== "win32" }, () => {
  const repo = resolve(import.meta.dirname, "../../..");
  const product = sandboxProduct("prod");
  let stage;
  try {
    stage = mkdtempSync(join(tmpdir(), "mobilework-sandbox-validate-"));
    const sandbox = join(stage, "sandbox");
    symlinkSync(resolve(repo, `vendor/mobile-coder-sandbox/${product.windowsSource}-${MOBILE_CODER_SANDBOX_VERSION}/sandbox`), sandbox, "junction");
    writeFileSync(join(stage, "manifest.json"), JSON.stringify({
      installer: `sandbox/${product.windows}Install.exe`,
      backendProcess: `${product.windows}.exe`,
      driver: product.driver,
      endpoint: `127.0.0.1:${product.port}`,
      version: MOBILE_CODER_SANDBOX_VERSION,
    }));
    const env = { ...process.env };
    // 从 PowerShell 7 启动测试时，5.1 必须使用自己的系统模块搜索路径。
    delete env.PSModulePath;
    const run = (dataRoot) => spawnSync("powershell.exe", [
      "-NoProfile", "-NonInteractive", "-File", resolve(import.meta.dirname, "install-coder-sandbox.ps1"),
      "-SandboxRoot", sandbox,
      "-InstallRoot", resolve(repo, "outputs/installer-validation/app"),
      "-DataRoot", dataRoot,
      "-LogRoot", resolve(repo, "outputs/installer-validation/logs"), "-ValidateOnly",
    ], { encoding: "utf8", windowsHide: true, timeout: 30_000, env });
    const unc = "\\\\localhost\\fixture-share\\account-data";
    for (const dataRoot of [unc, unc.replaceAll("\\", "/")]) {
      const valid = run(dataRoot);
      assert.equal(valid.status, 0, valid.stderr || valid.error?.message);
      const receipt = JSON.parse(valid.stdout);
      assert.equal(receipt.version, MOBILE_CODER_SANDBOX_VERSION);
      assert.equal(receipt.dataRoot, unc);
      assert.equal(receipt.endpoint, `127.0.0.1:${product.port}`);
    }
    for (const invalid of ["C:relative", "\\root-relative", "relative", 'C:\\bad"path']) {
      const result = run(invalid);
      assert.notEqual(result.status, 0);
      assert.doesNotMatch(result.stderr, /IsPathFullyQualified/);
    }
  } finally {
    if (stage) rmSync(stage, { recursive: true, force: true });
  }
});
