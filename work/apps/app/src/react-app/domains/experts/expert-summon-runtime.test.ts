import { describe, expect, test } from "bun:test";

import { isEngineReloadCancelledError } from "@/react-app/kernel/engine-reload-cancelled";
import {
  hasInteractiveAgent,
  reloadAndVerifyAssetPrimaryAgent,
  shouldAcceptPendingEngineRefresh,
  type ExpertSummonRuntimeDependencies,
} from "./expert-summon-runtime";
import { selectSummonWorkspace } from "./expert-summon-runtime-policy";

describe("selectSummonWorkspace —— 与召唤入口的兜底口径对齐", () => {
  const local = { id: "ws_local", path: "/workspace", workspaceType: "local" as const };
  const remote = { id: "ws_remote", path: "/remote", workspaceType: "remote" as const };

  test("当前激活的工作区与 root 匹配则直接返回", () => {
    expect(selectSummonWorkspace(local, [local, remote], "/workspace")).toBe(local);
  });

  test("会话外召唤（无 active workspace）按 root 匹配本地工作区", () => {
    expect(selectSummonWorkspace(null, [remote, local], "/workspace")).toBe(local);
  });

  test("active 是别的工作区时按 root 匹配，而不是误判已切换", () => {
    const other = { id: "ws_other", path: "/other", workspaceType: "local" as const };
    expect(selectSummonWorkspace(other, [other, local], "/workspace")).toBe(local);
  });

  test("没有匹配 root 的本地工作区则返回 null", () => {
    expect(selectSummonWorkspace(null, [remote], "/workspace")).toBeNull();
    expect(selectSummonWorkspace(null, [local], "/elsewhere")).toBeNull();
    expect(selectSummonWorkspace(null, [], "/workspace")).toBeNull();
  });
});

describe("hasInteractiveAgent", () => {
  test("匹配 name + 可直接交互的 primary/all 模式", () => {
    expect(hasInteractiveAgent([{ name: "novel", mode: "primary" }], "novel")).toBe(true);
    expect(hasInteractiveAgent([{ name: "novel", mode: "all" }], "novel")).toBe(true);
  });

  test("拒绝 subagent、未知/缺失模式、名称不匹配与空 ID", () => {
    expect(hasInteractiveAgent([{ name: "novel", mode: "subagent" }], "novel")).toBe(false);
    expect(hasInteractiveAgent([{ name: "novel", mode: "future" }], "novel")).toBe(false);
    expect(hasInteractiveAgent([{ name: "novel" }], "novel")).toBe(false);
    expect(hasInteractiveAgent([{ name: "other", mode: "primary" }], "novel")).toBe(false);
    expect(hasInteractiveAgent([{ name: "novel", mode: "all" }], "   ")).toBe(false);
    expect(hasInteractiveAgent([], "novel")).toBe(false);
  });
});

describe("shouldAcceptPendingEngineRefresh —— 对齐 0813 EngineReloadResult", () => {
  test("读回主 Agent 则接受", () => {
    expect(shouldAcceptPendingEngineRefresh({
      agentVisibleAfterReload: true,
      reload: { reloaded: false, deferred: false },
    })).toBe(true);
  });

  test("deferred（弹窗/排队）未读回也接受", () => {
    expect(shouldAcceptPendingEngineRefresh({
      agentVisibleAfterReload: false,
      reload: { reloaded: false, deferred: true },
    })).toBe(true);
  });

  test("已 reload 但仍无 Agent 则不接受", () => {
    expect(shouldAcceptPendingEngineRefresh({
      agentVisibleAfterReload: false,
      reload: { reloaded: true, deferred: false },
    })).toBe(false);
  });

  test("reload 失败（未 reload 且未 deferred）则不接受", () => {
    expect(shouldAcceptPendingEngineRefresh({
      agentVisibleAfterReload: false,
      reload: { reloaded: false, deferred: false },
    })).toBe(false);
  });

  test("用户取消则不接受（不能当作 deferred 继续召唤）", () => {
    expect(shouldAcceptPendingEngineRefresh({
      agentVisibleAfterReload: false,
      reload: { reloaded: false, deferred: false, cancelled: true },
    })).toBe(false);
  });
});

