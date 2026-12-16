import { get } from "node:http";
import { Readable } from "node:stream";

export type TestHttpEventStream = {
  status: number;
  read: () => Promise<Uint8Array>;
  close: () => void;
};

export function openTestHttpEventStream(
  url: string,
  headers: Readonly<Record<string, string>> = {},
): Promise<TestHttpEventStream> {
  return new Promise<TestHttpEventStream>((resolve, reject) => {
    const request = get(url, { headers }, (response) => {
      // Readable.toWeb() is structurally compatible with the global stream, but
      // Node and DOM declarations use distinct ReadableStream identities.
      const body = Readable.toWeb(response) as unknown as ReadableStream<Uint8Array>;
      const reader = body.getReader();
      let closed = false;
      resolve({
        status: response.statusCode ?? 0,
        read: async () => {
          const result = await reader.read();
          if (result.done) throw new Error("event stream closed before the next chunk");
          return result.value;
        },
        close: () => {
          if (closed) return;
          closed = true;
          response.socket?.destroy();
          response.destroy();
          request.destroy();
        },
      });
    });
    request.once("error", reject);
  });
}

/** 测试引擎的后台事件连接：确认握手后保持流开启，由测试关闭 hub。 */
export function connectedTestEngineEventResponse(): Response {
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('data: {"payload":{"type":"server.connected","properties":{}}}\n\n'));
    },
  }), { headers: { "content-type": "text/event-stream" } });
}
