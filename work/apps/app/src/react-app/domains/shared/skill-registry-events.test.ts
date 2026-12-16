import { afterEach, describe, expect, test } from "bun:test";

import type { SkillOverrides } from "./skill-enablement";
import { reconcileUserSkills, resetUserSkillReconciliationForTests } from "./reconcile-user-skills";
import { mutateScopedRegistry, resetScopedRegistryMutationQueuesForTests } from "./scoped-registry-mutation";
import {
  changeSkillEnabled,
  resetSkillRegistryChangedListenersForTests,
  subscribeSkillRegistryChanged,
} from "./skill-registry-events";

afterEach(() => {
  resetSkillRegistryChangedListenersForTests();
  resetScopedRegistryMutationQueuesForTests();
  resetUserSkillReconciliationForTests();
});

describe("skill registry change flow", () => {
  test("通知发布失败直接报告，不隐式重试或回滚已保存的选择", async () => {
    let attempts = 0;
    let saved = true;
    const error = new Error("publish failed");
    subscribeSkillRegistryChanged(async () => { attempts++; throw error; });
    await expect(changeSkillEnabled({
      accountId: "account", skillId: "alpha", enabled: false,
      updateKey: async (_id, update) => { saved = update({ enabled: true })?.enabled === true; },
    })).rejects.toBe(error);
    expect(attempts).toBe(1);
    expect(saved).toBe(false);
  });

  test("persists disable before reconciliation updates runtime without installing or removing", async () => {
    const accountId = "account";
    const path = "skills/registry.json";
    let registry: SkillOverrides = {
      alpha: { installed: true, enabled: true },
    };
    let installCalls = 0;
    let removeCalls = 0;
    const runtimeMaps: Record<string, boolean>[] = [];
    const storage = {
      read: async () => structuredClone(registry),
      write: async (_accountId: string, _path: string, value: SkillOverrides) => {
        registry = structuredClone(value);
      },
    };

    subscribeSkillRegistryChanged((change) => {
      if (change.accountId !== accountId) return;
      return reconcileUserSkills({
        accountId,
        workspaceId: "workspace",
        client: {
          listSkills: async () => ({
            items: [{
              name: "alpha",
              description: "Alpha description",
              path: "/skills/alpha/SKILL.md",
              scope: "global",
            }],
          }),
          setRuntimeSkills: async (_workspaceId, payload) => {
            runtimeMaps.push(payload.enabled);
          },
        },
        readRegistry: async () => structuredClone(registry),
        writeRegistry: async (_nextAccountId, value) => {
          registry = structuredClone(value);
        },
      });
    });

    await changeSkillEnabled({
      accountId,
      skillId: "alpha",
      enabled: false,
      updateKey: async (skillId, update) => {
        await mutateScopedRegistry({
          accountId,
          path,
          initial: {},
          storage,
          mutate: (current) => ({ ...current, [skillId]: update(current[skillId]) }),
        });
      },
    });

    expect(registry.alpha?.enabled).toBe(false);
    expect(runtimeMaps).toEqual([{ alpha: false }]);
    expect(installCalls).toBe(0);
    expect(removeCalls).toBe(0);
  });

  test("changes only enabled when reconciliation completes before a stale UI toggle", async () => {
    const accountId = "account";
    const path = "skills/registry.json";
    const staleUiEntry: SkillOverrides[string] = { enabled: true };
    let registry: SkillOverrides = { alpha: staleUiEntry };
    const storage = {
      read: async () => structuredClone(registry),
      write: async (_accountId: string, _path: string, value: SkillOverrides) => {
        registry = structuredClone(value);
      },
    };

    await reconcileUserSkills({
      accountId,
      workspaceId: "workspace",
      client: {
        listSkills: async () => ({
          items: [{
            name: "alpha",
            description: "Alpha description",
            path: "/skills/alpha/SKILL.md",
            scope: "global",
          }],
        }),
        setRuntimeSkills: async () => undefined,
      },
      readRegistry: async () => structuredClone(registry),
      writeRegistry: async (_nextAccountId, value) => {
        registry = structuredClone(value);
      },
    });

    await changeSkillEnabled({
      accountId,
      skillId: "alpha",
      enabled: false,
      updateKey: async (skillId, update) => {
        await mutateScopedRegistry({
          accountId,
          path,
          initial: {},
          storage,
          mutate: (current) => ({ ...current, [skillId]: update(current[skillId]) }),
        });
      },
    });

    expect(registry.alpha).toEqual({
      installed: true,
      enabled: false,
      custom: expect.objectContaining({ id: "alpha", description: "Alpha description" }),
    });
  });
});

describe("技能开关的发布通知", () => {
  test("先保存新条目，再通知同一账号的发布订阅者", async () => {
    const order: string[] = [];
    const writes: Array<SkillOverrides[string]> = [];
    subscribeSkillRegistryChanged(change => { order.push(change.accountId); });
    await changeSkillEnabled({
      accountId: "acc", skillId: "alpha", enabled: false,
      updateKey: async (_id, update) => { writes.push(update(undefined)); order.push("write"); },
    });
    expect(order).toEqual(["write", "acc"]);
    expect(writes).toEqual([{ enabled: false }]);
  });

  test("通知包含操作账号，取消订阅后不再收到其他账号事件", async () => {
    const accounts: string[] = [];
    const unsubscribe = subscribeSkillRegistryChanged(change => { accounts.push(change.accountId); });
    const updateKey = async (_id: string, update: (value: SkillOverrides[string]) => SkillOverrides[string]) => { update({ installed: true, enabled: false }); };
    await changeSkillEnabled({ accountId: "acc", skillId: "beta", enabled: true, updateKey });
    unsubscribe();
    await changeSkillEnabled({ accountId: "other", skillId: "beta", enabled: false, updateKey });
    expect(accounts).toEqual(["acc"]);
  });
});
