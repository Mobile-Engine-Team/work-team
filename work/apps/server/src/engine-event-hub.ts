/**
 * 引擎全局事件流的**单一订阅**（片 27）。
 *
 * 背景（2026-09-18 真机实测的桌面卡死）：释放屏障原先为**每一次** dispose 现开一条
 * `/global/event` 订阅，并先等 `server.connected` 再发释放。桌面启动时刻引擎正忙（插件装载、
 * 全局配置更新触发的实例全量释放、catalog 组装…），引擎的事件循环不肯出让，新订阅的
 * `server.connected` 迟迟不来：实测有一次等到 **19.6s** 才开始处理，25s 预算随即被耗尽，
 * reload 判定失败；应用侧重试 → 再等 25s → 启动流程（「第 1 步：准备工作区」与「第 4 步：正在发送」）
 * 一直转圈。
 *
 * 观察口径本来就不需要「每次释放一条新订阅」：
 * - 引擎的 `/global/event` 是进程级广播（实测 10 条并发订阅 TTFB 均 <7ms，无连接数上限）；
 * - 事件里带着 `properties.directory`，按目录精确匹配即可。
 *
 * 因此把订阅收敛成**每个引擎一条长连接**，由本模块统一读取、按目录分发给等待者：握手成本只在
 * 第一次订阅时付一次（那时引擎通常空闲），后续 dispose 只需「登记等待 → 发释放 → 等匹配事件」。
 * 连接断开会让在途等待者失败（调用方按失败处理，绝不静默成功）；有后台订阅时重连，
 * 没有后台订阅时由下次等待触发连接。
 */
import { splitSseFrames } from "./session-aggregate.js";
import { engineDirectoryKey } from "./on-disk-directory.js";

const INSTANCE_DISPOSED_EVENT = "server.instance.disposed";
const CONNECTED_EVENT = "server.connected";
/** 连接意外断开后的重连延迟。 */
const RECONNECT_DELAY_MS = 250;

export type EngineEvent = { type: string; directory?: string; sessionID?: string };

type Waiter = { key: string; resolve: () => void; reject: (error: Error) => void };

export type EngineEventHub = {
  /** 共享后台连接的最小事件投影；解除订阅不影响其它等待者。 */
  subscribe(listener: (event: EngineEvent) => void): () => void;
  /**
   * 确认共享订阅已建立（首次可能等到 `server.connected`；之后立即返回）。
   * 调用方**先**确认再发释放请求，避免事件在订阅可用之前就已经发出而被漏掉。
   */
  ensureConnected(signal: AbortSignal): Promise<void>;
  /** 等到确切目录的 `server.instance.disposed`；`signal` 中止时以错误结束。 */
  waitForInstanceDisposed(input: { directory: string; signal: AbortSignal }): Promise<void>;
};

type HubState = {
  connected: boolean;
  connecting: Promise<void> | null;
  controller: AbortController | null;
  connectedWaiters: Array<{ resolve: () => void; reject: (error: Error) => void }>;
  waiters: Set<Waiter>;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  closed: boolean;
  listeners: Set<(event: EngineEvent) => void>;
};

const hubs = new Map<string, { hub: EngineEventHub; state: HubState; baseUrl: string; fetchImpl: typeof fetch }>();

function engineUrl(baseUrl: string, pathname: string): URL {
  const url = new URL(baseUrl);
  url.pathname = pathname;
  url.search = "";
  return url;
}

