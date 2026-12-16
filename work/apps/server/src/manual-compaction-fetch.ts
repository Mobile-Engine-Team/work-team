import type { Agent, fetch as UndiciFetch } from "undici";

type CompactionRequestInit = Omit<RequestInit, "body"> & { body?: ArrayBuffer | string };
let transport: Promise<{ send: typeof UndiciFetch; dispatcher: Agent }> | undefined;

/** 手动摘要在完成前不返回响应头；仅此请求关闭 Node HTTP 的默认等待上限。 */
export async function fetchManualCompaction(url: string | URL, init: CompactionRequestInit): Promise<Response> {
  try {
    if (process.versions.bun) return await fetch(url, init);
    // fetch 与 Agent 必须来自同一版本：Electron 内置 fetch 传入的数值型
    // Content-Length 与新版 Agent 不兼容，不能混用两套内部请求协议。
    const { send, dispatcher } = await (transport ??= import("undici").then(({ Agent, fetch }) => ({
      send: fetch,
      dispatcher: new Agent({ headersTimeout: 0, bodyTimeout: 0 }),
    })));
    const response = await send(url, {
      ...init,
      headers: Array.from(new Headers(init.headers)),
      dispatcher,
    });
    // summarize 是一次性 JSON 回执；转为宿主 Response，避免跨版本 Web API 对象泄漏。
    return new Response(response.body ? await response.arrayBuffer() : null, {
      status: response.status,
      statusText: response.statusText,
      headers: Array.from(response.headers),
    });
  } catch (error) {
    // 只记错误类型与传输码，不输出 URL、正文或凭据。
    const cause = error instanceof Error ? error.cause : undefined;
    console.warn("[manual-compaction] request failed", {
      name: error instanceof Error ? error.name : "UnknownError",
      causeCode: cause && typeof cause === "object" ? Reflect.get(cause, "code") : undefined,
    });
    throw error;
  }
}
