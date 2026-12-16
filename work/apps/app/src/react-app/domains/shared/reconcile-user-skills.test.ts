import { describe, expect, test } from "bun:test";

import type { SkillPreset } from "./builtin-presets";
import type { SkillOverrides } from "./skill-enablement";
import {
  reconcileSkillRegistry,
  reconcileUserSkills,
  resetUserSkillReconciliationForTests,
  type UserSkillSnapshot,
} from "./reconcile-user-skills";
import {
  resetScopedRegistryWrittenListenersForTests,
  subscribeScopedRegistryWritten,
} from "./scoped-registry-storage-events";

function skill(name: string, description = `${name} description`): UserSkillSnapshot {
  return {
    name,
    description,
    path: `/skills/${name}/SKILL.md`,
    scope: "global",
  };
}

function custom(id: string, name = id, overrides?: Partial<SkillPreset>): SkillPreset {
  return {
    id,
    name,
    description: `${name} custom description`,
    category: "Custom category",
    source: "Custom source",
    trustLevel: "verified",
    allowedTools: ["read"],
    defaultEnabled: false,
    ...overrides,
  };
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
} {
  let resolvePromise: (value: T) => void = () => undefined;
  let rejectPromise: (reason?: unknown) => void = () => undefined;
  const promise = new Promise<T>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });
  return { promise, resolve: resolvePromise, reject: rejectPromise };
}

function memoryRegistry(initial: Record<string, SkillOverrides> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    readRegistry: async (accountId: string) => structuredClone(values.get(accountId) ?? {}),
    writeRegistry: async (accountId: string, registry: SkillOverrides) => {
      values.set(accountId, structuredClone(registry));
    },
  };
}

