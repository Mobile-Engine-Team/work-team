import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import {
  beginConversationMemoryRun,
  endConversationMemoryRun,
  registerConversationMemoryRunCanceller,
  resetConversationMemoryRunsForTests,
} from "@/react-app/domains/shared/conversation-memory-runs";
import { markPendingConfigItem, resetPendingConfigItemsForTests } from "@/react-app/domains/shared/pending-config-items-store";
import { resetPendingChangeSignatureForTests } from "@/react-app/domains/shared/pending-change-signature";

import {
  MOBILEWORK_REQUEST_TIMEOUT_ERROR_NAME,
  OpenworkServerError,
} from "@/app/lib/openwork-server";
import { QueryClient } from "@tanstack/react-query";
import { useSessionActivityStore } from "@/react-app/domains/session/status/session-activity-store";
import { skillDisplayStateQueryKey } from "@/react-app/domains/shared/skill-display-query";
import {
  ENGINE_RELOAD_TIMEOUT_MS,
  cancelEngineReload,
  confirmEngineReloadNow,
  deferEngineReloadUntilIdle,
  isWorkspaceBusy,
  reloadWorkspaceEngineById,
  requestEngineReload,
  requestEngineReloadDeferred,
  requestWorkspaceActivate,
  resetEngineReloadPromptDecisionForTests,
  setEngineBusyReaderForTests,
  setEngineReloadClientResolverForTests,
  startDeferredReloadRunner,
  useEngineReloadStore,
  type EngineReloadResult,
} from "./engine-reload";

const WORKSPACE_ID = "ws_automation";
const SESSION_ID = "ses_running";

beforeEach(() => {
  // 默认让引擎忙碌快照「不可读」：既有用例继续验证本地判定路径，且不触网。
  // P0-1 用例按需覆盖成可读快照。
  setEngineBusyReaderForTests(async () => null);
});

afterEach(() => {
  setEngineReloadClientResolverForTests(null);
  setEngineBusyReaderForTests(null);
  resetEngineReloadPromptDecisionForTests();
  resetPendingChangeSignatureForTests();
  resetPendingConfigItemsForTests();
  resetConversationMemoryRunsForTests();
  useEngineReloadStore.setState({
    prompt: null,
    deferredReloads: {},
  });
  useSessionActivityStore.setState({
    recordsByWorkspaceId: {},
    statusesByWorkspaceId: {},
  });
});

describe("requestEngineReload —— 单一 busy 语义", () => {
  test("运行中的会话使 defer 请求入队且去重", async () => {
    useSessionActivityStore
      .getState()
      .beginRun(WORKSPACE_ID, SESSION_ID, "automation:test");
    useSessionActivityStore
      .getState()
      .markRunSubmitted(WORKSPACE_ID, SESSION_ID, "automation:test");

    expect(isWorkspaceBusy(WORKSPACE_ID)).toBe(true);

    await requestEngineReload(WORKSPACE_ID, { mode: "defer" });
    await requestEngineReload(WORKSPACE_ID, { mode: "defer" });

    expect(Object.keys(useEngineReloadStore.getState().deferredReloads)).toEqual([
      WORKSPACE_ID,
    ]);
  });

  test("客户端 busy 时 defer 不入队重复且不触发服务端 reload", async () => {
    useSessionActivityStore
      .getState()
      .beginRun(WORKSPACE_ID, SESSION_ID, "automation:test");
    useSessionActivityStore
      .getState()
      .markRunSubmitted(WORKSPACE_ID, SESSION_ID, "automation:test");

    const result = await requestEngineReload(WORKSPACE_ID, { mode: "defer" });
    expect(result).toEqual({ reloaded: false, deferred: true, cancelled: false });
    expect(Object.keys(useEngineReloadStore.getState().deferredReloads)).toEqual([WORKSPACE_ID]);
  });

  test("idle 后 deferred reload runner 放行排队请求", async () => {
    const stopDeferredReloadRunner = startDeferredReloadRunner();
    useSessionActivityStore
      .getState()
      .beginRun(WORKSPACE_ID, SESSION_ID, "automation:test");
    await requestEngineReload(WORKSPACE_ID, { mode: "defer" });
    expect(Object.keys(useEngineReloadStore.getState().deferredReloads)).toEqual([
      WORKSPACE_ID,
    ]);

    useSessionActivityStore.getState().completeRun(WORKSPACE_ID, SESSION_ID, "automation:test");
    expect(isWorkspaceBusy(WORKSPACE_ID)).toBe(false);

    useSessionActivityStore
      .getState()
      .setRunStatus(WORKSPACE_ID, SESSION_ID, { type: "idle" });
    expect(Object.keys(useEngineReloadStore.getState().deferredReloads)).toEqual([]);

    stopDeferredReloadRunner();
  });
});

