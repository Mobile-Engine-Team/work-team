import { describe, expect, it } from "bun:test";
import { QueryClient } from "@tanstack/react-query";

import type { Client } from "../src/app/types";

import {
  WorkspaceModelReadinessCoordinator,
  classifyWorkspaceModelError,
  classifyWorkspaceModelFailure,
  loadWorkspaceModels,
  type WorkspaceModelLoadContext,
  resolveWorkspaceModelReadinessAction,
  resolveWorkspaceModelSelection,
  workspaceRuntimeModels,
} from "../src/react-app/domains/connections/workspace-model-readiness";
import { OpencodeRequestError, unwrap } from "../src/app/lib/opencode";
import { normalizeWorkspaceModelById } from "../src/react-app/kernel/model-config";
import { workspaceModelsInvalidationApplies } from "../src/app/lib/provider-events";
import { getConnectedProviderItems, ensureProviderListQuery } from "../src/react-app/domains/connections/provider-list-query";
import { isOpencodeZenModelValue } from "../src/app/utils/providers";

const option = (providerID: string, modelID: string) => ({
  providerID,
  modelID,
  title: modelID,
  providerName: providerID,
});

// id / providerID 是 SDK Model 类型的必填字段（fixture 早于它们加入，一直缺）。
// providerID 要与所属 provider 的 id 一致，否则夹具自相矛盾。
const runtimeModel = (name: string, providerID: string) => ({
  id: name,
  providerID,
  api: { id: name, url: "https://models.example.test", npm: "@ai-sdk/openai-compatible" },
  name,
  capabilities: {
    temperature: true,
    reasoning: false,
    attachment: false,
    toolcall: true,
    input: { text: true, audio: false, image: false, video: false, pdf: false },
    output: { text: true, audio: false, image: false, video: false, pdf: false },
    interleaved: false,
  },
  cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
  limit: { context: 128_000, output: 8_192 },
  status: "active" as const,
  options: {},
  headers: {},
  release_date: "2026-01-01",
});

