// permission-audit.mjs 单测：JSONL 落盘、按天分文件、等级兜底与保留期清理。
// 运行：pnpm --filter @mobilework/desktop test:permission-audit

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  PERMISSION_AUDIT_DIR,
  appendPermissionAuditRecord,
  permissionAuditDirPath,
  prunePermissionAuditFiles,
} from "./permission-audit.mjs";

async function withTempDir(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "mw-permission-audit-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

describe("appendPermissionAuditRecord", () => {
  it("按天写 JSONL，一条一行", async (t) => {
    const dir = await withTempDir(t);
    const now = new Date(2026, 9, 27, 10, 0, 0);
    await appendPermissionAuditRecord({
      userDataDir: dir,
      record: { sessionId: "s1", level: "L2", permission: "bash" },
      now,
    });
    await appendPermissionAuditRecord({
      userDataDir: dir,
      record: { sessionId: "s1", level: "L3", permission: "bash" },
      now,
    });
    const content = await readFile(
      path.join(permissionAuditDirPath(dir), "2026-10-27.jsonl"),
      "utf8",
    );
    const lines = content.trim().split("\n");
    assert.equal(lines.length, 2);
    assert.equal(JSON.parse(lines[1]).level, "L3");
  });

  it("缺少 sessionId / level 或等级非法的记录拒绝写入", async (t) => {
    const dir = await withTempDir(t);
    for (const record of [
      { level: "L2" },
      { sessionId: "s1" },
      { sessionId: "s1", level: "L9" },
    ]) {
      const result = await appendPermissionAuditRecord({ userDataDir: dir, record });
      assert.equal(result.filePath, null);
    }
  });

  it("规则变更记录（permission=policy）同样落盘", async (t) => {
    const dir = await withTempDir(t);
    const now = new Date(2026, 9, 27, 10, 0, 0);
    await appendPermissionAuditRecord({
      userDataDir: dir,
      record: {
        sessionId: "s1",
        level: "L0",
        permission: "policy",
        reason: "mode_change",
      },
      now,
    });
    const content = await readFile(
      path.join(permissionAuditDirPath(dir), "2026-10-27.jsonl"),
      "utf8",
    );
    assert.equal(JSON.parse(content).reason, "mode_change");
  });
});

describe("prunePermissionAuditFiles", () => {
  it("删除超过保留期的文件，保留近期文件", async (t) => {
    const dir = await withTempDir(t);
    const auditDir = permissionAuditDirPath(dir);
    await appendPermissionAuditRecord({
      userDataDir: dir,
      record: { sessionId: "s1", level: "L2" },
      now: new Date(2026, 8, 1, 9, 0, 0),
    });
    await appendPermissionAuditRecord({
      userDataDir: dir,
      record: { sessionId: "s1", level: "L2" },
      now: new Date(2026, 9, 27, 9, 0, 0),
    });
    await prunePermissionAuditFiles({
      userDataDir: dir,
      now: new Date(2026, 9, 27, 10, 0, 0),
    });
    const { readdir } = await import("node:fs/promises");
    const names = await readdir(auditDir);
    assert.deepEqual(names, ["2026-10-27.jsonl"]);
  });

  it("目录不存在时静默返回", async (t) => {
    const dir = await withTempDir(t);
    await prunePermissionAuditFiles({ userDataDir: dir });
  });
});

describe("目录常量", () => {
  it("审计目录固定在 userData 下，避免与日志目录混用", () => {
    assert.equal(permissionAuditDirPath("/data"), path.join("/data", PERMISSION_AUDIT_DIR));
  });
});
