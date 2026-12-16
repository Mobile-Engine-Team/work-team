import { describe, expect, it } from "bun:test";

import { groupModelOptionsBySupplier } from "@/components/model-select-groups";

import {
  WorkspaceModelReadinessCoordinator,
  loadWorkspaceModels,
  type WorkspaceConfiguredModel,
  type WorkspaceModelLoadResult,
  type WorkspaceModelPreparationInput,
  type WorkspaceModelPurpose,
} from "./workspace-model-readiness";

const baseModel = {
  id: "provider-a",
  name: "Provider A",
  baseUrl: "https://api.example.com/v1",
  modelId: "model-x",
  apiKey: "sk-test",
  enabled: true,
};

describe("可用性恢复不取消在途模型准备", () => {
  const ready: WorkspaceModelLoadResult = {
    options: [{ providerID: "provider-a", modelID: "model-x", title: "Model X", providerName: "Provider A" }],
    runtimeDefault: { providerID: "provider-a", modelID: "model-x" },
  };

  it("首发读回报告可达时保留本次 runtime 准备，最终返回 ready", async () => {
    const coordinator = new WorkspaceModelReadinessCoordinator({ retryDelaysMs: [] });
    let invalidated = true;
    let aborted = false;
    const result = await coordinator.prepare("new-account", async ({ signal }) => {
      // 真实请求先报告可达，恢复订阅同步执行；随后 loader 才返回模型。
      invalidated = coordinator.invalidate("new-account", { preserveInFlight: true });
      aborted = signal.aborted;
      return ready;
    });
    expect(result.status).toBe("ready");
    expect(result.purpose).toBe("runtime");
    expect(invalidated).toBe(false);
    expect(aborted).toBe(false);
  });

  it("退避期间恢复可达也不取消正在重试的准备", async () => {
    const coordinator = new WorkspaceModelReadinessCoordinator({
      retryDelaysMs: [1],
      wait: async (_delay, signal) => {
        expect(coordinator.getSnapshot("retry").status).toBe("retrying");
        expect(coordinator.invalidate("retry", { preserveInFlight: true })).toBe(false);
        expect(signal.aborted).toBe(false);
      },
    });
    const result = await coordinator.prepare("retry", async ({ attempt }) => {
      if (attempt === 0) throw new Error("fetch failed");
      return ready;
    });
    expect(result.status).toBe("ready");
    expect(result.attempt).toBe(1);
  });

  it("失败终态在恢复后失效，下一次准备重新读取运行时", async () => {
    const coordinator = new WorkspaceModelReadinessCoordinator({ retryDelaysMs: [] });
    const failed = await coordinator.prepare("failed", async () => { throw new Error("fetch failed"); });
    expect(failed.status).toBe("unreachable");
    expect(coordinator.invalidate("failed", { preserveInFlight: true })).toBe(true);
    expect((await coordinator.prepare("failed", async () => ready)).status).toBe("ready");
  });

  it("已完成的 ready 快照仍会失效，避免复用重启前的模型", async () => {
    const coordinator = new WorkspaceModelReadinessCoordinator({ retryDelaysMs: [] });
    await coordinator.prepare("settled", async () => ready);
    expect(coordinator.invalidate("settled", { preserveInFlight: true })).toBe(true);
    expect(coordinator.getSnapshot("settled").status).toBe("loading");
  });

  it("配置变更的显式失效仍可取消在途准备", async () => {
    const coordinator = new WorkspaceModelReadinessCoordinator({ retryDelaysMs: [] });
    let invalidated = false;
    let aborted = false;
    await coordinator.prepare("changed", async ({ signal }) => {
      invalidated = coordinator.invalidate("changed");
      aborted = signal.aborted;
      return ready;
    });
    expect(invalidated).toBe(true);
    expect(aborted).toBe(true);
    expect(coordinator.getSnapshot("changed").status).toBe("loading");
  });
});

/**
 * catalog / runtime 两种用途的边界：catalog 是「展示」，必须在本地配置处收口，
 * 一个字节都不许碰引擎；runtime 才向引擎核对实际可用目录。
 */