describe("WorkspaceModelReadinessCoordinator", () => {
  it("retries transient empty results with the bounded 1/2/4/8/16 schedule", async () => {
    const waits: number[] = [];
    let calls = 0;
    const coordinator = new WorkspaceModelReadinessCoordinator({
      now: () => 1_000,
      wait: async (delay) => {
        waits.push(delay);
      },
    });

    const result = await coordinator.prepare("ws_a", async () => {
      calls += 1;
      return calls < 6
        ? { options: [], runtimeDefault: null, emptyKind: "empty" }
        : { options: [option("provider", "model")], runtimeDefault: null };
    });

    expect(result.status).toBe("ready");
    expect(result.attempt).toBe(5);
    expect(calls).toBe(6);
    expect(waits).toEqual([1_000, 2_000, 4_000, 8_000, 16_000]);
  });

  it("keeps the terminal auth-required state after retries are exhausted", async () => {
    const coordinator = new WorkspaceModelReadinessCoordinator({
      retryDelaysMs: [1, 2],
      wait: async () => {},
    });
    const result = await coordinator.prepare("ws_auth", async () => ({
      options: [],
      runtimeDefault: null,
      emptyKind: "auth-required",
    }));
    expect(result.status).toBe("auth-required");
    expect(result.failureReason).toBe("provider-auth");
    expect(result.attempt).toBe(2);
  });

  it("does not become ready from a partial local runtime readback", async () => {
    const waits: number[] = [];
    let reads = 0;
    let registrations = 0;
    const configured = [
      {
        id: "first",
        name: "First",
        baseUrl: "https://models.example.test",
        modelId: "one",
        apiKey: "first-secret",
        enabled: true,
      },
      {
        id: "second",
        name: "Second",
        baseUrl: "https://models.example.test",
        modelId: "two",
        apiKey: "second-secret",
        enabled: true,
      },
    ];
    const input = {
      workspaceId: "ws_partial",
      workspaceKind: "local" as const,
      workspaceRoot: "/tmp/workspace",
      hasLocalBridge: true,
      listConfiguredModels: async () => configured,
      registerConfiguredModel: async () => {
        registrations += 1;
        return true;
      },
      requestReload: async () => {},
      readRuntime: async () => {
        reads += 1;
        return {
          options: reads === 1
            ? [option("first", "one")]
            : [option("first", "one"), option("second", "two")],
          runtimeDefault: null,
        };
      },
    };
    const coordinator = new WorkspaceModelReadinessCoordinator({
      retryDelaysMs: [1],
      wait: async (delay) => {
        waits.push(delay);
      },
    });

    const result = await coordinator.prepare("ws_partial", (context) =>
      loadWorkspaceModels(input, context),
    );

    expect(result.status).toBe("ready");
    expect(result.options).toEqual([
      option("first", "one"),
      option("second", "two"),
    ]);
    expect(reads).toBe(2);
    expect(registrations).toBe(0);
    expect(waits).toEqual([1]);
  });

  it("boot（catalog 读）不注册、不 reload、不读引擎——即使 cache 说需要准备", async () => {
    let registrations = 0;
    let reloads = 0;
    let reads = 0;
    const configured = [
      {
        id: "user-model",
        name: "User",
        baseUrl: "https://models.example.test",
        modelId: "one",
        apiKey: "secret",
        enabled: true,
      },
    ];
    const input = {
      workspaceId: "ws_boot",
      workspaceKind: "local" as const,
      workspaceRoot: "/tmp/workspace",
      hasLocalBridge: true,
      listConfiguredModels: async () => configured,
      registerConfiguredModel: async () => {
        registrations += 1;
        return true;
      },
      requestReload: async () => {
        reloads += 1;
      },
      readRuntime: async () => {
        reads += 1;
        return {
          options: [option("user-model", "one")],
          runtimeDefault: null,
        };
      },
    };
    const coordinator = new WorkspaceModelReadinessCoordinator({ retryDelaysMs: [] });
    const result = await coordinator.prepare(
      "ws_boot",
      (context) => loadWorkspaceModels(input, context),
      { purpose: "catalog" },
    );

    expect(result.status).toBe("ready");
    expect(result.purpose).toBe("catalog");
    // 启动遮罩要的是「有模型可选吗」，本地配置就能回答：整条引擎链路（注册写盘、
    // reload 销毁预热实例、provider.list 初始化目录实例）在 boot 期间一律不发生。
    expect(reads).toBe(0);
    expect(registrations).toBe(0);
    expect(reloads).toBe(0);
  });

  it("discards a late response after the workspace run is cancelled", async () => {
    // 初值给 noop 而不是 null：TS 会把「闭包内赋值、闭包外读取」的变量窄化回声明
    // 时的 null，于是 resolveLate?.(…) 处类型成 never、报「无调用签名」。给个同签名
    // 的空实现就不存在 null 分支了。签名要带 PromiseLike<T>——Promise 的 resolve
    // 是 (value: T | PromiseLike<T>) => void，只写 (value: T) => void 参数逆变不兼容。
    type LateResolution = { options: ReturnType<typeof option>[]; runtimeDefault: null };
    let resolveLate: (value: LateResolution | PromiseLike<LateResolution>) => void = () => {};
    const coordinator = new WorkspaceModelReadinessCoordinator({ retryDelaysMs: [] });
    const pending = coordinator.prepare(
      "ws_old",
      () => new Promise((resolve) => {
        resolveLate = resolve;
      }),
    );
    coordinator.cancel("ws_old");
    const before = coordinator.getSnapshot("ws_old");
    resolveLate({ options: [option("late", "model")], runtimeDefault: null });
    await pending;
    expect(coordinator.getSnapshot("ws_old")).toBe(before);
    expect(coordinator.getSnapshot("ws_old").status).toBe("loading");
  });

  it("returns a cached ready snapshot until explicitly forced", async () => {
    let calls = 0;
    const coordinator = new WorkspaceModelReadinessCoordinator({ retryDelaysMs: [] });
    const load = async () => {
      calls += 1;
      return { options: [option("provider", `model-${calls}`)], runtimeDefault: null };
    };
    await coordinator.prepare("ws_a", load);
    await coordinator.prepare("ws_a", load);
    expect(calls).toBe(1);
    await coordinator.prepare("ws_a", load, { force: true });
    expect(calls).toBe(2);
  });

  it("retries a non-current target workspace until its runtime becomes ready", async () => {
    let calls = 0;
    const coordinator = new WorkspaceModelReadinessCoordinator({
      retryDelaysMs: [1, 2],
      wait: async () => {},
    });
    const snapshot = await coordinator.prepare("ws_target", async () => {
      calls += 1;
      return calls < 3
        ? { options: [], runtimeDefault: null, emptyKind: "empty" }
        : { options: [option("target", "ready")], runtimeDefault: null };
    });
    const selected = resolveWorkspaceModelSelection({
      workspaceId: "ws_target",
      workspaceModelById: {},
      globalDefault: null,
      runtimeDefault: snapshot.runtimeDefault,
      options: snapshot.options,
    });
    expect(snapshot.status).toBe("ready");
    expect(calls).toBe(3);
    expect(selected).toEqual({ providerID: "target", modelID: "ready" });
  });
});

