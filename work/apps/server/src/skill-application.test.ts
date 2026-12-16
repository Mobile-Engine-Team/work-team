import { describe, expect, test } from "bun:test";
import { createSkillSnapshot, type SkillPolicyFile, type SkillSnapshot } from "@openwork/mobilework-paths/skill-policy";
import { SkillApplicationCoordinator } from "./skill-application.js";
import { ConfigurationReloadCoordinator } from "./configuration-reload.js";

function fixture(initial: SkillPolicyFile | null = null) {
  let policy = initial;
  let overlay = Object.entries(initial?.published?.enabled ?? {}).filter(([, enabled]) => enabled).map(([id]) => id);
  const events: string[] = [];
  const state = { failPublish: false, failCommit: false, failSave: false };
  const coordinator = new SkillApplicationCoordinator({
    read: async () => policy,
    write: async next => {
      if (state.failSave || (state.failCommit && next.published?.revision === next.desired.revision)) throw new Error("disk full");
      policy = next;
    },
    publish: async (snapshot: SkillSnapshot) => {
      events.push(JSON.stringify(snapshot.enabled));
      if (state.failPublish && snapshot.enabled.bad) throw new Error("invalid skill");
      overlay = Object.entries(snapshot.enabled).filter(([, enabled]) => enabled).map(([id]) => id);
    },
    readEnabledOverlay: async () => ({ present: [...overlay], ready: [...overlay] }),
  });
  return { coordinator, events, state, read: () => policy, overlay: () => overlay, setOverlay: (ids: string[]) => { overlay = ids; } };
}

describe("技能热发布", () => {
  test("正在执行的请求不阻止技能发布，技能发布不终止请求", async () => {
    const f = fixture();
    const requests = new ConfigurationReloadCoordinator({ revision: async () => "v1", release: async () => { throw new Error("不得重载"); } });
    let complete = () => {};
    let running = true;
    const active = await requests.start(() => new Promise<void>(resolve => { complete = () => { running = false; resolve(); }; }));
    expect((await f.coordinator.save({ demo: true })).state).toBe("applied");
    expect((await f.coordinator.save({ demo: false })).state).toBe("applied");
    expect(f.read()?.published?.enabled.demo).toBe(false);
    expect(running).toBe(true);
    complete();
    await active.response;
  });

  test("连续保存依次提交，最后一次用户选择生效", async () => {
    const f = fixture();
    await Promise.all([f.coordinator.save({ demo: true }), f.coordinator.save({ demo: false }), f.coordinator.save({ demo: true })]);
    expect(f.read()?.published?.enabled).toEqual({ demo: true });
    expect(f.events).toEqual(['{"demo":true}', '{"demo":false}', '{"demo":true}']);
  });

  test("发布失败保留旧生效版本；普通请求与自动化请求不参与补做", async () => {
    const f = fixture();
    await f.coordinator.save({ good: true });
    const previous = f.read()?.published;
    f.state.failPublish = true;
    await expect(f.coordinator.save({ good: true, bad: true })).rejects.toThrow("invalid skill");
    expect(f.read()?.published).toEqual(previous);
    expect(f.overlay()).toEqual(["good"]);
    expect(await f.coordinator.status()).toMatchObject({ state: "failed", pendingSkillIds: ["bad"] });
    const calls = f.events.length;
    const requests = new ConfigurationReloadCoordinator({ revision: async () => "v1", release: async () => [] });
    for (const body of [{ parts: [{ text: "你好" }] }, { parts: [{ text: "执行任务" }], system: "优先使用 [skill good]" }]) {
      expect(await requests.admit(async () => body)).toBe(body);
    }
    expect(f.events).toHaveLength(calls);
    f.state.failPublish = false;
    expect((await f.coordinator.ensure()).state).toBe("applied");
  });

  test("策略提交失败回滚覆盖层，不把候选版本冒充生效", async () => {
    const f = fixture();
    await f.coordinator.save({ good: true });
    f.state.failCommit = true;
    await expect(f.coordinator.save({ good: false })).rejects.toThrow("disk full");
    expect(f.read()?.published?.enabled).toEqual({ good: true });
    expect(f.overlay()).toEqual(["good"]);
    expect((await f.coordinator.status()).state).toBe("failed");
  });

  test("保存失败不改变已有选择，删除的托管 id 保留 deny", async () => {
    const f = fixture();
    await f.coordinator.save({ good: true });
    f.state.failSave = true;
    await expect(f.coordinator.save({ other: true })).rejects.toThrow("disk full");
    expect(f.read()?.desired.enabled).toEqual({ good: true });
    f.state.failSave = false;
    await f.coordinator.save({ other: true });
    expect(f.read()?.published?.enabled).toEqual({ good: false, other: true });
  });

  test("多端增量更新合并选择，不覆盖其他技能", async () => {
    const f = fixture();
    await Promise.all([f.coordinator.mutate({ a: true }), f.coordinator.mutate({ b: true })]);
    expect(f.read()?.published?.enabled).toEqual({ a: true, b: true });
  });

  test("安装池变化不依赖界面，保留用户禁用和卸载墓碑", async () => {
    const f = fixture();
    await f.coordinator.save({ disabled: false, removed: true });
    await f.coordinator.reconcile(["disabled", "market", "expert"]);
    expect(f.read()?.published?.enabled).toEqual({ disabled: false, removed: false, market: true, expert: true });
  });

  test("查询与重启不触发发布；显式应用修复覆盖层漂移", async () => {
    const snapshot = createSkillSnapshot({ demo: true });
    const f = fixture({ version: 1, desired: snapshot, published: snapshot });
    expect((await f.coordinator.status()).state).toBe("applied");
    expect(f.events).toEqual([]);
    f.setOverlay([]);
    expect((await f.coordinator.status()).pendingSkillIds).toEqual(["demo"]);
    await f.coordinator.ensure();
    expect(f.overlay()).toEqual(["demo"]);
  });
});

test("相同选择且覆盖层一致不重复发布，漂移仍能显式修复", async () => {
  const f = fixture();
  await f.coordinator.save({ demo: true });
  await f.coordinator.save({ demo: true });
  await f.coordinator.reconcile(["demo"]);
  expect(f.events).toEqual(['{"demo":true}']);
  f.setOverlay([]);
  await f.coordinator.ensure();
  expect(f.events).toHaveLength(2);
  expect(f.overlay()).toEqual(["demo"]);
});