describe("reconcileSkillRegistry", () => {
  test("discovers skills enabled by default and preserves explicit disabled state", () => {
    const registry: SkillOverrides = {
      disabled: { installed: true, enabled: false },
    };

    expect(reconcileSkillRegistry([skill("new-skill"), skill("disabled")], registry)).toMatchObject({
      "new-skill": { installed: true, enabled: true },
      disabled: { installed: true, enabled: false },
    });
  });

  test("marks missing skills uninstalled and restores tombstones without losing enabled or custom fields", () => {
    const metadata = custom("remembered", "Remembered name");
    const missing = reconcileSkillRegistry([], {
      remembered: { installed: true, enabled: false, custom: metadata },
    });

    expect(missing.remembered).toEqual({ installed: false, enabled: false, custom: metadata });
    expect(reconcileSkillRegistry([skill("remembered")], missing).remembered).toEqual({
      installed: true,
      enabled: false,
      custom: metadata,
    });
  });

  test("removes retired AI workbench skills from disk discovery and account registry", () => {
    const result = reconcileSkillRegistry([skill("blueprint"), skill("mindmap")], {
      blueprint: { installed: true, enabled: true },
      canvas: { installed: false, enabled: false },
      mindmap: { installed: true, enabled: true },
    });

    expect(Object.keys(result)).toEqual(["mindmap"]);
    expect(result.mindmap).toMatchObject({ installed: true, enabled: true });
  });

  test("generates conservative custom metadata for unknown disk skills", () => {
    expect(reconcileSkillRegistry([skill("local-tool", "Local tool description")], {})["local-tool"]).toEqual({
      installed: true,
      enabled: true,
      installedAt: expect.any(Number),
      custom: {
        id: "local-tool",
        name: "local-tool",
        description: "Local tool description",
        category: "本地技能",
        source: "本地安装",
        trustLevel: "third_party",
        allowedTools: [],
        defaultEnabled: true,
      },
    });
  });

  test("新发现条目写 installedAt（agent 落盘/对话式创建的首次发现时刻），已有条目不覆盖", () => {
    const existingAt = 1000;
    const result = reconcileSkillRegistry([skill("created-late"), skill("kept")], {
      kept: { installed: true, enabled: true, installedAt: existingAt },
    });

    // 新发现条目拿到打点时刻；同一次对账里两个新技能各自独立键位，互不影响。
    expect(typeof result["created-late"]?.installedAt).toBe("number");
    // 已有条目保持原时间戳（对账不回填、不覆盖；历史无时间戳条目也不补）。
    expect(result.kept?.installedAt).toBe(existingAt);
    const untouched = reconcileSkillRegistry([skill("legacy")], {
      legacy: { installed: true, enabled: true },
    });
    expect(untouched.legacy?.installedAt).toBeUndefined();
  });

  test("restores missing custom metadata when an unknown tombstone reappears", () => {
    const result = reconcileSkillRegistry([skill("returned", "Returned description")], {
      returned: { installed: false, enabled: false },
    });

    expect(result.returned).toEqual({
      installed: true,
      enabled: false,
      custom: {
        id: "returned",
        name: "returned",
        description: "Returned description",
        category: "本地技能",
        source: "本地安装",
        trustLevel: "third_party",
        allowedTools: [],
        defaultEnabled: true,
      },
    });
  });

  test("does not add custom metadata when a builtin tombstone reappears", () => {
    expect(reconcileSkillRegistry([skill("doc-gen")], {
      "doc-gen": { installed: false, enabled: false },
    })["doc-gen"]).toEqual({ installed: true, enabled: false });
  });

  test("ignores invalid duplicates instead of replacing valid disk metadata", () => {
    const result = reconcileSkillRegistry(
      [skill("local-tool", "Valid description"), skill("local-tool", "")],
      {},
    );

    expect(result["local-tool"]?.custom?.description).toBe("Valid description");
  });

  test("preserves an explicit disabled expert manager state", () => {
    const result = reconcileSkillRegistry([skill("mobilework-expert-manager")], {
      "mobilework-expert-manager": {
        installed: false,
        enabled: false,
        custom: custom("mobilework-expert-manager"),
      },
    });

    expect(result["mobilework-expert-manager"]).toEqual({
      installed: true,
      enabled: false,
      custom: custom("mobilework-expert-manager"),
    });
  });

  test("preserves an explicitly disabled skill creator across reconciliation", () => {
    const diskSkills = [skill("mobilework-skill-creator")];
    const firstRun = reconcileSkillRegistry(diskSkills, {
      "mobilework-skill-creator": { installed: true, enabled: false },
    });
    const afterRestart = reconcileSkillRegistry(diskSkills, structuredClone(firstRun));

    expect(firstRun["mobilework-skill-creator"]).toMatchObject({
      installed: true,
      enabled: false,
    });
    expect(afterRestart["mobilework-skill-creator"]).toMatchObject({
      installed: true,
      enabled: false,
    });
  });

  test("always re-enables required system skills even when the registry disabled them", () => {
    const registry: SkillOverrides = {
      mindmap: { installed: false, enabled: false },
      "cmit-browser": { installed: false, enabled: false },
      "cmjt-desktop-auto": { installed: false, enabled: false },
    };

    const installed = reconcileSkillRegistry([skill("mindmap"), skill("cmit-browser"), skill("cmjt-desktop-auto")], registry);
    expect(installed.mindmap).toMatchObject({
      installed: true,
      enabled: true,
    });
    expect(installed["cmit-browser"]).toMatchObject({
      installed: true,
      enabled: true,
    });
    expect(installed["cmjt-desktop-auto"]).toMatchObject({
      installed: true,
      enabled: true,
    });
    const missing = reconcileSkillRegistry([], registry);
    expect(missing.mindmap).toMatchObject({
      installed: false,
      enabled: false,
    });
    expect(missing["cmit-browser"]).toMatchObject({
      installed: false,
      enabled: false,
    });
    expect(missing["cmjt-desktop-auto"]).toMatchObject({
      installed: false,
      enabled: false,
    });
  });

  test("migrates previous skill-manager state only after canonical install", () => {
    const legacy = {
      installed: true,
      enabled: false,
      installFailed: true,
      custom: custom("skill-manager"),
    };
    const beforeCanonical = reconcileSkillRegistry([skill("skill-manager")], {
      "skill-manager": legacy,
    });
    expect(beforeCanonical["skill-manager"]).toEqual(legacy);
    expect(beforeCanonical["mobilework-skill-creator"]).toBeUndefined();

    const afterCanonical = reconcileSkillRegistry(
      [skill("skill-manager"), skill("mobilework-skill-creator")],
      { "skill-manager": legacy },
    );
    expect(afterCanonical["skill-manager"]).toEqual({
      ...legacy,
      installed: true,
      enabled: false,
    });
    expect(afterCanonical["mobilework-skill-creator"]).toEqual({
      installed: true,
      enabled: false,
      installFailed: true,
      custom: {
        ...custom("skill-manager"),
        id: "mobilework-skill-creator",
        name: "mobilework-skill-creator",
      },
    });
  });

  test("uses skill-manager before skill-creator and keeps canonical state authoritative", () => {
    const canonical = {
      installed: true,
      enabled: true,
      custom: custom("mobilework-skill-creator", "Canonical"),
    };
    const result = reconcileSkillRegistry(
      [skill("skill-manager"), skill("skill-creator"), skill("mobilework-skill-creator")],
      {
        "skill-manager": { installed: true, enabled: true },
        "skill-creator": { installed: true, enabled: true },
        "mobilework-skill-creator": canonical,
      },
    );
    expect(result["skill-manager"]).toEqual({
      installed: true,
      enabled: false,
    });
    expect(result["skill-creator"]).toEqual({
      installed: true,
      enabled: false,
    });
    expect(result["mobilework-skill-creator"]).toEqual(canonical);
  });
});

