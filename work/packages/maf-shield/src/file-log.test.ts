import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { createMafFileLog } from "./file-log";

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "maf-file-log-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("createMafFileLog", () => {
  test("dir 为空 → null（不落盘）", () => {
    expect(createMafFileLog({ dir: "" })).toBeNull();
    expect(createMafFileLog({ dir: "   " })).toBeNull();
  });

  test("info/error 缓冲后 flush 落盘，格式为单行时间戳+级别", async () => {
    const dir = tempDir();
    const log = createMafFileLog({ dir, fileName: "maf.log", now: () => new Date("2026-09-16T01:02:03.000Z") });
    if (!log) throw new Error("expected logger");
    log.info('facet=input role=user preview="你好" → decision=0 12ms');
    log.error("transport error: timeout");
    // 落盘前文件可以不存在（缓冲中）
    await log.dispose();
    const text = readFileSync(path.join(dir, "maf.log"), "utf8");
    const lines = text.trim().split("\n");
    expect(lines).toEqual([
      '2026-09-16T01:02:03.000Z [INFO] facet=input role=user preview="你好" → decision=0 12ms',
      "2026-09-16T01:02:03.000Z [ERROR] transport error: timeout",
    ]);
  });

  test("message 内换行被压平，保证一行一条", async () => {
    const dir = tempDir();
    const log = createMafFileLog({ dir, fileName: "maf.log" });
    if (!log) throw new Error("expected logger");
    log.info("line1\nline2\r\nline3");
    await log.dispose();
    expect(readFileSync(path.join(dir, "maf.log"), "utf8").trim().split("\n").length).toBe(1);
  });

  test("队列满 flushBytes 自动 flush，不等定时器", async () => {
    const dir = tempDir();
    const log = createMafFileLog({ dir, fileName: "maf.log", flushBytes: 64, flushIntervalMs: 60_000 });
    if (!log) throw new Error("expected logger");
    log.info("x".repeat(128));
    await log.flush();
    expect(existsSync(path.join(dir, "maf.log"))).toBe(true);
    await log.dispose();
  });

  test("超过 maxFileBytes 轮转为 .old.log", async () => {
    const dir = tempDir();
    const log = createMafFileLog({ dir, fileName: "maf.log", maxFileBytes: 100 });
    if (!log) throw new Error("expected logger");
    log.info("a".repeat(80));
    await log.flush();
    log.info("b".repeat(80));
    await log.dispose();
    expect(existsSync(path.join(dir, "maf.old.log"))).toBe(true);
    expect(readFileSync(path.join(dir, "maf.old.log"), "utf8")).toContain("a".repeat(80));
    expect(readFileSync(path.join(dir, "maf.log"), "utf8")).toContain("b".repeat(80));
  });

  test("队列超 maxQueueBytes 丢弃新行，下一批补 dropped 标记", async () => {
    const dir = tempDir();
    const log = createMafFileLog({ dir, fileName: "maf.log", maxQueueBytes: 100, flushIntervalMs: 60_000 });
    if (!log) throw new Error("expected logger");
    log.info("k".repeat(60));
    log.info("x".repeat(60)); // 超限，丢弃
    log.info("y".repeat(60)); // 超限，丢弃
    await log.dispose();
    const text = readFileSync(path.join(dir, "maf.log"), "utf8");
    expect(text).toContain("k".repeat(60));
    expect(text).not.toContain("x".repeat(60));
    expect(text).toContain("dropped 2 line(s)");
  });

  test("目录不可创建/不可写时静默失效，不向调用方抛错", async () => {
    // 用一个「文件当目录」的路径让 mkdir/appendFile 必然失败（ENOTDIR）。
    const blocker = path.join(tempDir(), "blocker");
    writeFileSync(blocker, "not a dir");
    const log = createMafFileLog({ dir: path.join(blocker, "sub"), fileName: "maf.log" });
    if (!log) throw new Error("expected logger");
    log.info("hello");
    await log.dispose();
    expect(existsSync(log.filePath)).toBe(false);
  });
});
