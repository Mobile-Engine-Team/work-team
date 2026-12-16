import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { createFileLog } from "./file-log.mjs";

async function tempDir() {
  return mkdtemp(path.join(os.tmpdir(), "file-log-test-"));
}

function totalSize(entries) {
  return entries.reduce((sum, entry) => sum + entry.size, 0);
}

describe("createFileLog", () => {
  it("writes scoped lines to the per-scope files", async () => {
    const dir = await tempDir();
    try {
      const logger = createFileLog({ logDir: dir, janitorIntervalMs: 0 });
      logger.log("main", "info", ["hello", { a: 1 }]);
      logger.log("renderer", "error", [new Error("boom")]);
      logger.dispose();

      const main = await readFile(path.join(dir, "main.log"), "utf8");
      assert.match(main, /\[INFO\] \[main\] hello \{"a":1\}\n$/);
      const renderer = await readFile(path.join(dir, "renderer.log"), "utf8");
      assert.match(renderer, /\[ERROR\] \[renderer\] Error: boom/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("serializes circular objects without throwing", async () => {
    const dir = await tempDir();
    try {
      const logger = createFileLog({ logDir: dir, janitorIntervalMs: 0 });
      const circular = {};
      circular.self = circular;
      logger.log("main", "warn", [circular]);
      logger.dispose();
      const main = await readFile(path.join(dir, "main.log"), "utf8");
      assert.match(main, /\[WARN\] \[main\]/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("rotates files past maxFileBytes into a single .old.log archive", async () => {
    const dir = await tempDir();
    try {
      const logger = createFileLog({ logDir: dir, maxFileBytes: 200, janitorIntervalMs: 0 });
      logger.log("main", "info", ["x".repeat(120)]);
      logger.log("main", "info", ["y".repeat(120)]);
      logger.log("main", "info", ["z".repeat(120)]);
      logger.dispose();

      const names = await readdir(dir);
      assert.ok(names.includes("main.log"));
      assert.ok(names.includes("main.old.log"));
      const archive = await readFile(path.join(dir, "main.old.log"), "utf8");
      assert.match(archive, /y{120}/);
      const active = await readFile(path.join(dir, "main.log"), "utf8");
      assert.match(active, /z{120}/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("enforces the total budget by deleting archives before older files", async () => {
    const dir = await tempDir();
    try {
      await writeFile(path.join(dir, "main.log"), "a".repeat(100));
      await writeFile(path.join(dir, "main.old.log"), "b".repeat(100));
      await writeFile(path.join(dir, "services.log"), "c".repeat(100));
      // Make services.log the oldest non-archive file.
      const old = new Date(Date.now() - 60_000);
      await utimes(path.join(dir, "services.log"), old, old);
      const newer = new Date();
      await utimes(path.join(dir, "main.log"), newer, newer);

      const logger = createFileLog({ logDir: dir, budgetBytes: 150, janitorIntervalMs: 0 });
      logger.enforceBudget();
      logger.dispose();

      const names = await readdir(dir);
      assert.ok(!names.includes("main.old.log"), "archive deleted first");
      assert.ok(!names.includes("services.log"), "oldest file deleted next");
      assert.ok(names.includes("main.log"));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("counts extraDirs (crash dumps) against the budget", async () => {
    const dir = await tempDir();
    const crashDir = await tempDir();
    try {
      await mkdir(path.join(crashDir, "pending"), { recursive: true });
      const dumpPath = path.join(crashDir, "pending", "a.dmp");
      const mainLogPath = path.join(dir, "main.log");
      await writeFile(dumpPath, "d".repeat(300));
      await writeFile(mainLogPath, "e".repeat(100));
      // Linux filesystems may expose identical mtimes for these two writes. The
      // budget policy must prefer a crash dump over a canonical active log even
      // when age cannot break the tie.
      const sameMtime = new Date(Date.now() - 60_000);
      await utimes(dumpPath, sameMtime, sameMtime);
      await utimes(mainLogPath, sameMtime, sameMtime);

      const logger = createFileLog({
        logDir: dir,
        extraDirs: [crashDir],
        budgetBytes: 100,
        janitorIntervalMs: 0,
      });
      logger.enforceBudget();
      logger.dispose();

      const crashFiles = await readdir(path.join(crashDir, "pending"));
      assert.equal(crashFiles.length, 0, "dump deleted to satisfy budget");
      const logStats = await stat(mainLogPath);
      assert.equal(logStats.size, 100, "active log kept when budget allows");
    } finally {
      await rm(dir, { recursive: true, force: true });
      await rm(crashDir, { recursive: true, force: true });
    }
  });

  it("keeps the engine audit history out of the budget sweep", async () => {
    const dir = await tempDir();
    try {
      const auditDir = path.join(dir, "engine", "production", "server", "sdk", "audit");
      await mkdir(auditDir, { recursive: true });
      const recordPath = path.join(auditDir, "records--2026-10-20T02-00-12-000Z--1--fixture.ndjson");
      const diagnosticPath = path.join(dir, "engine", "production", "server", "sdk", "backend.ndjson");
      await writeFile(recordPath, "r".repeat(50));
      await writeFile(diagnosticPath, "b".repeat(300));
      // 审批记录只写不改，时间戳永远比诊断日志旧：回收顺序会先删它，必须被排除在候选之外。
      const oldest = new Date(Date.now() - 600_000);
      await utimes(recordPath, oldest, oldest);

      const logger = createFileLog({ logDir: dir, budgetBytes: 100, janitorIntervalMs: 0 });
      logger.enforceBudget();
      logger.dispose();

      const exists = (file) => stat(file).then(() => true, () => false);
      assert.ok(await exists(recordPath), "audit history survives the sweep");
      assert.equal(await exists(diagnosticPath), false, "diagnostic logs still pay for the budget");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("keeps total size within budget under sustained writes", async () => {
    const dir = await tempDir();
    try {
      const logger = createFileLog({
        logDir: dir,
        budgetBytes: 2_000,
        maxFileBytes: 500,
        janitorIntervalMs: 0,
      });
      for (let i = 0; i < 60; i += 1) {
        logger.log("main", "info", [`line ${i} ${"x".repeat(100)}`]);
        logger.log("services", "info", [`chunk ${i} ${"y".repeat(100)}`]);
      }
      logger.enforceBudget();
      logger.dispose();

      const names = await readdir(dir);
      const entries = [];
      for (const name of names) {
        entries.push(await stat(path.join(dir, name)));
      }
      assert.ok(totalSize(entries) <= 2_500, `total ${totalSize(entries)} within budget + one active file`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("hookConsole mirrors console output into main.log", async () => {
    const dir = await tempDir();
    try {
      const logger = createFileLog({ logDir: dir, janitorIntervalMs: 0 });
      const restore = logger.hookConsole();
      console.warn("hooked-warning");
      restore();
      logger.dispose();
      const main = await readFile(path.join(dir, "main.log"), "utf8");
      assert.match(main, /\[WARN\] \[main\] hooked-warning/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("writerFor prefixes service chunks and tolerates empty input", async () => {
    const dir = await tempDir();
    try {
      const logger = createFileLog({ logDir: dir, janitorIntervalMs: 0 });
      const writer = logger.writerFor("services", "runtime");
      writer.write("daemon ready\n");
      writer.write("");
      writer.write(null);
      logger.dispose();
      const services = await readFile(path.join(dir, "services.log"), "utf8");
      assert.match(services, /\[services:runtime\] daemon ready\n/);
      assert.equal(services.trim().split("\n").length, 1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
