import assert from "node:assert/strict";
import test from "node:test";

import {
  canonicalSkillAuthContract,
  normalizeSkillAuthContract,
  validateExternalSkillAuthContract,
} from "./skill-auth-contract.mjs";

test("normalizes a V1 external auth contract", () => {
  const contract = normalizeSkillAuthContract({
    name: "partner-order-query",
    metadata: {
      version: "1.2.0",
      mobilework: {
        authContractVersion: 1,
        authSkillId: "partner-order-query",
        requires: {
          tools: ["mobilework_auth_request"],
          env: {
            requiredAll: ["JWT"],
            requiredAny: [],
            optional: ["CMCC_API_URL"],
            purposes: {
              JWT: "查询当前用户订单",
              CMCC_API_URL: "访问订单网关",
            },
          },
        },
      },
    },
  }, { directoryName: "partner-order-query" });

  assert.equal(contract?.authSkillId, "partner-order-query");
  assert.equal(contract?.packageVersion, "1.2.0");
  assert.deepEqual(validateExternalSkillAuthContract(contract, {
    directoryName: "partner-order-query",
  }), []);
});

test("normalizes legacy flat env and only permits an unambiguous ID fallback", () => {
  const contract = normalizeSkillAuthContract({
    name: "legacy-skill",
    metadata: {
      mobileclaw: {
        requires: {
          tools: ["mobilework_auth_request"],
          env: ["JWT"],
        },
      },
    },
  }, { directoryName: "legacy-skill" });
  assert.equal(contract?.authSkillId, "legacy-skill");
  assert.equal(contract?.usedLegacyIdFallback, true);
  assert.deepEqual(contract?.requiredAll, ["JWT"]);
  assert.deepEqual(validateExternalSkillAuthContract(contract, {
    directoryName: "legacy-skill",
  }), []);

  const mismatched = normalizeSkillAuthContract({
    name: "legacy-skill",
    metadata: { mobileclaw: { requires: { env: ["JWT"] } } },
  }, { directoryName: "different-directory" });
  assert.equal(mismatched?.authSkillId, "");
});

test("rejects mismatched IDs, retired names, missing purposes and protected names", () => {
  const contract = normalizeSkillAuthContract({
    name: "external-skill",
    metadata: {
      mobilework: {
        authContractVersion: 1,
        authSkillId: "another-id",
        requires: {
          tools: [],
          env: {
            requiredAll: ["MOBILEWORK_STAFF_UID"],
            optional: ["NODE_OPTIONS"],
          },
        },
      },
    },
  }, { directoryName: "external-skill" });
  const codes = validateExternalSkillAuthContract(contract, {
    directoryName: "external-skill",
  }).map((violation) => violation.code);
  assert.ok(codes.includes("AUTH_SKILL_ID_MISMATCH"));
  assert.ok(codes.includes("AUTH_TOOL_REQUIRED"));
  assert.ok(codes.includes("ENV_NAME_RETIRED"));
  assert.ok(codes.includes("ENV_NOT_ALLOWED"));
  assert.ok(codes.includes("AUTH_PURPOSE_REQUIRED"));
});

test("accepts new cloud requirements and optional credentials without a client registry", () => {
  const contract = normalizeSkillAuthContract({
    name: "new-business",
    metadata: { mobilework: {
      authContractVersion: 1,
      authSkillId: "new-business",
      requires: { tools: ["mobilework_auth_request"], env: {
        requiredAll: ["NEW_BIZ_API_KEY"],
        optional: ["NEW_BIZ_SECRET"],
        purposes: { NEW_BIZ_API_KEY: "业务接口", NEW_BIZ_SECRET: "可选凭据" },
      } },
    } },
  }, { directoryName: "new-business" });
  assert.deepEqual(validateExternalSkillAuthContract(contract, { directoryName: "new-business" }), []);
  assert.deepEqual(canonicalSkillAuthContract(contract).computedAtomicGroups, []);
});

test("rejects business key aliases that collide on Windows", () => {
  const contract = normalizeSkillAuthContract({
    name: "alias-skill",
    metadata: { mobileclaw: { requires: {
      tools: ["mobilework_auth_request"], env: ["NEW_BIZ_KEY", "new_biz_key"],
    } } },
  }, { directoryName: "alias-skill" });
  assert.ok(validateExternalSkillAuthContract(contract, { directoryName: "alias-skill" })
    .some((violation) => violation.code === "ENV_NOT_ALLOWED"));
});

test("canonical form is independent from declaration ordering", () => {
  const base = {
    source: "mobilework",
    skillName: "external-skill",
    authSkillId: "external-skill",
    authContractVersion: 1,
    packageVersion: "1",
    tools: ["mobilework_auth_request"],
    requiredAll: ["JWT", "CMCC_API_URL"],
    requiredAny: [["MOBILEWORK_ENV_NAME", "JWT"]],
    optional: [],
    purposes: { JWT: "token", CMCC_API_URL: "url", MOBILEWORK_ENV_NAME: "env" },
    declaredEnv: ["JWT", "CMCC_API_URL", "MOBILEWORK_ENV_NAME"],
    usedLegacyIdFallback: false,
  };
  const left = canonicalSkillAuthContract(base);
  const right = canonicalSkillAuthContract({
    ...base,
    requiredAll: [...base.requiredAll].reverse(),
    requiredAny: [base.requiredAny[0].toReversed()],
    declaredEnv: [...base.declaredEnv].reverse(),
  });
  assert.deepEqual(left, right);
});
