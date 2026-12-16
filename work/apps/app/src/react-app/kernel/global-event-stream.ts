/**
 * 全局第二条 SSE(驱动 lsp/mcp 等全局刷新事件)的订阅 + 断流重连循环。
 *
 * ## 为什么单独成模块
 *
 * 订阅循环原先内联在 global-sdk-provider 的 effect 里:`for await` 结束或抛错后
 * 没有任何重连调度 —— 断流即静默死亡,lsp/mcp 刷新永久失效,直到整页刷新
 * (方案 session-flow-remediation-plan §6 第 6 条)。把订阅 + 重连抽成注入式纯模块
 * (subscribe/定时器/now 全部注入)后,provider 只留一行接线;断流重排、退避序列、
 * 重连成功清计数都能在 bun 单测里用假时钟与受控流直接断言
 * (参照 session-sync 的 deps.subscribe 注入处方)。
 *
 * ## 重连策略
 *
 * 复用 RetryScheduler(schedule/clearOnConnected/dispose)与会话 SSE 的退避表
 * SESSION_RECOVERY_RETRY_DELAYS_MS。**刻意差异**:会话 SSE 退避耗尽后交给 recovery
 * 状态机与用户可见的重试 UI;全局事件流没有对应 UI 面,耗尽即回到本 bug 的静默死,
 * 因此退避到达末档(16s)后**钳制在末档持续重连**,不进入 exhausted。
 *
 * `subscribe` resolve(SSE 握手完成、拿到流)即视为连接建立:clearOnConnected +
 * 退避计数归零。provider 卸载/客户端重建时 dispose:abort 在途订阅 + 清重连定时器
 * + 排空合并队列。StrictMode 双挂载下首个 effect 的 cleanup 即 dispose 整条流,
 * 第二挂载重建新流,不产生双订阅。
 *
 * ## 绑定语义(流绑的是谁 —— 方案 §6.9 定案为文档化)
 *
 * 这条流**绑定「订阅那一刻的服务端 active 工作区」,不是渲染层选中的工作区**:
 *
 * - 订阅走 `client.event.subscribe(undefined)` → `GET {server.url}/event`,不带
 *   directory。桌面运行时 server.url 是 openwork-server 的裸 `/opencode` 挂载,
 *   服务端把它代理到 `config.workspaces[0]`(apps/server/src/server.ts:920-942),
 *   而 `POST /workspaces/:id/activate` 会把目标工作区挪到 [0]
 *   (server.ts:3371-3408)——[0] 即服务端 active 工作区。
 * - 渲染层切换工作区不会重建本流(effect 依赖只有 server.url/healthy/fetch)。
 *   实际换绑靠 activate 触发的引擎 reload:引擎重启掐断上游 SSE → 本模块按退避
 *   重连 → 新订阅落到新 active 工作区。**切换窗口内(reload 被 busy defer 时尤其)
 *   旧流会继续送旧工作区的事件**,这是已定案接受的语义。
 *
 * ## 事件的 directory 语义
 *
 * 每帧解出 `record.directory`(缺省 `"global"`)作为 emitter channel。注意现行
 * 唯一链路(openwork-server 代理)下 directory **恒缺省**:默认工作区的 `/event`
 * 在服务端被改源到 opencode `/global/event`、按工作区子树过滤后**剥掉 directory**
 * 还原成 `/event` 形状(proxyDefaultWorkspaceEventStream, server.ts:1536-1585);
 * 非默认工作区是裸代理 opencode `/event`(directory 被强制为该工作区目录),同样
 * 不带 directory 字段。因此所有事件都落在 `"global"` channel;`directory` 分支只
 * 在未来直连 opencode 聚合流(`{directory, payload}` 形状)时才会非 "global"。
 *
 * ## 下游 listener 的正确姿势
 *
 * 不要凭 payload 推断事件属于哪个工作区(代理路径下无从判断,且切换窗口内可能
 * 是旧工作区的事件)。把事件当「状态可能变了」的提示,用 client 重新拉取当前
 * 关心的状态——client 请求同样走裸 `/opencode` 挂载,自然落到请求那一刻的
 * active 工作区(收到 `lsp`/`mcp` 事件后重新拉取对应状态即此模式)。
 * 按 directory 过滤只在 emitter channel 上做(= 帧自带 directory),且该值是
 * 引擎 realpath 后的绝对路径:与渲染层持有的路径比较前必须过目录身份 SSOT
 * (`@openwork/mobilework-paths/directory-identity` 的 `directoryComparisonKey`)——
 * macOS 的 `fs.realpathSync` **不改大小写**,别指望 realpath 顺手把拼写归一。
 */
import type { Event } from "@opencode-ai/sdk/v2/client";

