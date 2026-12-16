// reveal-package.mjs：「去安装」打开安装包所在文件夹的测试（shell / spawn 注入）。

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";

import { buildRevealCommand, revealPackageInFolder } from "./reveal-package.mjs";

const FILE = path.join("download", "MobileWork-1.0-win32.exe");

/** 最小 spawn stub:记录调用,同步触发 spawn 事件。 */
function makeFakeSpawn(records, { fail = false } = {}) {
  return (command, args, options) => {
    const call = { command, args, options };
    records.push(call);
    const listeners = {};
    const child = {
      unref() {},
      on(event, handler) {
        listeners[event] = handler;
        if (event === "spawn" && !fail) queueMicrotask(() => handler());
        if (event === "error" && fail) queueMicrotask(() => handler(new Error("ENOENT")));
        return child;
      },
    };
    return child;
  };
}

describe("buildRevealCommand", () => {
  it("win32 → explorer /select", () => {
    assert.deepEqual(buildRevealCommand("win32", FILE), {
      command: "explorer.exe",
      args: [`/select,${FILE}`],
    });
  });

  it("darwin → open -R", () => {
    assert.deepEqual(buildRevealCommand("darwin", FILE), { command: "open", args: ["-R", FILE] });
  });

  it("linux → xdg-open 所在目录", () => {
    assert.deepEqual(buildRevealCommand("linux", FILE), {
      command: "xdg-open",
      args: [path.dirname(FILE)],
    });
  });
});

describe("revealPackageInFolder", () => {
  it("win32:优先 shell.showItemInFolder,失败回落 explorer /select", async () => {
    const spawns = [];
    const ok = await revealPackageInFolder({
      filePath: FILE,
      platform: "win32",
      shell: { showItemInFolder: () => {} },
      spawnImpl: makeFakeSpawn(spawns),
    });
    assert.deepEqual(ok, { ok: true });
    assert.equal(spawns.length, 0, "shell 成功时不应 spawn");
  });

  it("win32:shell 抛错 → 回落 explorer /select 并返回 ok", async () => {
    const spawns = [];
    const ok = await revealPackageInFolder({
      filePath: FILE,
      platform: "win32",
      shell: {
        showItemInFolder: () => {
          throw new Error("boom");
        },
      },
      spawnImpl: makeFakeSpawn(spawns),
    });
    assert.deepEqual(ok, { ok: true });
    assert.equal(spawns.length, 1);
    assert.equal(spawns[0].command, "explorer.exe");
    assert.deepEqual(spawns[0].args, [`/select,${FILE}`]);
  });

  it("win32:无 shell → 直接 explorer /select", async () => {
    const spawns = [];
    const ok = await revealPackageInFolder({
      filePath: FILE,
      platform: "win32",
      shell: null,
      spawnImpl: makeFakeSpawn(spawns),
    });
    assert.deepEqual(ok, { ok: true });
    assert.equal(spawns[0].command, "explorer.exe");
  });

  it("linux:优先 xdg-open 所在目录;失败回落 shell", async () => {
    const spawns = [];
    const ok = await revealPackageInFolder({
      filePath: FILE,
      platform: "linux",
      shell: { showItemInFolder: () => {} },
      spawnImpl: makeFakeSpawn(spawns),
    });
    assert.deepEqual(ok, { ok: true });
    assert.equal(spawns.length, 1);
    assert.equal(spawns[0].command, "xdg-open");
    assert.deepEqual(spawns[0].args, [path.dirname(FILE)]);
  });

  it("linux:xdg-open 失败 → 回落 shell.showItemInFolder", async () => {
    let shellCalled = 0;
    const ok = await revealPackageInFolder({
      filePath: FILE,
      platform: "linux",
      shell: {
        showItemInFolder: () => {
          shellCalled += 1;
        },
      },
      spawnImpl: makeFakeSpawn([], { fail: true }),
    });
    assert.deepEqual(ok, { ok: true });
    assert.equal(shellCalled, 1);
  });

  it("spawn error 事件 → ok=false 带命令上下文", async () => {
    const ok = await revealPackageInFolder({
      filePath: FILE,
      platform: "win32",
      shell: null,
      spawnImpl: makeFakeSpawn([], { fail: true }),
    });
    assert.equal(ok.ok, false);
    assert.match(ok.detail, /explorer\.exe.*ENOENT/);
  });
});
