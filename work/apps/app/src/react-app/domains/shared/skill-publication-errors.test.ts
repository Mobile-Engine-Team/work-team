import { beforeEach, expect, test } from "bun:test";
import { reconcileUserSkills, resetUserSkillReconciliationForTests, type ReconcileUserSkillsOptions } from "./reconcile-user-skills";
import { resetScopedRegistryMutationQueuesForTests } from "./scoped-registry-mutation";
import type { SkillOverrides } from "./skill-enablement";

beforeEach(() => { resetUserSkillReconciliationForTests(); resetScopedRegistryMutationQueuesForTests(); });
function fixture() {
  const error = Object.assign(new Error("publication failed"), { status: 502, causeCode: "skills_overlay_sync_failed", traceId: "trace-1", details: { skill: "demo" } });
  let registry: SkillOverrides = {};
  const state = { attempts: 0, fail: true };
  const options: ReconcileUserSkillsOptions = {
    accountId: "account", workspaceId: "workspace",
    readRegistry: async () => registry,
    writeRegistry: async (_id: string, value: SkillOverrides) => { registry = value; },
    client: {
      listSkills: async () => ({ items: [{ name: "demo", description: "Demo", path: "/skills/demo/SKILL.md", scope: "global" }] }),
      setRuntimeSkills: async () => { state.attempts++; if (state.fail) throw error; },
    },
  };
  return { error, options, state };
}

test("一次发布失败直接报告，不隐式重试或请求重载", async () => {
  const f = fixture();
  await expect(reconcileUserSkills(f.options)).rejects.toBe(f.error);
  expect(f.state.attempts).toBe(1);
});

test("连续显式重试失败保留完整 causeCode、traceId 和 details", async () => {
  const f = fixture();
  for (let attempt = 0; attempt < 3; attempt++) {
    await expect(reconcileUserSkills(f.options)).rejects.toMatchObject({ causeCode: "skills_overlay_sync_failed", traceId: "trace-1", details: { skill: "demo" } });
  }
  expect(f.state.attempts).toBe(3);
});

test("不可重试错误原样上报，一次调用只尝试一次", async () => {
  const f = fixture();
  f.error.status = 403; f.error.causeCode = "forbidden";
  await expect(reconcileUserSkills(f.options)).rejects.toBe(f.error);
  expect(f.state.attempts).toBe(1);
});

test("失败后可再次显式发布，不保留卡死的重试或待重载状态", async () => {
  const f = fixture();
  await expect(reconcileUserSkills(f.options)).rejects.toBe(f.error);
  f.state.fail = false;
  await expect(reconcileUserSkills(f.options)).resolves.toMatchObject({ registryChanged: false });
  expect(f.state.attempts).toBe(2);
});