function parseFrame(data: string): EngineEvent | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return null;
  }
  const record = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  if (!record) return null;
  // `/global/event` 的 data 是 `{ directory, payload }`；payload 里的 type/properties 才是事件本体。
  // 兼容直接给 `{ type, properties }` 的形状（测试与心跳帧）。
  const payload = record.payload && typeof record.payload === "object"
    ? (record.payload as Record<string, unknown>)
    : record;
  if (typeof payload.type !== "string") return null;
  const properties = payload.properties;
  const fromProperties = properties && typeof properties === "object" && "directory" in properties
    && typeof (properties as Record<string, unknown>).directory === "string"
    ? String((properties as Record<string, unknown>).directory)
    : undefined;
  const fromFrame = typeof record.directory === "string" ? record.directory : undefined;
  const sessionID = properties && typeof properties === "object" && "sessionID" in properties
    && typeof properties.sessionID === "string" ? properties.sessionID : undefined;
  return { type: payload.type, directory: fromProperties ?? fromFrame, ...(sessionID ? { sessionID } : {}) };
}

function failAllWaiters(state: HubState, error: Error): void {
  state.connected = false;
  for (const waiter of state.connectedWaiters.splice(0)) waiter.reject(error);
  for (const waiter of [...state.waiters]) {
    state.waiters.delete(waiter);
    waiter.reject(error);
  }
}

function settleEvent(state: HubState, event: EngineEvent): void {
  for (const listener of state.listeners) {
    try { listener(event); }
    catch { console.warn("[engine-event-hub] 后台事件订阅处理失败"); }
  }
  if (event.type === CONNECTED_EVENT) {
    state.connected = true;
    for (const waiter of state.connectedWaiters.splice(0)) waiter.resolve();
    return;
  }
  if (event.type !== INSTANCE_DISPOSED_EVENT || event.directory === undefined) return;
  // 键 = realpath + 磁盘真实大小写 + 平台折叠（见 on-disk-directory.ts）：引擎上报的是**磁盘
  // 真实大小写**的实例目录，而请求里的拼写可能不同（桌面端登记的工作区路径是小写）；Linux 这类
  // 大小写敏感平台靠「重拼成磁盘拼写」对齐，而不是靠折叠。
  const key = engineDirectoryKey(event.directory);
  for (const waiter of [...state.waiters]) {
    if (waiter.key !== key) continue;
    state.waiters.delete(waiter);
    waiter.resolve();
  }
}