describe("requestEngineReload —— 本地陈旧忙碌由引擎快照复核（P0-1 / P0-2）", () => {
  function beginStaleBusyRun(): void {
    useSessionActivityStore.getState().beginRun(WORKSPACE_ID, SESSION_ID, "stale:test");
    useSessionActivityStore.getState().markRunSubmitted(WORKSPACE_ID, SESSION_ID, "stale:test");
  }

  test("本地忙、引擎空闲：不弹窗，直接非 force reload，成功后本地忙归零", async () => {
    const { client, calls } = stubReloadClient([okReload]);
    setEngineReloadClientResolverForTests(async () => client);
    setEngineBusyReaderForTests(async () => new Set());
    beginStaleBusyRun();

    const result = await requestEngineReload(WORKSPACE_ID, { mode: "prompt" });

    expect(useEngineReloadStore.getState().prompt).toBeNull();
    expect(result).toMatchObject({ reloaded: true, deferred: false, cancelled: false });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.force).toBeUndefined();
    expect(isWorkspaceBusy(WORKSPACE_ID)).toBe(false);
  });

  test("引擎确认忙（含等待确认）：仍按原样弹窗", async () => {
    setEngineBusyReaderForTests(async () => new Set([SESSION_ID]));
    beginStaleBusyRun();

    const pending = requestEngineReload(WORKSPACE_ID, { mode: "prompt" });
    await flushAsync();
    expect(useEngineReloadStore.getState().prompt?.workspaceId).toBe(WORKSPACE_ID);

    cancelEngineReload();
    expect(await pending).toMatchObject({ reloaded: false, deferred: false, cancelled: true });
  });

  test("引擎快照读取失败：回落本地判定，弹窗不被跳过", async () => {
    setEngineBusyReaderForTests(async () => {
      throw new Error("snapshot unavailable");
    });
    beginStaleBusyRun();

    const pending = requestEngineReload(WORKSPACE_ID, { mode: "prompt" });
    await flushAsync();
    expect(useEngineReloadStore.getState().prompt?.workspaceId).toBe(WORKSPACE_ID);

    cancelEngineReload();
    expect(await pending).toMatchObject({ reloaded: false, deferred: false, cancelled: true });
  });

  test("引擎空闲但服务端仍 defer：不结算本地忙，照常弹窗", async () => {
    const { client } = stubReloadClient([deferredReload]);
    setEngineReloadClientResolverForTests(async () => client);
    setEngineBusyReaderForTests(async () => new Set());
    beginStaleBusyRun();

    const pending = requestEngineReload(WORKSPACE_ID, { mode: "prompt" });
    await flushAsync();
    expect(useEngineReloadStore.getState().prompt?.workspaceId).toBe(WORKSPACE_ID);
    expect(isWorkspaceBusy(WORKSPACE_ID)).toBe(true);

    cancelEngineReload();
    expect(await pending).toMatchObject({ reloaded: false, deferred: false, cancelled: true });
  });
});

describe("requestEngineReloadDeferred —— deferred 补做的可等待出口（P1-6）", () => {
  test("不 busy：立即执行并 resolve，不入队", async () => {
    const { client, calls } = stubReloadClient([okReload]);
    setEngineReloadClientResolverForTests(async () => client);

    const result = await requestEngineReloadDeferred(WORKSPACE_ID);

    expect(result.reloaded).toBe(true);
    expect(calls).toHaveLength(1);
    expect(Object.keys(useEngineReloadStore.getState().deferredReloads)).toEqual([]);
  });

  test("busy 时入队，idle 后 runner 补做成功并按结果 resolve", async () => {
    const stopDeferredReloadRunner = startDeferredReloadRunner();
    const { client, calls } = stubReloadClient([okReload]);
    setEngineReloadClientResolverForTests(async () => client);
    useSessionActivityStore.getState().beginRun(WORKSPACE_ID, SESSION_ID, "automation:test");
    useSessionActivityStore.getState().markRunSubmitted(WORKSPACE_ID, SESSION_ID, "automation:test");

    const pending = requestEngineReloadDeferred(WORKSPACE_ID);
    await flushAsync();
    expect(Object.keys(useEngineReloadStore.getState().deferredReloads)).toEqual([WORKSPACE_ID]);
    expect(calls).toHaveLength(0);

    useSessionActivityStore.getState().completeRun(WORKSPACE_ID, SESSION_ID, "automation:test");
    useSessionActivityStore.getState().setRunStatus(WORKSPACE_ID, SESSION_ID, { type: "idle" });

    const result = await pending;
    expect(result.reloaded).toBe(true);
    expect(calls).toHaveLength(1);
    stopDeferredReloadRunner();
  });

  test("idle 补做确定性失败（rejected）→ waiter 按失败结果 resolve，不悬挂", async () => {
    const stopDeferredReloadRunner = startDeferredReloadRunner();
    const rejected = () => Promise.reject(new OpenworkServerError(500, "internal_error", "boom"));
    const { client } = stubReloadClient([rejected]);
    setEngineReloadClientResolverForTests(async () => client);
    useSessionActivityStore.getState().beginRun(WORKSPACE_ID, SESSION_ID, "automation:test");
    useSessionActivityStore.getState().markRunSubmitted(WORKSPACE_ID, SESSION_ID, "automation:test");

    const pending = requestEngineReloadDeferred(WORKSPACE_ID);
    await flushAsync();

    useSessionActivityStore.getState().completeRun(WORKSPACE_ID, SESSION_ID, "automation:test");
    useSessionActivityStore.getState().setRunStatus(WORKSPACE_ID, SESSION_ID, { type: "idle" });

    const result = await pending;
    expect(result.reloaded).toBe(false);
    expect(result.failure).toBe("rejected");
    stopDeferredReloadRunner();
  });
});