describe("workspace model selection", () => {
  const options = [option("first", "one"), option("runtime", "default"), option("global", "default")];

  it("uses the persisted workspace choice before all fallbacks", () => {
    expect(resolveWorkspaceModelSelection({
      workspaceId: "ws_a",
      workspaceModelById: { ws_a: { providerID: "runtime", modelID: "default" } },
      globalDefault: { providerID: "global", modelID: "default" },
      runtimeDefault: { providerID: "first", modelID: "one" },
      options,
    })).toEqual({ providerID: "runtime", modelID: "default" });
  });

  it("falls through invalid workspace/global choices to runtime then first", () => {
    expect(resolveWorkspaceModelSelection({
      workspaceId: "ws_a",
      workspaceModelById: { ws_a: { providerID: "missing", modelID: "missing" } },
      globalDefault: { providerID: "missing", modelID: "global" },
      runtimeDefault: { providerID: "runtime", modelID: "default" },
      options,
    })).toEqual({ providerID: "runtime", modelID: "default" });
    expect(resolveWorkspaceModelSelection({
      workspaceId: "ws_b",
      workspaceModelById: {},
      globalDefault: null,
      runtimeDefault: null,
      options,
    })).toEqual({ providerID: "first", modelID: "one" });
  });

  it("migrates an old global-only preference into the current workspace fallback", () => {
    const previousWorkspaceModels = normalizeWorkspaceModelById(undefined);
    const selected = resolveWorkspaceModelSelection({
      workspaceId: "ws_new",
      workspaceModelById: previousWorkspaceModels,
      globalDefault: { providerID: "global", modelID: "default" },
      runtimeDefault: { providerID: "runtime", modelID: "default" },
      options,
    });
    expect(selected).toEqual({ providerID: "global", modelID: "default" });
    const migrated = selected
      ? { ...previousWorkspaceModels, ws_new: selected }
      : previousWorkspaceModels;
    expect(migrated.ws_new).toEqual({ providerID: "global", modelID: "default" });
  });

  it("drops malformed persisted workspace preferences", () => {
    expect(normalizeWorkspaceModelById(null)).toEqual({});
    expect(normalizeWorkspaceModelById([])).toEqual({});
    expect(normalizeWorkspaceModelById({
      " ws_ok ": { providerID: " provider ", modelID: " model " },
      ws_missing_model: { providerID: "provider" },
      ws_blank: { providerID: "", modelID: "model" },
      "": { providerID: "provider", modelID: "model" },
    })).toEqual({
      ws_ok: { providerID: "provider", modelID: "model" },
    });
  });
});