describe("loadWorkspaceModels 的 catalog / runtime 分界", () => {
  type Spies = {
    input: WorkspaceModelPreparationInput;
    registered: string[];
    reloads: string[];
    engineReads: number;
  };

  function spies(
    configured: WorkspaceConfiguredModel[],
    runtimeResult: WorkspaceModelLoadResult = {
      options: [
        {
          providerID: "provider-a",
          modelID: "model-x",
          title: "Model X",
          providerName: "Provider A",
        },
      ],
      runtimeDefault: { providerID: "provider-a", modelID: "model-x" },
    },
  ): Spies {
    const state: Spies = {
      input: {
        workspaceId: "ws-test",
        workspaceKind: "local",
        workspaceRoot: "/tmp/ws-test",
        hasLocalBridge: true,
        listConfiguredModels: async () => configured,
        readRuntime: async () => {
          state.engineReads += 1;
          return runtimeResult;
        },
      },
      registered: [],
      reloads: [],
      engineReads: 0,
    };
    return state;
  }

  async function load(state: Spies, purpose: WorkspaceModelPurpose) {
    return await loadWorkspaceModels(state.input, {
      attempt: 0,
      signal: new AbortController().signal,
      purpose,
    });
  }

  const credentialLessModel: WorkspaceConfiguredModel = {
    ...baseModel,
    apiKey: "",
  };

  it("catalog：原生 OAuth 模型可选，且不投影凭据或唤醒引擎", async () => {
    const state = spies([]);
    const nativeOption = {
      providerID: "openai",
      modelID: "gpt-6-sol-fast",
      title: "GPT-6 Sol Fast",
      providerName: "OpenAI",
    };
    Object.assign(state.input, {
      listNativeCatalog: async () => [nativeOption],
    });

    const result = await load(state, "catalog");

    expect(result.options).toEqual([nativeOption]);
    expect(result.emptyKind).toBeUndefined();
    expect(state.engineReads).toBe(0);
    expect(state.registered).toEqual([]);
    expect(state.reloads).toEqual([]);
  });

  it("原生目录按模型引用去重，runtime 与远端不读取本机原生目录", async () => {
    const state = spies([baseModel]);
    let nativeReads = 0;
    state.input.listNativeCatalog = async () => {
      nativeReads += 1;
      return [
        { providerID: baseModel.id, modelID: baseModel.modelId, title: "duplicate", providerName: "duplicate" },
        { providerID: "openai", modelID: "native-only", title: "Native", providerName: "OpenAI" },
      ];
    };
    expect((await load(state, "catalog")).options).toHaveLength(2);
    expect((await load(state, "runtime")).options.map((option) => option.modelID)).toEqual(["model-x"]);
    state.input.workspaceKind = "remote";
    expect((await load(state, "catalog")).options.map((option) => option.modelID)).toEqual(["model-x"]);
    expect(nativeReads).toBe(1);
  });

  it("catalog：本地可用模型直接成为展示选项，零引擎请求", async () => {
    const state = spies([{ ...baseModel, modelId: "model-x" }]);

    const result = await load(state, "catalog");

    expect(result).toEqual({
      options: [
        {
          providerID: "provider-a",
          modelID: "model-x",
          title: "model-x",
          providerName: "Provider A",
        },
      ],
      runtimeDefault: null,
    });
    expect(state.engineReads).toBe(0);
    expect(state.registered).toEqual([]);
    expect(state.reloads).toEqual([]);
  });

  it("catalog：本地展示名 `<系列> · <模型>` 必须拆开（否则每个模型各成一个分组）", async () => {
    // 2026-09-18 用户现场：模型按钮把每个模型名显示成一个「xx系列」分组。
    // 根因是 catalog 读把 store 组装出来的合成名（`MOMA系列 · 九天236B-测试`）整串
    // 当成了 providerName，而选择器按 providerName 分组（引擎投影 providers.jsonc
    // 早已把两者拆开，所以 runtime 读一直是好的）。
    const moma = [
      { ...baseModel, id: "moma-coding-auto", name: "MOMA系列 · Coding-Auto", modelId: "moma/coding-auto" },
      { ...baseModel, id: "moma-jiutian236b-test", name: "MOMA系列 · 九天236B-测试", modelId: "jiutian236b-test" },
      { ...baseModel, id: "moma-dsv4", name: "MOMA系列 · DeepSeek-V4", modelId: "moma/dsv4" },
    ];

    const result = await load(spies(moma), "catalog");

    expect(result.options.map((option) => [option.providerName, option.title])).toEqual([
      ["MOMA系列", "Coding-Auto"],
      ["MOMA系列", "九天236B-测试"],
      ["MOMA系列", "DeepSeek-V4"],
    ]);

    // 用户可见结论：同一系列下的多个 provider 只产生一个分组。
    const grouped = groupModelOptionsBySupplier(
      result.options.map((option) => ({
        providerID: option.providerID,
        modelID: option.modelID,
        title: option.title,
        description: option.providerName,
        behaviorTitle: "",
        behaviorLabel: "",
        behaviorDescription: "",
        behaviorValue: null,
        isFree: false,
        isConnected: true,
      })),
      new Set<string>(),
    );
    expect(grouped.supplierGroups).toHaveLength(1);
    expect(grouped.supplierGroups[0]?.supplier).toBe("MOMA系列");
    expect(grouped.supplierGroups[0]?.models).toHaveLength(3);
  });

  it("catalog：本地无可展示模型时给出终态（不重试），交给 banner 引导去设置页", async () => {
    const empty = await load(spies([]), "catalog");
    expect(empty).toMatchObject({
      options: [],
      emptyKind: "empty",
      failureReason: "workspace-empty",
      retryable: false,
    });

    const unauthorized = await load(spies([credentialLessModel]), "catalog");
    expect(unauthorized).toMatchObject({
      options: [],
      emptyKind: "auth-required",
      failureReason: "provider-auth",
      retryable: false,
    });
  });

  // 云端/官方目录条目的凭据只存在于主进程：`models:list` 返回前被
  // redactRemoteModel 抹空 appId/appKey/apiKey，MoMA 类条目更是只有登录态 bearer。
  // 展示集若按「我们自己的凭据够不够注册」筛，默认（全云端）安装的冷工作区模型
  // 列表会变成空 —— 这就是本用例钉住的回归。
  const officialGatewayModel: WorkspaceConfiguredModel = {
    ...baseModel,
    id: "moma-coding-auto",
    modelId: "moma/coding-auto",
    apiKey: "",
    officialRemote: true,
    auth: { type: "gateway", appId: "", appKey: "", capability: "", apiKey: "", host: "moma.hq.cmcc" },
  };
  const officialMomaAutoModel: WorkspaceConfiguredModel = {
    ...officialGatewayModel,
    id: "mw-auto",
    modelId: "auto",
    auth: { type: "gateway", appId: "", appKey: "", capability: "", apiKey: "", host: "moma.hq.cmcc" },
  };

  it("catalog：云端/官方模型（凭据在主进程、渲染层已抹空）照常出现在列表里", async () => {
    const state = spies([officialMomaAutoModel, officialGatewayModel]);

    const result = await load(state, "catalog");

    expect(result.options.map((option) => `${option.providerID}/${option.modelID}`)).toEqual([
      "mw-auto/auto",
      "moma-coding-auto/moma/coding-auto",
    ]);
    expect(state.engineReads).toBe(0);
  });

  it("catalog：官方模型不必由渲染层注册（注册判据只服务 runtime 路径）", async () => {
    const state = spies([officialGatewayModel]);

    await load(state, "catalog");
    const runtime = await load(state, "runtime");

    // runtime 的 eligible 仍按「我们自己有没有凭据」筛：官方条目的注册由主进程投影
    // 完成，这里绝不能拿空凭据把它重新写进 providers.jsonc。
    expect(state.registered).toEqual([]);
    // 展示判据放行不等于跳过运行时校验：这里的 runtime 结果由 readRuntime 直接给出。
    expect(runtime.options[0]?.providerID).toBe("provider-a");
    expect(state.engineReads).toBe(1);
  });

  it("展示判据的真值表与桌面端 isProjectableModel 对齐", async () => {
    const cases: Array<[string, WorkspaceConfiguredModel, boolean]> = [
      ["gateway（含凭据被抹空的云端条目）", officialGatewayModel, true],
      ["gateway（MoMA，本就没有静态凭据）", officialMomaAutoModel, true],
      ["panzhi（auth 里带凭据）", { ...baseModel, apiKey: "", auth: { type: "panzhi", appId: "a", appKey: "k" } }, true],
      ["juzhi（auth 里带凭据）", { ...baseModel, apiKey: "", auth: { type: "juzhi", apiKey: "k", apiSecret: "s", modelId: "m", modelSource: "private" } }, true],
      ["bearer + apiKey", { ...baseModel, apiKey: "sk-x" }, true],
      ["bearer 无 apiKey", { ...baseModel, apiKey: "" }, false],
      ["未启用", { ...baseModel, apiKey: "sk-x", enabled: false }, false],
      ["缺 baseUrl", { ...baseModel, apiKey: "sk-x", baseUrl: "  " }, false],
      ["缺 modelId", { ...baseModel, apiKey: "sk-x", modelId: "" }, false],
    ];

    for (const [name, model, displayable] of cases) {
      const result = await load(spies([model]), "catalog");
      expect(result.options.length > 0, name).toBe(displayable);
    }
  });

  it("runtime：只读引擎核对，且不把 catalog 的结论当成已验证", async () => {
    const state = spies([{ ...baseModel, modelId: "model-x" }]);

    const catalog = await load(state, "catalog");
    expect(catalog.options).toHaveLength(1);
    expect(state.engineReads).toBe(0);
    const runtime = await load(state, "runtime");
    expect(state.engineReads).toBe(1);
    expect(runtime.options).toHaveLength(1);
    expect(runtime.runtimeDefault).toEqual({ providerID: "provider-a", modelID: "model-x" });
    expect(state.registered).toEqual([]);
    expect(state.reloads).toEqual([]);
  });

  it("catalog 读不抢占在飞的 runtime 读：不 cancel、不覆盖，等 runtime 自己收尾", async () => {
    const coordinator = new WorkspaceModelReadinessCoordinator({ retryDelaysMs: [] });
    const runtimeResult: WorkspaceModelLoadResult = {
      options: [
        {
          providerID: "provider-a",
          modelID: "model-x",
          title: "Model X",
          providerName: "Provider A",
        },
      ],
      runtimeDefault: { providerID: "provider-a", modelID: "model-x" },
    };
    let releaseRuntime = () => {};
    const runtimePending = new Promise<WorkspaceModelLoadResult>((resolve) => {
      releaseRuntime = () => resolve(runtimeResult);
    });
    const pendingRuntime = coordinator.prepare(
      "ws-race",
      () => runtimePending,
      { purpose: "runtime" },
    );
    let catalogLoads = 0;

    // 展示侧的 catalog 读在 runtime 读未落地时到达：必须让路（抢占会 cancel 掉
    // 发送路径正 await 的验证读，让它静默退化成「只本地可见」）。
    const catalog = await coordinator.prepare(
      "ws-race",
      async () => {
        catalogLoads += 1;
        return { options: [], runtimeDefault: null };
      },
      { purpose: "catalog" },
    );

    expect(catalogLoads).toBe(0);
    expect(catalog.status).toBe("loading");
    expect(catalog.purpose).toBe("runtime");

    releaseRuntime();
    const settled = await pendingRuntime;
    expect(settled.status).toBe("ready");
    expect(settled.purpose).toBe("runtime");
    expect(coordinator.getSnapshot("ws-race")).toBe(settled);
  });
});