describe("requestEngineReload —— 同一批变更只问一次（弹窗机制）", () => {
  function beginBusyRun(): void {
    useSessionActivityStore.getState().beginRun(WORKSPACE_ID, SESSION_ID, "prompt:test");
    useSessionActivityStore.getState().markRunSubmitted(WORKSPACE_ID, SESSION_ID, "prompt:test");
  }

  test("已答过一次后，同一批变更不再弹窗（排队等 idle）", async () => {
    markPendingConfigItem("mcp", "srv-a");
    beginBusyRun();

    const first = requestEngineReload(WORKSPACE_ID, { mode: "prompt" });
    await flushAsync();
    expect(useEngineReloadStore.getState().prompt?.workspaceId).toBe(WORKSPACE_ID);
    deferEngineReloadUntilIdle(WORKSPACE_ID);
    expect(await first).toMatchObject({ reloaded: false, deferred: true });

    // 同一批变更（没有新的未生效项）再请求：不再弹窗，直接排队。
    const second = requestEngineReload(WORKSPACE_ID, { mode: "prompt" });
    expect(useEngineReloadStore.getState().prompt).toBeNull();
    expect(await second).toMatchObject({ reloaded: false, deferred: true });
  });

  test("出现新的变更后重新问一次", async () => {
    markPendingConfigItem("mcp", "srv-a");
    beginBusyRun();
    const first = requestEngineReload(WORKSPACE_ID, { mode: "prompt" });
    deferEngineReloadUntilIdle(WORKSPACE_ID);
    await first;

    // 新的未生效项 = 新变更 → 重新弹窗。
    markPendingConfigItem("agent", "dev-expert");
    const second = requestEngineReload(WORKSPACE_ID, { mode: "prompt" });
    await flushAsync();
    expect(useEngineReloadStore.getState().prompt?.workspaceId).toBe(WORKSPACE_ID);
    cancelEngineReload();
    expect(await second).toMatchObject({ cancelled: true });
  });

  test("用户明确点的「立即生效」不被记账吞掉：忙时照常弹窗", async () => {
    markPendingConfigItem("mcp", "srv-a");
    beginBusyRun();

    // 先自动问过一次并选择「等待」→ 记账。
    const auto = requestEngineReload(WORKSPACE_ID, { mode: "prompt" });
    await flushAsync();
    deferEngineReloadUntilIdle(WORKSPACE_ID);
    await auto;
    expect(useEngineReloadStore.getState().prompt).toBeNull();

    // 用户点徽标「立即生效」→ promptOrigin:"user" → 必须重新弹（不能被记账吞掉）。
    const user = requestEngineReload(WORKSPACE_ID, { mode: "prompt", promptOrigin: "user" });
    await flushAsync();
    expect(useEngineReloadStore.getState().prompt?.workspaceId).toBe(WORKSPACE_ID);
    await confirmEngineReloadNow(WORKSPACE_ID);
    expect(await user).toMatchObject({ cancelled: false });
  });

  test("没有可追踪变更时不套用去重（服务商等其它弹窗来源照常问）", async () => {
    beginBusyRun();
    const first = requestEngineReload(WORKSPACE_ID, { mode: "prompt" });
    await flushAsync();
    deferEngineReloadUntilIdle(WORKSPACE_ID);
    await first;

    // 没有 pending 项/技能 → 下一次仍然弹窗（不去重）。
    const second = requestEngineReload(WORKSPACE_ID, { mode: "prompt" });
    await flushAsync();
    expect(useEngineReloadStore.getState().prompt?.workspaceId).toBe(WORKSPACE_ID);
    cancelEngineReload();
    expect(await second).toMatchObject({ cancelled: true });
  });
});

describe("requestEngineReload —— 仅有记忆整理在跑时不弹窗", () => {
  test("中止记忆整理并重试；重试成功则直接返回 reloaded", async () => {
    const { client, calls } = stubReloadClient([deferredReload, okReload]);
    setEngineReloadClientResolverForTests(async () => client);

    let cancelled = 0;
    const unregister = registerConversationMemoryRunCanceller(WORKSPACE_ID, async () => {
      cancelled += 1;
      // 中止后引擎很快把 run 收到终态：用「清掉在途标记」模拟收敛。
      endConversationMemoryRun(WORKSPACE_ID);
    });
    beginConversationMemoryRun(WORKSPACE_ID);

    const result = await requestEngineReload(WORKSPACE_ID, { mode: "prompt" });

    expect(cancelled).toBe(1);
    expect(result).toMatchObject({ reloaded: true });
    expect(useEngineReloadStore.getState().prompt).toBeNull();
    expect(calls.length).toBe(2);
    unregister();
  });
});

