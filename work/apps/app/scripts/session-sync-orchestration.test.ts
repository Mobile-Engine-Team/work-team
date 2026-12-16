/**
 * SyncEngine 编排层特征测试（Slice 4 PR 4.3）。
 *
 * 经 __startWorkspaceSessionSyncForTest 走**真** startSync 闭包，注入 fake 时钟 /
 * 可控 SSE 流 / fake 桌面探活 / fake window·document 监听 / fake fetch（引擎快照 +
 * run-recovery 控制面），把编排层的**现状**行为逐条钉死，为方案 §5 的迁移兜底。
 *
 * 约定：
 * - 这些用例锁的是现状，包括若干刻意保留的非对称 / 反直觉语义；标注「语义裁定
 *   待迁移表阶段」的钉点在后续 PR 改行为时应显式更新用例，而不是悄悄变绿。
 * - SseConnection / RetryScheduler 本体的差异语义各有专测
 *   （session-sync-connection.test.ts / session-sync-retry-scheduler.test.ts），
 *   本文件只钉闭包对它们的**调用编排**。
 *
 * 运行：bun test scripts/session-sync-orchestration.test.ts
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { UIMessage } from "ai";
import { acquireWorkspaceSync, clearTrackedSession, currentWorkspaceSync, disposeWorkspaceSync, syncs, trackSessionOnEntry } from "../src/react-app/domains/session/sync/sync-registry";
import { SyncEngine } from "../src/react-app/domains/session/sync/sync-engine";
import { sessionRunFinalizer } from "../src/react-app/domains/session/sync/session-run-finalizer";
import { registerSessionDirectory, resetSessionDirectoryRegistry } from "../src/app/lib/session-directory-registry";
import { deferred } from "../src/test/helpers/deferred";
import { installLocalStorageMock } from "../src/test/helpers/mock-window";
import { ModerateClient, mockTransport, parseMafModelPolicy } from "@openwork/maf-shield";
import { readMafFacets } from "@openwork/maf-shield/host-contract";
import { MafOutputController } from "../src/react-app/domains/session/maf/session-output-gate";
import { QueryClient } from "@tanstack/react-query";
import type { SessionStatus, Todo } from "@opencode-ai/sdk/v2/client";

import { getReactQueryClient } from "../src/react-app/infra/query-client";
import {
  __startWorkspaceSessionSyncForTest,
  trackWorkspaceSessionSync,
  type SessionSyncEngineDeps,
} from "../src/react-app/domains/session/sync/session-sync";
import { setSyncTransitionLogger } from "../src/react-app/domains/session/sync/sync-transition-table";
import {
  permissionKey,
  transcriptKey,
  statusKey,
  todoKey,
  questionKey,
  type SyncEntry,
  type SyncOptions,
} from "../src/react-app/domains/session/sync/sync-types";
import { desktopRecoveryProgressKey } from "../src/react-app/domains/session/sync/desktop-offline-state";
import {
  getSessionRecovery,
  sessionRecoveryKey,
  useSessionRecoveryStore,
} from "../src/react-app/domains/session/status/session-recovery-store";
import { useSessionActivityStore } from "../src/react-app/domains/session/status/session-activity-store";
import type { PendingPermission, PendingQuestion } from "../src/app/types";

const WS = "ws_orch";
const SES = "ses_orch_1";
const SES2 = "ses_orch_2";
const SES3 = "ses_orch_3";
const MSG = "msg_018bcfe568001234567890abcd";
const MSG2 = "msg_018bcfe568001234567890abce";
const input: SyncOptions = { workspaceId: WS, baseUrl: "http://engine.test/workspace/ws_orch/opencode" };

// ---------------------------------------------------------------------------
// fake 时钟（timeout + interval），参照 session-sync-retry-scheduler.test.ts
// 的注入 clock 扩展出 interval 支持。
// ---------------------------------------------------------------------------

function makeFakeClock(start: number) {
  let current = start;
  let seq = 0;
  const timeouts = new Map<number, { at: number; handler: () => void }>();
  const intervals = new Map<number, { every: number; nextAt: number; handler: () => void }>();

  const fireDue = (target: number) => {
    for (;;) {
      let dueAt = Number.POSITIVE_INFINITY;
      let dueTimeout: number | null = null;
      let dueInterval: number | null = null;
      for (const [id, timer] of timeouts) {
        if (timer.at <= target && timer.at < dueAt) {
          dueAt = timer.at;
          dueTimeout = id;
          dueInterval = null;
        }
      }
      for (const [id, timer] of intervals) {
        if (timer.nextAt <= target && timer.nextAt < dueAt) {
          dueAt = timer.nextAt;
          dueTimeout = null;
          dueInterval = id;
        }
      }
      // 没有更多到期回调时也要把时钟拨到 target —— 否则 advance(999)+advance(1)
      // 只走 1ms（current 停在原地），与真实时钟「时间照常流逝」的语义不符。
      if (dueTimeout === null && dueInterval === null) {
        current = target;
        return;
      }
      current = dueAt;
      if (dueTimeout !== null) {
        const timer = timeouts.get(dueTimeout);
        if (!timer) continue; // 可能被更早的回调清除
        timeouts.delete(dueTimeout);
        timer.handler();
      } else if (dueInterval !== null) {
        const timer = intervals.get(dueInterval);
        if (!timer) continue; // 可能被更早的回调 clearInterval
        timer.nextAt = dueAt + timer.every;
        timer.handler();
      }
    }
  };

  return {
    now: () => current,
    setTimeout: ((handler: () => void, ms: number) => {
      const id = ++seq;
      timeouts.set(id, { at: current + ms, handler });
      return id as unknown as ReturnType<typeof setTimeout>;
    }),
    clearTimeout: ((handle: ReturnType<typeof setTimeout>) => {
      timeouts.delete(handle as unknown as number);
    }),
    setInterval: ((handler: () => void, every: number) => {
      const id = ++seq;
      intervals.set(id, { every, nextAt: current + every, handler });
      return id as unknown as ReturnType<typeof setInterval>;
    }),
    clearInterval: ((handle: ReturnType<typeof setInterval>) => {
      intervals.delete(handle as unknown as number);
    }),
    /** 推进 fake 时间并触发所有到期回调（interval 逐周期重复触发，按发生时刻排序）。 */
    advance(ms: number) {
      fireDue(current + ms);
    },
    /** 只拨快时钟、不触发回调（模拟窗口后台化期间定时器被挂起，恢复后一次性过期）。 */
    jump(ms: number) {
      current += ms;
    },
    pendingIntervalCount: () => intervals.size,
  };
}

// ---------------------------------------------------------------------------
// 可控 SSE 流工厂，参照 session-sync-connection.test.ts 的可控 async-iterable，
// 扩展 fail / abort 行为。每个 subscribe 调用产生一条独立连接记录。
// ---------------------------------------------------------------------------

type FakeStream = {
  push: (value: unknown) => void;
  end: () => void;
  fail: (error: unknown) => void;
};

type FakeSseConnection = {
  signal: AbortSignal;
  /** 握手完成后可用（reject / hang 模式下恒为 null）。 */
  stream: FakeStream | null;
};

function makeFakeSse() {
  const connections: FakeSseConnection[] = [];
  type Mode =
    | { kind: "stream"; rejectStreamOnAbort?: boolean }
    | { kind: "reject"; error: unknown }
    // 挂起握手；被 abort 时像真实 SDK 一样 reject AbortError（用于构造 superseded）。
    | { kind: "hang" };
  let nextMode: Mode = { kind: "stream" };

  const subscribe: NonNullable<SessionSyncEngineDeps["subscribe"]> = (signal) => {
    const mode = nextMode;
    nextMode = { kind: "stream" };
    const record: FakeSseConnection = { signal, stream: null };
    connections.push(record);
    if (mode.kind === "reject") return Promise.reject(mode.error);
    if (mode.kind === "hang") {
      return new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () =>
          reject(new DOMException("The operation was aborted.", "AbortError")));
      });
    }
    const queue: unknown[] = [];
    const waiters: Array<() => void> = [];
    let ended = false;
    let failure: { error: unknown } | null = null;
    const wake = () => {
      while (waiters.length) waiters.shift()!();
    };
    // 真实 SDK 在 signal abort 时消费循环会抛错；默认对齐该行为。
    // 需要「abort 后流自然 EOF」的场景时用 keepStreamOnAbortNext 关闭。
    if (mode.rejectStreamOnAbort !== false) {
      signal.addEventListener("abort", () => {
        failure = { error: new DOMException("The operation was aborted.", "AbortError") };
        wake();
      });
    }
    record.stream = {
      push(value) {
        queue.push(value);
        wake();
      },
      end() {
        ended = true;
        wake();
      },
      fail(error) {
        failure = { error };
        wake();
      },
    };
    return Promise.resolve({
      stream: {
        async *[Symbol.asyncIterator]() {
          for (;;) {
            while (queue.length) yield queue.shift()!;
            if (failure) throw failure.error;
            if (ended) return;
            await new Promise<void>((resolve) => {
              waiters.push(resolve);
            });
          }
        },
      } as AsyncIterable<unknown>,
    });
  };

  return {
    subscribe,
    connections,
    rejectNext: (error: unknown) => {
      nextMode = { kind: "reject", error };
    },
    hangNext: () => {
      nextMode = { kind: "hang" };
    },
    keepStreamOnAbortNext: () => {
      nextMode = { kind: "stream", rejectStreamOnAbort: false };
    },
  };
}

