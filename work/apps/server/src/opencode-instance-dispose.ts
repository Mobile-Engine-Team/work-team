import { getEngineEventHub } from "./engine-event-hub.js";

/**
 * 释放一个 opencode 目录实例，并等到引擎确认清理结束才返回。
 *
 * 为什么不能以「POST /instance/dispose 的响应」为完成：固定 1.16.2 的该端点先响应、后清理，
 * 清理期间新请求仍会复用旧实例（实测：响应约 1ms 返回、清理 1.5s 后结束，响应后立即请求
 * 50/50 复用旧实例）。以响应为完成会让重载后拿到脏实例。
 *
 * 因此：先确认**共享的事件订阅**可用（`engine-event-hub.ts`：每个引擎一条长连接，不再每次释放
 * 现开一条；2026-09-18 实测「每次现开」会在引擎繁忙时把 25s 预算全耗在等 `server.connected` 上），
 * 再发释放请求，之后等到**确切目录**的 `server.instance.disposed` 事件。事件只在同一目录没有并发
 * 释放方时可靠，因此本模块对同一 baseUrl + 目录的释放排队串行（`disposals`），调用方不必自行互斥。
 *
 * directory 为 null 时先读取引擎默认目录以便匹配事件；原释放请求仍不带 directory。
 * 超时或取消都算失败，不当作释放成功。
 */

const INSTANCE_DISPOSED_EVENT = "server.instance.disposed";
/** 释放的失败上限：清理实测 ~1.5s，25s 足够覆盖高压下的慢清理，又不会让重载无限等待。 */
export const ENGINE_INSTANCE_DISPOSE_BUDGET_MS = 25_000;

export class EngineInstanceDisposeError extends Error {
  constructor(readonly details: {
    directory: string | null;
    status?: number;
    body?: unknown;
    cause?: string;
    aborted?: true;
  }) {
    super("OpenCode instance dispose failed");
    this.name = "EngineInstanceDisposeError";
  }
}

function engineUrl(baseUrl: string, pathname: string): URL {
  const url = new URL(baseUrl);
  url.pathname = pathname;
  url.search = "";
  return url;
}

function errorBody(input: string): unknown {
  const trimmed = input.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return trimmed;
  }
}

type EngineEvent = { type: string; directory?: string };

type DisposeInput = {
  baseUrl: string;
  directory: string | null;
  headers: Record<string, string>;
  /** 调用方的代次失效信号；缺省只有内部超时上限。 */
  signal?: AbortSignal;
  budgetMs?: number;
  platform?: string;
  fetchImpl?: typeof fetch;
  /** 原请求的工作区、身份和连接资格；独占队列及订阅等待后重新核对。 */
  assertCurrent?: () => void;
};

/** 进行中/已排队的释放，按 baseUrl + 目录排队；条目在本次释放结束后移除。 */
const disposals = new Map<string, Promise<void>>();

export function disposeOpencodeInstanceAndWait(input: DisposeInput): Promise<void> {
  // 同一 baseUrl + 目录的释放必须串行：事件屏障只在独占时可靠，并发释放同一目录会让
  // 引擎提前发出清理完成事件（见 docs/designs/cold-hot-session-port.md §2.2）。
  const key = JSON.stringify([input.baseUrl, input.directory]);
  const previous = disposals.get(key) ?? Promise.resolve();
  const current = previous.catch(() => undefined).then(() => runDispose(input));
  const settled = current.catch(() => undefined);
  disposals.set(key, settled);
  void settled.then(() => {
    if (disposals.get(key) === settled) disposals.delete(key);
  });
  return current;
}

/**
 * 一批目录的释放并发上限。
 *
 * 不同目录的实例互不影响（事件按确切目录匹配），可以并行；但每次释放都要建立一条
 * `/global/event` 订阅并在引擎内跑一遍释放器，目录数就是实例数（默认工作区每个会话
 * 子目录一个），所以不能无上限并发——44 个已触达目录曾在一次 reload 里被扫到。
 * 取 4：把「每目录 ~1.5s 顺序累加」压到常数级，又不会同时打开几十条 SSE 订阅。
 */
export const ENGINE_INSTANCE_DISPOSE_CONCURRENCY = 4;

