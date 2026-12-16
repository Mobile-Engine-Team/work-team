import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";

import { createMafFileLog } from "./maf-log.mjs";

let tempDir = "";

afterEach(async () => {
  if (tempDir) await rm(tempDir, { force: true, recursive: true });
  tempDir = "";
});

async function makeTempDir() {
  tempDir = await mkdtemp(path.join(os.tmpdir(), "mobilework-maf-log-"));
  return tempDir;
}

describe("createMafFileLog", () => {
  it("buffers lines and writes them in order on flush", async () => {
    const dir = await makeTempDir();
    const log = createMafFileLog({
      logDir: dir,
      now: () => new Date("2026-09-16T01:02:03.000Z"),
    });
    log.log("INFO", 'role=user scene=app preview="你好" → decision=0 12ms');
    log.log("ERROR", "role=assistant → error: timeout 30001ms");
    await log.dispose();
    const text = await readFile(path.join(dir, "maf.log"), "utf8");
    assert.deepEqual(text.trim().split("\n"), [
      '2026-09-16T01:02:03.000Z [INFO] role=user scene=app preview="你好" → decision=0 12ms',
      "2026-09-16T01:02:03.000Z [ERROR] role=assistant → error: timeout 30001ms",
    ]);
  });

  it("flattens newlines so one entry is one greppable line", async () => {
    const dir = await makeTempDir();
    const log = createMafFileLog({ logDir: dir });
    log.log("INFO", "line1\nline2\r\nline3");
    await log.dispose();
    const text = await readFile(path.join(dir, "maf.log"), "utf8");
    assert.equal(text.trim().split("\n").length, 1);
  });

  it("rotates to .old.log past the 8MB budget", async () => {
    const dir = await makeTempDir();
    const log = createMafFileLog({ logDir: dir });
    // 两条各 ~5MB，第二条触发轮转。队列上限 4MB，须分批 flush 才能攒出 8MB 文件。
    log.log("INFO", "a".repeat(3 * 1024 * 1024));
    await log.flush();
    log.log("INFO", "b".repeat(3 * 1024 * 1024));
    await log.flush();
    log.log("INFO", "c".repeat(3 * 1024 * 1024));
    await log.dispose();
    assert.ok(existsSync(path.join(dir, "maf.old.log")));
    const oldText = await readFile(path.join(dir, "maf.old.log"), "utf8");
    assert.ok(oldText.includes("a".repeat(100)));
    assert.ok(oldText.includes("b".repeat(100)));
    const newText = await readFile(path.join(dir, "maf.log"), "utf8");
    assert.ok(newText.includes("c".repeat(100)));
    assert.ok(!newText.includes("a".repeat(100)));
  });

  it("fails silent when the log dir cannot be created", async () => {
    const dir = await makeTempDir();
    const blocker = path.join(dir, "blocker");
    await writeFile(blocker, "not a dir");
    const log = createMafFileLog({ logDir: path.join(blocker, "sub") });
    log.log("INFO", "hello");
    await log.dispose();
    assert.equal(existsSync(log.filePath), false);
  });
});
