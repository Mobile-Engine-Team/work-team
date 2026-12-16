import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  UPDATE_PRIVATE_DIR_MODE,
  assertTrustedDownloadRoot,
  buildVersionDirName,
  isPackageInsideDownloadRoot,
  removeStaleVersionDirs,
  resolveUpdateRecoveryPaths,
} from "./recovery-paths.mjs";

/** 目标是否存在(测试用)。 */
async function exists(target) {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

describe("buildVersionDirName", () => {
  it("去掉 MW-V 品牌前缀", () => {
    assert.equal(buildVersionDirName("MW-V1.0.1"), "1.0.1");
    assert.equal(buildVersionDirName("MW-V2.10.30"), "2.10.30");
  });

  it("无品牌前缀的版本串原样保留", () => {
    assert.equal(buildVersionDirName("1.0.1"), "1.0.1");
    assert.equal(buildVersionDirName("beta"), "beta");
  });

  it("清洗目录名非法字符,使其无法改变目录层级", () => {
    assert.equal(buildVersionDirName("MW-V1.0.1 beta"), "1.0.1_beta");
    assert.equal(buildVersionDirName("../../etc/passwd"), ".._.._etc_passwd");
    assert.equal(buildVersionDirName("a/b\\c"), "a_b_c");
  });

  it("版本串为空或清洗后不可用时报错", () => {
    assert.throws(() => buildVersionDirName(""), /product version/);
    assert.throws(() => buildVersionDirName("   "), /product version/);
    assert.throws(() => buildVersionDirName(null), /product version/);
    assert.throws(() => buildVersionDirName("MW-V"), /no usable directory name/);
    assert.throws(() => buildVersionDirName(".."), /no usable directory name/);
  });
});

describe("resolveUpdateRecoveryPaths", () => {
  it("Mac/Linux 放在 /tmp,事务在 control/ 下,安装包根即布局根", () => {
    for (const platform of ["darwin", "linux"]) {
      assert.deepEqual(resolveUpdateRecoveryPaths({ updateDirName: "MobileWorkUpdate", platform, env: {} }), {
        transactionPath: "/tmp/MobileWorkUpdate/control/update-transaction.json",
        downloadDir: "/tmp/MobileWorkUpdate",
      });
    }
  });

  it("Windows 放在 %LOCALAPPDATA%\\Temp", () => {
    const env = { LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local" };
    assert.deepEqual(resolveUpdateRecoveryPaths({ updateDirName: "MobileWorkUatUpdate", platform: "win32", env }), {
      transactionPath: "C:\\Users\\u\\AppData\\Local\\Temp\\MobileWorkUatUpdate\\control\\update-transaction.json",
      downloadDir: "C:\\Users\\u\\AppData\\Local\\Temp\\MobileWorkUatUpdate",
    });
  });

  it("目录名或 LOCALAPPDATA 缺失时报错,不落成相对路径", () => {
    assert.throws(() => resolveUpdateRecoveryPaths({ updateDirName: "", platform: "linux", env: {} }), /updateDirName/);
    assert.throws(
      () => resolveUpdateRecoveryPaths({ updateDirName: "MobileWorkUpdate", platform: "win32", env: {} }),
      /LOCALAPPDATA/,
    );
  });
});

describe("assertTrustedDownloadRoot", () => {
  const downloadDir = "/tmp/MobileWorkUpdate";
  const dirInfo = (overrides = {}) => ({ isDirectory: () => true, uid: 501, mode: 0o40700, ...overrides });
  const assertTrusted = (options) =>
    assertTrustedDownloadRoot({ downloadDir, platform: "linux", getuid: () => 501, ...options });

  it("属主是自己且只有自己可访问的真实目录才可信", async () => {
    await assertTrusted({ lstatImpl: async () => dirInfo() });
  });

  it("符号链接、别的账号、宽权限都不可信", async () => {
    await assert.rejects(assertTrusted({ lstatImpl: async () => dirInfo({ isDirectory: () => false }) }), /not a real directory/);
    await assert.rejects(assertTrusted({ lstatImpl: async () => dirInfo({ uid: 502 }) }), /another user/);
    await assert.rejects(assertTrusted({ lstatImpl: async () => dirInfo({ mode: 0o40755 }) }), /other users/);
  });

  it("create=true 以 0700 创建,不用 recursive", async () => {
    const calls = [];
    await assertTrusted({
      create: true,
      mkdirImpl: async (...args) => calls.push(args),
      lstatImpl: async () => dirInfo(),
    });
    assert.deepEqual(calls, [[downloadDir, { mode: UPDATE_PRIVATE_DIR_MODE }]]);
  });

  it("create=true 遇到 EEXIST 仍要校验,抢先建目录的别的账号不被信任", async () => {
    const mkdirImpl = async () => {
      throw Object.assign(new Error("exists"), { code: "EEXIST" });
    };
    await assertTrusted({ create: true, mkdirImpl, lstatImpl: async () => dirInfo() });
    await assert.rejects(
      assertTrusted({ create: true, mkdirImpl, lstatImpl: async () => dirInfo({ uid: 502 }) }),
      /another user/,
    );
  });

  it("create=false 目录不存在时抛 ENOENT;Windows 直接通过", async () => {
    const lstatImpl = async () => {
      throw Object.assign(new Error("missing"), { code: "ENOENT" });
    };
    await assert.rejects(assertTrusted({ lstatImpl }), { code: "ENOENT" });
    await assertTrustedDownloadRoot({ downloadDir, platform: "win32", lstatImpl });
  });
});

describe("isPackageInsideDownloadRoot", () => {
  const fileInfo = { isFile: () => true };
  const inside = (packagePath, lstatImpl = async () => fileInfo) =>
    isPackageInsideDownloadRoot({ downloadDir: "/tmp/MobileWorkUpdate", packagePath, lstatImpl });

  it("只接受版本目录下的普通文件", async () => {
    assert.equal(await inside("/tmp/MobileWorkUpdate/1.0.2/MobileWork.deb"), true);
    assert.equal(await inside("/tmp/MobileWorkUpdate/1.0.2/MobileWork.deb", async () => ({ isFile: () => false })), false);
  });

  it("根外路径、嵌套路径、事务目录都不接受", async () => {
    for (const packagePath of [
      "/home/u/workspace/evil.exe",
      "/tmp/MobileWorkUpdate/evil.exe",
      "/tmp/MobileWorkUpdate/1.0.2/nested/evil.exe",
      "/tmp/MobileWorkUpdate/../evil/evil.exe",
      "/tmp/MobileWorkUpdate/control/update-transaction.json",
    ]) {
      assert.equal(await inside(packagePath), false, packagePath);
    }
  });

  it("文件不存在返回 false", async () => {
    const lstatImpl = async () => {
      throw Object.assign(new Error("missing"), { code: "ENOENT" });
    };
    assert.equal(await inside("/tmp/MobileWorkUpdate/1.0.2/MobileWork.deb", lstatImpl), false);
  });
});

describe("removeStaleVersionDirs", () => {
  it("只保留 keep 这一版:其余版本目录删除,control 与非目录条目不动", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mw-stale-"));
    try {
      await mkdir(path.join(root, "6.01.06"), { recursive: true });
      await writeFile(path.join(root, "6.01.06", "MobileWork-2026.01.06-linux.deb"), "pkg");
      await mkdir(path.join(root, "6.01.03"), { recursive: true });
      await writeFile(path.join(root, "6.01.03", "MobileWork-2026.01.03-linux.deb"), "old");
      await mkdir(path.join(root, "6.01.01"), { recursive: true });
      await mkdir(path.join(root, "control"), { recursive: true });
      await writeFile(path.join(root, "control", "update-transaction.json"), "{}");
      await writeFile(path.join(root, "README.txt"), "布局外文件");

      const result = await removeStaleVersionDirs({
        downloadDir: root,
        keepDir: path.join(root, "6.01.06"),
        log: () => {},
      });

      assert.equal(result.ok, true);
      assert.deepEqual([...result.removed].sort(), ["6.01.01", "6.01.03"]);
      assert.equal(await exists(path.join(root, "6.01.06", "MobileWork-2026.01.06-linux.deb")), true, "keep 版本目录保留");
      assert.equal(await exists(path.join(root, "control", "update-transaction.json")), true, "事务目录不动");
      assert.equal(await exists(path.join(root, "README.txt")), true, "非目录条目不动");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("keepDir 不是 downloadDir 的直接子目录(根自身/越出/嵌套)时整体跳过,一个都不删", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mw-stale-"));
    try {
      const stale = path.join(root, "6.01.03");
      await mkdir(stale, { recursive: true });

      for (const badKeep of [root, path.join(root, "..", "outside"), path.join(stale, "inner")]) {
        const result = await removeStaleVersionDirs({
          downloadDir: root,
          keepDir: badKeep,
          log: () => {},
        });
        assert.equal(result.ok, false);
        assert.deepEqual(result.removed, []);
      }
      assert.equal(await exists(stale), true, "keepDir 不可信时绝不动磁盘");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("downloadDir 不存在 → 视为无需清理,ok 通过", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mw-stale-"));
    await rm(root, { recursive: true, force: true });
    const result = await removeStaleVersionDirs({
      downloadDir: root,
      keepDir: path.join(root, "6.01.06"),
      log: () => {},
    });
    assert.deepEqual(result, { ok: true, removed: [] });
  });

  it("单个目录删除失败只记日志继续删其余,ok=false 且不抛出", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mw-stale-"));
    try {
      const keep = path.join(root, "6.01.06");
      const locked = path.join(root, "6.01.03");
      const deletable = path.join(root, "6.01.02");
      await mkdir(keep, { recursive: true });
      await mkdir(locked, { recursive: true });
      await mkdir(deletable, { recursive: true });
      const logs = [];

      const result = await removeStaleVersionDirs({
        downloadDir: root,
        keepDir: keep,
        rmImpl: async (target, options) => {
          if (target === locked) throw new Error("EACCES: permission denied");
          await rm(target, options);
        },
        log: (message) => logs.push(message),
      });

      assert.equal(result.ok, false);
      assert.match(result.detail, /EACCES/);
      assert.deepEqual(result.removed, ["6.01.02"]);
      assert.equal(await exists(locked), true, "删不掉的目录保留,不影响其余清理");
      assert.equal(await exists(deletable), false);
      assert.ok(logs.some((m) => m.includes("EACCES")));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("downloadDir/keepDir 缺失时报错,不落成盲删", async () => {
    await assert.rejects(
      () => removeStaleVersionDirs({ downloadDir: "", keepDir: "/x/6.01.06", log: () => {} }),
      /downloadDir/,
    );
    await assert.rejects(
      () => removeStaleVersionDirs({ downloadDir: "/x", keepDir: "", log: () => {} }),
      /keepDir/,
    );
  });
});
