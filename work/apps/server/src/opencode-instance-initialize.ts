import { encodeOpencodeDirectoryHeader } from "@openwork/mobilework-paths/directory-identity";

import { engineDirectoryKey } from "./on-disk-directory.js";
import { realpathBestEffort } from "./session-aggregate.js";

/**
 * 初始化（或复用已就绪的）确切目录实例，并在引擎完成该目录实例初始化后才返回。
 *
 * 固定 1.16.2 的实例端点先 `store.load`，同目录并发请求共享同一次初始化；响应到达即初始化已结束
 * （实例屏障实测 S2：请求被取消不会停止引擎初始化）。因此 `signal` 只允许是引擎代次失效或失败
 * 上限，不能传调用方的取消信号——否则调用方会在引擎仍在初始化时提前释放初始化名额，让并发重新超标。
 */

/** 冷引擎首次初始化可达数十秒（模型/插件/MCP 初始化），失败上限取 180s；超时算失败。 */
export const ENGINE_INSTANCE_INITIALIZE_BUDGET_MS = 180_000;

export class EngineInstanceInitializationError extends Error {
  constructor(readonly details: {
    directory: string;
    status?: number;
    body?: unknown;
    cause?: string;
    aborted?: true;
  }) {
    super("OpenCode instance initialization failed");
    this.name = "EngineInstanceInitializationError";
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

export async function initializeOpencodeInstanceAndWait(input: {
  baseUrl: string;
  directory: string;
  headers: Record<string, string>;
  /** 引擎代次失效或失败上限；不接受使用者取消。 */
  signal?: AbortSignal;
  budgetMs?: number;
  platform?: string;
  fetchImpl?: typeof fetch;
}): Promise<void> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const directory = input.directory;
  const controller = new AbortController();
  const budget = AbortSignal.timeout(input.budgetMs ?? ENGINE_INSTANCE_INITIALIZE_BUDGET_MS);
  const signal = input.signal ? AbortSignal.any([input.signal, budget]) : budget;
  const abort = () => controller.abort(signal.reason);
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) abort();
  try {
    const url = engineUrl(input.baseUrl, "/path");
    url.searchParams.set("directory", directory);
    let response: Response;
    try {
      response = await fetchImpl(url.toString(), {
        headers: { ...input.headers, "x-opencode-directory": encodeOpencodeDirectoryHeader(directory) },
        signal: controller.signal,
      });
    } catch (error) {
      throw new EngineInstanceInitializationError({
        directory,
        cause: error instanceof Error ? error.message : String(error),
        ...(controller.signal.aborted ? { aborted: true as const } : {}),
      });
    }
    const body: unknown = response.ok ? await response.json().catch(() => null) : errorBody(await response.text());
    if (!response.ok) {
      throw new EngineInstanceInitializationError({ directory, status: response.status, body });
    }
    // 引擎可能把目录解析到别名上（符号链接、大小写不同的写法）；返回目录必须与请求目录
    // 指向同一实例，因此两侧都要 realpath（`/tmp/x` → `/private/tmp/x`，macOS 实测行为）
    // **再**过 `directoryComparisonKey`。大小写折叠只能由键函数负责：macOS 的 realpath
    // 不改大小写，桌面端配置里的小写 `/users/...` 与引擎上报的磁盘真实 `/Users/...` 会让
    // 纯 realpath 比较判成不一致，直接让初始化失败（2026-09-18 实测）。
    const actual = body && typeof body === "object" && "directory" in body && typeof body.directory === "string"
      ? body.directory
      : "";
    if (!actual || engineDirectoryKey(actual, input.platform) !== engineDirectoryKey(directory, input.platform)) {
      throw new EngineInstanceInitializationError({ directory, body, cause: "引擎实例目录与请求目录不一致" });
    }
  } finally {
    signal.removeEventListener("abort", abort);
    controller.abort();
  }
}
