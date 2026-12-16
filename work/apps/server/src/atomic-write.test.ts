/**
 * writeFileAtomic（src/atomic-write.ts）单测：tmp+rename 原子落盘——
 * 覆盖写正常、目录自动创建、写完不留 .tmp 残件（残件会被扫描器当新文件
 * 误拾，reload-watcher 虽忽略 .tmp 后缀，但残件本身就是垃圾）。
 *
 * 临时目录放在包内（.tmp-atomic-write-test-*）而非系统 tmp：本机杀毒会清理
 * /tmp 下的测试产物导致用例抖动。
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "./atomic-write.js";

let tmpDir: string | undefined;

beforeEach(() => {
  tmpDir = mkdtempSync(join(import.meta.dir, ".tmp-atomic-write-test-"));
});

afterEach(() => {
  if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
  tmpDir = undefined;
});

describe("writeFileAtomic", () => {
  test("目标目录不存在时自动创建；内容完整落盘", async () => {
    const target = join(tmpDir as string, "nested", "state.json");
    await writeFileAtomic(target, '{"version":1}');
    expect(readFileSync(target, "utf8")).toBe('{"version":1}');
  });

  test("覆盖写：同路径重复写后者生效", async () => {
    const target = join(tmpDir as string, "state.json");
    await writeFileAtomic(target, "first");
    await writeFileAtomic(target, "second");
    expect(readFileSync(target, "utf8")).toBe("second");
  });

  test("写完不留 .tmp 残件", async () => {
    const target = join(tmpDir as string, "state.json");
    await writeFileAtomic(target, "x");
    const leftovers = readdirSync(tmpDir as string).filter((name) => name.endsWith(".tmp"));
    expect(leftovers).toEqual([]);
    expect(existsSync(target)).toBe(true);
  });
});
