import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  engineDirectoryKey,
  engineDirectoryPath,
  onDiskDirectorySpelling,
  resetOnDiskDirectorySpellingCache,
} from "./on-disk-directory.js";

/**
 * 片 32：登记表的小写拼写 vs 引擎上报的磁盘真实大小写，在**大小写敏感**平台（Linux）上也必须对上。
 * 靠的是「重拼成磁盘拼写」，不是折叠大小写（折叠会把 Linux 上两个真实目录合并）。
 */
afterEach(() => {
  resetOnDiskDirectorySpellingCache();
});

function makeFixture(): { root: string; onDisk: string; lowercased: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), "mw-ondisk-"));
  mkdirSync(join(root, "MobileWork"));
  const onDisk = join(root, "MobileWork", "mw-4");
  mkdirSync(onDisk);
  return {
    root,
    onDisk,
    lowercased: join(root, "mobilework", "mw-4"),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

describe("onDiskDirectorySpelling / engineDirectoryPath", () => {
  test("逐层重拼成磁盘真实大小写；不存在的路径保持原拼写", () => {
    const fixture = makeFixture();
    try {
      expect(onDiskDirectorySpelling(fixture.lowercased)).toBe(fixture.onDisk);
      expect(onDiskDirectorySpelling(join(fixture.root, "ghost"))).toBe(join(fixture.root, "ghost"));
      // realpath 之后仍然保持磁盘拼写（engineDirectoryPath = realpath + 磁盘拼写）
      expect(engineDirectoryPath(fixture.lowercased)).toBe(engineDirectoryPath(fixture.onDisk));
    } finally {
      fixture.cleanup();
    }
  });

  test("linux 口径下：登记表小写 == 引擎上报的磁盘拼写（这是片 32 的目标）", () => {
    const fixture = makeFixture();
    try {
      const registered = engineDirectoryKey(fixture.lowercased, "linux");
      const fromEngine = engineDirectoryKey(fixture.onDisk, "linux");
      expect(registered).toBe(fromEngine);
      // 相邻的真实兄弟目录不能被合并进来（折叠大小写会犯的错）
      mkdirSync(join(fixture.root, "MobileWork", "mw-4-other"));
      resetOnDiskDirectorySpellingCache();
      expect(engineDirectoryKey(join(fixture.root, "MobileWork", "mw-4-other"), "linux")).not.toBe(registered);
    } finally {
      fixture.cleanup();
    }
  });

  test("darwin/win32 口径不变（折叠 + 磁盘拼写都指向同一个键）", () => {
    const fixture = makeFixture();
    try {
      expect(engineDirectoryKey(fixture.lowercased, "darwin")).toBe(engineDirectoryKey(fixture.onDisk, "darwin"));
      expect(engineDirectoryKey(fixture.lowercased, "win32")).toBe(engineDirectoryKey(fixture.onDisk, "win32"));
    } finally {
      fixture.cleanup();
    }
  });

  test("拼写缓存按输入缓存；reset 后重新读盘", () => {
    const fixture = makeFixture();
    try {
      expect(onDiskDirectorySpelling(fixture.lowercased)).toBe(fixture.onDisk);
      // 删掉真实目录后缓存仍返回旧值（引擎重启时会 reset，见 managed-opencode）
      rmSync(fixture.onDisk, { recursive: true, force: true });
      expect(onDiskDirectorySpelling(fixture.lowercased)).toBe(fixture.onDisk);
      resetOnDiskDirectorySpellingCache();
      expect(onDiskDirectorySpelling(fixture.lowercased)).toBe(fixture.lowercased);
    } finally {
      fixture.cleanup();
    }
  });
});