// ---------------------------------------------------------------------------
// fake window/document 监听（online/offline/focus/visibilitychange）。
// ---------------------------------------------------------------------------

function makeFakeListeners() {
  const handlers = new Map<string, Array<() => void>>();
  const key = (target: string, type: string) => `${target}:${type}`;
  return {
    add: (target: "window" | "document", type: string, handler: () => void) => {
      const k = key(target, type);
      handlers.set(k, [...(handlers.get(k) ?? []), handler]);
    },
    remove: (target: "window" | "document", type: string, handler: () => void) => {
      const k = key(target, type);
      handlers.set(k, (handlers.get(k) ?? []).filter((h) => h !== handler));
    },
    dispatch: (target: "window" | "document", type: string) => {
      for (const handler of handlers.get(key(target, type)) ?? []) handler();
    },
    size: () => Array.from(handlers.values()).reduce((n, list) => n + list.length, 0),
  };
}

// ---------------------------------------------------------------------------
// fake 引擎 + run-recovery 控制面（globalThis.fetch 替身）。
// ---------------------------------------------------------------------------

function makeFakeEngineServer() {
  const requests: Array<{ method: string; url: string; pathname: string }> = [];
  const state = {
    /** session.status 应答：sessionId → SessionStatus。 */
    statusBySession: {} as Record<string, SessionStatus>,
    /** session.messages 应答体。 */
    messages: [] as unknown[],
    /** session.message 单条应答：messageId → body；缺省 404。 */
    messageById: {} as Record<string, unknown>,
    /** run-recovery 控制面 HTTP 状态（202 accepted / 404 not-found / 500 failed）。 */
    runRecoveryStatus: 202,
    /** true 时快照请求直接 500（reconcileSession 返回 null = 引擎不可达）。 */
    failSnapshots: false,
    /** true 时 fetch 永不返回（对账在途）。 */
    hang: false,
    snapshotGate: null as Promise<void> | null,
    readErrors: new Map<string, { status: number; code?: string; retryAfter?: string }>(),
  };
  const fetch = async (rawInput: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    // SDK 以 Request 对象发起请求，不能直接 String()。
    const url = rawInput instanceof Request ? rawInput.url : String(rawInput);
    const method = init?.method ?? (rawInput instanceof Request ? rawInput.method : "GET");
    const pathname = new URL(url).pathname;
    requests.push({ method, url, pathname });
    if (state.hang) return new Promise<Response>(() => {});
    if (state.snapshotGate) await state.snapshotGate;
    const failure = state.readErrors.get(pathname);
    if (failure) return Response.json(failure.code ? { code: failure.code } : {}, {
      status: failure.status, headers: failure.retryAfter ? { "Retry-After": failure.retryAfter } : {},
    });
    if (pathname.includes("/run-recovery/")) {
      return new Response(null, { status: state.runRecoveryStatus });
    }
    if (state.failSnapshots) return new Response(null, { status: 500 });
    if (pathname.endsWith("/permission") || pathname.endsWith("/question")) return Response.json([]);
    if (pathname.endsWith("/session/status")) return Response.json(state.statusBySession);
    const single = /\/session\/[^/]+\/message\/([^/]+)$/.exec(pathname);
    if (single) {
      const body = state.messageById[decodeURIComponent(single[1]!)];
      return body === undefined ? new Response(null, { status: 404 }) : Response.json(body);
    }
    if (/\/session\/[^/]+\/message$/.test(pathname)) return Response.json(state.messages);
    if (/\/sessions\/[^/]+\/messages$/.test(pathname)) return Response.json({ items: state.messages });
    return new Response(null, { status: 404 });
  };
  const snapshotFetchCount = () =>
    requests.filter((r) => /\/session\/[^/]+\/message$|\/sessions\/[^/]+\/messages$/.test(r.pathname)).length;
  const runRecoveryRequests = () => requests.filter((r) => r.pathname.includes("/run-recovery/"));
  return { requests, state, fetch, snapshotFetchCount, runRecoveryRequests };
}

// ---------------------------------------------------------------------------
// harness：真 startSync + 全注入 deps。
// ---------------------------------------------------------------------------

function startHarness(opts: {
  registry?: boolean;
  windows?: boolean;
  online?: boolean;
  visibility?: string;
  probeResults?: Array<boolean | null>;
  /** 首个连接（startSync 内同步发起）的行为：默认正常建流。 */
  firstConnect?: "reject" | "hang" | "keepOnAbort";
} = {}) {
  const startedAt = Date.now();
  const clock = makeFakeClock(startedAt);
  const sse = makeFakeSse();
  if (opts.firstConnect === "reject") sse.rejectNext(new Error("boom"));
  else if (opts.firstConnect === "hang") sse.hangNext();
  else if (opts.firstConnect === "keepOnAbort") sse.keepStreamOnAbortNext();
  const listeners = makeFakeListeners();
  const server = makeFakeEngineServer();
  let online = opts.online ?? true;
  let visibility = opts.visibility ?? "visible";
  const probe = {
    calls: 0,
    queue: [...(opts.probeResults ?? [])],
    defaultResult: null as boolean | null,
  };
  const deps: SessionSyncEngineDeps = {
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    setInterval: clock.setInterval,
    clearInterval: clock.clearInterval,
    subscribe: sse.subscribe,
    probeDesktopInternetReachability: () => {
      probe.calls += 1;
      return Promise.resolve(probe.queue.length > 0 ? probe.queue.shift()! : probe.defaultResult);
    },
    isWindowsDesktop: () => opts.windows === true,
    addConnectivityListener: listeners.add,
    removeConnectivityListener: listeners.remove,
    visibilityState: () => visibility,
    isBrowserOnline: () => online,
  };
  globalThis.fetch = server.fetch;
  const start = (entry: SyncEntry) => new SyncEngine(deps, entry.input, entry).start();
  const replaceTransport = (next: SyncOptions) => {
    releases.push(acquireWorkspaceSync(next, start));
    const entry = currentWorkspaceSync(next.workspaceId);
    if (!entry) throw new Error("缺少新同步连接");
    return entry;
  };
  const started = opts.registry ? {
    entry: replaceTransport(input),
    dispose: () => {
      for (const [key, entry] of syncs) if (entry.input.workspaceId === WS) disposeWorkspaceSync(key, entry, true);
    },
  } : __startWorkspaceSessionSyncForTest(input, deps);
  return {
    startedAt,
    ...clock,
    sse,
    listeners,
    server,
    probe,
    entry: started.entry,
    dispose: started.dispose,
    replaceTransport,
    setOnline: (value: boolean) => {
      online = value;
    },
    setVisibility: (value: string) => {
      visibility = value;
    },
  };
}

type Harness = ReturnType<typeof startHarness>;

/** 让挂起的 promise 链（握手 / 对账 / fetch 解析）走完。 */
const flush = async (rounds = 10) => {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  }
};

const realFetch = globalThis.fetch;
let harness: Harness | null = null;
const releases: Array<() => void> = [];

// ---------------------------------------------------------------------------
// 迁移表真实性校验（Slice 4 PR 4.5）：全部特征场景在 logger spy 下批量重跑，
// 任何未登记迁移 warn 都让当例失败——以此证明登记表覆盖了现实路径。
// 未登记时引擎仍按原逻辑迁移（warn-and-proceed，不抛错不拦截），见
// sync-transition-table.test.ts 的通道单测。
// ---------------------------------------------------------------------------
const transitionWarns: string[] = [];

beforeEach(() => {
  transitionWarns.length = 0;
  setSyncTransitionLogger((message) => {
    transitionWarns.push(message);
  });
});

beforeEach(() => {
  (globalThis as { __owReactQueryClient?: QueryClient }).__owReactQueryClient = new QueryClient();
  useSessionRecoveryStore.getState().reset();
});

afterEach(() => {
  while (releases.length) releases.pop()!();
  harness?.dispose();
  harness = null;
  globalThis.fetch = realFetch;
  useSessionRecoveryStore.getState().reset();
  for (const ses of [SES, SES2, SES3]) {
    useSessionActivityStore.getState().removeSession(WS, ses);
  }
  expect(transitionWarns).toEqual([]);
});

async function startConnected(opts?: Parameters<typeof startHarness>[0]): Promise<Harness> {
  harness = startHarness(opts);
  await flush();
  return harness;
}

function trackSession(sessionId = SES) {
  releases.push(trackWorkspaceSessionSync(input, sessionId));
}

function registerActiveRun(sessionId = SES, messageId = MSG) {
  useSessionRecoveryStore.getState().registerRun(WS, sessionId, messageId);
}