describe("requestEngineReload —— prompt 模式等待弹窗决策", () => {
  function beginBusyRun(): void {
    useSessionActivityStore.getState().beginRun(WORKSPACE_ID, SESSION_ID, "prompt:test");
    useSessionActivityStore.getState().markRunSubmitted(WORKSPACE_ID, SESSION_ID, "prompt:test");
  }

  test("点「取消」：返回 cancelled，不重载也不排队", async () => {
    beginBusyRun();
    const pending = requestEngineReload(WORKSPACE_ID, { mode: "prompt" });
    await flushAsync();
    expect(useEngineReloadStore.getState().prompt?.workspaceId).toBe(WORKSPACE_ID);

    cancelEngineReload();

    expect(await pending).toEqual({ reloaded: false, deferred: false, cancelled: true });
    expect(useEngineReloadStore.getState().prompt).toBeNull();
    expect(Object.keys(useEngineReloadStore.getState().deferredReloads)).toEqual([]);
  });

  test("点「等对话完成后加载」：返回 deferred 并入队", async () => {
    beginBusyRun();
    const pending = requestEngineReload(WORKSPACE_ID, { mode: "prompt" });
    await flushAsync();

    deferEngineReloadUntilIdle(WORKSPACE_ID);

    expect(await pending).toEqual({ reloaded: false, deferred: true, cancelled: false });
    expect(Object.keys(useEngineReloadStore.getState().deferredReloads)).toEqual([WORKSPACE_ID]);
  });

  test("点「立即重新加载」：不算取消（重载结果由服务端决定）", async () => {
    beginBusyRun();
    const pending = requestEngineReload(WORKSPACE_ID, { mode: "prompt" });
    await flushAsync();

    await confirmEngineReloadNow(WORKSPACE_ID);

    const result = await pending;
    expect(result.cancelled).toBe(false);
    expect(result.deferred).toBe(false);
    expect(Object.keys(useEngineReloadStore.getState().deferredReloads)).toEqual([]);
  });

  test("同一工作区的并发 prompt 请求共用一个弹窗：点一次「等待」两边都结算", async () => {
    // 会话页与设置页各挂一份技能对账，改一次技能会对同一工作区同时发起两次 prompt 重载。
    // 修复前：后一个请求把前一个按「取消」结算并重开弹窗——表现为「点等待弹窗不消失」。
    beginBusyRun();
    const first = requestEngineReload(WORKSPACE_ID, { mode: "prompt" });
    const second = requestEngineReload(WORKSPACE_ID, { mode: "prompt" });
    await flushAsync();
    expect(useEngineReloadStore.getState().prompt?.workspaceId).toBe(WORKSPACE_ID);

    deferEngineReloadUntilIdle(WORKSPACE_ID);

    expect(await first).toEqual({ reloaded: false, deferred: true, cancelled: false });
    expect(await second).toEqual({ reloaded: false, deferred: true, cancelled: false });
    expect(useEngineReloadStore.getState().prompt).toBeNull();
    expect(Object.keys(useEngineReloadStore.getState().deferredReloads)).toEqual([WORKSPACE_ID]);
  });

  test("弹窗被另一个工作区的请求顶替时，旧请求按取消结算（不悬挂）", async () => {
    // 同一工作区已改为「共用弹窗」（见上一条用例）；这里守住的是不同工作区的顶替语义：
    // 弹窗只有一个，后来的工作区接管时，前一个必须被结算，不能悬挂。
    const otherWorkspaceId = "ws_other";
    beginBusyRun();
    useSessionActivityStore.getState().beginRun(otherWorkspaceId, SESSION_ID, "prompt:test");
    useSessionActivityStore.getState().markRunSubmitted(otherWorkspaceId, SESSION_ID, "prompt:test");
    const first = requestEngineReload(WORKSPACE_ID, { mode: "prompt" });
    const second = requestEngineReload(otherWorkspaceId, { mode: "prompt" });
    await flushAsync();

    expect(await first).toEqual({ reloaded: false, deferred: false, cancelled: true });
    expect(useEngineReloadStore.getState().prompt?.workspaceId).toBe(otherWorkspaceId);

    cancelEngineReload();
    expect(await second).toEqual({ reloaded: false, deferred: false, cancelled: true });
  });
});

describe("requestWorkspaceActivate —— 服务端契约占位", () => {
  test("无连接时返回 null", async () => {
    const result = await requestWorkspaceActivate(WORKSPACE_ID, { mode: "defer" });
    expect(result).toBeNull();
  });
});