describe("本地模型只读校验", () => {
  const model = {
    id: "provider",
    name: "Provider",
    baseUrl: "https://models.example.test",
    modelId: "model",
    apiKey: "secret-one",
    enabled: true,
  };

  it("每次核对实际运行时，不触发注册或重载", async () => {
    const calls: string[] = [];
    const controller = new AbortController();
    const input = {
      workspaceId: "ws_local",
      workspaceKind: "local" as const,
      workspaceRoot: "/tmp/workspace",
      hasLocalBridge: true,
      listConfiguredModels: async () => [model],
      registerConfiguredModel: async () => {
        calls.push("register");
        return true;
      },
      requestReload: async () => {
        calls.push("reload");
      },
      readRuntime: async () => {
        calls.push("read");
        return { options: [option("provider", "model")], runtimeDefault: null };
      },
    };
    const context: WorkspaceModelLoadContext = {
      attempt: 0,
      signal: controller.signal,
      purpose: "runtime",
    };

    await loadWorkspaceModels(input, context);
    await loadWorkspaceModels(input, context);

    expect(calls).toEqual(["read", "read"]);
  });

  it("读回失败后可以再次核对，不重复写入配置", async () => {
    let registrations = 0;
    let readbacks = 0;
    const input = {
      workspaceId: "ws_retry",
      workspaceKind: "local" as const,
      workspaceRoot: "/tmp/workspace",
      hasLocalBridge: true,
      listConfiguredModels: async () => [model],
      registerConfiguredModel: async () => {
        registrations += 1;
        return true;
      },
      requestReload: async () => {},
      readRuntime: async () => {
        readbacks += 1;
        if (readbacks === 1) throw new Error("runtime readback failed");
        return { options: [option("provider", "model")], runtimeDefault: null };
      },
    };
    const context: WorkspaceModelLoadContext = {
      attempt: 0,
      signal: new AbortController().signal,
      purpose: "runtime",
    };

    await expect(loadWorkspaceModels(input, context)).rejects.toThrow(
      "runtime readback failed",
    );
    await loadWorkspaceModels(input, context);

    expect(registrations).toBe(0);
    expect(readbacks).toBe(2);
  });

  it("旧目录缺少新模型时保持未就绪，随后核对新目录", async () => {
    let registrations = 0;
    let reads = 0;
    const context: WorkspaceModelLoadContext = {
      attempt: 0,
      signal: new AbortController().signal,
      purpose: "runtime",
    };
    const input = {
      workspaceId: "ws_changed",
      workspaceKind: "local" as const,
      workspaceRoot: "/tmp/workspace",
      hasLocalBridge: true,
      listConfiguredModels: async () => [{ ...model, id: "new", modelId: "new-model" }],
      registerConfiguredModel: async () => {
        registrations += 1;
        return true;
      },
      requestReload: async () => {},
      readRuntime: async () => {
        reads += 1;
        return {
          options: reads === 1
            ? [option("old", "old-model")]
            : [option("old", "old-model"), option("new", "new-model")],
          runtimeDefault: null,
        };
      },
    };

    const partial = await loadWorkspaceModels(input, context);
    await loadWorkspaceModels(input, context);

    expect(partial).toMatchObject({
      options: [],
      emptyKind: "unreachable",
      failureReason: "runtime-incomplete",
      retryable: true,
    });
    expect(registrations).toBe(0);
  });

  it("已就绪后模型缺失时重新报告目录不完整", async () => {
    let registrations = 0;
    let reloads = 0;
    let reads = 0;
    const configured = [
      model,
      {
        ...model,
        id: "second",
        name: "Second",
        modelId: "second-model",
        apiKey: "second-secret",
      },
    ];
    const input = {
      workspaceId: "ws_cached_partial",
      workspaceKind: "local" as const,
      workspaceRoot: "/tmp/workspace",
      hasLocalBridge: true,
      listConfiguredModels: async () => configured,
      registerConfiguredModel: async () => {
        registrations += 1;
        return true;
      },
      requestReload: async () => {
        reloads += 1;
      },
      readRuntime: async () => {
        reads += 1;
        if (reads === 2) {
          return { options: [option("provider", "model")], runtimeDefault: null };
        }
        return {
          options: [
            option("provider", "model"),
            option("second", "second-model"),
          ],
          runtimeDefault: null,
        };
      },
    };
    const context: WorkspaceModelLoadContext = {
      attempt: 0,
      signal: new AbortController().signal,
      purpose: "runtime",
    };

    await loadWorkspaceModels(input, context);
    const partial = await loadWorkspaceModels(input, context);
    await loadWorkspaceModels(input, context);

    expect(partial).toMatchObject({
      options: [],
      failureReason: "runtime-incomplete",
    });
    expect(registrations).toBe(0);
    expect(reloads).toBe(0);
  });

  it("reports local provider credentials separately from worker authentication", async () => {
    const result = await loadWorkspaceModels({
      workspaceId: "ws_missing_provider_auth",
      workspaceKind: "local",
      workspaceRoot: "/tmp/workspace",
      hasLocalBridge: true,
      listConfiguredModels: async () => [{ ...model, apiKey: "" }],
      readRuntime: async () => ({
        options: [],
        runtimeDefault: null,
        emptyKind: "empty",
      }),
    }, {
      attempt: 0,
      signal: new AbortController().signal,
      purpose: "runtime",
    });

    expect(result).toMatchObject({
      emptyKind: "auth-required",
      failureReason: "provider-auth",
      retryable: false,
    });
  });

  it("never reads or projects local configuration for a remote workspace", async () => {
    const calls: string[] = [];
    const result = await loadWorkspaceModels({
      workspaceId: "ws_remote",
      workspaceKind: "remote",
      workspaceRoot: "/local/path-that-must-not-be-used",
      hasLocalBridge: true,
      listConfiguredModels: async () => {
        calls.push("list-local");
        return [model];
      },
      readRuntime: async () => {
        calls.push("read-remote-runtime");
        return { options: [option("remote", "model")], runtimeDefault: null };
      },
    }, {
      attempt: 0,
      signal: new AbortController().signal,
      purpose: "runtime",
    });

    expect(result.options).toEqual([option("remote", "model")]);
    expect(calls).toEqual(["read-remote-runtime"]);
  });
});