import { SESSION_RECOVERY_RETRY_DELAYS_MS } from "../domains/session/sync/retry-policy";
import { RetryScheduler } from "../domains/session/sync/retry-scheduler";

export type GlobalEventSubscription = {
  stream: AsyncIterable<unknown>;
};

export type GlobalEventStreamDeps = {
  subscribe: (signal: AbortSignal) => Promise<GlobalEventSubscription>;
  setTimeout: (handler: () => void, timeoutMs: number) => ReturnType<typeof setTimeout>;
  clearTimeout: (handle: ReturnType<typeof setTimeout>) => void;
  now: () => number;
};

export type GlobalEventStreamHandle = {
  dispose: () => void;
};

type EventRecord = Event & { directory?: string; payload?: Event };

/** 断流重连退避:与会话 SSE 共用退避表,末档钳制(理由见模块头注释)。 */
function reconnectDelayMs(failedAttempts: number): number {
  const index = Math.min(failedAttempts, SESSION_RECOVERY_RETRY_DELAYS_MS.length - 1);
  return SESSION_RECOVERY_RETRY_DELAYS_MS[index];
}

export function startGlobalEventStream(
  deps: GlobalEventStreamDeps,
  onEvent: (directory: string, payload: Event) => void,
): GlobalEventStreamHandle {
  const controller = new AbortController();
  // 与会话 SSE 一样包一层箭头函数:Blink 里把 window.setTimeout/clearTimeout 以裸引用
  // 传出后再以其它 receiver 调用会抛 "Illegal invocation"(详见 session-sync.ts 中
  // RetryScheduler 实例化处注释)。
  const retry = new RetryScheduler({
    setTimeout: (handler, timeoutMs) => deps.setTimeout(handler, timeoutMs),
    clearTimeout: (handle) => deps.clearTimeout(handle),
    now: () => deps.now(),
  });
  let disposed = false;
  let failedAttempts = 0;

  type Queued = { directory: string; payload: Event };
  let queue: Array<Queued | undefined> = [];
  const coalesced = new Map<string, number>();
  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  let last = 0;

  const keyForEvent = (directory: string, payload: Event): string | undefined => {
    if (payload.type === "session.status")
      return `session.status:${directory}:${payload.properties.sessionID}`;
    if (payload.type === "lsp.updated") return `lsp.updated:${directory}`;
    if (payload.type === "todo.updated")
      return `todo.updated:${directory}:${payload.properties.sessionID}`;
    if (payload.type === "mcp.tools.changed")
      return `mcp.tools.changed:${directory}:${payload.properties.server}`;
    if (payload.type === "message.part.updated") {
      const part = payload.properties.part;
      return `message.part.updated:${directory}:${part.messageID}:${part.id}`;
    }
    return undefined;
  };

  const flush = () => {
    if (flushTimer) deps.clearTimeout(flushTimer);
    flushTimer = undefined;
    const events = queue;
    queue = [];
    coalesced.clear();
    if (!events.length) return;
    last = deps.now();
    for (const entry of events) {
      if (!entry) continue;
      onEvent(entry.directory, entry.payload);
    }
  };

  const scheduleFlush = () => {
    if (flushTimer) return;
    const elapsed = deps.now() - last;
    flushTimer = deps.setTimeout(flush, Math.max(0, 16 - elapsed));
  };

  const run = () => {
    void (async () => {
      const subscription = await deps.subscribe(controller.signal);
      // SSE 握手完成(拿到流)视为连接建立:作废任何残留重试排期,退避计数归零。
      retry.clearOnConnected();
      failedAttempts = 0;
      let yielded = deps.now();

      for await (const event of subscription.stream) {
        const record = event as EventRecord;
        const payload = record.payload ?? record;
        if (!payload?.type) continue;
        const directory =
          typeof record.directory === "string" ? record.directory : "global";
        const key = keyForEvent(directory, payload);
        if (key) {
          const index = coalesced.get(key);
          if (index !== undefined) queue[index] = undefined;
          coalesced.set(key, queue.length);
        }
        queue.push({ directory, payload });
        scheduleFlush();

        if (deps.now() - yielded < 8) continue;
        yielded = deps.now();
        await Promise.resolve();
      }
    })()
      .catch(() => undefined)
      .finally(() => {
        // 断流(流结束或抛错)也要先排空队列,再按退避重排重连。
        flush();
        if (disposed || controller.signal.aborted) return;
        const delayMs = reconnectDelayMs(failedAttempts);
        failedAttempts += 1;
        retry.schedule(delayMs, () => {
          retry.consumeForFire();
          run();
        });
      });
  };

  run();

  return {
    dispose() {
      disposed = true;
      controller.abort();
      retry.dispose();
      flush();
    },
  };
}
