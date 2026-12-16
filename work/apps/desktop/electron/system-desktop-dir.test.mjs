// resolveSystemDesktopDir 单测：XDG 优先、越界与异常回落、非 Linux 用事实标准名。
// resolveDialogDefaultDir 单测：对话框初始目录的存在性校验回退链。
// 运行：node --test electron/system-desktop-dir.test.mjs

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";

import { resolveDialogDefaultDir, resolveSystemDesktopDir } from "./system-desktop-dir.mjs";

const HOME = "/home/tester";

function withUserDirs(content) {
  return () => content;
}

describe("resolveSystemDesktopDir", () => {
  it("Linux 读 XDG_DESKTOP_DIR（本地化桌面目录）", () => {
    const dir = resolveSystemDesktopDir({
      systemHomeDir: HOME,
      platform: "linux",
      readFile: withUserDirs('XDG_DESKTOP_DIR="$HOME/桌面"\n'),
    });
    // Linux 分支按 POSIX 语义解析，断言用 path.posix 使期望与宿主平台无关。
    assert.equal(dir, path.posix.join(HOME, "桌面"));
  });

  it("Linux 无 user-dirs.dirs / 读取异常 / 键缺失时回落 ~/Desktop", () => {
    for (const readFile of [
      () => {
        throw new Error("ENOENT");
      },
      withUserDirs("# 只有注释\nXDG_DOCUMENTS_DIR=\"$HOME/Documents\"\n"),
      withUserDirs('XDG_DESKTOP_DIR="' + HOME + '"\n'), // 指向 home 自身：无意义，回落
    ]) {
      assert.equal(
        resolveSystemDesktopDir({ systemHomeDir: HOME, platform: "linux", readFile }),
        path.posix.join(HOME, "Desktop"),
      );
    }
  });

  it("XDG 值越出 home 时忽略（不被 user-dirs.dirs 带到任意路径）", () => {
    const dir = resolveSystemDesktopDir({
      systemHomeDir: HOME,
      platform: "linux",
      readFile: withUserDirs('XDG_DESKTOP_DIR="/mnt/share/desktop"\n'),
    });
    assert.equal(dir, path.posix.join(HOME, "Desktop"));
  });

  it("非 Linux 平台不看 XDG，用事实标准名", () => {
    let readCalled = false;
    const dir = resolveSystemDesktopDir({
      systemHomeDir: "C:\\Users\\tester",
      platform: "win32",
      readFile: () => {
        readCalled = true;
        return 'XDG_DESKTOP_DIR="$HOME/桌面"';
      },
    });
    assert.equal(dir, path.join("C:\\Users\\tester", "Desktop"));
    assert.equal(readCalled, false);
  });

  it("systemHomeDir 为空时报错（不静默落到进程 cwd 相对路径）", () => {
    assert.throws(() => resolveSystemDesktopDir({ systemHomeDir: "  " }), /systemHomeDir/);
  });
});

describe("resolveDialogDefaultDir", () => {
  const existsOnly = (existing) => (candidate) => existing.includes(candidate);

  it("显式指定存在时直接使用，不问 home", () => {
    const dir = resolveDialogDefaultDir("/picked/dir", {
      homeDir: "/home",
      systemHomeDir: "/sys-home",
      exists: existsOnly(["/picked/dir"]),
    });
    assert.equal(dir, "/picked/dir");
  });

  it("显式指定不存在时回退进程 home，home 也缺失回退系统真实 home", () => {
    const exists = existsOnly(["/home", "/sys-home"]);
    assert.equal(
      resolveDialogDefaultDir("/gone", { homeDir: "/home", systemHomeDir: "/sys-home", exists }),
      "/home",
    );
    assert.equal(
      resolveDialogDefaultDir(null, { homeDir: "/gone", systemHomeDir: "/sys-home", exists }),
      "/sys-home",
    );
  });

  it("全部候选缺失返回 undefined（交给系统默认位置，不虚构路径）", () => {
    assert.equal(
      resolveDialogDefaultDir("/gone", { homeDir: "/gone-too", systemHomeDir: null, exists: () => false }),
      undefined,
    );
  });

  it("候选值先去空白再校验；空值跳过不挡住后面的候选", () => {
    const exists = existsOnly(["/picked", "/sys-home"]);
    assert.equal(
      resolveDialogDefaultDir("  /picked  ", { homeDir: null, systemHomeDir: "/sys-home", exists }),
      "/picked",
    );
    assert.equal(
      resolveDialogDefaultDir("   ", { homeDir: null, systemHomeDir: "/sys-home", exists }),
      "/sys-home",
    );
  });
});