describe("classifyWorkspaceModelError", () => {
  it("distinguishes authentication from connectivity failures", () => {
    expect(classifyWorkspaceModelError({ status: 401 })).toBe("auth-required");
    expect(classifyWorkspaceModelError(new Error("fetch failed"))).toBe("unreachable");
  });

  it("only treats explicit worker HTTP auth failures as connection auth", () => {
    expect(classifyWorkspaceModelFailure({ status: 403 })).toEqual({
      status: "auth-required",
      failureReason: "worker-auth",
    });
    expect(classifyWorkspaceModelFailure(new Error("Provider API key is missing"))).toEqual({
      status: "auth-required",
      failureReason: "provider-auth",
    });
  });

  it("preserves SDK response status when unwrap throws", () => {
    try {
      unwrap({
        error: "Unauthorized",
        request: new Request("https://runtime.example.test/provider"),
        response: new Response(null, { status: 401 }),
      });
      throw new Error("Expected unwrap to throw");
    } catch (error) {
      expect(error).toBeInstanceOf(OpencodeRequestError);
      expect(error).toMatchObject({ status: 401 });
    }
  });
});

describe("workspace readiness resolution actions", () => {
  it("edits a remote connection only for worker 401/403 failures", () => {
    expect(resolveWorkspaceModelReadinessAction({
      workspaceKind: "remote",
      endpointKind: "remote-openwork",
      status: "auth-required",
      failureReason: "worker-auth",
    })).toBe("edit-connection");
    expect(resolveWorkspaceModelReadinessAction({
      workspaceKind: "remote",
      endpointKind: "remote-openwork",
      status: "auth-required",
      failureReason: "provider-auth",
    })).toBe("open-provider-auth");
  });

  it("uses explicit help when remote provider configuration is not host-editable", () => {
    expect(resolveWorkspaceModelReadinessAction({
      workspaceKind: "remote",
      endpointKind: "remote-opencode",
      status: "auth-required",
      failureReason: "provider-auth",
    })).toBe("show-remote-provider-help");
    expect(resolveWorkspaceModelReadinessAction({
      workspaceKind: "remote",
      endpointKind: "remote-opencode",
      status: "empty",
      failureReason: "workspace-empty",
    })).toBe("show-remote-empty-help");
  });

  it("keeps local readiness failures in local model settings", () => {
    expect(resolveWorkspaceModelReadinessAction({
      workspaceKind: "local",
      endpointKind: "local-openwork",
      status: "auth-required",
      failureReason: "provider-auth",
    })).toBe("open-model-settings");
  });
});