type ReloadCall = { force?: boolean; timeoutMs?: number };
type ReloadResponse = { ok: boolean; reloaded?: boolean; deferred?: boolean; eventCursor?: number };

function timeoutError(): Error {
  const error = new OpenworkServerError(504, "request_timeout", "请求超时");
  error.name = MOBILEWORK_REQUEST_TIMEOUT_ERROR_NAME;
  return error;
}

function networkError(): Error {
  return new OpenworkServerError(503, "network_unavailable", "Network request failed");
}

/** 依次抛出/返回 behaviors;用尽后重复最后一项。 */
function stubReloadClient(behaviors: Array<() => Promise<ReloadResponse>>) {
  const calls: ReloadCall[] = [];
  const client = {
    reloadEngine: (_workspaceId: string, options?: ReloadCall): Promise<ReloadResponse> => {
      calls.push(options ?? {});
      const behavior = behaviors[Math.min(calls.length - 1, behaviors.length - 1)];
      return behavior();
    },
  };
  return { client, calls };
}

const okReload = () => Promise.resolve({ ok: true, reloaded: true });
const deferredReload = () => Promise.resolve({ ok: true, deferred: true });
const failWith = (error: () => Error) => () => Promise.reject(error());

/** 等 runner 的异步补做链（resolveClient → reloadEngine → then 结算/重排）走完。 */
const flushAsync = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("reloadWorkspaceEngineById —— force 不被在飞的非 force reload 吞掉", () => {
  test("在飞的是 deferred（busy 只会排队）→ force 必须自己再发一次真请求", async () => {
    let releaseFirst: (() => void) | null = null;
    const first = new Promise<ReloadResponse>((resolve) => {
      releaseFirst = () => resolve({ ok: true, deferred: true });
    });
    const { client, calls } = stubReloadClient([() => first, okReload]);
    setEngineReloadClientResolverForTests(async () => client);

    const queued = reloadWorkspaceEngineById(WORKSPACE_ID, {});
    const forced = reloadWorkspaceEngineById(WORKSPACE_ID, { force: true });
    releaseFirst!();

    expect(await queued).toMatchObject({ reloaded: false, deferred: true });
    expect(await forced).toMatchObject({ reloaded: true });
    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatchObject({ force: true });
  });

  test("在飞的是失败（没真重载）→ force 照样再发一次", async () => {
    // 前两次（非 force 的首次 + 它自己的传输层重试）都慢速失败，第三次起成功。
    const slowFail = () => new Promise<ReloadResponse>((_resolve, reject) => {
      setTimeout(() => reject(networkError()), 20);
    });
    const { client, calls } = stubReloadClient([slowFail, slowFail, okReload]);
    setEngineReloadClientResolverForTests(async () => client);

    const failing = reloadWorkspaceEngineById(WORKSPACE_ID, {});
    const forced = reloadWorkspaceEngineById(WORKSPACE_ID, { force: true });

    // 旧实现：force 复用那个在飞 Promise → 跟着一起失败（reloaded:false），一次真重载都没有。
    expect((await failing).reloaded).toBe(false);
    expect(await forced).toMatchObject({ reloaded: true });
    expect(calls).toHaveLength(3);
  });

  test("在飞的是真重载 → force 复用它，不重复释放实例", async () => {
    let releaseFirst: (() => void) | null = null;
    const first = new Promise<ReloadResponse>((resolve) => {
      releaseFirst = () => resolve({ ok: true, reloaded: true });
    });
    const { client, calls } = stubReloadClient([() => first, okReload]);
    setEngineReloadClientResolverForTests(async () => client);

    const running = reloadWorkspaceEngineById(WORKSPACE_ID, {});
    const forced = reloadWorkspaceEngineById(WORKSPACE_ID, { force: true });
    releaseFirst!();

    expect(await running).toMatchObject({ reloaded: true });
    expect(await forced).toMatchObject({ reloaded: true });
    expect(calls).toHaveLength(1);
  });
});