describe("reloadAndVerifyAssetPrimaryAgent", () => {
  function deps(overrides: Partial<ExpertSummonRuntimeDependencies> & {
    agentsSequence?: Array<Array<{ name: string; mode: string }>>;
  }): ExpertSummonRuntimeDependencies {
    const sequence = overrides.agentsSequence ?? [[{ name: "lead", mode: "primary" }]];
    let listCalls = 0;
    return {
      resolveWorkspace: async () => ({
        workspaceId: "ws_1",
        opencodeBaseUrl: "http://127.0.0.1:4096",
        opencodeDirectory: "/workspace",
        auth: undefined,
      }),
      listAgents: async () => {
        const agents = sequence[Math.min(listCalls, sequence.length - 1)] ?? [];
        listCalls += 1;
        return agents;
      },
      requestReload: async () => ({ reloaded: true, deferred: false }),
      ...overrides,
    };
  }

  test("live 已有主 Agent 时不请求 reload", async () => {
    let reloadCalls = 0;
    await reloadAndVerifyAssetPrimaryAgent("/workspace", "lead", deps({
      agentsSequence: [[{ name: "lead", mode: "primary" }]],
      requestReload: async () => {
        reloadCalls += 1;
        return { reloaded: true, deferred: false };
      },
    }));
    expect(reloadCalls).toBe(0);
  });

  test("live 已有 mode=all 主 Agent 时不请求 reload", async () => {
    let reloadCalls = 0;
    await reloadAndVerifyAssetPrimaryAgent("/workspace", "lead", deps({
      agentsSequence: [[{ name: "lead", mode: "all" }]],
      requestReload: async () => {
        reloadCalls += 1;
        return { reloaded: true, deferred: false };
      },
    }));
    expect(reloadCalls).toBe(0);
  });

  test("idle 缺 Agent 时 reload 后再校验通过", async () => {
    let reloadCalls = 0;
    await reloadAndVerifyAssetPrimaryAgent("/workspace", "lead", deps({
      agentsSequence: [
        [],
        [{ name: "lead", mode: "primary" }],
      ],
      requestReload: async () => {
        reloadCalls += 1;
        return { reloaded: true, deferred: false };
      },
    }));
    expect(reloadCalls).toBe(1);
  });

  test("idle 缺 Agent 时 reload 后读回 mode=all 也通过", async () => {
    await reloadAndVerifyAssetPrimaryAgent("/workspace", "lead", deps({
      agentsSequence: [
        [],
        [{ name: "lead", mode: "all" }],
      ],
      requestReload: async () => ({ reloaded: true, deferred: false }),
    }));
  });

  test("idle 缺 Agent 且 reload 后仍缺失则抛错", async () => {
    await expect(reloadAndVerifyAssetPrimaryAgent("/workspace", "lead", deps({
      agentsSequence: [[], []],
      requestReload: async () => ({ reloaded: true, deferred: false }),
    }))).rejects.toThrow("reload 后未读回主 Agent：lead");
  });

  test("prompt deferred 时不因未读回而失败", async () => {
    let reloadCalls = 0;
    await reloadAndVerifyAssetPrimaryAgent("/workspace", "lead", deps({
      agentsSequence: [[], []],
      requestReload: async () => {
        reloadCalls += 1;
        return { reloaded: false, deferred: true };
      },
    }));
    expect(reloadCalls).toBe(1);
  });

  test("返回值区分「已生效」与「只能延后」：调用方据此标未生效", async () => {
    const live = await reloadAndVerifyAssetPrimaryAgent("/workspace", "lead", deps({
      agentsSequence: [[{ name: "lead", mode: "primary" }]],
    }));
    expect(live).toEqual({ deferred: false });

    const afterReload = await reloadAndVerifyAssetPrimaryAgent("/workspace", "lead", deps({
      agentsSequence: [[], [{ name: "lead", mode: "primary" }]],
    }));
    expect(afterReload).toEqual({ deferred: false });

    const deferred = await reloadAndVerifyAssetPrimaryAgent("/workspace", "lead", deps({
      agentsSequence: [[], []],
      requestReload: async () => ({ reloaded: false, deferred: true }),
    }));
    expect(deferred).toEqual({ deferred: true });
  });

  test("用户取消则抛 EngineReloadCancelledError 且不再读引擎", async () => {
    let listCalls = 0;
    const promise = reloadAndVerifyAssetPrimaryAgent("/workspace", "lead", deps({
      listAgents: async () => {
        listCalls += 1;
        return [];
      },
      requestReload: async () => ({ reloaded: false, deferred: false, cancelled: true }),
    }));
    await expect(promise).rejects.toThrow("已取消重新加载引擎");
    await promise.catch((error: unknown) => {
      expect(isEngineReloadCancelledError(error)).toBe(true);
    });
    // 只有 reload 前的软校验读了一次。
    expect(listCalls).toBe(1);
  });

  test("reload 失败则抛错", async () => {
    await expect(reloadAndVerifyAssetPrimaryAgent("/workspace", "lead", deps({
      agentsSequence: [[], []],
      requestReload: async () => ({ reloaded: false, deferred: false }),
    }))).rejects.toThrow("引擎 reload 未成功");
  });

  test("requireReload：软校验可见也照走门禁 reload（内容已变，名字可见不算数）", async () => {
    let reloadCalls = 0;
    let listCalls = 0;
    await reloadAndVerifyAssetPrimaryAgent("/workspace", "lead", deps({
      listAgents: async () => {
        listCalls += 1;
        return [{ name: "lead", mode: "primary" }];
      },
      requestReload: async () => {
        reloadCalls += 1;
        return { reloaded: true, deferred: false };
      },
    }), { requireReload: true });
    expect(reloadCalls).toBe(1);
    // 跳过了 reload 前的软校验，只保留 reload 后的读回。
    expect(listCalls).toBe(1);
  });

  test("requireReload：用户取消同样抛 EngineReloadCancelledError", async () => {
    await expect(reloadAndVerifyAssetPrimaryAgent("/workspace", "lead", deps({
      requestReload: async () => ({ reloaded: false, deferred: false, cancelled: true }),
    }), { requireReload: true })).rejects.toThrow("已取消重新加载引擎");
  });
});