/**
 * 按并发上限释放一批目录，**不中断**：返回失败明细（保持入参顺序），由调用方决定
 * 哪些失败是致命的（宿主约定：根目录失败整体失败，子目录失败聚合告警）。
 */
export async function disposeOpencodeInstanceBatch(input: {
  baseUrl: string;
  directories: string[];
  headers: Record<string, string>;
  signal?: AbortSignal;
  concurrency?: number;
  /** 覆盖单目录释放（宿主用它接入实例准备协调器的重载屏障）；缺省直接走释放屏障。 */
  dispose?: (directory: string) => Promise<void>;
}): Promise<Array<{ directory: string; error: unknown }>> {
  const queue = [...input.directories];
  const limit = Math.max(1, Math.min(input.concurrency ?? ENGINE_INSTANCE_DISPOSE_CONCURRENCY, queue.length));
  const failures: Array<{ directory: string; error: unknown }> = [];
  const worker = async (): Promise<void> => {
    for (;;) {
      const directory = queue.shift();
      if (directory === undefined) return;
      try {
        if (input.dispose) await input.dispose(directory);
        else {
          await disposeOpencodeInstanceAndWait({
            baseUrl: input.baseUrl,
            directory,
            headers: input.headers,
            ...(input.signal ? { signal: input.signal } : {}),
          });
        }
      } catch (error) {
        failures.push({ directory, error });
      }
    }
  };
  await Promise.all(Array.from({ length: limit }, worker));
  const order = new Map(input.directories.map((directory, index) => [directory, index]));
  failures.sort((a, b) => (order.get(a.directory) ?? 0) - (order.get(b.directory) ?? 0));
  return failures;
}

async function runDispose(input: DisposeInput): Promise<void> {
  input.assertCurrent?.();
  const fetchImpl = input.fetchImpl ?? fetch;
  const directory = input.directory;
  const controller = new AbortController();
  const budget = AbortSignal.timeout(input.budgetMs ?? ENGINE_INSTANCE_DISPOSE_BUDGET_MS);
  const signal = input.signal ? AbortSignal.any([input.signal, budget]) : budget;
  const abort = () => controller.abort(signal.reason);
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) abort();
  try {
    let target = directory;
    if (!target) {
      input.assertCurrent?.();
      const response = await fetchImpl(engineUrl(input.baseUrl, "/path"), { headers: input.headers, signal: controller.signal });
      const body: unknown = response.ok ? await response.json().catch(() => null) : errorBody(await response.text());
      const resolved = body && typeof body === "object" && "directory" in body && typeof body.directory === "string"
        ? body.directory
        : "";
      if (!response.ok || !resolved) {
        throw new EngineInstanceDisposeError({ directory, status: response.status, body, cause: "无法确认引擎默认实例目录" });
      }
      target = resolved;
    }

    // 先确认共享订阅可用（首次可能等到 server.connected），再发释放，最后等确切目录的事件：
    // 事件在订阅可用之前发出就会被漏掉（旧实现把「等连接确认」放在发释放之前，这一条不能丢）。
    input.assertCurrent?.();
    const hub = getEngineEventHub({
      baseUrl: input.baseUrl,
      headers: input.headers,
      ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
    });
    await hub.ensureConnected(controller.signal);
    input.assertCurrent?.();
    const disposed = hub.waitForInstanceDisposed({ directory: target, signal: controller.signal });
    disposed.catch(() => undefined);

    const url = engineUrl(input.baseUrl, "/instance/dispose");
    if (directory) url.searchParams.set("directory", directory);
    input.assertCurrent?.();
    const response = await fetchImpl(url.toString(), { method: "POST", headers: input.headers, signal: controller.signal });
    if (!response.ok) {
      controller.abort();
      throw new EngineInstanceDisposeError({ directory, status: response.status, body: errorBody(await response.text()) });
    }
    await disposed;
    input.assertCurrent?.();
  } catch (error) {
    input.assertCurrent?.();
    if (error instanceof EngineInstanceDisposeError) throw error;
    throw new EngineInstanceDisposeError({
      directory,
      cause: error instanceof Error ? error.message : String(error),
      ...(controller.signal.aborted ? { aborted: true as const } : {}),
    });
  } finally {
    signal.removeEventListener("abort", abort);
    controller.abort();
  }
}