describe("reloadWorkspaceEngineById —— 失败语义分类", () => {
  test("client 不可用 → unavailable,不发请求", async () => {
    setEngineReloadClientResolverForTests(async () => null);
    const result = await reloadWorkspaceEngineById(WORKSPACE_ID);
    expect(result).toEqual({ reloaded: false, deferred: false, cancelled: false, failure: "unavailable" });
  });

  test("超时 → 透明重试一次后仍失败,定性 timeout;默认预算 30s", async () => {
    const { client, calls } = stubReloadClient([failWith(timeoutError)]);
    setEngineReloadClientResolverForTests(async () => client);

    const result = await reloadWorkspaceEngineById(WORKSPACE_ID);

    expect(result.reloaded).toBe(false);
    expect(result.deferred).toBe(false);
    expect(result.failure).toBe("timeout");
    expect(calls).toHaveLength(2);
    expect(calls[0]?.timeoutMs).toBe(ENGINE_RELOAD_TIMEOUT_MS);
  });

  test("首次超时、重试成功 → reloaded", async () => {
    const { client, calls } = stubReloadClient([failWith(timeoutError), okReload]);
    setEngineReloadClientResolverForTests(async () => client);

    const result = await reloadWorkspaceEngineById(WORKSPACE_ID);

    expect(result).toEqual({ reloaded: true, deferred: false, cancelled: false });
    expect(calls).toHaveLength(2);
  });

  test("reload 成功时透传服务端 eventCursor(供自写入事件 seq ack)", async () => {
    const { client } = stubReloadClient([
      () => Promise.resolve({ ok: true, reloaded: true, eventCursor: 42 }),
    ]);
    setEngineReloadClientResolverForTests(async () => client);

    const result = await reloadWorkspaceEngineById(WORKSPACE_ID);

    expect(result).toEqual({ reloaded: true, deferred: false, cancelled: false, eventCursor: 42 });
  });

  test("单飞：在飞期间并发调用共享同一结果，只发一次真实请求", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { client, calls } = stubReloadClient([() => gate.then(() => ({ ok: true, reloaded: true }))]);
    setEngineReloadClientResolverForTests(async () => client);

    const first = reloadWorkspaceEngineById(WORKSPACE_ID);
    const second = reloadWorkspaceEngineById(WORKSPACE_ID);
    release();
    const [firstResult, secondResult] = await Promise.all([first, second]);

    expect(firstResult.reloaded).toBe(true);
    expect(secondResult.reloaded).toBe(true);
    expect(calls).toHaveLength(1);
  });

  test("单飞不跨结算泄漏：上一次完成后新的调用会再次发请求", async () => {
    const { client, calls } = stubReloadClient([okReload]);
    setEngineReloadClientResolverForTests(async () => client);

    await reloadWorkspaceEngineById(WORKSPACE_ID);
    await reloadWorkspaceEngineById(WORKSPACE_ID);

    expect(calls).toHaveLength(2);
  });

  test("网络故障(503 network_unavailable)→ 重试一次后定性 transport", async () => {
    const { client, calls } = stubReloadClient([failWith(networkError)]);
    setEngineReloadClientResolverForTests(async () => client);

    const result = await reloadWorkspaceEngineById(WORKSPACE_ID);

    expect(result.failure).toBe("transport");
    expect(calls).toHaveLength(2);
  });

  test("引擎冷启动(503 workspace_instances_starting)→ SSOT 判瞬态,重试一次后定性 transport", async () => {
    const starting = () =>
      new OpenworkServerError(503, "unavailable", "workspace instances starting", undefined, {
        causeCode: "workspace_instances_starting",
      });
    const { client, calls } = stubReloadClient([failWith(starting)]);
    setEngineReloadClientResolverForTests(async () => client);

    const result = await reloadWorkspaceEngineById(WORKSPACE_ID);

    expect(result.failure).toBe("transport");
    expect(calls).toHaveLength(2);
  });

  test("服务端 HTTP 错误 → 不重试,定性 rejected 并带 message", async () => {
    const { client, calls } = stubReloadClient([
      failWith(() => new OpenworkServerError(500, "internal_error", "engine dispose boom")),
    ]);
    setEngineReloadClientResolverForTests(async () => client);

    const result = await reloadWorkspaceEngineById(WORKSPACE_ID);

    expect(result.failure).toBe("rejected");
    expect(result.message).toBe("engine dispose boom");
    expect(calls).toHaveLength(1);
  });
});

describe("requestEngineReload —— 瞬态失败排队补做", () => {
  test("defer 模式:重试后仍 timeout → 入 deferred 队列,result 带 failure 语义", async () => {
    const { client } = stubReloadClient([failWith(timeoutError)]);
    setEngineReloadClientResolverForTests(async () => client);

    const result = await requestEngineReload(WORKSPACE_ID, { mode: "defer" });

    expect(result.reloaded).toBe(false);
    expect(result.deferred).toBe(true);
    expect(result.failure).toBe("timeout");
    expect(Object.keys(useEngineReloadStore.getState().deferredReloads)).toEqual([WORKSPACE_ID]);
  });

  test("force 模式:timeout 不入队,直接返回失败(用户显式场景由调用方提示)", async () => {
    const { client } = stubReloadClient([failWith(timeoutError)]);
    setEngineReloadClientResolverForTests(async () => client);

    const result = await requestEngineReload(WORKSPACE_ID, { mode: "force" });

    expect(result).toMatchObject({ reloaded: false, deferred: false, failure: "timeout" });
    expect(Object.keys(useEngineReloadStore.getState().deferredReloads)).toEqual([]);
  });

  test("defer 模式:rejected(确定性失败)不入队", async () => {
    const { client } = stubReloadClient([
      failWith(() => new OpenworkServerError(409, "conflict", "reload conflict")),
    ]);
    setEngineReloadClientResolverForTests(async () => client);

    const result = await requestEngineReload(WORKSPACE_ID, { mode: "defer" });

    expect(result).toMatchObject({ reloaded: false, deferred: false, failure: "rejected" });
    expect(Object.keys(useEngineReloadStore.getState().deferredReloads)).toEqual([]);
  });
});