describe("preserveReady", () => {
  const readyResult: WorkspaceModelLoadResult = {
    options: [
      {
        providerID: "provider-a",
        modelID: "model-x",
        title: "Model X",
        providerName: "Provider A",
      },
    ],
    runtimeDefault: { providerID: "provider-a", modelID: "model-x" },
  };

  it("已就绪时后台刷新不经过 loading，成功后换成新列表", async () => {
    const coordinator = new WorkspaceModelReadinessCoordinator({ retryDelaysMs: [] });
    const seen: string[] = [];
    coordinator.subscribe("ws-keep", () => {
      seen.push(coordinator.getSnapshot("ws-keep").status);
    });
    await coordinator.prepare("ws-keep", async () => readyResult, { purpose: "runtime" });
    seen.length = 0;

    const next = await coordinator.prepare(
      "ws-keep",
      async () => ({
        options: [
          {
            providerID: "provider-b",
            modelID: "model-y",
            title: "Model Y",
            providerName: "Provider B",
          },
        ],
        runtimeDefault: null,
      }),
      { purpose: "runtime", force: true, preserveReady: true },
    );

    expect(seen).toEqual(["ready"]);
    expect(next.status).toBe("ready");
    expect(next.options[0]?.providerID).toBe("provider-b");
    expect(coordinator.getSnapshot("ws-keep").options[0]?.modelID).toBe("model-y");
  });

  it("后台刷新失败时保留原来的就绪列表", async () => {
    const coordinator = new WorkspaceModelReadinessCoordinator({ retryDelaysMs: [] });
    await coordinator.prepare("ws-keep", async () => readyResult, { purpose: "runtime" });

    const next = await coordinator.prepare(
      "ws-keep",
      async () => {
        throw new Error("provider list failed");
      },
      { purpose: "runtime", force: true, preserveReady: true },
    );

    expect(next.status).toBe("ready");
    expect(next.options[0]?.providerID).toBe("provider-a");
    expect(coordinator.getSnapshot("ws-keep").status).toBe("ready");
  });
});
