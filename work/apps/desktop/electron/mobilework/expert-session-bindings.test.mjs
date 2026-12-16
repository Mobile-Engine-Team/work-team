import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

import {
  EXPERT_SESSION_BINDING_LIMIT,
  clearExpertSessionBinding,
  expertSessionBindingCount,
  resetExpertSessionBindings,
  resolveExpertSessionBinding,
  setExpertSessionBinding,
} from "./expert-session-bindings.mjs";

function validBinding(overrides = {}) {
  return {
    sessionId: "ses_1",
    workspaceId: "ws_1",
    kind: "expert",
    slug: "finance-analyst",
    primaryAgentId: "finance-analyst",
    displayName: "财务分析师",
    revision: "rev-1",
    ...overrides,
  };
}

describe("expert session bindings", () => {
  beforeEach(() => resetExpertSessionBindings());

  it("按 sessionID 解析登记的绑定", () => {
    const result = setExpertSessionBinding(validBinding());
    assert.equal(result.ok, true);
    const resolved = resolveExpertSessionBinding("ses_1");
    assert.equal(resolved?.slug, "finance-analyst");
    assert.equal(resolved?.kind, "expert");
    assert.equal(resolved?.displayName, "财务分析师");
    assert.equal(typeof resolved?.updatedAt, "number");
  });

  it("查不到绑定返回 null 而不是抛错 —— 「该会话不能改专家」是正常结论", () => {
    assert.equal(resolveExpertSessionBinding("ses_missing"), null);
    assert.equal(resolveExpertSessionBinding(""), null);
    assert.equal(resolveExpertSessionBinding(undefined), null);
  });

  it("覆盖登记同一会话（revision 随发送刷新，不产生第二条）", () => {
    setExpertSessionBinding(validBinding());
    setExpertSessionBinding(validBinding({ revision: "rev-2", displayName: "财务分析师 v2" }));
    assert.equal(expertSessionBindingCount(), 1);
    assert.equal(resolveExpertSessionBinding("ses_1")?.revision, "rev-2");
    assert.equal(resolveExpertSessionBinding("ses_1")?.displayName, "财务分析师 v2");
  });

  it("身份字段缺失一律拒绝登记 —— 半个身份不如没有", () => {
    for (const missing of ["sessionId", "workspaceId", "slug", "primaryAgentId", "displayName"]) {
      const result = setExpertSessionBinding(validBinding({ [missing]: "   " }));
      assert.equal(result.ok, false, `${missing} 为空时不应登记`);
      assert.equal(result.errorCode, "invalid-binding");
    }
    assert.equal(expertSessionBindingCount(), 0);
  });

  it("kind 只接受 expert / team，revision 必须是字符串", () => {
    assert.equal(setExpertSessionBinding(validBinding({ kind: "skill" })).ok, false);
    assert.equal(setExpertSessionBinding(validBinding({ kind: undefined })).ok, false);
    assert.equal(setExpertSessionBinding(validBinding({ revision: 3 })).ok, false);
    assert.equal(setExpertSessionBinding(validBinding({ kind: "team" })).ok, true);
  });

  it("revision 允许空串（召唤当刻还没拿到，之后由发送前的核验覆盖补齐）", () => {
    assert.equal(setExpertSessionBinding(validBinding({ revision: "" })).ok, true);
    assert.equal(resolveExpertSessionBinding("ses_1")?.revision, "");
  });

  it("解绑后不再解析得到，重复解绑不报错", () => {
    setExpertSessionBinding(validBinding());
    assert.deepEqual(clearExpertSessionBinding("ses_1"), { ok: true, cleared: true });
    assert.equal(resolveExpertSessionBinding("ses_1"), null);
    assert.deepEqual(clearExpertSessionBinding("ses_1"), { ok: true, cleared: false });
    assert.deepEqual(clearExpertSessionBinding(""), { ok: true, cleared: false });
  });

  it("超过容量上限按最久未更新淘汰", () => {
    for (let index = 0; index < EXPERT_SESSION_BINDING_LIMIT; index += 1) {
      setExpertSessionBinding(validBinding({ sessionId: `ses_${index}` }));
    }
    assert.equal(expertSessionBindingCount(), EXPERT_SESSION_BINDING_LIMIT);
    setExpertSessionBinding(validBinding({ sessionId: "ses_new" }));
    assert.equal(expertSessionBindingCount(), EXPERT_SESSION_BINDING_LIMIT);
    assert.equal(resolveExpertSessionBinding("ses_new")?.slug, "finance-analyst");
    assert.equal(resolveExpertSessionBinding("ses_0"), null);
  });

  it("非对象入参不抛错，按无效登记处理", () => {
    assert.equal(setExpertSessionBinding(undefined).ok, false);
    assert.equal(setExpertSessionBinding("ses_1").ok, false);
    assert.equal(expertSessionBindingCount(), 0);
  });
});