// cancelled 不在此覆盖:reloadWorkspaceEngineById 的全部返回路径 cancelled 恒 false,
// cancelled 只可能来自 prompt 决策(requestPromptDecision),runner 的补做结果里不可达,
// 无可 stub 的真实路径,不造假测试。
describe("startDeferredReloadRunner —— 补做再遭服务端 defer 的竞态（Slice 4 PR 4.1）", () => {
  test("出队→落地窗口内再次 busy：服务端 defer → 重新入队续等，下一次跳变补做成功", async () => {
    const stopDeferredReloadRunner = startDeferredReloadRunner();
    const { client, calls } = stubReloadClient([deferredReload, okReload]);
    setEngineReloadClientResolverForTests(async () => client);
    useSessionActivityStore.getState().beginRun(WORKSPACE_ID, SESSION_ID, "automation:test");
    useSessionActivityStore.getState().markRunSubmitted(WORKSPACE_ID, SESSION_ID, "automation:test");

    let settled: EngineReloadResult | null = null;
    const pending = requestEngineReloadDeferred(WORKSPACE_ID).then((result) => {
      settled = result;
      return result;
    });
    await flushAsync();
    expect(Object.keys(useEngineReloadStore.getState().deferredReloads)).toEqual([WORKSPACE_ID]);
    expect(calls).toHaveLength(0);

    // idle 跳变触发 runner：本地判闲 → 出队 → 发起补做；落地前工作区再次 busy
    // （服务端视角：新 run / 本地漏检的子目录会话），服务端返回 deferred。
    useSessionActivityStore.getState().completeRun(WORKSPACE_ID, SESSION_ID, "automation:test");
    useSessionActivityStore.getState().setRunStatus(WORKSPACE_ID, SESSION_ID, { type: "idle" });
    await flushAsync();

    // 修复前：条目已出队且不重排 → reload 静默丢失，waiter 按 deferred 错结。
    // 修复后：重新入队，waiter 继续挂起等最终补做结果。
    expect(calls).toHaveLength(1);
    expect(Object.keys(useEngineReloadStore.getState().deferredReloads)).toEqual([WORKSPACE_ID]);
    expect(settled).toBeNull();

    // 事件驱动、不自旋：没有新的 activity 跳变就不会再次发起补做。
    await flushAsync();
    expect(calls).toHaveLength(1);

    // 下一次 activity 跳变 → 再次补做并成功：出队、waiter 按成功结算（reloaded 不重新入队）。
    useSessionActivityStore.getState().setRunStatus(WORKSPACE_ID, SESSION_ID, { type: "idle" });
    const result = await pending;
    expect(result.reloaded).toBe(true);
    expect(calls).toHaveLength(2);
    expect(Object.keys(useEngineReloadStore.getState().deferredReloads)).toEqual([]);
    stopDeferredReloadRunner();
  });

  test("补做确定性失败（rejected）不重新入队：waiter 按失败结算，队列保持空（#665 既定语义）", async () => {
    const stopDeferredReloadRunner = startDeferredReloadRunner();
    const rejected = () => Promise.reject(new OpenworkServerError(500, "internal_error", "boom"));
    const { client, calls } = stubReloadClient([rejected]);
    setEngineReloadClientResolverForTests(async () => client);
    useSessionActivityStore.getState().beginRun(WORKSPACE_ID, SESSION_ID, "automation:test");
    useSessionActivityStore.getState().markRunSubmitted(WORKSPACE_ID, SESSION_ID, "automation:test");

    const pending = requestEngineReloadDeferred(WORKSPACE_ID);
    await flushAsync();

    useSessionActivityStore.getState().completeRun(WORKSPACE_ID, SESSION_ID, "automation:test");
    useSessionActivityStore.getState().setRunStatus(WORKSPACE_ID, SESSION_ID, { type: "idle" });

    const result = await pending;
    expect(result.reloaded).toBe(false);
    expect(result.failure).toBe("rejected");
    expect(calls).toHaveLength(1);
    expect(Object.keys(useEngineReloadStore.getState().deferredReloads)).toEqual([]);
    stopDeferredReloadRunner();
  });

  test("补做瞬态失败（timeout 重试后仍败）不重新入队：waiter 带 failure 结算（既定语义，自动重排不属本 PR）", async () => {
    const stopDeferredReloadRunner = startDeferredReloadRunner();
    const { client, calls } = stubReloadClient([failWith(timeoutError)]);
    setEngineReloadClientResolverForTests(async () => client);
    useSessionActivityStore.getState().beginRun(WORKSPACE_ID, SESSION_ID, "automation:test");
    useSessionActivityStore.getState().markRunSubmitted(WORKSPACE_ID, SESSION_ID, "automation:test");

    const pending = requestEngineReloadDeferred(WORKSPACE_ID);
    await flushAsync();

    useSessionActivityStore.getState().completeRun(WORKSPACE_ID, SESSION_ID, "automation:test");
    useSessionActivityStore.getState().setRunStatus(WORKSPACE_ID, SESSION_ID, { type: "idle" });

    const result = await pending;
    expect(result.reloaded).toBe(false);
    expect(result.failure).toBe("timeout");
    expect(calls).toHaveLength(2); // reloadWorkspaceEngineById 内部透明重试一次
    expect(Object.keys(useEngineReloadStore.getState().deferredReloads)).toEqual([]);
    stopDeferredReloadRunner();
  });
});

