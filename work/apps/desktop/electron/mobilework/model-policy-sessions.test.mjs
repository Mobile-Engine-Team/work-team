import test from "node:test";
import assert from "node:assert/strict";
import { MODEL_POLICY_CAPABILITY_IDS } from "@openwork/types/model-policy-contract";
import {
  MODEL_POLICY_SESSION_LIMIT,
  clearModelPolicySessions,
  forgetModelPolicySession,
  modelPolicySessionCount,
  resolveModelPolicyCapability,
  setModelPolicySession,
} from "./model-policy-sessions.mjs";

const capabilityId = MODEL_POLICY_CAPABILITY_IDS.deepInsight;

test("登记后按会话解析能力；首尾空白归一，覆盖登记不增加条数", () => {
  clearModelPolicySessions();
  assert.deepEqual(setModelPolicySession({ sessionId: " ses_main ", capabilityId }), { ok: true, capabilityId });
  assert.equal(resolveModelPolicyCapability({ sessionId: "ses_main" }), capabilityId);
  assert.equal(modelPolicySessionCount(), 1);
  assert.deepEqual(setModelPolicySession({ sessionId: "ses_main", capabilityId }), { ok: true, capabilityId });
  assert.equal(modelPolicySessionCount(), 1);
});

test("本会话未登记时沿父会话继承能力，并把子会话登记以便后续直接命中", () => {
  clearModelPolicySessions();
  setModelPolicySession({ sessionId: "ses_parent", capabilityId });
  assert.equal(
    resolveModelPolicyCapability({ sessionId: "ses_child", parentSessionId: "ses_parent" }),
    capabilityId,
  );
  assert.equal(modelPolicySessionCount(), 2);
  // 继承后子会话已登记：后续调用即使不带父会话 id 也直接命中。
  assert.equal(resolveModelPolicyCapability({ sessionId: "ses_child" }), capabilityId);
  // 孙会话沿父链逐层继承（其父会话在第一次调用时已登记）。
  assert.equal(
    resolveModelPolicyCapability({ sessionId: "ses_grandchild", parentSessionId: "ses_child" }),
    capabilityId,
  );
  assert.equal(modelPolicySessionCount(), 3);
});

test("未登记、父会话未登记或空会话 id 返回 null，且不产生登记", () => {
  clearModelPolicySessions();
  assert.equal(resolveModelPolicyCapability({ sessionId: "ses_unknown" }), null);
  assert.equal(resolveModelPolicyCapability({ sessionId: "ses_unknown", parentSessionId: "ses_missing" }), null);
  assert.equal(modelPolicySessionCount(), 0);
  setModelPolicySession({ sessionId: "ses_parent", capabilityId });
  assert.equal(resolveModelPolicyCapability({ sessionId: "", parentSessionId: "ses_parent" }), null);
  assert.equal(resolveModelPolicyCapability({ sessionId: "   ", parentSessionId: "ses_parent" }), null);
  assert.equal(resolveModelPolicyCapability({ sessionId: "ses_child", parentSessionId: "  " }), null);
  for (const input of [undefined, null, "ses_child", 1, {}]) {
    assert.equal(resolveModelPolicyCapability(input), null);
  }
  assert.equal(modelPolicySessionCount(), 1);
});

test("非法登记入参被拒绝：空会话 id、未登记能力、非对象载荷", () => {
  clearModelPolicySessions();
  const emptySession = setModelPolicySession({ sessionId: "  ", capabilityId });
  assert.equal(emptySession.ok, false);
  assert.equal(emptySession.errorCode, "invalid-session-id");
  const unknownCapability = setModelPolicySession({ sessionId: "ses_1", capabilityId: "unknown-capability" });
  assert.equal(unknownCapability.ok, false);
  assert.equal(unknownCapability.errorCode, "unknown-capability");
  assert.equal(setModelPolicySession({ sessionId: "ses_1", capabilityId: 42 }).ok, false);
  for (const input of [undefined, null, "ses_1", 42, {}]) {
    assert.equal(setModelPolicySession(input).ok, false);
  }
  assert.equal(modelPolicySessionCount(), 0);
});

test("容量超限按最久未更新淘汰；覆盖登记刷新更新时间", () => {
  clearModelPolicySessions();
  for (let index = 0; index < MODEL_POLICY_SESSION_LIMIT; index += 1) {
    setModelPolicySession({ sessionId: `ses_${index}`, capabilityId });
  }
  assert.equal(modelPolicySessionCount(), MODEL_POLICY_SESSION_LIMIT);
  // 更新最早登记的会话，把它移到「最近更新」一端。
  setModelPolicySession({ sessionId: "ses_0", capabilityId });
  // 再登记一个新会话，应淘汰当前最久未更新的 ses_1，而不是 ses_0。
  setModelPolicySession({ sessionId: "ses_new", capabilityId });
  assert.equal(modelPolicySessionCount(), MODEL_POLICY_SESSION_LIMIT);
  assert.equal(resolveModelPolicyCapability({ sessionId: "ses_0" }), capabilityId);
  assert.equal(resolveModelPolicyCapability({ sessionId: "ses_1" }), null);
  assert.equal(resolveModelPolicyCapability({ sessionId: "ses_new" }), capabilityId);
});

test("父会话继承的登记同样受容量约束", () => {
  clearModelPolicySessions();
  for (let index = 0; index < MODEL_POLICY_SESSION_LIMIT; index += 1) {
    setModelPolicySession({ sessionId: `ses_${index}`, capabilityId });
  }
  // 父会话 ses_1999 已登记；给子会话继承登记会把最久未更新的 ses_0 淘汰。
  assert.equal(
    resolveModelPolicyCapability({ sessionId: "ses_child", parentSessionId: "ses_1999" }),
    capabilityId,
  );
  assert.equal(modelPolicySessionCount(), MODEL_POLICY_SESSION_LIMIT);
  assert.equal(resolveModelPolicyCapability({ sessionId: "ses_0" }), null);
  assert.equal(resolveModelPolicyCapability({ sessionId: "ses_child" }), capabilityId);
});

test("forgetModelPolicySession 删除单个登记；空 id 与未登记返回 false", () => {
  clearModelPolicySessions();
  setModelPolicySession({ sessionId: "ses_1", capabilityId });
  setModelPolicySession({ sessionId: "ses_2", capabilityId });
  assert.equal(forgetModelPolicySession(" ses_1 "), true);
  assert.equal(resolveModelPolicyCapability({ sessionId: "ses_1" }), null);
  assert.equal(modelPolicySessionCount(), 1);
  assert.equal(forgetModelPolicySession("ses_1"), false);
  assert.equal(forgetModelPolicySession("   "), false);
  assert.equal(forgetModelPolicySession(undefined), false);
});

test("clearModelPolicySessions 清空全部登记（换号/登出）", () => {
  clearModelPolicySessions();
  setModelPolicySession({ sessionId: "ses_1", capabilityId });
  clearModelPolicySessions();
  assert.equal(modelPolicySessionCount(), 0);
  assert.equal(resolveModelPolicyCapability({ sessionId: "ses_1" }), null);
  assert.equal(resolveModelPolicyCapability({ sessionId: "ses_child", parentSessionId: "ses_1" }), null);
});
