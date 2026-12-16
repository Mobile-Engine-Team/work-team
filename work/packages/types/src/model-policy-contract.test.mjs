import test from "node:test";
import assert from "node:assert/strict";

import {
  MODEL_POLICY_CAPABILITIES,
  MODEL_POLICY_CAPABILITY_IDS,
  MODEL_POLICY_DEFINITIONS,
  MODEL_POLICY_IDS,
  getModelPolicyCapability,
  getModelPolicyDefinition,
  getModelPolicyParser,
  modelCapabilityIdForTeamSlug,
  modelPolicyIdsForCapability,
  parseAllowedModels,
} from "./model-policy-contract.mjs";

test("allowed_models 只接受非空、去重、provider/model 形式的 JSON 数组字符串", () => {
  assert.deepEqual(parseAllowedModels('["a/b","c/d"]'), ["a/b", "c/d"]);
  assert.deepEqual(parseAllowedModels('["a/b","a/b"]'), ["a/b"]);
  assert.deepEqual(parseAllowedModels('["jiutian/jiutian-lan-236b","z.ai/glm-5.2"]'), [
    "jiutian/jiutian-lan-236b",
    "z.ai/glm-5.2",
  ]);
  for (const raw of [
    undefined,
    null,
    "",
    "[]",
    '["a/b",]',
    "a/b",
    '["a-b"]',
    '["/b"]',
    '["a/"]',
    '["a/b c"]',
    '[1]',
    '{"0":"a/b"}',
    '"a/b"',
  ]) {
    assert.equal(parseAllowedModels(raw), null, `应拒绝 ${String(raw)}`);
  }
});

test("深度洞察能力绑定四个内置专家团，且策略与解析器成对登记", () => {
  const capability = getModelPolicyCapability(MODEL_POLICY_CAPABILITY_IDS.deepInsight);
  assert.ok(capability);
  assert.deepEqual(capability.teamSlugs, [
    "deepinsight-mw",
    "deepinsight-zyzx-mw-light",
    "deeptrading-agent-team",
    "shoppers-pro",
  ]);
  assert.deepEqual(capability.policyIds, [MODEL_POLICY_IDS.autoRouterAllowedModels]);

  const definition = getModelPolicyDefinition(MODEL_POLICY_IDS.autoRouterAllowedModels);
  assert.ok(definition);
  assert.equal(definition.moduleName, "mobilework-models");
  assert.deepEqual(definition.configKeys, ["ALLOWED_MODELS"]);

  const parser = getModelPolicyParser(MODEL_POLICY_IDS.autoRouterAllowedModels);
  assert.ok(parser);
  assert.deepEqual(parser({ ALLOWED_MODELS: '["a/b"]' }), ["a/b"]);
  assert.equal(parser({ ALLOWED_MODELS: "bad" }), null);
});

test("每个登记的策略都有定义与解析器；能力引用的策略都存在", () => {
  assert.deepEqual(Object.keys(MODEL_POLICY_DEFINITIONS).sort(), [MODEL_POLICY_IDS.autoRouterAllowedModels]);
  for (const policyId of Object.keys(MODEL_POLICY_DEFINITIONS)) {
    assert.ok(getModelPolicyParser(policyId), `${policyId} 缺少解析器`);
  }
  for (const capability of MODEL_POLICY_CAPABILITIES) {
    for (const policyId of capability.policyIds) {
      assert.ok(getModelPolicyDefinition(policyId), `${capability.id} 引用了未定义的策略 ${policyId}`);
    }
    assert.deepEqual(modelPolicyIdsForCapability(capability.id), capability.policyIds);
  }
});

test("团队 slug 精确匹配；未登记或空白 slug 不命中", () => {
  assert.equal(modelCapabilityIdForTeamSlug("deepinsight-mw"), MODEL_POLICY_CAPABILITY_IDS.deepInsight);
  assert.equal(modelCapabilityIdForTeamSlug(" shoppers-pro "), MODEL_POLICY_CAPABILITY_IDS.deepInsight);
  for (const slug of ["", "  ", "unknown-team", "deepinsight", undefined, null, 1]) {
    assert.equal(modelCapabilityIdForTeamSlug(slug), null, `不应命中 ${String(slug)}`);
  }
  assert.equal(getModelPolicyCapability("unknown"), null);
  assert.deepEqual(modelPolicyIdsForCapability("unknown"), []);
});
