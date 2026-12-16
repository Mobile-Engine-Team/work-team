import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  MODEL_POLICY_CAPABILITIES,
  MODEL_POLICY_CAPABILITY_IDS,
  getModelPolicyCapability,
  getModelPolicyDefinition,
  getModelPolicyParser,
  parseAllowedModels,
} from "@openwork/types/model-policy-contract";

// 「云端模型策略能力」绑定的是内置专家团 slug，而专家团事实源是预置包清单。
// 路径按本文件位置推导（apps/desktop/electron/mobilework → apps/desktop/resources），
// 不依赖 cwd —— node --test 的启动目录可能不同。
const MANIFEST_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../resources/presets/teams/manifest.json",
);

/** @typedef {{ slug: string, name: string, primaryAgentId: string }} TeamManifestEntry */

/** @type {{ version: number, teams: TeamManifestEntry[] }} */
const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));
const teamsBySlug = new Map(manifest.teams.map((team) => [team.slug, team]));

/**
 * 首批接入能力的四个专家团：slug 与其在预置清单里的展示名、主理人 agent id 的对照表。
 *
 * 这是「云端能力生效范围」与「预置包事实源」之间的显式契约：任一侧改名、换主理人或
 * 增删团队，本测试都会失败，逼迫改动者同步确认生效范围，而不是让两边悄悄漂移。
 */
const DEEP_INSIGHT_TEAMS = [
  { slug: "deepinsight-mw", name: "深度研究专家团", primaryAgentId: "deepinsight-dispatcher" },
  { slug: "deepinsight-zyzx-mw-light", name: "智慧巡察专家团", primaryAgentId: "deepinsight-zyzx-light" },
  { slug: "deeptrading-agent-team", name: "财经专家团", primaryAgentId: "deeptrading-mw" },
  { slug: "shoppers-pro", name: "商品推荐专家团", primaryAgentId: "shoppers-pro-team-lead" },
];

test("深度洞察能力绑定的四个专家团真实存在于预置清单，名称与主理人一致", () => {
  const capability = getModelPolicyCapability(MODEL_POLICY_CAPABILITY_IDS.deepInsight);
  assert.ok(capability, "契约缺少 deep-insight 能力");
  // 绑定范围必须恰好是这四个团：多绑（误伤其他会话）与少绑（漏生效）都要在这里暴露。
  assert.deepEqual(
    [...capability.teamSlugs].sort(),
    DEEP_INSIGHT_TEAMS.map((team) => team.slug).sort(),
  );
  for (const expected of DEEP_INSIGHT_TEAMS) {
    const team = teamsBySlug.get(expected.slug);
    assert.ok(team, `预置清单缺少团队 ${expected.slug}`);
    assert.equal(team.name, expected.name, `团队 ${expected.slug} 展示名漂移`);
    assert.equal(team.primaryAgentId, expected.primaryAgentId, `团队 ${expected.slug} 主理人漂移`);
  }
});

test("每个能力绑定的团队 slug 都能在预置清单找到，且不跨能力重复绑定", () => {
  assert.ok(manifest.teams.length > 0, "预置专家团清单为空");
  /** @type {Set<string>} */
  const seen = new Set();
  for (const capability of MODEL_POLICY_CAPABILITIES) {
    assert.ok(capability.teamSlugs.length > 0, `能力 ${capability.id} 未绑定任何团队`);
    for (const slug of capability.teamSlugs) {
      assert.ok(teamsBySlug.has(slug), `能力 ${capability.id} 绑定了预置清单不存在的团队 ${slug}`);
      assert.equal(seen.has(slug), false, `团队 ${slug} 被多个能力重复绑定`);
      seen.add(slug);
    }
  }
});

test("能力引用的每份策略都有定义与解析器，解析器对非法输入返回 null", () => {
  for (const capability of MODEL_POLICY_CAPABILITIES) {
    assert.ok(capability.policyIds.length > 0, `能力 ${capability.id} 未引用任何策略`);
    for (const policyId of capability.policyIds) {
      const definition = getModelPolicyDefinition(policyId);
      assert.ok(definition, `能力 ${capability.id} 引用了未定义的策略 ${policyId}`);
      assert.equal(typeof definition.moduleName, "string");
      assert.ok(definition.moduleName.length > 0, `策略 ${policyId} 缺少 moduleName`);
      assert.ok(definition.configKeys.length > 0, `策略 ${policyId} 缺少 configKeys`);
      const parser = getModelPolicyParser(policyId);
      assert.ok(parser, `策略 ${policyId} 缺少解析器`);
      // 解析失败必须返回 null（调用方据此判为确定性失败、回退内置行为，不得部分采纳）。
      assert.equal(parser({}), null, `策略 ${policyId} 对缺变量应返回 null`);
      assert.equal(
        parser({ [definition.configKeys[0]]: "not-json" }),
        null,
        `策略 ${policyId} 对非法变量应返回 null`,
      );
    }
  }
});

test("allowed_models 解析结果冻结、去重保序，非法输入返回 null", () => {
  const models = parseAllowedModels('["a/b","a/b","c/d"]');
  assert.ok(models);
  assert.deepEqual(models, ["a/b", "c/d"]);
  assert.equal(Object.isFrozen(models), true);
  for (const raw of ["", "[]", '["a-b"]', '["a/b",]', "a/b", null]) {
    assert.equal(parseAllowedModels(raw), null, `应拒绝 ${String(raw)}`);
  }
});