describe("reconcileSkillRegistry 来源补标（打标体系见 skill-origin-marking）", () => {
  test("新发现条目命中专家清单 → custom 带 expert 来源与包标识", () => {
    const result = reconcileSkillRegistry(
      [skill("deepinsight-report")],
      {},
      new Map([["deepinsight-report", "deepinsight-expert"]]),
    );
    expect(result["deepinsight-report"]).toMatchObject({
      installed: true,
      enabled: true,
      custom: {
        id: "deepinsight-report",
        origin: "expert",
        originRef: "deepinsight-expert",
      },
    });
  });

  test("新发现条目未命中专家清单 → 回填快照无来源标记", () => {
    const result = reconcileSkillRegistry([skill("local-tool", "Local tool description")], {}, new Map());
    expect(result["local-tool"].custom).toEqual({
      id: "local-tool",
      name: "local-tool",
      description: "Local tool description",
      category: "本地技能",
      source: "本地安装",
      trustLevel: "third_party",
      allowedTools: [],
      defaultEnabled: true,
    });
  });

  test("已有 custom 缺 origin：带 assetId 补 market（商城安装是用户动作，优先于 expert）", () => {
    const result = reconcileSkillRegistry(
      [skill("market-skill")],
      { "market-skill": { installed: true, enabled: true, custom: custom("market-skill", "市场技能", { assetId: "asset-9" }) } },
      new Map([["market-skill", "deepinsight-expert"]]),
    );
    expect(result["market-skill"].custom).toMatchObject({
      id: "market-skill",
      assetId: "asset-9",
      origin: "market",
    });
    expect(result["market-skill"].custom?.originRef).toBeUndefined();
  });

  test("已有 custom 缺 origin：无 assetId 且命中专家清单 → 补 expert + 包标识", () => {
    const result = reconcileSkillRegistry(
      [skill("carried-skill")],
      { "carried-skill": { installed: true, enabled: true, custom: custom("carried-skill", "专家携带") } },
      new Map([["carried-skill", "document-generation-expert"]]),
    );
    expect(result["carried-skill"].custom).toMatchObject({
      id: "carried-skill",
      origin: "expert",
      originRef: "document-generation-expert",
    });
  });

  test("已有 custom 的条目不覆盖既有 origin（用户显式动作不被补标改写）", () => {
    const result = reconcileSkillRegistry(
      [skill("imported")],
      {
        imported: {
          installed: true,
          enabled: true,
          custom: custom("imported", "上传导入", { origin: "user_import" }),
        },
      },
      new Map([["imported", "deepinsight-expert"]]),
    );
    expect(result.imported.custom?.origin).toBe("user_import");
    expect(result.imported.custom?.originRef).toBeUndefined();
  });

  test("不传专家清单时行为与旧版一致（仅 assetId 补 market）", () => {
    const result = reconcileSkillRegistry([skill("carried-skill")], {
      "carried-skill": { installed: true, enabled: true, custom: custom("carried-skill", "专家携带") },
    });
    expect(result["carried-skill"].custom?.origin).toBeUndefined();
    const market = reconcileSkillRegistry(
      [skill("market-skill")],
      { "market-skill": { installed: true, enabled: true, custom: custom("market-skill", "市场技能", { assetId: "asset-9" }) } },
    );
    expect(market["market-skill"].custom?.origin).toBe("market");
  });
});

