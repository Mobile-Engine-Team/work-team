import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createExpertManagerControlHost } from "./expert-manager-control-host.mjs";

const binding = {
  sessionId: "ses_1",
  workspaceId: "ws_1",
  kind: "expert",
  slug: "finance-analyst",
  primaryAgentId: "finance-analyst",
  displayName: "财务分析师",
  revision: "rev-1",
  updatedAt: 1,
};

function host(overrides = {}) {
  const calls = [];
  const instance = createExpertManagerControlHost({
    resolveBinding: (sessionId) => (sessionId === "ses_1" ? binding : null),
    async readContext(slug, revision) {
      calls.push(["readContext", slug, revision]);
      return {
        ok: true,
        slug,
        kind: "expert",
        primaryAgentId: "finance-analyst",
        revision,
        manifest: { name: "财务分析师" },
        resources: [{ path: ".opencode/skills/a/SKILL.md", content: "旧内容" }],
        limits: { manifestBytes: 1 },
      };
    },
    async createProposal(slug, expectedRevision, proposal) {
      calls.push(["createProposal", slug, expectedRevision, proposal]);
      return {
        ok: true,
        proposalId: "prop_1",
        slug,
        expectedRevision,
        proposedRevision: "rev-2",
        summary: "expert.json 字段：agents",
        diff: "--- a\n+++ b\n@@ 巨大的差异文本 @@",
        expiresAt: 123,
      };
    },
    ...overrides,
  });
  return { instance, calls };
}

describe("expert manager control host", () => {
  it("resolve 返回绑定或 null", async () => {
    const { instance } = host();
    assert.deepEqual(await instance.resolve("ses_1"), { ok: true, binding });
    assert.deepEqual(await instance.resolve("ses_x"), { ok: true, binding: null });
  });

  it("readSource 用注册表里的 slug 与 revision 读源包，调用方无从指定", async () => {
    const { instance, calls } = host();
    const result = await instance.readSource("ses_1");
    assert.deepEqual(calls, [["readContext", "finance-analyst", "rev-1"]]);
    assert.equal(result.ok, true);
    assert.deepEqual(result.expert, {
      slug: "finance-analyst",
      kind: "expert",
      name: "财务分析师",
      primaryAgentId: "finance-analyst",
      revision: "rev-1",
    });
    assert.equal(result.resources.length, 1);
  });

  it("没有绑定时给出可转述给用户的原因，且不碰事务", async () => {
    const { instance, calls } = host();
    for (const result of [await instance.readSource("ses_x"), await instance.propose("ses_x", {})]) {
      assert.equal(result.ok, false);
      assert.equal(result.errorCode, "no-binding");
      assert.match(result.error, /可修改的专家/);
    }
    assert.deepEqual(calls, []);
  });

  it("绑定还没有核验过 revision 时不去读包", async () => {
    const { instance, calls } = host({
      resolveBinding: () => ({ ...binding, revision: "" }),
    });
    const result = await instance.readSource("ses_1");
    assert.equal(result.errorCode, "binding-revision-missing");
    assert.deepEqual(calls, []);
  });

  it("readSource 原样透传事务的失败码，不自己发明", async () => {
    const { instance } = host({
      async readContext() {
        return { ok: false, errorCode: "revision-conflict", error: "源包已变化" };
      },
    });
    assert.deepEqual(await instance.readSource("ses_1"), {
      ok: false,
      errorCode: "revision-conflict",
      error: "源包已变化",
    });
  });

  it("propose 固定 version=1、用注册表的 slug，并要求显式 expected_revision", async () => {
    const { instance, calls } = host();
    const missing = await instance.propose("ses_1", { manifest: {}, resourceUpdates: [] });
    assert.equal(missing.errorCode, "expected-revision-required");
    assert.deepEqual(calls, []);

    await instance.propose("ses_1", {
      expectedRevision: " rev-1 ",
      manifest: { name: "新名字" },
      resourceUpdates: [{ path: ".opencode/skills/a/SKILL.md", content: "新内容" }],
    });
    assert.deepEqual(calls, [[
      "createProposal",
      "finance-analyst",
      "rev-1",
      {
        version: 1,
        manifest: { name: "新名字" },
        resourceUpdates: [{ path: ".opencode/skills/a/SKILL.md", content: "新内容" }],
      },
    ]]);
  });

  it("propose 回执不含完整 diff（不回灌模型上下文），但带 proposalId 与摘要", async () => {
    const { instance } = host();
    const result = await instance.propose("ses_1", {
      expectedRevision: "rev-1",
      manifest: {},
      resourceUpdates: [],
    });
    assert.equal(result.ok, true);
    assert.equal(result.proposalId, "prop_1");
    assert.equal(result.summary, "expert.json 字段：agents");
    assert.equal(result.proposedRevision, "rev-2");
    assert.equal(Object.hasOwn(result, "diff"), false);
    assert.equal(JSON.stringify(result).includes("巨大的差异文本"), false);
  });

  it("提案失败原样透传事务失败码", async () => {
    const { instance } = host({
      async createProposal() {
        return { ok: false, errorCode: "empty-proposal", error: "提案没有产生变化" };
      },
    });
    assert.deepEqual(await instance.propose("ses_1", { expectedRevision: "rev-1" }), {
      ok: false,
      errorCode: "empty-proposal",
      error: "提案没有产生变化",
    });
  });
});
