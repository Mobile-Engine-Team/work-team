import { beforeEach, expect, test } from "bun:test";
import { ensureSkillsEnabledInRegistry } from "./prepare-send-skills";
import { reconcileUserSkills, resetUserSkillReconciliationForTests } from "./reconcile-user-skills";
import { resetScopedRegistryMutationQueuesForTests } from "./scoped-registry-mutation";
import type { SkillOverrides } from "./skill-enablement";

// 安装有效性由 skill-filesystem / engine 安装测试覆盖；此模块仅负责显式选择的持久化。
function fixture(initial: SkillOverrides = {}) {
  let registry = initial;
  const writes: SkillOverrides[] = [];
  const storage = {
    readRegistry: async () => structuredClone(registry),
    writeRegistry: async (_id: string, next: SkillOverrides) => { registry = next; writes.push(next); },
  };
  return { storage, writes, value: () => registry };
}
beforeEach(() => { resetScopedRegistryMutationQueuesForTests(); resetUserSkillReconciliationForTests(); });

test("显式选择启用已安装技能，保留其余条目", async () => {
  const f = fixture({ alpha: { installed: true, enabled: false }, other: { enabled: false } });
  await ensureSkillsEnabledInRegistry({ accountId: "account", skillIds: ["alpha"], ...f.storage });
  expect(f.value()).toEqual({ alpha: { installed: true, enabled: true }, other: { enabled: false } });
});

test("重复选择已启用技能不重复落盘", async () => {
  const f = fixture({ alpha: { installed: true, enabled: true } });
  await ensureSkillsEnabledInRegistry({ accountId: "account", skillIds: ["alpha", "alpha"], ...f.storage });
  expect(f.writes).toHaveLength(0);
});

test("保存失败原样报告，存储不成功不会伪造完成", async () => {
  const f = fixture({ alpha: { enabled: false } });
  const error = new Error("storage failed");
  await expect(ensureSkillsEnabledInRegistry({
    accountId: "account", skillIds: ["alpha"], ...f.storage,
    writeRegistry: async () => { throw error; },
  })).rejects.toBe(error);
  expect(f.value().alpha?.enabled).toBe(false);
});

test("没有账号时不读取其他账号的选择", async () => {
  let reads = 0;
  await ensureSkillsEnabledInRegistry({ accountId: "", skillIds: ["alpha"], readRegistry: async () => { reads++; return {}; } });
  expect(reads).toBe(0);
});

test("显式选择与桌面对账共用写入顺序，不会被旧禁用状态覆盖", async () => {
  const f = fixture({ alpha: { installed: true, enabled: false } });
  const payloads: Record<string, boolean>[] = [];
  await Promise.all([
    ensureSkillsEnabledInRegistry({ accountId: "account", skillIds: ["alpha"], ...f.storage }),
    reconcileUserSkills({
      accountId: "account", workspaceId: "workspace", ...f.storage,
      client: {
        listSkills: async () => ({ items: [{ name: "alpha", description: "Alpha", path: "/skills/alpha/SKILL.md", scope: "global" }] }),
        setRuntimeSkills: async (_id, payload) => { payloads.push(payload.enabled); },
      },
    }),
  ]);
  expect(payloads).toEqual([{ alpha: true }]);
  expect(f.value().alpha?.enabled).toBe(true);
});

test("空选择不创建注册表条目", async () => {
  const f = fixture();
  await ensureSkillsEnabledInRegistry({ accountId: "account", skillIds: [], ...f.storage });
  expect(f.writes).toHaveLength(0);
  expect(f.value()).toEqual({});
});

test("成功选择清除历史安装失败标记", async () => {
  const f = fixture({ alpha: { installed: false, enabled: false, installFailed: true } });
  await ensureSkillsEnabledInRegistry({ accountId: "account", skillIds: ["alpha"], ...f.storage });
  expect(f.value().alpha).toEqual({ installed: true, enabled: true, installFailed: false });
});

test("并发显式选择不同技能不丢失任意一项", async () => {
  const f = fixture();
  await Promise.all(["alpha", "beta"].map(id => ensureSkillsEnabledInRegistry({ accountId: "account", skillIds: [id], ...f.storage })));
  expect(f.value()).toEqual({ alpha: { installed: true, enabled: true }, beta: { installed: true, enabled: true } });
});
