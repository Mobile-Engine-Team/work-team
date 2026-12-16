// feedback-report 的权限决策片段：只收 L2/L3、按会话分文件、损坏片段不拖垮打包。
// 运行：node --test electron/mobilework/feedback-perm.test.mjs

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  PERMISSION_DECISIONS_STAGING_DIR,
  collectFeedbackPermissionDecisions,
  writeFeedbackPermissionDecisions,
} from "./feedback-report.mjs";

async function withTempDir(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "mw-feedback-perm-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

describe("writeFeedbackPermissionDecisions / collectFeedbackPermissionDecisions", () => {
  it("只保留 L2/L3；全是 L0/L1 时不写文件", async (t) => {
    const dir = await withTempDir(t);
    await writeFeedbackPermissionDecisions({
      stagingDir: dir,
      sessionId: "s1",
      decisions: [
        { level: "L0", categoryKey: "a" },
        { level: "L1", categoryKey: "b" },
      ],
    });
    assert.deepEqual(await collectFeedbackPermissionDecisions(dir), []);

    await writeFeedbackPermissionDecisions({
      stagingDir: dir,
      sessionId: "s1",
      decisions: [
        { level: "L2", categoryKey: "c" },
        { level: "L3", categoryKey: "d" },
      ],
    });
    const sessions = await collectFeedbackPermissionDecisions(dir);
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].sessionId, "s1");
    assert.deepEqual(
      sessions[0].items.map((item) => item.level),
      ["L2", "L3"],
    );
  });

  it("记录档位与开启时间（SRS 4.1.7）；非法档位回落默认", async (t) => {
    const dir = await withTempDir(t);
    await writeFeedbackPermissionDecisions({
      stagingDir: dir,
      sessionId: "s_mode",
      decisions: [{ level: "L2" }],
      mode: "full",
      modeChangedAt: 1700000000000,
    });
    await writeFeedbackPermissionDecisions({
      stagingDir: dir,
      sessionId: "s_bad_mode",
      decisions: [{ level: "L3" }],
      mode: "yolo",
      modeChangedAt: "not-a-number",
    });
    const sessions = await collectFeedbackPermissionDecisions(dir);
    const full = sessions.find((item) => item.sessionId === "s_mode");
    const fallback = sessions.find((item) => item.sessionId === "s_bad_mode");
    assert.equal(full.mode, "full");
    assert.equal(full.modeChangedAt, 1700000000000);
    assert.equal(fallback.mode, "default");
    assert.equal(fallback.modeChangedAt, null);
  });

  it("按会话分文件，多个会话合并成一个数组", async (t) => {
    const dir = await withTempDir(t);
    for (const sessionId of ["s1", "s2"]) {
      await writeFeedbackPermissionDecisions({
        stagingDir: dir,
        sessionId,
        decisions: [{ level: "L3", categoryKey: sessionId }],
      });
    }
    const sessions = await collectFeedbackPermissionDecisions(dir);
    assert.deepEqual(sessions.map((item) => item.sessionId).sort(), ["s1", "s2"]);
  });

  it("拒绝空 sessionId 与纯点段", async (t) => {
    const dir = await withTempDir(t);
    await assert.rejects(
      () =>
        writeFeedbackPermissionDecisions({
          stagingDir: dir,
          sessionId: "",
          decisions: [{ level: "L2" }],
        }),
      /sessionId/,
    );
    await assert.rejects(
      () =>
        writeFeedbackPermissionDecisions({
          stagingDir: dir,
          sessionId: "..",
          decisions: [{ level: "L2" }],
        }),
      /sessionId/,
    );
  });

  it("目录不存在时返回空数组", async (t) => {
    const dir = await withTempDir(t);
    assert.deepEqual(
      await collectFeedbackPermissionDecisions(path.join(dir, "missing")),
      [],
    );
    assert.equal(PERMISSION_DECISIONS_STAGING_DIR, "permission");
  });
});