function setEngineStatus(sessionId: string, status: SessionStatus) {
  getReactQueryClient().setQueryData<SessionStatus>(statusKey(WS, sessionId), status);
}

/** 把 recovery 记录的 updatedAt 钉到指定时刻（看门狗分级需要毫秒级确定的沉默时长）。 */
function pinRecordUpdatedAt(at: number, sessionId = SES) {
  const current = getSessionRecovery(WS, sessionId);
  if (!current) throw new Error("no recovery record to pin");
  useSessionRecoveryStore.setState((state) => ({
    records: {
      ...state.records,
      [sessionRecoveryKey(WS, sessionId)]: { ...current, updatedAt: at },
    },
  }));
}

const userMessageFixture = {
  info: { id: MSG, role: "user", sessionID: SES, time: { created: 1 } },
  parts: [{ id: "part_user_1", sessionID: SES, messageID: MSG, type: "text", text: "你好" }],
};

const completedAssistantFixture = {
  info: {
    id: "msg_asst_completed",
    role: "assistant",
    sessionID: SES,
    parentID: MSG,
    time: { created: 2, completed: 3 },
    finish: "stop",
  },
  parts: [
    { id: "part_asst_1", sessionID: SES, messageID: "msg_asst_completed", type: "text", text: "完成了" },
  ],
};

function seedPendingPermission(sessionId = SES) {
  const pending: PendingPermission[] = [
    {
      id: "perm_1",
      sessionID: sessionId,
      permission: "bash",
      patterns: ["*"],
      metadata: {},
      always: [],
      tool: { messageID: MSG, callID: "call_1" },
      receivedAt: 1,
    },
  ];
  getReactQueryClient().setQueryData<PendingPermission[]>(permissionKey(WS, sessionId), pending);
}

// ---------------------------------------------------------------------------
// 连接编排：首连 / 失败计数 / 退避 / 重连清排期
// ---------------------------------------------------------------------------