describe("reloadWorkspaceEngineById —— reload 成功失效技能显示状态缓存", () => {
  // 技能安装/同步以引擎 reload 为权威落地信号：会话视图的
  // session-skill-display-state 缓存（staleTime: Infinity）必须随 reload
  // 成功失效，否则新装技能的展示名进不了气泡反解析（退化为 Load [skill x] 原文）。
  function installSeededQueryClient(): QueryClient {
    const queryClient = new QueryClient();
    (globalThis as { __owReactQueryClient?: QueryClient }).__owReactQueryClient = queryClient;
    queryClient.setQueryData(skillDisplayStateQueryKey(WORKSPACE_ID, "account_1"), {
      skills: [],
      displayNames: {},
    });
    return queryClient;
  }

  test("reload 成功 → 该工作区技能显示状态缓存被 invalidate", async () => {
    const queryClient = installSeededQueryClient();
    const { client } = stubReloadClient([okReload]);
    setEngineReloadClientResolverForTests(async () => client);

    const result = await reloadWorkspaceEngineById(WORKSPACE_ID);

    expect(result.reloaded).toBe(true);
    // invalidateQueries 先同步标记失效，重拉在微任务里（无观察者时不会真正发起）。
    await flushAsync();
    const query = queryClient.getQueryCache().find({
      queryKey: skillDisplayStateQueryKey(WORKSPACE_ID, "account_1"),
    });
    expect(query?.state.isInvalidated).toBe(true);
  });

  test("reload 失败 → 缓存不失效", async () => {
    const queryClient = installSeededQueryClient();
    const { client } = stubReloadClient([failWith(() => new OpenworkServerError(500, "internal_error", "boom"))]);
    setEngineReloadClientResolverForTests(async () => client);

    const result = await reloadWorkspaceEngineById(WORKSPACE_ID);

    expect(result.reloaded).toBe(false);
    await flushAsync();
    const query = queryClient.getQueryCache().find({
      queryKey: skillDisplayStateQueryKey(WORKSPACE_ID, "account_1"),
    });
    expect(query?.state.isInvalidated).toBe(false);
  });
});

test("配置去重意图经过忙时排队后仍传给服务端，无条件恢复合并时优先", async () => {
  const activity = useSessionActivityStore.getState();
  activity.beginRun(WORKSPACE_ID, SESSION_ID, "config-test");
  activity.markRunSubmitted(WORKSPACE_ID, SESSION_ID, "config-test");
  await requestEngineReload(WORKSPACE_ID, { mode: "defer", ifChanged: true });
  expect(useEngineReloadStore.getState().deferredReloads[WORKSPACE_ID]?.ifChanged).toBe(true);
  let sent = () => {};
  const called = new Promise<void>(resolve => { sent = resolve; });
  setEngineReloadClientResolverForTests(async () => ({
    reloadEngine: async (_id, options) => {
      expect(options?.ifChanged).toBe(true);
      sent();
      return { ok: true, reloaded: true };
    },
  }));
  const stop = startDeferredReloadRunner();
  try {
    activity.completeRun(WORKSPACE_ID, SESSION_ID, "config-test");
    await called;
  } finally { stop(); }
  const state = useEngineReloadStore.getState();
  state.addDeferred(WORKSPACE_ID, true);
  state.addDeferred(WORKSPACE_ID, false);
  state.addDeferred(WORKSPACE_ID, true);
  expect(useEngineReloadStore.getState().deferredReloads[WORKSPACE_ID]?.ifChanged).toBe(false);
});

test("在飞的配置检查不能吞掉无条件恢复请求", async () => {
  let started = () => {};
  const reached = new Promise<void>(resolve => { started = resolve; });
  let finish = () => {};
  const barrier = new Promise<void>(resolve => { finish = resolve; });
  const calls: boolean[] = [];
  setEngineReloadClientResolverForTests(async () => ({
    reloadEngine: async (_id, options) => {
      calls.push(options?.ifChanged === true);
      if (options?.ifChanged) { started(); await barrier; }
      return { ok: true, reloaded: true };
    },
  }));
  const configCheck = reloadWorkspaceEngineById(WORKSPACE_ID, { ifChanged: true });
  await reached;
  try {
    await reloadWorkspaceEngineById(WORKSPACE_ID, { force: true });
    expect(calls).toEqual([true, false]);
  } finally { finish(); await configCheck; }
});