describe("workspace runtime readiness classification", () => {
  it("hides OpenCode Zen from every connected-model consumer", () => {
    // 显式给上下文类型：不标注的话数组字面量会把两个 provider 的 models 规范化成
    // `{ zen: Model; dsv4?: undefined } | { zen?: undefined; dsv4: Model }`，那个
    // `?: undefined` 与 Record<string, Model> 的索引签名冲突。
    const providers: Parameters<typeof workspaceRuntimeModels>[0] = {
      all: [
        {
          id: "opencode",
          name: "OpenCode Zen",
          source: "env" as const,
          env: [],
          options: {},
          models: { zen: runtimeModel("zen", "opencode") },
        },
        {
          id: "juzhi-dsv4",
          name: "Juzhi",
          source: "config" as const,
          env: [],
          options: {},
          models: { dsv4: runtimeModel("dsv4", "juzhi-dsv4") },
        },
      ],
      connected: ["opencode", "juzhi-dsv4"],
      default: { opencode: "zen", "juzhi-dsv4": "dsv4" },
    };

    expect(getConnectedProviderItems(providers).map((provider) => provider.id)).toEqual(["juzhi-dsv4"]);
    expect(isOpencodeZenModelValue("opencode/zen")).toBe(true);
    expect(isOpencodeZenModelValue("juzhi-dsv4/dsv4")).toBe(false);
    expect(workspaceRuntimeModels(providers)).toMatchObject({
      options: [{ providerID: "juzhi-dsv4", modelID: "dsv4" }],
      runtimeDefault: { providerID: "juzhi-dsv4", modelID: "dsv4" },
    });
  });

  it("distinguishes an unconfigured runtime from providers requiring auth", () => {
    expect(workspaceRuntimeModels({ all: [], connected: [], default: {} })).toMatchObject({
      emptyKind: "empty",
      failureReason: "workspace-empty",
    });
    expect(workspaceRuntimeModels({
      all: [{
        id: "configured",
        name: "Configured provider",
        source: "config",
        env: [],
        options: {},
        models: { model: runtimeModel("model", "configured") },
      }],
      connected: [],
      default: {},
    })).toMatchObject({
      emptyKind: "auth-required",
      failureReason: "provider-auth",
    });
  });

  it("keeps provider-auth invalidation local when server and preference ids differ", () => {
    const localWorkspaceId = "rem_local-record";
    expect(workspaceModelsInvalidationApplies(localWorkspaceId, {
      reason: "provider-auth",
    })).toBe(true);
    expect(workspaceModelsInvalidationApplies(localWorkspaceId, {
      workspaceId: "server-workspace-id",
      reason: "provider-auth",
    })).toBe(false);
    expect(workspaceModelsInvalidationApplies(localWorkspaceId, {
      workspaceId: localWorkspaceId,
      reason: "provider-auth",
    })).toBe(true);
  });

  it("形状异常的 /provider 载荷显式失败，不伪装成「模型运行时不可达」", () => {
    // 服务端切片契约对非 provider-list 形状的载荷明确按原样透传（见
    // packages/types/src/provider-slice.mjs），所以这一层必须自己兜住。此前
    // `value.all.some(...)` 会抛 TypeError，被 classifyWorkspaceModelFailure 归成
    // `unreachable`，把一次契约问题报成「模型运行时不可达」，误导用户与排查方向。
    const malformed = { models: {} } as unknown as Parameters<typeof workspaceRuntimeModels>[0];
    expect(() => workspaceRuntimeModels(malformed)).toThrow(
      "provider.list response is missing the `all` provider list",
    );
    // 归类结果必须是「读失败」而不是被吞成空目录终态。
    expect(classifyWorkspaceModelError(new Error("provider.list response is missing the `all` provider list")))
      .toBe("unreachable");
  });

  it("connected / default 缺字段时按空处理，不抛错", () => {
    const partial = {
      all: [{
        id: "configured",
        name: "Configured provider",
        source: "config",
        env: [],
        options: {},
        models: { model: runtimeModel("model", "configured") },
      }],
    } as unknown as Parameters<typeof workspaceRuntimeModels>[0];
    expect(workspaceRuntimeModels(partial)).toMatchObject({
      options: [],
      runtimeDefault: null,
      emptyKind: "auth-required",
    });
  });
});

describe("provider list force refresh", () => {
  it("fails after a single attempt so the readiness coordinator owns retry semantics", async () => {
    // 回归:force 路径曾吃 TanStack 默认 3 次重试,叠加协调器自身的有界退避后
    // 单次 attempt 被放大到 30s×4,是启动第 4 步久等 / 模型列表长期「加载中」
    // 的放大器。force 路径必须失败即抛(queryFn 只被调用一次),重试语义只保留
    // 在 WorkspaceModelReadinessCoordinator。
    const queryClient = new QueryClient();
    let calls = 0;
    const client = {
      provider: {
        list: () => {
          calls += 1;
          return Promise.reject(new Error("engine down"));
        },
      },
      // 测试桩:仅需 provider.list 一个方法,构造完整 SDK Client 无意义。
    } as unknown as Client;

    await expect(
      ensureProviderListQuery(queryClient, { client, force: true }),
    ).rejects.toThrow("engine down");
    expect(calls).toBe(1);
  });
});