describe("连接编排", () => {
  test("首连建立：subscribe 一次、安装 4 个连通性监听、事件流经 MAF bootstrap 落到缓存", async () => {
    const h = await startConnected();
    trackSession();
    expect(h.sse.connections).toHaveLength(1);
    expect(h.listeners.size()).toBe(4);

    h.sse.connections[0]!.stream!.push({
      type: "todo.updated",
      properties: { sessionID: SES, todos: [{ content: "待办甲", status: "pending", priority: "medium" }] },
    });
    await flush();
    const todos = getReactQueryClient().getQueryData<Array<{ content: string }>>(todoKey(WS, SES));
    expect(todos?.map((item) => item.content)).toEqual(["待办甲"]);
  });

  test("首连失败 attempt=0：失败计数清零语义——首次重试延迟取第 0 档 1000ms 而非 2000ms", async () => {
    // 钉现状（候选③的一半）：attempt === 0 时 failedAttempts 清零而非置 1，
    // 所以首次失败后的退避是 recoveryRetryDelayMs(0)=1000。
    harness = startHarness({ firstConnect: "reject" });
    await flush();
    expect(harness.sse.connections).toHaveLength(1);

    harness.advance(999);
    expect(harness.sse.connections).toHaveLength(1);
    harness.advance(1);
    await flush();
    // 1000ms 整触发第一次重试 → 第二次 subscribe。
    expect(harness.sse.connections).toHaveLength(2);
  });

  test("连续失败按 1s→2s→4s→8s→16s 退避，attempt 递增取 max，到顶 markExhausted 后不再排期", async () => {
    // 钉现状（候选③的另一半）：attempt>0 时 failedAttempts = max(旧值, attempt)；
    // 经闭包表面 attempt 恒为 failedAttempts+1，max 与递增赋值在此等价。
    harness = startHarness({ firstConnect: "reject" });
    await flush();
    // 先建记录再 track：onSessionTracked 时记录已存在，才能把连接层已排好的
    // 重试（nextRetryAt）写进记录，相位转为 waiting。
    registerActiveRun();
    trackSession();

    const delays: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      const record = getSessionRecovery(WS, SES);
      expect(record?.phase).toBe("waiting");
      const delay = (record?.nextRetryAt ?? 0) - harness.now();
      delays.push(delay);
      harness.sse.rejectNext(new Error("boom"));
      harness.advance(delay);
      await flush();
    }
    expect(delays).toEqual([1_000, 2_000, 4_000, 8_000, 16_000]);

    const exhausted = getSessionRecovery(WS, SES);
    expect(exhausted?.phase).toBe("exhausted");
    expect(exhausted?.failedAttempts).toBe(5);
    expect(exhausted?.nextRetryAt).toBeNull();
    const subscribeCalls = harness.sse.connections.length;
    harness.advance(60_000);
    await flush();
    expect(harness.sse.connections).toHaveLength(subscribeCalls);
  });

  test("takeIfDue 未到期：前台唤醒不抢跑，原排期按时触发", async () => {
    harness = startHarness({ firstConnect: "reject" });
    await flush();
    expect(harness.sse.connections).toHaveLength(1);

    harness.advance(500);
    harness.listeners.dispatch("window", "focus");
    await flush();
    // 未到期：不立即重连。
    expect(harness.sse.connections).toHaveLength(1);

    harness.advance(500);
    await flush();
    expect(harness.sse.connections).toHaveLength(2);
  });

  test("takeIfDue 已到期（后台挂起后恢复）：前台唤醒立即重连，旧排期被作废不重复触发", async () => {
    harness = startHarness({ firstConnect: "reject" });
    await flush();
    expect(harness.sse.connections).toHaveLength(1);

    // 窗口后台化导致定时器挂起：时钟已过 nextRetryAt 但回调未触发。
    harness.jump(2_000);
    harness.listeners.dispatch("window", "focus");
    await flush();
    expect(harness.sse.connections).toHaveLength(2);

    // 旧排期已被 takeIfDue 作废：再推进不会起第三条流。
    harness.advance(30_000);
    await flush();
    expect(harness.sse.connections).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// onClose 分流（优先级最高的钉点）
// ---------------------------------------------------------------------------

describe("onClose 分流", () => {
  test("抛错 + superseded：不分类、不重试、不标 exhausted（钉：仅靠 SseConnection 不变量兜底）", async () => {
    // 钉现状（候选②）：beginRetry 的 connected 闸不挡握手在途（connected 仍 false），
    // 重复 beginRetry 起的新连接把旧握手取代；旧连接的 onClose(superseded) 不做故障
    // 分类——否则会在健康连接之上再排重试。语义裁定待迁移表阶段。
    harness = startHarness({ firstConnect: "reject" });
    await flush();
    trackSession();
    registerActiveRun();
    // 第一次重试：握手挂起（连接在途，connected=false）。
    harness.sse.hangNext();
    harness.advance(1_000);
    await flush();
    expect(harness.sse.connections).toHaveLength(2);

    // retryNow 走本地路径再触发一次 beginRetry → 新连接取代挂起的握手。
    harness.server.state.runRecoveryStatus = 404;
    await harness.entry.recoveryController!.retryNow(SES);
    await flush();
    expect(harness.sse.connections).toHaveLength(3);

    // 被取代的挂起握手以 AbortError 上报（throw + superseded）：不得分类、不得重试。
    harness.advance(120_000);
    await flush();
    expect(harness.sse.connections).toHaveLength(3);
    const record = getSessionRecovery(WS, SES);
    expect(record?.phase).not.toBe("exhausted");
    expect(record?.phase).not.toBe("fatal");
  });

  test("dispose 后的 EOF 完全 no-op（EOF 分支 disposed 分流）", async () => {
    // 钉现状（候选①的可达半面）：EOF 分支对 disposed / sync 级 aborted / superseded
    // 直接 return，连 offline 标志也不碰，且无 offline-aborted 特判（与抛错分支刻意
    // 非对称，语义裁定待迁移表阶段）。EOF+superseded 组合经闭包现有触发面不可有机
    // 构造（connected=false 只发生在 onClose 之后），由连接层专测覆盖。
    harness = startHarness({ firstConnect: "keepOnAbort" });
    await flush();
    trackSession();
    registerActiveRun();

    harness.dispose();
    harness.sse.connections[0]!.stream!.end();
    await flush();

    const record = getSessionRecovery(WS, SES);
    expect(record?.phase).toBe("active");
    expect(harness.server.requests).toHaveLength(0);
  });

  test("stale 流 → resumeConnection abort → 抛错 onClose 消费 pendingDisconnectReason 按 idle-timeout 分类", async () => {
    const h = await startConnected();
    trackSession();
    registerActiveRun();
    setEngineStatus(SES, { type: "busy" });

    h.jump(300_001);
    h.listeners.dispatch("window", "focus");
    await flush();
    // resumeConnection 判定流僵死 → abort（fake 流对齐真实 SDK：abort 即抛错）。
    expect(h.sse.connections[0]!.signal.aborted).toBe(true);
    const record = getSessionRecovery(WS, SES);
    expect(record?.phase).toBe("waiting");
    expect(record?.errorCategory).toBe("idle-timeout");
    expect(record?.nextRetryAt).toBe(h.startedAt + 300_001 + 1_000);
  });

  test("stale 流 → abort 后自然 EOF：EOF 分支同样消费 idle-timeout 分类重试", async () => {
    // 钉现状（候选①）：EOF 分支不复位 desktopOfflineRetryInFlight、无 offline-aborted
    // 特判，与抛错分支刻意非对称——语义裁定待迁移表阶段。
    harness = startHarness();
    harness.sse.keepStreamOnAbortNext();
    await flush();
    trackSession();
    registerActiveRun();
    setEngineStatus(SES, { type: "busy" });

    harness.jump(300_001);
    harness.listeners.dispatch("window", "focus");
    await flush();
    expect(harness.sse.connections[0]!.signal.aborted).toBe(true);
    // abort 后流自然结束（而非抛错）：EOF 分支不查连接级 aborted，照样分类。
    harness.sse.connections[0]!.stream!.end();
    await flush();
    const record = getSessionRecovery(WS, SES);
    expect(record?.phase).toBe("waiting");
    expect(record?.errorCategory).toBe("idle-timeout");
  });

  test("抛错 + offline-aborted（Windows 且 category=offline 且 aborted）：只清标志，不分类不重试", async () => {
    // 钉现状：offline 期间被主动掐断的连接不当故障处理——即使看门狗刚写入
    // pendingDisconnectReason=idle-timeout，这条特判也优先把它吞掉。
    const h = await startConnected({ windows: true, probeResults: [] });
    h.probe.defaultResult = null; // 探活不可用：保持 internetReachable=false 且不刷新倒计时
    trackSession();
    registerActiveRun();
    setEngineStatus(SES, { type: "busy" });
    pinRecordUpdatedAt(h.startedAt);
    const beforeOffline = getSessionRecovery(WS, SES);
    expect(beforeOffline?.phase).toBe("active");

    // Windows 断网：只翻呈现，不碰本地流，也不动恢复记录。
    // 2026-09-15 修复（ac0eafebd）：健康运行不被翻成 waiting —— markDesktopOfflineWaiting 的
    // shouldRefreshOfflineRecoveryCountdown 闸门只放行 waiting / reconnecting；否则内网环境下
    // 公网探活误报会给正常任务挂一张永不清除的「连接已断开」卡。回归面见
    // desktop-offline-presentation.test.ts（本用例只钉编排层不受影响）。
    h.listeners.dispatch("window", "offline");
    expect(h.entry.desktopOffline.offlineConfirmed).toBe(true);
    expect(getSessionRecovery(WS, SES)).toEqual(beforeOffline);
    expect(h.sse.connections[0]!.signal.aborted).toBe(false);

    // 看门狗尾部判定流僵死 → abort → 抛错 onClose，但 offline-aborted 特判直接吞掉：
    // 既不分类也不重排重试，因此记录与连接都不再变化。
    h.jump(300_000);
    h.advance(10_000);
    await flush();
    expect(h.sse.connections[0]!.signal.aborted).toBe(true);
    expect(getSessionRecovery(WS, SES)).toEqual(beforeOffline);
    expect(h.sse.connections).toHaveLength(1);
  });

  test("desktopOfflineRetryInFlight：在途重试挡重复 beginRetry，握手成功后复位", async () => {
    // 钉现状：Windows+offline 恢复在途标志的挡/放两个半面（抛错分支的无条件复位
    // 先于 superseded 判断，这里钉其在正常路径上的可观测效果）。
    harness = startHarness({ windows: true, online: false, firstConnect: "reject" });
    await flush();
    trackSession();
    registerActiveRun();

    // 第一次重试：isDesktopOfflineRecovery → 置在途标志；握手挂起。
    harness.sse.hangNext();
    harness.advance(1_000);
    await flush();
    expect(harness.sse.connections).toHaveLength(2);

    // 在途期间 retryNow 触发的 beginRetry 被挡：不起第三条流。
    harness.server.state.runRecoveryStatus = 404;
    await harness.entry.recoveryController!.retryNow(SES);
    await flush();
    expect(harness.sse.connections).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// Run 级看门狗分级（30s 对账 / 90s 标记）
// ---------------------------------------------------------------------------

describe("run watchdog 分级", () => {
  test("30s 档对账失败只记节流不标记；90s 档 + 对账 null 才 markExhausted(run-stalled)", async () => {
    const h = await startConnected();
    trackSession();
    registerActiveRun();
    setEngineStatus(SES, { type: "busy" });
    pinRecordUpdatedAt(h.startedAt);
    h.server.state.failSnapshots = true;

    h.advance(20_000);
    await flush();
    // 10s/20s：沉默 < 30s，健康，不对账。
    expect(h.server.snapshotFetchCount()).toBe(0);

    h.advance(10_000); // t=30s：reconcile#1 → null → 只记节流
    await flush();
    expect(h.server.snapshotFetchCount()).toBe(1);
    expect(getSessionRecovery(WS, SES)?.phase).toBe("active");

    h.advance(10_000); // t=40s：30s 节流窗口内 → 不再对账
    await flush();
    expect(h.server.snapshotFetchCount()).toBe(1);

    h.advance(20_000); // t=60s：reconcile#2（仍 < 90s，不标记）
    await flush();
    expect(h.server.snapshotFetchCount()).toBe(2);
    expect(getSessionRecovery(WS, SES)?.phase).toBe("active");

    h.advance(30_000); // t=90s：stalled + 对账 null → 标记
    await flush();
    expect(h.server.snapshotFetchCount()).toBe(3);
    const record = getSessionRecovery(WS, SES);
    expect(record?.phase).toBe("exhausted");
    expect(record?.errorCategory).toBe("run-stalled");

    // exhausted 后看门狗不再干预该会话。
    h.advance(30_000);
    await flush();
    expect(h.server.snapshotFetchCount()).toBe(3);
  });

  test("引擎应答仍在跑：重置生命迹象，长安静期不误报", async () => {
    const h = await startConnected();
    trackSession();
    registerActiveRun();
    setEngineStatus(SES, { type: "busy" });
    pinRecordUpdatedAt(h.startedAt);
    h.server.state.statusBySession = { [SES]: { type: "busy" } };

    // 必须分步推进并在每步后 flush：对账是 async 的，一次拨 100s 会让后续 tick
    // 全部撞上 watchdogInFlight 闸（真实世界里对账在 10s 间隔内早已完成）。
    h.advance(30_000); // 10s/20s 健康；30s → reconcile#1 → 引擎自报 busy → confirmedAlive 前移
    await flush();
    expect(h.server.snapshotFetchCount()).toBe(1);

    h.advance(30_000); // 40s/50s 健康；60s → reconcile#2
    await flush();
    expect(h.server.snapshotFetchCount()).toBe(2);

    h.advance(40_000); // 70s/80s 健康；90s → reconcile#3；100s 健康
    await flush();
    expect(h.server.snapshotFetchCount()).toBe(3);
    expect(getSessionRecovery(WS, SES)?.phase).toBe("active");
  });

  test("引擎自报 idle：交 settleStaleRun 权威结算（completed 回灌 + markReconnected）", async () => {
    const h = await startConnected();
    trackSession();
    registerActiveRun();
    useSessionActivityStore.getState().beginRun(WS, SES, MSG);
    setEngineStatus(SES, { type: "busy" });
    pinRecordUpdatedAt(h.startedAt);
    h.server.state.statusBySession = { [SES]: { type: "idle" } };
    h.server.state.messages = [userMessageFixture, completedAssistantFixture];
    h.server.state.messageById = { [MSG]: userMessageFixture };

    h.advance(30_000);
    await flush();
    const record = getSessionRecovery(WS, SES);
    expect(record?.phase).toBe("reconnected");
    expect(useSessionActivityStore.getState().getRun(WS, SES).outputOutcome).toBe("completed");
  });

  test("watchdog 尾部闸：流未 stale（< 300s 无事件）时不 abort——与 resumeConnection 的 stale 判定同阈值", async () => {
    // 钉现状（watchdog 尾部的 isSessionStreamStale 闸）：10s tick 到来时流沉默
    // 299_999ms < 300_000 ceiling，不掐流。另两道前置闸（retrySchedule.pending /
    // hasActiveController）与「排期-健康连接互斥」不变量同生共死（onOpen 的
    // clearOnConnected 保证有健康连接时无 pending 排期），无可有机构造的观测面。
    const h = await startConnected();
    trackSession();
    registerActiveRun();
    setEngineStatus(SES, { type: "busy" });
    pinRecordUpdatedAt(h.startedAt);
    // run 级检查会因 stalled 先对账一次：引擎自报 busy → confirmedAlive 前移，
    // 不干扰尾部断言。
    h.server.state.statusBySession = { [SES]: { type: "busy" } };

    h.jump(289_999);
    h.advance(10_000); // tickAt = startedAt + 299_999 < stale ceiling
    await flush();
    expect(h.sse.connections[0]!.signal.aborted).toBe(false);
    expect(getSessionRecovery(WS, SES)?.phase).toBe("active");
  });
});

// ---------------------------------------------------------------------------
// reconcileRecovery 三态 verdict / settleOnIdle / settleStaleRun
// ---------------------------------------------------------------------------

describe("reconcileRecovery 三态与结算入口", () => {
  test("terminal(completed)：settleOnIdle 返回 true，记录 markReconnected", async () => {
    const h = await startConnected();
    trackSession();
    registerActiveRun();
    useSessionActivityStore.getState().beginRun(WS, SES, MSG);
    h.server.state.statusBySession = { [SES]: { type: "idle" } };
    h.server.state.messages = [userMessageFixture, completedAssistantFixture];
    h.server.state.messageById = { [MSG]: userMessageFixture };

    const settled = await h.entry.recoveryController!.settleOnIdle(SES, MSG);
    expect(settled).toBe(true);
    expect(getSessionRecovery(WS, SES)?.phase).toBe("reconnected");
  });

  test("withheld(HITL)：reconcileRecovery 保记录——经 retryNow 路径钉与 settleOnIdle 的刻意非对称", async () => {
    // 钉现状（刻意非对称）：reconcileRecovery 有 pending HITL → withheld 保记录；
    // settleOnIdle 有 pending HITL → clear 记录（见下一条用例）。
    const h = await startConnected();
    trackSession();
    registerActiveRun();
    seedPendingPermission();
    h.server.state.statusBySession = { [SES]: { type: "idle" } };
    h.server.state.messages = []; // 无 assistant → no-output
    h.server.state.messageById = { [MSG]: userMessageFixture };
    h.server.state.runRecoveryStatus = 404; // 服务端不重放 → 落到 HITL 判定

    await h.entry.recoveryController!.retryNow(SES);
    // no-output 先尝试服务端 retry-now（allowClientStream），被拒后 HITL → withheld。
    expect(h.server.runRecoveryRequests()).toHaveLength(1);
    const record = getSessionRecovery(WS, SES);
    expect(record?.phase).toBe("active");
  });

  test("settleOnIdle 有 pending HITL：直接 clear 记录、返回 false、不触发任何对账请求", async () => {
    const h = await startConnected();
    trackSession();
    registerActiveRun();
    seedPendingPermission();

    const settled = await h.entry.recoveryController!.settleOnIdle(SES, MSG);
    expect(settled).toBe(false);
    expect(getSessionRecovery(WS, SES)).toBeNull();
    expect(h.server.requests).toHaveLength(0);
  });

  test("suppressed 墓碑守卫：settleOnIdle 返回 false 且零网络请求", async () => {
    const h = await startConnected();
    trackSession();
    registerActiveRun();
    useSessionRecoveryStore.getState().stop(WS, SES, MSG);

    const settled = await h.entry.recoveryController!.settleOnIdle(SES, MSG);
    expect(settled).toBe(false);
    expect(getSessionRecovery(WS, SES)?.phase).toBe("stopped");
    expect(h.server.requests).toHaveLength(0);
  });

  test("2s 延迟复核窗口：记录未变 → retry-now 被接受 → markServerControlled", async () => {
    // 钉现状：idle + 无目标消息时先排 2s 延迟复核，五字段快照（messageId/phase/
    // source/updatedAt/nextRetryAt）逐字一致才向服务端请求重放。
    const h = await startConnected();
    trackSession();
    registerActiveRun();
    h.server.state.statusBySession = { [SES]: { type: "idle" } };
    h.server.state.messages = [];
    h.server.state.messageById = {}; // 单条 404 → targetMessage null → 进入延迟复核分支
    h.server.state.runRecoveryStatus = 202;

    const settled = await h.entry.recoveryController!.settleOnIdle(SES, MSG);
    expect(settled).toBe(false); // withheld：等 2s 窗口
    expect(h.server.runRecoveryRequests()).toHaveLength(0);

    h.advance(2_000);
    await flush();
    expect(h.server.runRecoveryRequests()).toHaveLength(1);
    expect(h.server.runRecoveryRequests()[0]!.url).toContain(`/run-recovery/${SES}/${MSG}/retry-now`);
    expect(getSessionRecovery(WS, SES)?.source).toBe("server-run");
  });

  test("2s 延迟复核窗口：记录被改动（五字段快照不符）→ 不请求服务端重放", async () => {
    const h = await startConnected();
    trackSession();
    registerActiveRun();
    h.server.state.statusBySession = { [SES]: { type: "idle" } };
    h.server.state.messages = [];
    h.server.state.runRecoveryStatus = 202;

    const settled = await h.entry.recoveryController!.settleOnIdle(SES, MSG);
    expect(settled).toBe(false);

    // 窗口内记录被另一路径推进（phase/updatedAt/nextRetryAt 变化）。
    useSessionRecoveryStore.getState().schedule(WS, SES, MSG, {
      failedAttempts: 1,
      nextRetryAt: h.startedAt + 60_000,
      errorCategory: "network",
    });
    h.advance(2_000);
    await flush();
    expect(h.server.runRecoveryRequests()).toHaveLength(0);
    expect(getSessionRecovery(WS, SES)?.phase).toBe("waiting");
  });

  test("2s 延迟复核窗口：服务端拒绝重放 → markInterruptedAfterOutputDrain 落 paused/interrupted", async () => {
    const h = await startConnected();
    trackSession();
    registerActiveRun();
    h.server.state.statusBySession = { [SES]: { type: "idle" } };
    h.server.state.messages = [];
    h.server.state.runRecoveryStatus = 404;

    const settled = await h.entry.recoveryController!.settleOnIdle(SES, MSG);
    expect(settled).toBe(false);
    h.advance(2_000);
    await flush();
    const record = getSessionRecovery(WS, SES);
    expect(record?.phase).toBe("paused");
    expect(record?.pauseReason).toBe("interrupted");
  });

  test("2s 延迟复核窗口：dispose 取消 pending 定时器——推进后不请求服务端重放、不标 interrupted", async () => {
    // 钉新语义（Slice 4 PR 4.4）：dispose 后不再发 retry-now / 不再 markInterrupted——
    // 这是对旧缺陷（定时器 handle 被丢弃，闭包销毁后仍触发）的有意收紧。
    const h = await startConnected();
    trackSession();
    registerActiveRun();
    h.server.state.statusBySession = { [SES]: { type: "idle" } };
    h.server.state.messages = [];
    h.server.state.runRecoveryStatus = 202;

    const settled = await h.entry.recoveryController!.settleOnIdle(SES, MSG);
    expect(settled).toBe(false); // withheld：2s 复核定时器已登记

    h.dispose();
    h.advance(2_000);
    await flush();
    expect(h.server.runRecoveryRequests()).toHaveLength(0);
    const record = getSessionRecovery(WS, SES);
    expect(record?.phase).toBe("active");
    expect(record?.pauseReason).toBeNull();
  });

  test("2s 延迟复核窗口：未 dispose 时正常触发（accepted → markServerControlled），事后 dispose 无副作用", async () => {
    const h = await startConnected();
    trackSession();
    registerActiveRun();
    h.server.state.statusBySession = { [SES]: { type: "idle" } };
    h.server.state.messages = [];
    h.server.state.runRecoveryStatus = 202;

    const settled = await h.entry.recoveryController!.settleOnIdle(SES, MSG);
    expect(settled).toBe(false);
    h.advance(2_000);
    await flush();
    expect(h.server.runRecoveryRequests()).toHaveLength(1);
    expect(getSessionRecovery(WS, SES)?.source).toBe("server-run");

    // 定时器已正常触发完毕：dispose 后推进不再产生任何控制面请求。
    h.dispose();
    h.advance(30_000);
    await flush();
    expect(h.server.runRecoveryRequests()).toHaveLength(1);
  });

  test("settleStaleRun 封盘按 shouldSealStaleSettlement 仅 terminal：completed 封盘、withheld 不封盘", async () => {
    // 钉现状（Slice 0 新语义）：terminal 才封盘（同 key 不再对账）；
    // withheld（引擎不可达）不封盘，允许后续再次进入翻案。
    const h = await startConnected();
    trackSession();
    registerActiveRun();
    useSessionActivityStore.getState().beginRun(WS, SES, MSG);
    h.server.state.statusBySession = { [SES]: { type: "idle" } };
    h.server.state.messages = [userMessageFixture, completedAssistantFixture];
    h.server.state.messageById = { [MSG]: userMessageFixture };

    h.entry.recoveryController!.settleStaleRun(SES, MSG);
    await flush();
    expect(getSessionRecovery(WS, SES)?.phase).toBe("reconnected");
    const afterTerminal = h.server.snapshotFetchCount();
    h.entry.recoveryController!.settleStaleRun(SES, MSG);
    await flush();
    expect(h.server.snapshotFetchCount()).toBe(afterTerminal); // 已封盘：不再对账
  });

  test("settleStaleRun withheld 不封盘：引擎不可达时再次进入会重新对账", async () => {
    const h = await startConnected();
    trackSession();
    registerActiveRun();
    useSessionActivityStore.getState().beginRun(WS, SES, MSG);
    h.server.state.failSnapshots = true;

    h.entry.recoveryController!.settleStaleRun(SES, MSG);
    await flush();
    const afterFirst = h.server.snapshotFetchCount();
    expect(afterFirst).toBeGreaterThan(0);
    expect(getSessionRecovery(WS, SES)?.phase).toBe("active");

    h.entry.recoveryController!.settleStaleRun(SES, MSG);
    await flush();
    expect(h.server.snapshotFetchCount()).toBeGreaterThan(afterFirst);
  });
});

// ---------------------------------------------------------------------------
// 桌面探活与离线呈现（Windows / 非 Windows 分叉）
// ---------------------------------------------------------------------------

describe("探活与离线", () => {
  test("非 Windows：offline 时有活跃连接 abort 即 return；重试在途时第二个 offline 信号不重排", async () => {
    const h = await startConnected();
    trackSession();
    registerActiveRun();

    h.listeners.dispatch("window", "offline");
    // handleOffline 只 abort、不排期（排期由随后的 onClose 故障分类负责）。
    expect(h.sse.connections[0]!.signal.aborted).toBe(true);
    expect(getSessionRecovery(WS, SES)?.phase).toBe("active");
    await flush();
    const record = getSessionRecovery(WS, SES);
    expect(record?.phase).toBe("waiting");
    expect(record?.errorCategory).toBe("offline");
    expect(record?.nextRetryAt).toBe(h.startedAt + 1_000);

    // 重试在途：第二个 offline 信号不再重排（钉 RetryScheduler 编排层调用语义）。
    h.listeners.dispatch("window", "offline");
    await flush();
    expect(getSessionRecovery(WS, SES)?.nextRetryAt).toBe(h.startedAt + 1_000);
    expect(h.sse.connections).toHaveLength(1);
  });

  test("非 Windows：offline 时无活跃连接才 scheduleRetry(null)", async () => {
    harness = startHarness({ firstConnect: "reject" });
    await flush();
    // 先建记录再 track：onSessionTracked 把连接层已排好的重写写进记录（waiting）。
    registerActiveRun();
    trackSession();
    const scheduled = getSessionRecovery(WS, SES);
    expect(scheduled?.nextRetryAt).toBe(harness.startedAt + 1_000);

    // 第一次失败已排期；连接已终结（无 active controller）→ offline 落到
    // scheduleRetry(null)，但 retrySchedule.pending 闸挡住重排。
    harness.listeners.dispatch("window", "offline");
    await flush();
    expect(getSessionRecovery(WS, SES)?.nextRetryAt).toBe(harness.startedAt + 1_000);
    expect(harness.sse.connections).toHaveLength(1);
  });

  test("Windows：探活 2 连败确认断网 → 只翻离线呈现，不碰本地流", async () => {
    const h = await startConnected({ windows: true, probeResults: [false, false] });
    trackSession();
    registerActiveRun();
    useSessionActivityStore.getState().setRunStatus(WS, SES, { type: "busy" });

    h.advance(3_000); // probe#1 false（未到阈值）
    await flush();
    expect(h.probe.calls).toBe(1);
    expect(h.entry.desktopOffline.offlineConfirmed).toBe(false);
    const beforeOffline = getSessionRecovery(WS, SES);
    expect(beforeOffline?.phase).toBe("active");

    h.advance(3_000); // probe#2 false → 确认断网
    await flush();
    expect(h.probe.calls).toBe(2);
    expect(h.entry.desktopOffline.offlineConfirmed).toBe(true);
    // 确认断网只翻呈现：健康运行（active）不被翻成 waiting，恢复记录整体不变。
    // 2026-09-15 修复（ac0eafebd），回归面见 desktop-offline-presentation.test.ts。
    expect(getSessionRecovery(WS, SES)).toEqual(beforeOffline);
    // 本地 SSE 流不受影响（127.0.0.1 不依赖公网）。
    expect(h.sse.connections[0]!.signal.aborted).toBe(false);
    expect(h.sse.connections).toHaveLength(1);
  });

  test("Windows：断网确认后探活恢复 → applyInternetRestored 宣告恢复并刷新呈现", async () => {
    const h = await startConnected({ windows: true, probeResults: [false, false, true] });
    trackSession();
    registerActiveRun();
    useSessionActivityStore.getState().setRunStatus(WS, SES, { type: "busy" });

    // 分步推进 + flush：探活是 async 且有 internetProbeInFlight 闸，一次拨 6s 会让
    // 第二个 probe tick 被在途闸挡掉（真实世界里 3s 间隔内探活早已返回）。
    h.advance(3_000); // probe#1 false（未到阈值）
    await flush();
    h.advance(3_000); // probe#2 false → 确认断网
    await flush();
    expect(h.entry.desktopOffline.offlineConfirmed).toBe(true);

    h.advance(3_000); // probe#3 true → 恢复
    await flush();
    expect(h.entry.desktopOffline.offlineConfirmed).toBe(false);
    const record = getSessionRecovery(WS, SES);
    expect(record?.phase).toBe("reconnected");
    // 「刚恢复联网」呈现保护窗口写入 per-entry hold（desktopRecoveryProgressKey）。
    const holdUntil = h.entry.desktopOffline.recoveryProgressHoldUntil.get(
      desktopRecoveryProgressKey(WS, SES, MSG),
    );
    expect(holdUntil).toBe(h.startedAt + 9_000 + 2_000);
  });

  test("Windows：无活跃 run 且未确认断网时探活空转（不发起探活）", async () => {
    const h = await startConnected({ windows: true });
    h.advance(3_000);
    await flush();
    expect(h.probe.calls).toBe(0);
  });

  test("Windows：browser-online 在已确认断网时先探活，可达才 applyInternetRestored", async () => {
    const h = await startConnected({ windows: true, probeResults: [true] });
    trackSession();
    registerActiveRun();
    useSessionActivityStore.getState().setRunStatus(WS, SES, { type: "busy" });

    h.listeners.dispatch("window", "offline"); // Windows：直接确认断网呈现
    expect(h.entry.desktopOffline.offlineConfirmed).toBe(true);
    // 健康运行不被翻成 waiting（2026-09-15 修复）；记录在离线期间保持原样。
    expect(getSessionRecovery(WS, SES)?.phase).toBe("active");

    h.listeners.dispatch("window", "online");
    await flush();
    expect(h.probe.calls).toBe(1);
    expect(h.entry.desktopOffline.offlineConfirmed).toBe(false);
    expect(getSessionRecovery(WS, SES)?.phase).toBe("reconnected");
  });
});

// ---------------------------------------------------------------------------
// 其余编排：retryNow / onSessionTracked / dispose
// ---------------------------------------------------------------------------

describe("retryNow 与 onSessionTracked", () => {
  test("retryNow 对 server-run 记录的服务端 failed 直接 return：不本地重连、不改记录", async () => {
    // 钉现状：「failed」与「accepted」一样直接 return（只有 not-found/unsupported
    // 才落到本地路径）。
    const h = await startConnected();
    trackSession();
    registerActiveRun();
    useSessionRecoveryStore.getState().markServerControlled(WS, SES, MSG);
    h.server.state.runRecoveryStatus = 500;

    await h.entry.recoveryController!.retryNow(SES);
    expect(h.server.runRecoveryRequests()).toHaveLength(1);
    expect(h.sse.connections).toHaveLength(1);
    const record = getSessionRecovery(WS, SES);
    expect(record?.phase).toBe("active");
    expect(record?.nextRetryAt).toBeNull();
  });

  test("retryNow（无连接 + exhausted 记录）：清本地计数并立即重连", async () => {
    harness = startHarness({ firstConnect: "reject" });
    await flush();
    trackSession();
    registerActiveRun();
    useSessionRecoveryStore.getState().markExhausted(WS, SES, MSG, "network");
    harness.server.state.runRecoveryStatus = 404; // not-found → 落本地路径
    harness.server.state.statusBySession = { [SES]: { type: "busy" } };

    await harness.entry.recoveryController!.retryNow(SES);
    await flush();
    expect(harness.sse.connections).toHaveLength(2);
    // 重连成功 → reconcileAfterReconnect → 引擎仍在跑 → markReconnected。
    expect(getSessionRecovery(WS, SES)?.phase).toBe("reconnected");
  });

  test("onSessionTracked：server-run 新记录豁免（updatedAt ≥ syncStartedAt 且相位 waiting）", async () => {
    // 钉现状：本轮 sync 启动后才产生的 server-run waiting/reconnecting/exhausted
    // 记录不在 track 时对账（服务端自己驱动中）。
    const h = await startConnected();
    registerActiveRun();
    useSessionRecoveryStore.getState().markServerControlled(WS, SES, MSG);
    useSessionRecoveryStore.getState().schedule(WS, SES, MSG, {
      failedAttempts: 0,
      nextRetryAt: h.startedAt + 10_000,
      errorCategory: "network",
    });
    trackSession();
    await flush();
    expect(h.server.requests).toHaveLength(0);
  });

  test("onSessionTracked：client-stream waiting 记录照常对账；墓碑记录跳过", async () => {
    const h = await startConnected();
    // client-stream waiting → shouldReconcileTrackedRecovery 通过 → 对账。
    registerActiveRun(SES2, MSG2);
    useSessionRecoveryStore.getState().schedule(WS, SES2, MSG2, {
      failedAttempts: 0,
      nextRetryAt: h.startedAt + 10_000,
      errorCategory: "network",
    });
    h.server.state.statusBySession = { [SES2]: { type: "busy" } };
    trackSession(SES2);
    await flush();
    expect(h.server.snapshotFetchCount()).toBeGreaterThan(0);

    // 墓碑（stopped）→ 直接跳过。
    const before = h.server.snapshotFetchCount();
    registerActiveRun(SES3, "msg_018bcfe568001234567890abcf");
    useSessionRecoveryStore.getState().stop(WS, SES3, "msg_018bcfe568001234567890abcf");
    trackSession(SES3);
    await flush();
    expect(h.server.snapshotFetchCount()).toBe(before);
  });
});

describe("dispose", () => {
  test("拆除全部定时器与监听、清空 recoveryController", async () => {
    const h = await startConnected({ windows: true });
    expect(h.listeners.size()).toBe(4);
    expect(h.pendingIntervalCount()).toBe(2); // 看门狗 10s + 桌面探活 3s
    expect(h.entry.recoveryController).not.toBeNull();

    h.dispose();
    expect(h.listeners.size()).toBe(0);
    expect(h.pendingIntervalCount()).toBe(0);
    expect(h.entry.recoveryController).toBeNull();

    h.advance(120_000);
    await flush();
    expect(h.probe.calls).toBe(0);
    expect(h.server.requests).toHaveLength(0);
  });
});

describe("真实同步对象的连接交接", () => {

  function prepareFinalizingRun(h: Harness) {
    trackSession();
    const published: string[] = [];
    h.entry.sessionStatusListeners.add(({ status }) => published.push(status.type));
    const activity = useSessionActivityStore.getState();
    activity.beginRun(WS, SES, MSG);
    activity.markRunSubmitted(WS, SES, MSG);
    activity.markAssistantCompleted(WS, SES, MSG);
    activity.setRunStatus(WS, SES, { type: "idle" });
    h.server.state.messages = [userMessageFixture, completedAssistantFixture];
    return published;
  }

  test("旧审核排空在途时换连接，由新连接收尾且旧结果不重复通知", async () => {
    const h = await startConnected({ registry: true });
    const published = prepareFinalizingRun(h);
    const draining = deferred<void>();
    const controller = new MafOutputController({
      enabled: true, mock: true, configured: false, scene: "", timeoutMs: 1000,
      failMode: "close", blockActions: { input: "block", output: "block", reasoning: "block" },
      facets: readMafFacets(() => undefined),
    }, {
      writePartText: () => {}, abort: () => {}, resolveProviderId: () => null,
      isBypassed: () => false, onDegraded: () => {}, persistBlocked: () => {}, showNotice: () => {},
    }, parseMafModelPolicy({ officialMaf: true }), new ModerateClient({ transport: mockTransport() }));
    const finalizeOutput = spyOn(controller, "finalizeSession").mockImplementation(() => draining.promise);
    h.entry.mafController = controller;
    h.entry.mafControllerReady = Promise.resolve();
    const oldTask = sessionRunFinalizer.finalize(h.entry, WS, SES);
    try {
      expect(oldTask).not.toBeNull();
      expect(finalizeOutput).toHaveBeenCalledTimes(1);
      expect(h.entry.streamScopes.get(SES)?.phase).toBe("draining");
      const next = h.replaceTransport({ ...input, opencodeAuth: { mode: "openwork", token: "replacement" } });
      await flush();
      expect(next.needsReconnectReconcile).toBe(false);
      expect(useSessionActivityStore.getState().getRun(WS, SES).phase).toBe("idle");
      expect(next.streamScopes.get(SES)?.phase).toBe("closed");
      expect(published).toEqual(["idle"]);

      draining.resolve();
      await oldTask;
      await flush();
      expect(useSessionActivityStore.getState().getRun(WS, SES).phase).toBe("idle");
      expect(next.streamScopes.get(SES)?.phase).toBe("closed");
      expect(published).toEqual(["idle"]);
    } finally {
      draining.resolve();
      await oldTask;
      finalizeOutput.mockRestore();
    }
  });

  test("旧恢复查询在途时换连接，由新连接结算且旧结果不重复通知", async () => {
    const h = await startConnected({ registry: true });
    const published = prepareFinalizingRun(h);
    registerActiveRun();
    useSessionRecoveryStore.getState().schedule(WS, SES, MSG, {
      failedAttempts: 1, nextRetryAt: h.now() + 4000, errorCategory: "network",
    });
    const entered = deferred<void>();
    const response = deferred<void>();
    const fetch = h.server.fetch;
    // 旧连接使用 SDK 消息端点；换 token 后走服务端 messages，不受这道屏障影响。
    globalThis.fetch = async (request, init) => {
      const pathname = new URL(request instanceof Request ? request.url : String(request)).pathname;
      if (pathname.endsWith(`/session/${SES}/message`)) {
        entered.resolve();
        await response.promise;
      }
      return fetch(request, init);
    };
    const oldTask = sessionRunFinalizer.finalize(h.entry, WS, SES);
    try {
      expect(oldTask).not.toBeNull();
      await entered.promise;
      expect(h.entry.streamScopes.get(SES)?.phase).toBe("draining");
      const next = h.replaceTransport({ ...input, opencodeAuth: { mode: "openwork", token: "replacement" } });
      await flush();
      expect(next.needsReconnectReconcile).toBe(false);
      expect(useSessionActivityStore.getState().getRun(WS, SES).phase).toBe("idle");
      expect(next.streamScopes.get(SES)?.phase).toBe("closed");
      expect(getSessionRecovery(WS, SES)).toBeNull();
      expect(published).toEqual(["idle"]);

      response.resolve();
      await oldTask;
      await flush();
      expect(useSessionActivityStore.getState().getRun(WS, SES).phase).toBe("idle");
      expect(next.streamScopes.get(SES)?.phase).toBe("closed");
      expect(getSessionRecovery(WS, SES)).toBeNull();
      expect(published).toEqual(["idle"]);
    } finally {
      response.resolve();
      await oldTask;
      globalThis.fetch = fetch;
    }
  });
  test("已删除会话不会拖住健康会话，明确缺失清理正文与待应答状态", async () => {
    const h = await startConnected({ registry: true });
    trackSession();
    trackSession(SES2);
    seedPendingPermission();
    h.server.state.readErrors.set(`/workspace/${WS}/sessions/${SES}/messages`, { status: 404, code: "session_not_found" });
    const next = h.replaceTransport({ ...input, opencodeAuth: { mode: "openwork", token: "replacement" } });
    await flush();
    expect(next.needsReconnectReconcile).toBe(false);
    expect(next.trackedSessionRefs.has(SES)).toBe(false);
    expect(getReactQueryClient().getQueryData<PendingPermission[]>(permissionKey(WS, SES))).toBeUndefined();
    h.sse.connections[1]!.stream!.push({ type: "todo.updated", properties: { sessionID: SES2, todos: [{ content: "正常继续", status: "pending", priority: "medium" }] } });
    await flush();
    expect(getReactQueryClient().getQueryData<Todo[]>(todoKey(WS, SES2))).toMatchObject([{ content: "正常继续" }]);
    h.advance(20_000);
    await flush();
    expect(h.sse.connections).toHaveLength(2);
  });

  for (const code of [undefined, "workspace_not_found"]) {
    test(`非会话缺失的 404 不删除会话或审批：${code ?? "裸响应"}`, async () => {
      const h = await startConnected({ registry: true });
      trackSession();
      seedPendingPermission();
      h.server.state.readErrors.set(`/workspace/${WS}/sessions/${SES}/messages`, { status: 404, code });
      const next = h.replaceTransport({ ...input, opencodeAuth: { mode: "openwork", token: "replacement" } });
      await flush();
      expect(next.needsReconnectReconcile).toBe(true);
      expect(next.trackedSessionRefs.has(SES)).toBe(true);
      expect(getReactQueryClient().getQueryData<PendingPermission[]>(permissionKey(WS, SES))).toHaveLength(1);
      expect(h.sse.connections[1]!.signal.aborted).toBe(true);
    });
  }

  test("审批列表读取失败保留原卡片与累计预算，成功补读后才清除", async () => {
    const h = await startConnected({ registry: true });
    trackSession();
    registerSessionDirectory(WS, SES, "/workspace/session-one");
    releases.push(resetSessionDirectoryRegistry);
    seedPendingPermission();
    h.entry.business.recovery.failedAttempts = 2;
    h.server.state.readErrors.set(`/workspace/${WS}/opencode/permission`, { status: 503 });
    const next = h.replaceTransport({ ...input, opencodeAuth: { mode: "openwork", token: "replacement" } });
    await flush();
    expect(next.needsReconnectReconcile).toBe(true);
    expect(next.business.recovery.failedAttempts).toBe(2);
    expect(getReactQueryClient().getQueryData<PendingPermission[]>(permissionKey(WS, SES))).toHaveLength(1);
    h.advance(20_000);
    await flush();
    expect(next.business.recovery.failedAttempts).toBe(3);
    h.server.state.readErrors.clear();
    h.advance(20_000);
    await flush();
    expect(next.needsReconnectReconcile).toBe(false);
    expect(getReactQueryClient().getQueryData<PendingPermission[]>(permissionKey(WS, SES))).toEqual([]);
    expect(next.business.recovery.failedAttempts).toBe(0);
  });

  test("首握手覆盖保留会话与对账中新增引用，旧流晚到不能重新写入", async () => {
    const h = await startConnected({ registry: true, firstConnect: "keepOnAbort" });
    trackSession();
    registerSessionDirectory(WS, SES, "/workspace/session-one");
    registerSessionDirectory(WS, SES2, "/workspace/session-two");
    releases.push(resetSessionDirectoryRegistry);
    seedPendingPermission();
    getReactQueryClient().setQueryData(questionKey(WS, SES), [{ id: "old-question", sessionID: SES, receivedAt: 1 }]);
    const gate = deferred<void>();
    h.server.state.snapshotGate = gate.promise;
    const next = h.replaceTransport({ ...input, opencodeAuth: { mode: "openwork", token: "replacement" } });
    await flush();
    releases.push(trackSessionOnEntry(next.input, next, SES2));
    const event = (text: string) => ({ type: "todo.updated", properties: { sessionID: SES, todos: [{ content: text, status: "pending", priority: "medium" }] } });
    h.sse.connections[1]!.stream!.push(event("新事件"));
    expect(getReactQueryClient().getQueryData<Todo[]>(todoKey(WS, SES))).toBeUndefined();
    gate.resolve();
    await flush();
    expect(next.needsReconnectReconcile).toBe(false);
    expect(getReactQueryClient().getQueryData<PendingPermission[]>(permissionKey(WS, SES))).toEqual([]);
    expect(getReactQueryClient().getQueryData<PendingQuestion[]>(questionKey(WS, SES))).toEqual([]);
    expect(h.server.requests.some((request) => request.pathname.endsWith(`/sessions/${SES2}/messages`))).toBe(true);
    const currentTodos = getReactQueryClient().getQueryData<Todo[]>(todoKey(WS, SES));
    h.sse.connections[0]!.stream!.push(event("旧事件"));
    h.sse.connections[0]!.stream!.end();
    await flush();
    expect(getReactQueryClient().getQueryData<Todo[]>(todoKey(WS, SES))).toEqual(currentTodos);
    expect(h.entry.disposed).toBe(true);
    expect(next.disposed).toBe(false);
  });

  test("首握手读失败保留对账需求，沿原重试机制成功后才清除", async () => {
    const h = await startConnected({ registry: true });
    trackSession();
    seedPendingPermission();
    h.server.state.failSnapshots = true;
    const next = h.replaceTransport({ ...input, opencodeAuth: { mode: "openwork", token: "replacement" } });
    await flush();
    expect(next.needsReconnectReconcile).toBe(true);
    expect(getReactQueryClient().getQueryData<PendingPermission[]>(permissionKey(WS, SES))).toHaveLength(1);
    h.server.state.failSnapshots = false;
    h.advance(20_000);
    await flush();
    // 无目录时 HITL 读取合法跳过，不能把它误认成失败再占用重试预算。
    expect(next.needsReconnectReconcile).toBe(false);
    expect(h.sse.connections).toHaveLength(3);
    h.advance(20_000);
    await flush();
    expect(h.sse.connections).toHaveLength(3);
  });
});

function streamingSnapshot(text: string) {
  return [{ info: { id: MSG2, role: "assistant", sessionID: SES, parentID: MSG,
    time: { created: 1 }, agent: "build", mode: "build", modelID: "fixture", providerID: "fixture",
    path: { cwd: "/workspace", root: "/workspace" }, cost: 0,
    tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
  }, parts: [{ id: "stream-part", type: "text", text, sessionID: SES, messageID: MSG2 }] }];
}

test("断流重连先提交旧合帧，再由快照补齐；迟到帧不会重复追加", async () => {
  const frames: FrameRequestCallback[] = [];
  const windowMock = installLocalStorageMock({
    requestAnimationFrame: (callback: FrameRequestCallback) => { frames.push(callback); return frames.length; },
    cancelAnimationFrame: () => {},
  });
  try {
    const h = await startConnected();
    trackSession();
    getReactQueryClient().setQueryData<UIMessage[]>(transcriptKey(WS, SES), [{ id: MSG2, role: "assistant", parts: [{
      type: "text", text: "前缀", providerMetadata: { opencode: { partId: "stream-part" } },
    }] }]);
    const stream = h.sse.connections[0]!.stream!;
    stream.push({ type: "message.part.delta", properties: { sessionID: SES, messageID: MSG2, partID: "stream-part", delta: "尾部" } });
    await flush(1);
    expect(h.entry.deltaFlushBuffer).toHaveLength(1);
    h.server.state.messages = streamingSnapshot("前缀尾部补齐");
    stream.fail(new TypeError("Failed to fetch"));
    await flush(1);
    h.advance(1000);
    await flush();
    expect(h.sse.connections).toHaveLength(2);
    expect(h.server.snapshotFetchCount()).toBeGreaterThan(0);
    for (const callback of frames) callback(0);
    stream.push({ type: "message.part.delta", properties: { sessionID: SES, messageID: MSG2, partID: "stream-part", delta: "旧连接迟到" } });
    await flush(1);
    expect(getReactQueryClient().getQueryData<UIMessage[]>(transcriptKey(WS, SES))?.[0]?.parts[0])
      .toMatchObject({ text: "前缀尾部补齐" });
    expect(h.entry.deltaFlushBuffer).toEqual([]);
  } finally { windowMock.restore(); }
});

test("重连快照使用当前同步器的 MAF，未审正文不可绕过门控", async () => {
  const h = await startConnected();
  trackSession();
  useSessionActivityStore.getState().beginRun(WS, SES, MSG);
  useSessionActivityStore.getState().markRunSubmitted(WS, SES, MSG);
  let release: (() => void) | undefined;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  const base = mockTransport();
  const requested: string[] = [];
  const written: string[] = [];
  const controller = new MafOutputController({ enabled: true, mock: true, configured: false, scene: "", timeoutMs: 1000,
    failMode: "close", blockActions: { input: "block", output: "block", reasoning: "block" }, facets: readMafFacets(() => undefined),
  }, {
    writePartText: (_s, _m, _p, _r, text) => { written.push(text); },
    abort: () => {}, resolveProviderId: () => null, isBypassed: () => false,
    onDegraded: () => {}, persistBlocked: () => {}, showNotice: () => {},
  }, parseMafModelPolicy({ officialMaf: true }), new ModerateClient({ transport: { async moderate(request) {
    requested.push(request.Message.Content); await barrier; return base.moderate(request);
  } } }));
  h.entry.mafController = controller;
  h.entry.mafControllerReady = Promise.resolve();
  h.server.state.messages = streamingSnapshot("补齐正文");
  h.server.state.statusBySession[SES] = { type: "busy" };
  h.sse.connections[0]!.stream!.fail(new TypeError("Failed to fetch"));
  await flush(1); h.advance(1000); await flush();
  expect(requested).toContain("补齐正文");
  expect(written).toEqual([]);
  expect(getReactQueryClient().getQueryData<UIMessage[]>(transcriptKey(WS, SES))?.[0]?.parts[0]).toMatchObject({ text: "" });
  release?.(); await controller.finalizeSession(SES);
  expect(written.at(-1)).toBe("补齐正文");
});

test.each(["dispose", "unsubscribe"])("重连等待门控初始化期间 %s，异步快照不得复活缓存", async action => {
  const h = await startConnected();
  trackSession();
  let release: (() => void) | undefined;
  h.entry.mafControllerReady = new Promise<void>(resolve => { release = resolve; });
  h.server.state.messages = streamingSnapshot("不可复活");
  h.sse.connections[0]!.stream!.fail(new TypeError("Failed to fetch"));
  await flush(1); h.advance(1000); await flush();
  expect(h.server.snapshotFetchCount()).toBeGreaterThan(0);
  if (action === "dispose") h.dispose();
  else clearTrackedSession(input, h.entry, SES);
  getReactQueryClient().clear(); release?.(); await flush();
  expect(getReactQueryClient().getQueryData(transcriptKey(WS, SES))).toBeUndefined();
});
