// installer-launch.mjs：「重启更新」登记「退出后启动安装包」的测试（relaunch 注入）。

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";

import { registerInstallerLaunch } from "./installer-launch.mjs";

const FILE = path.join("download", "MobileWork-2026.01.02-win32.exe");

describe("registerInstallerLaunch", () => {
  it("win32 → 以安装包为 execPath 登记 relaunch，args 显式为空", () => {
    const calls = [];
    const result = registerInstallerLaunch({
      filePath: FILE,
      platform: "win32",
      relaunch: (options) => calls.push(options),
    });

    assert.deepEqual(result, { ok: true });
    // args 必须显式给空数组：缺省会继承当前实例的命令行（deep-link / 调试参数）。
    assert.deepEqual(calls, [{ execPath: FILE, args: [] }]);
  });

  it("非 win32 平台（darwin / linux）→ 拒绝且不登记", () => {
    const calls = [];
    for (const platform of ["darwin", "linux"]) {
      const result = registerInstallerLaunch({
        filePath: FILE,
        platform,
        relaunch: (options) => calls.push(options),
      });
      assert.equal(result.ok, false);
      assert.match(result.detail, /windows-only/);
    }
    assert.deepEqual(calls, []);
  });

  it("relaunch 未接线 → ok=false", () => {
    const result = registerInstallerLaunch({ filePath: FILE, platform: "win32", relaunch: null });
    assert.equal(result.ok, false);
    assert.equal(result.detail, "relaunch is not wired");
  });

  it("relaunch 抛错 → ok=false 并带上原因（不向上抛）", () => {
    const result = registerInstallerLaunch({
      filePath: FILE,
      platform: "win32",
      relaunch: () => {
        throw new Error("boom");
      },
    });
    assert.equal(result.ok, false);
    assert.match(result.detail, /relaunch failed: boom/);
  });
});
