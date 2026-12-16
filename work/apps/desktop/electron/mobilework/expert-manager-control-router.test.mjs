import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { routeExpertManagerControl } from "./expert-manager-control-router.mjs";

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

function hostStub(overrides = {}) {
  const calls = [];
  return {
    calls,
    async resolve(sessionId) {
      calls.push(["resolve", sessionId]);
      return { ok: true, binding: sessionId === "ses_1" ? binding : null };
    },
    async readSource(sessionId) {
      calls.push(["readSource", sessionId]);
      return { ok: true, expert: { slug: binding.slug }, manifest: {}, resources: [] };
    },
    async propose(sessionId, input) {
      calls.push(["propose", sessionId, input]);
      return { ok: true, proposalId: "prop_1", summary: "expert.json 字段：agents" };
    },
    ...overrides,
  };
}

describe("expert manager control router", () => {
  it("resolve 按 sessionId 转给 host", async () => {
    const host = hostStub();
    const response = await routeExpertManagerControl({
      method: "POST",
      pathname: "/expert-manager/resolve",
      input: { sessionId: " ses_1 " },
      host,
    });
    assert.equal(response?.statusCode, 200);
    assert.deepEqual(response?.body, { ok: true, binding });
    assert.deepEqual(host.calls, [["resolve", "ses_1"]]);
  });

  it("read-source 转给 host", async () => {
    const host = hostStub();
    const response = await routeExpertManagerControl({
      method: "POST",
      pathname: "/expert-manager/read-source",
      input: { sessionId: "ses_1" },
      host,
    });
    assert.equal(response?.statusCode, 200);
    assert.equal(response?.body.ok, true);
    assert.deepEqual(host.calls, [["readSource", "ses_1"]]);
  });

  it("propose 只透传三个提案字段，不透传调用方伪造的 slug", async () => {
    const host = hostStub();
    await routeExpertManagerControl({
      method: "POST",
      pathname: "/expert-manager/propose",
      input: {
        sessionId: "ses_1",
        slug: "another-expert",
        expectedRevision: "rev-1",
        manifest: { name: "x" },
        resourceUpdates: [{ path: ".opencode/skills/a/SKILL.md", content: "c" }],
      },
      host,
    });
    assert.deepEqual(host.calls, [[
      "propose",
      "ses_1",
      {
        expectedRevision: "rev-1",
        manifest: { name: "x" },
        resourceUpdates: [{ path: ".opencode/skills/a/SKILL.md", content: "c" }],
      },
    ]]);
  });

  it("业务失败保持 200 —— 工具要读到原因并转述，不能被当成传输故障", async () => {
    const response = await routeExpertManagerControl({
      method: "POST",
      pathname: "/expert-manager/read-source",
      input: { sessionId: "ses_other" },
      host: hostStub({
        async readSource() {
          return { ok: false, errorCode: "no-binding", error: "当前对话没有可修改的专家。" };
        },
      }),
    });
    assert.equal(response?.statusCode, 200);
    assert.equal(response?.body.ok, false);
    assert.equal(response?.body.errorCode, "no-binding");
  });

  it("缺 sessionId 一律 400 语义化错误体", async () => {
    for (const pathname of [
      "/expert-manager/resolve",
      "/expert-manager/read-source",
      "/expert-manager/propose",
    ]) {
      const response = await routeExpertManagerControl({
        method: "POST",
        pathname,
        input: {},
        host: hostStub(),
      });
      assert.equal(response?.statusCode, 400, pathname);
      assert.equal(response?.body.causeCode, "expert_manager_session_required");
    }
  });

  it("未知专家管理动作 404", async () => {
    const response = await routeExpertManagerControl({
      method: "POST",
      pathname: "/expert-manager/commit",
      input: { sessionId: "ses_1" },
      host: hostStub(),
    });
    assert.equal(response?.statusCode, 404);
    assert.equal(response?.body.causeCode, "expert_manager_action_not_found");
  });

  it("非 POST 或非本前缀的请求不接管（返回 null）", async () => {
    const host = hostStub();
    assert.equal(
      await routeExpertManagerControl({ method: "GET", pathname: "/expert-manager/resolve", host }),
      null,
    );
    assert.equal(
      await routeExpertManagerControl({ method: "POST", pathname: "/snapshot", host }),
      null,
    );
    assert.deepEqual(host.calls, []);
  });

  it("host 抛异常时归一为 500 语义化错误体", async () => {
    const response = await routeExpertManagerControl({
      method: "POST",
      pathname: "/expert-manager/resolve",
      input: { sessionId: "ses_1" },
      host: hostStub({
        async resolve() {
          throw new Error("registry exploded");
        },
      }),
    });
    assert.equal(response?.statusCode, 500);
    assert.equal(response?.body.causeCode, "expert_manager_control_failed");
  });
});