describe("reconcileUserSkills", () => {
  test("首次对账发布新技能，重复对账不再写 registry", async () => {
    resetUserSkillReconciliationForTests();
    const storage = memoryRegistry();
    const payloads: Record<string, boolean>[] = [];
    const options = {
      accountId: "account", workspaceId: "workspace",
      client: {
        listSkills: async () => ({ items: [skill("alpha")] }),
        setRuntimeSkills: async (_id: string, payload: { enabled: Record<string, boolean> }) => { payloads.push(payload.enabled); },
      }, ...storage,
    };
    expect((await reconcileUserSkills(options)).registryChanged).toBe(true);
    expect((await reconcileUserSkills(options)).registryChanged).toBe(false);
    expect(payloads).toEqual([{ alpha: true }, { alpha: true }]);
  });

  test("服务端已应用同一配置时完成对账，客户端没有重载步骤", async () => {
    resetUserSkillReconciliationForTests();
    let publishes = 0;
    const result = await reconcileUserSkills({
      accountId: "account", workspaceId: "workspace", ...memoryRegistry(),
      client: {
        listSkills: async () => ({ items: [skill("poster-skill")] }),
        setRuntimeSkills: async () => { publishes++; return { application: { state: "applied", pendingSkillIds: [] } }; },
      },
    });
    expect(publishes).toBe(1);
    expect(result.registry["poster-skill"]).toMatchObject({ installed: true, enabled: true });
  });

  test("发布失败直接返回错误，保留用户选择供下一次显式发布", async () => {
    resetUserSkillReconciliationForTests();
    const storage = memoryRegistry();
    const error = new Error("publication failed");
    let attempts = 0;
    await expect(reconcileUserSkills({
      accountId: "account", workspaceId: "workspace", ...storage,
      client: {
        listSkills: async () => ({ items: [skill("poster-skill")] }),
        setRuntimeSkills: async () => { attempts++; throw error; },
      },
    })).rejects.toBe(error);
    expect(attempts).toBe(1);
    expect(storage.values.get("account")?.["poster-skill"]).toMatchObject({ installed: true, enabled: true });
  });

  test("外部丢失 registry 元数据时补齐并发布实际启用集合", async () => {
    resetUserSkillReconciliationForTests();
    const storage = memoryRegistry({ account: { alpha: { installed: true, enabled: true } } });
    const payloads: Record<string, boolean>[] = [];
    const options = {
      accountId: "account", workspaceId: "workspace", ...storage,
      client: {
        listSkills: async () => ({ items: [skill("alpha")] }),
        setRuntimeSkills: async (_id: string, payload: { enabled: Record<string, boolean> }) => { payloads.push(payload.enabled); },
      },
    };
    await reconcileUserSkills(options);
    storage.values.set("account", {});
    expect((await reconcileUserSkills(options)).registryChanged).toBe(true);
    expect(payloads).toEqual([{ alpha: true }, { alpha: true }]);
  });

  test("keeps an explicitly disabled expert manager disabled in the runtime payload", async () => {
    resetUserSkillReconciliationForTests();
    const storage = memoryRegistry({
      account: {
        "mobilework-expert-manager": {
          installed: false,
          enabled: false,
          custom: custom("mobilework-expert-manager"),
        },
      },
    });
    const runtimePayloads: Array<Record<string, boolean>> = [];

    await reconcileUserSkills({
      accountId: "account",
      workspaceId: "workspace",
      client: {
        listSkills: async () => ({ items: [skill("mobilework-expert-manager")] }),
        setRuntimeSkills: async (_workspaceId, payload) => {
          runtimePayloads.push(payload.enabled);
        },
      },
      ...storage,
    });

    expect(runtimePayloads).toEqual([{ "mobilework-expert-manager": false }]);
  });

  test("forces required system skills enabled in the runtime payload despite registry disabled state", async () => {
    resetUserSkillReconciliationForTests();
    const storage = memoryRegistry({
      account: {
        mindmap: { installed: true, enabled: false },
        "cmit-browser": { installed: true, enabled: false },
        "cmjt-desktop-auto": { installed: true, enabled: false },
      },
    });
    const runtimePayloads: Array<Record<string, boolean>> = [];

    await reconcileUserSkills({
      accountId: "account",
      workspaceId: "workspace",
      client: {
        listSkills: async () => ({ items: [skill("mindmap"), skill("cmit-browser"), skill("cmjt-desktop-auto")] }),
        setRuntimeSkills: async (_workspaceId, payload) => {
          runtimePayloads.push(payload.enabled);
        },
      },
      ...storage,
    });

    expect(runtimePayloads).toEqual([{ "cmit-browser": true, "cmjt-desktop-auto": true, mindmap: true }]);
    expect(storage.values.get("account")?.["mindmap"]?.enabled).toBe(true);
    expect(storage.values.get("account")?.["cmit-browser"]?.enabled).toBe(true);
    expect(storage.values.get("account")?.["cmjt-desktop-auto"]?.enabled).toBe(true);
  });

  test("omits retired AI workbench skills from the runtime payload and persisted registry", async () => {
    resetUserSkillReconciliationForTests();
    const storage = memoryRegistry({
      account: {
        blueprint: { installed: true, enabled: true },
        mindmap: { installed: true, enabled: true },
      },
    });
    const runtimePayloads: Array<Record<string, boolean>> = [];

    await reconcileUserSkills({
      accountId: "account",
      workspaceId: "workspace",
      client: {
        listSkills: async () => ({ items: [skill("blueprint"), skill("mindmap")] }),
        setRuntimeSkills: async (_workspaceId, payload) => {
          runtimePayloads.push(payload.enabled);
        },
      },
      ...storage,
    });

    expect(runtimePayloads).toEqual([{ mindmap: true }]);
    expect(Object.keys(storage.values.get("account") ?? {})).toEqual(["mindmap"]);
  });

  test("disables both legacy runtime packages after canonical migration", async () => {
    resetUserSkillReconciliationForTests();
    const storage = memoryRegistry({
      account: {
        "skill-manager": { installed: true, enabled: true },
        "skill-creator": { installed: true, enabled: true },
      },
    });
    const runtimePayloads: Array<Record<string, boolean>> = [];

    await reconcileUserSkills({
      accountId: "account",
      workspaceId: "workspace",
      client: {
        listSkills: async () => ({
          items: [
            skill("skill-manager"),
            skill("skill-creator"),
            skill("mobilework-skill-creator"),
          ],
        }),
        setRuntimeSkills: async (_workspaceId, payload) => {
          runtimePayloads.push(payload.enabled);
        },
      },
      ...storage,
    });

    expect(runtimePayloads).toEqual([{
      "skill-manager": false,
      "skill-creator": false,
      "mobilework-skill-creator": true,
    }]);
    expect(storage.values.get("account")?.["skill-manager"]?.enabled).toBe(false);
    expect(storage.values.get("account")?.["skill-creator"]?.enabled).toBe(false);
    expect(storage.values.get("account")?.["mobilework-skill-creator"]?.enabled).toBe(true);
  });

  test("emits a scoped registry storage event after reconciliation writes registry state", async () => {
    resetUserSkillReconciliationForTests();
    resetScopedRegistryWrittenListenersForTests();
    const storage = memoryRegistry();
    const changes: Array<{ accountId: string; path: string }> = [];
    subscribeScopedRegistryWritten((change) => {
      changes.push(change);
    });

    await reconcileUserSkills({
      accountId: "account",
      workspaceId: "workspace",
      client: {
        listSkills: async () => ({ items: [skill("alpha")] }),
        setRuntimeSkills: async () => undefined,
      },
      ...storage,
    });

    expect(changes).toEqual([{ accountId: "account", path: "skills/registry.json" }]);
  });

  test("serializes same-account reconciliation so concurrent runs preserve fields", async () => {
    resetUserSkillReconciliationForTests();
    const firstSnapshot = deferred<{ items: UserSkillSnapshot[] }>();
    const storage = memoryRegistry({
      account: { alpha: { installed: true, enabled: false, custom: custom("alpha") } },
    });
    let listCount = 0;
    const client = {
      listSkills: async () => {
        listCount += 1;
        if (listCount === 1) return firstSnapshot.promise;
        return { items: [skill("alpha"), skill("beta")] };
      },
      setRuntimeSkills: async () => undefined,
    };
    const options = {
      accountId: "account",
      workspaceId: "workspace",
      client,
      ...storage,
    };

    const first = reconcileUserSkills(options);
    const second = reconcileUserSkills(options);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(listCount).toBe(1);
    firstSnapshot.resolve({ items: [skill("alpha")] });
    await Promise.all([first, second]);

    expect(storage.values.get("account")).toEqual({
      alpha: { installed: true, enabled: false, custom: custom("alpha") },
      beta: expect.objectContaining({ installed: true, enabled: true }),
    });
  });

  test("lets delayed account A persist only A while account B alone applies runtime", async () => {
    resetUserSkillReconciliationForTests();
    const delayedA = deferred<{ items: UserSkillSnapshot[] }>();
    const storage = memoryRegistry();
    const runtimeCalls: Array<{ workspaceId: string; enabled: Record<string, boolean> }> = [];
    const client = {
      listSkills: async (_workspaceId: string, accountId?: string) => {
        if (accountId === "A") return delayedA.promise;
        return { items: [skill("b-skill")] };
      },
      setRuntimeSkills: async (workspaceId: string, payload: { enabled: Record<string, boolean> }) => {
        runtimeCalls.push({ workspaceId, enabled: payload.enabled });
      },
    };

    const runA = reconcileUserSkills({
      accountId: "A",
      workspaceId: "workspace-A",
      client: {
        listSkills: (workspaceId) => client.listSkills(workspaceId, "A"),
        setRuntimeSkills: client.setRuntimeSkills,
      },
      ...storage,
    });
    const runB = reconcileUserSkills({
      accountId: "B",
      workspaceId: "workspace-B",
      client: {
        listSkills: (workspaceId) => client.listSkills(workspaceId, "B"),
        setRuntimeSkills: client.setRuntimeSkills,
      },
      ...storage,
    });

    await runB;
    delayedA.resolve({ items: [skill("a-skill")] });
    await runA;

    expect(storage.values.get("A")).toMatchObject({ "a-skill": { installed: true, enabled: true } });
    expect(storage.values.get("B")).toMatchObject({ "b-skill": { installed: true, enabled: true } });
    expect(runtimeCalls).toEqual([{ workspaceId: "workspace-B", enabled: { "b-skill": true } }]);
  });

  test("serializes runtime per workspace and applies the latest account last", async () => {
    resetUserSkillReconciliationForTests();
    const slowRuntimeA = deferred<void>();
    const storage = memoryRegistry();
    const runtimeCalls: Array<{ accountId: string; enabled: Record<string, boolean> }> = [];
    let runtimeAStarted = false;

    const runA = reconcileUserSkills({
      accountId: "A",
      workspaceId: "workspace",
      client: {
        listSkills: async () => ({ items: [skill("a-skill")] }),
        setRuntimeSkills: async (_workspaceId, payload) => {
          runtimeAStarted = true;
          runtimeCalls.push({ accountId: "A", enabled: payload.enabled });
          await slowRuntimeA.promise;
        },
      },
      ...storage,
    });
    while (!runtimeAStarted) await new Promise((resolve) => setTimeout(resolve, 0));

    const runB = reconcileUserSkills({
      accountId: "B",
      workspaceId: "workspace",
      client: {
        listSkills: async () => ({ items: [skill("b-skill")] }),
        setRuntimeSkills: async (_workspaceId, payload) => {
          runtimeCalls.push({ accountId: "B", enabled: payload.enabled });
        },
      },
      ...storage,
    });

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(runtimeCalls).toEqual([{ accountId: "A", enabled: { "a-skill": true } }]);
    slowRuntimeA.resolve();

    await expect(runA).resolves.toMatchObject({ registryChanged: true });
    await expect(runB).resolves.toMatchObject({ registryChanged: true });
    expect(runtimeCalls).toEqual([
      { accountId: "A", enabled: { "a-skill": true } },
      { accountId: "B", enabled: { "b-skill": true } },
    ]);
  });

  test("reapplies X after a stale Y runtime write completes during X to Y to X", async () => {
    resetUserSkillReconciliationForTests();
    const slowY = deferred<void>();
    const storage = memoryRegistry();
    const runtimeCalls: string[] = [];
    let yStarted = false;

    const run = (accountId: string, enabledSkill: string, slow = false) => reconcileUserSkills({
      accountId,
      workspaceId: "workspace",
      client: {
        listSkills: async () => ({ items: [skill(enabledSkill)] }),
        setRuntimeSkills: async () => {
          runtimeCalls.push(accountId);
          if (slow) {
            yStarted = true;
            await slowY.promise;
          }
        },
      },
      ...storage,
    });

    await run("X", "x-skill");
    const y = run("Y", "y-skill", true);
    while (!yStarted) await new Promise((resolve) => setTimeout(resolve, 0));
    const latestX = run("X", "x-skill");

    slowY.resolve();
    await Promise.all([y, latestX]);

    expect(runtimeCalls).toEqual(["X", "Y", "X"]);
  });

  test("retries runtime application after a failure", async () => {
    resetUserSkillReconciliationForTests();
    const storage = memoryRegistry();
    let runtimeAttempts = 0;
    const options = {
      accountId: "account",
      workspaceId: "workspace",
      client: {
        listSkills: async () => ({ items: [skill("retry-skill")] }),
        setRuntimeSkills: async () => {
          runtimeAttempts += 1;
          if (runtimeAttempts === 1) throw new Error("runtime unavailable");
        },
      },
      ...storage,
    };

    await expect(reconcileUserSkills(options)).rejects.toThrow("runtime unavailable");
    await expect(reconcileUserSkills(options)).resolves.toMatchObject({ registryChanged: false });
    expect(runtimeAttempts).toBe(2);
  });

  test("continues a queued runtime reconciliation after its predecessor fails", async () => {
    resetUserSkillReconciliationForTests();
    const failRuntimeA = deferred<void>();
    const storage = memoryRegistry();
    const runtimeAccounts: string[] = [];
    let runtimeAStarted = false;

    const runA = reconcileUserSkills({
      accountId: "A",
      workspaceId: "workspace",
      client: {
        listSkills: async () => ({ items: [skill("a-skill")] }),
        setRuntimeSkills: async () => {
          runtimeAStarted = true;
          runtimeAccounts.push("A");
          await failRuntimeA.promise;
          throw new Error("A runtime failed");
        },
      },
      ...storage,
    });
    while (!runtimeAStarted) await new Promise((resolve) => setTimeout(resolve, 0));

    const runB = reconcileUserSkills({
      accountId: "B",
      workspaceId: "workspace",
      client: {
        listSkills: async () => ({ items: [skill("b-skill")] }),
        setRuntimeSkills: async () => { runtimeAccounts.push("B"); },
      },
      ...storage,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    failRuntimeA.resolve();

    await expect(runA).rejects.toThrow("A runtime failed");
    await expect(runB).resolves.toMatchObject({ registryChanged: true });
    expect(runtimeAccounts).toEqual(["A", "B"]);
  });

  test("发布失败后相同 registry 可显式重试，错误不会毒化队列", async () => {
    resetUserSkillReconciliationForTests();
    const storage = memoryRegistry();
    let attempts = 0;
    const options = {
      accountId: "account", workspaceId: "workspace", ...storage,
      client: {
        listSkills: async () => ({ items: [skill("retry-skill")] }),
        setRuntimeSkills: async () => { if (++attempts === 1) throw new Error("publication failed"); },
      },
    };
    await expect(reconcileUserSkills(options)).rejects.toThrow("publication failed");
    expect((await reconcileUserSkills(options)).registryChanged).toBe(false);
    expect(attempts).toBe(2);
  });

  test("相同账号选择仍提交服务端，服务端拥有发布幂等判据", async () => {
    resetUserSkillReconciliationForTests();
    let calls = 0;
    const options = {
      accountId: "account", workspaceId: "workspace", ...memoryRegistry(),
      client: { listSkills: async () => ({ items: [skill("stable-skill")] }), setRuntimeSkills: async () => { calls++; } },
    };
    await reconcileUserSkills(options);
    expect((await reconcileUserSkills(options)).registryChanged).toBe(false);
    expect(calls).toBe(2);
  });
});


test("发布应答返回前对账保持等待，不创建独立的待重载状态", async () => {
  resetUserSkillReconciliationForTests();
  const publication = deferred<void>();
  let started = false;
  let completed = false;
  const operation = reconcileUserSkills({
    accountId: "account", workspaceId: "workspace", ...memoryRegistry(),
    client: { listSkills: async () => ({ items: [skill("demo")] }), setRuntimeSkills: async () => { started = true; await publication.promise; } },
  }).then(() => { completed = true; });
  while (!started) await new Promise(resolve => setTimeout(resolve, 0));
  expect(completed).toBe(false);
  publication.resolve();
  await operation;
  expect(completed).toBe(true);
});

describe("技能发布与用户选择的生命周期", () => {
  function fixture(initial: SkillOverrides) {
    resetUserSkillReconciliationForTests();
    resetScopedRegistryWrittenListenersForTests();
    const registry = memoryRegistry({ acc: initial });
    const enabledCalls: Record<string, boolean>[] = [];
    const state = { fail: false };
    const options = {
      accountId: "acc", workspaceId: "ws", ...registry,
      client: {
        listSkills: async () => ({ items: [skill("enabled"), skill("extra")] }),
        setRuntimeSkills: async (_id: string, payload: { enabled: Record<string, boolean> }) => {
          enabledCalls.push(payload.enabled);
          if (state.fail) throw new Error("publication failed");
        },
      },
    };
    return { registry, enabledCalls, options, state };
  }

  test("保存禁用选择并完成发布，不存在忙时取消步骤", async () => {
    const f = fixture({ enabled: { installed: true, enabled: false } });
    await reconcileUserSkills(f.options);
    expect(f.enabledCalls).toEqual([{ enabled: false, extra: true }]);
    expect(f.registry.values.get("acc")?.enabled?.enabled).toBe(false);
  });

  test("发布失败保留用户禁用选择和元数据，不回滚为旧 UI 快照", async () => {
    const entry = { installed: true, enabled: false, custom: custom("extra") };
    const f = fixture({ extra: entry });
    f.state.fail = true;
    await expect(reconcileUserSkills(f.options)).rejects.toThrow("publication failed");
    expect(f.registry.values.get("acc")?.extra).toEqual(entry);
    expect(f.enabledCalls).toEqual([{ enabled: true, extra: false }]);
  });

  test("发布失败不删除已安装的新条目，显式重试仍发布该技能", async () => {
    const f = fixture({});
    f.state.fail = true;
    await expect(reconcileUserSkills(f.options)).rejects.toThrow("publication failed");
    expect(f.registry.values.get("acc")?.extra).toMatchObject({ installed: true, enabled: true });
    f.state.fail = false;
    await reconcileUserSkills(f.options);
    expect(f.enabledCalls).toEqual([{ enabled: true, extra: true }, { enabled: true, extra: true }]);
  });

  test("重复发布不改写已规范化的 registry，显式禁用不会漂移", async () => {
    const f = fixture({ extra: { installed: true, enabled: false, custom: custom("extra") } });
    await reconcileUserSkills(f.options);
    const previous = structuredClone(f.registry.values.get("acc"));
    expect((await reconcileUserSkills(f.options)).registryChanged).toBe(false);
    expect(f.registry.values.get("acc")).toEqual(previous);
    expect(f.enabledCalls).toEqual([{ enabled: true, extra: false }, { enabled: true, extra: false }]);
  });
});