function createHub(input: { baseUrl: string; headers: Record<string, string>; fetchImpl?: typeof fetch }): {
  hub: EngineEventHub;
  state: HubState;
  baseUrl: string;
  fetchImpl: typeof fetch;
} {
  const fetchImpl = input.fetchImpl ?? fetch;
  const state: HubState = {
    connected: false,
    connecting: null,
    controller: null,
    connectedWaiters: [],
    waiters: new Set(),
    reconnectTimer: null,
    closed: false,
    listeners: new Set(),
  };

  const readLoop = (reader: ReadableStreamDefaultReader<string>): void => {
    void (async () => {
      let buffer = "";
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          const split = splitSseFrames(buffer + value);
          buffer = split.rest;
          for (const frame of split.frames) {
            const data = frame
              .split(/\r?\n/)
              .filter((line) => line.startsWith("data:"))
              .map((line) => line.slice(5).replace(/^ /, ""))
              .join("\n");
            if (!data) continue;
            const event = parseFrame(data);
            if (event) settleEvent(state, event);
          }
        }
        if (!state.closed) failAllWaiters(state, new Error("engine event stream closed"));
      } catch (error) {
        if (state.closed) return;
        failAllWaiters(state, error instanceof Error ? error : new Error(String(error)));
      } finally {
        state.connecting = null;
        if (!state.closed && state.listeners.size > 0) scheduleReconnect();
      }
    })();
  };

  const connect = async (): Promise<void> => {
    if (state.connected) return;
    if (state.connecting) return await state.connecting;
    const controller = new AbortController();
    state.controller = controller;
    state.connecting = (async () => {
      const response = await fetchImpl(engineUrl(input.baseUrl, "/global/event"), {
        headers: { ...input.headers, Accept: "text/event-stream" },
        signal: controller.signal,
      });
      if (!response.ok || !response.body) {
        throw new Error(`engine event stream refused: ${response.status}`);
      }
      // 在 response.body 的直接作用域里建管道，避免给 ReadableStream 写显式类型实参
      // （DOM/undici 的泛型在 BufferSource 与 Uint8Array 之间不协变）。
      readLoop(response.body.pipeThrough(new TextDecoderStream()).getReader());
    })().catch((error) => {
      state.connecting = null;
      throw error;
    });
    return await state.connecting;
  };

  const scheduleReconnect = (): void => {
    if (state.closed || state.reconnectTimer) return;
    state.reconnectTimer = setTimeout(() => {
      state.reconnectTimer = null;
      void connect().catch(() => { if (state.listeners.size > 0) scheduleReconnect(); });
    }, RECONNECT_DELAY_MS);
  };

  const waitForConnected = (signal: AbortSignal): Promise<void> => {
    if (state.connected) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const entry = {
        resolve: () => {
          signal.removeEventListener("abort", onAbort);
          resolve();
        },
        reject: (error: Error) => {
          signal.removeEventListener("abort", onAbort);
          reject(error);
        },
      };
      const onAbort = () => {
        const index = state.connectedWaiters.indexOf(entry);
        if (index >= 0) state.connectedWaiters.splice(index, 1);
        reject(signal.reason instanceof Error ? signal.reason : new Error("aborted"));
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
      state.connectedWaiters.push(entry);
    });
  };

  const ensureConnected = async (signal: AbortSignal): Promise<void> => {
    if (state.closed) throw new Error("engine event hub is closed");
    try {
      // 建连尚未收到响应头时也响应取消；共享连接仍供其他订阅者使用。
      await Promise.all([connect(), waitForConnected(signal)]);
    } catch (error) {
      // 连接失败/被拒/中断：让调用方按失败处理（reload 会重试），并安排一次重连。
      scheduleReconnect();
      throw error instanceof Error ? error : new Error(String(error));
    }
  };

  const hub: EngineEventHub = {
    subscribe(listener) {
      if (state.closed) throw new Error("engine event hub is closed");
      state.listeners.add(listener);
      void connect().catch(() => scheduleReconnect());
      return () => { state.listeners.delete(listener); };
    },
    ensureConnected,
    async waitForInstanceDisposed({ directory, signal }) {
      // 与 settleEvent 用同一个键函数，两侧必须一致（realpath + 磁盘拼写 + 平台折叠）。
      const key = engineDirectoryKey(directory);
      await ensureConnected(signal);
      // 连接确认之后再登记：更早到达的同目录事件不代表本次释放完成。
      await new Promise<void>((resolve, reject) => {
        const waiter: Waiter = {
          key,
          resolve: () => {
            signal.removeEventListener("abort", onAbort);
            resolve();
          },
          reject: (error) => {
            signal.removeEventListener("abort", onAbort);
            reject(error);
          },
        };
        const onAbort = () => {
          state.waiters.delete(waiter);
          reject(signal.reason instanceof Error ? signal.reason : new Error("aborted"));
        };
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
        state.waiters.add(waiter);
      });
    },
  };

  return { hub, state, baseUrl: input.baseUrl, fetchImpl };
}

/** 取（或建立）某个引擎的事件中心；同一 baseUrl + 认证头共用一个连接。 */
export function getEngineEventHub(input: {
  baseUrl: string;
  headers: Record<string, string>;
  fetchImpl?: typeof fetch;
}): EngineEventHub {
  const key = JSON.stringify([input.baseUrl, input.headers.Authorization ?? ""]);
  const existing = hubs.get(key);
  if (existing) return existing.hub;
  const created = createHub(input);
  hubs.set(key, created);
  return created.hub;
}

/** 测试用：关闭并遗忘全部事件中心。 */
export function closeEngineEventHubsForTests(): void {
  for (const { state } of hubs.values()) {
    state.closed = true;
    if (state.reconnectTimer) clearTimeout(state.reconnectTimer);
    state.controller?.abort();
    state.listeners.clear();
    failAllWaiters(state, new Error("engine event hub closed"));
  }
  hubs.clear();
}
