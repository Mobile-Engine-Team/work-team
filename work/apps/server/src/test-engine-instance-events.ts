// 测试专用：为模拟引擎补充固定 1.16.2 的实例释放完成事件。
// 与 feature/module-split 上 packages/runtime/src/test-engine-instance-events.ts 是同一协议的副本（该分支无包边界，
// 本文件是唯一实现），改协议时两侧同步。
import { readdirSync } from "node:fs";

import { realpathBestEffort } from "./session-aggregate.js";

const encoder = new TextEncoder();

/**
 * 磁盘真实大小写的目录（逐层用 readdir 找回真实条目名）。
 *
 * 真实引擎上报的是它**解析后**的实例目录：先解析符号链接（请求 `/tmp/x` 上报
 * `/private/tmp/x`），再取磁盘真实大小写（请求 `/tmp/mw-casetest` 上报
 * `/private/tmp/mw-CaseTest`，2026-09-18 实测）。模拟引擎必须照做，否则「事件目录与请求目录
 * 拼写不同」这条真实行为在测试里永不出现——2026-09-18 的释放屏障缺陷正是被回声式 mock
 * （`realpathBestEffort` 在 macOS 上不改大小写）掩盖的。
 */
function onDiskSpellingBestEffort(directory: string): string {
  const resolved = realpathBestEffort(directory);
  if (!resolved.startsWith("/")) return resolved;
  let current = "/";
  for (const part of resolved.split("/").filter((segment) => segment !== "")) {
    let match = part;
    try {
      const entries = readdirSync(current);
      if (!entries.includes(part)) {
        const folded = entries.find((entry) => entry.toLowerCase() === part.toLowerCase());
        if (folded !== undefined) match = folded;
      }
    } catch {
      return resolved; // 读不到的层（权限/不存在）：保持原拼写，与引擎的回退一致
    }
    current = current === "/" ? `/${match}` : `${current}/${match}`;
  }
  return current;
}

export type EngineInstanceEventsOptions = {
  defaultDirectory?: string;
  disposedDelayMs?: number;
  /**
   * 测试用：覆盖上报拼写。默认按真实引擎行为上报磁盘真实大小写，但**测试进程不同，宿主侧
   * 的 `realpathBestEffort` 大小写行为也不同**——dev 桌面端跑在 Node 上，`fs.realpathSync`
   * 保留调用方大小写，而 Bun 的 `fs.realpathSync` 会归一成磁盘真实大小写。用本钩子可以
   * 在两种运行时下都构造出「事件拼写 ≠ 请求拼写（只差大小写）」这个真实组合。
   */
  reportedDirectorySpelling?: (directory: string) => string;
};

export function withEngineInstanceDisposeEvents(
  handler: (request: Request) => Response | Promise<Response>,
  options: EngineInstanceEventsOptions = {},
): (request: Request) => Promise<Response> {
  const streams = new Set<ReadableStreamDefaultController<Uint8Array>>();
  const send = (controller: ReadableStreamDefaultController<Uint8Array>, directory: string, payload: unknown) => {
    try { controller.enqueue(encoder.encode(`data: ${JSON.stringify({ directory, payload })}\n\n`)); }
    catch { streams.delete(controller); }
  };
  const reportedDirectory = (directory: string): string =>
    options.reportedDirectorySpelling ? options.reportedDirectorySpelling(directory) : onDiskSpellingBestEffort(directory);
  return async (request) => {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/global/event") {
      let own: ReadableStreamDefaultController<Uint8Array> | undefined;
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) { own = controller; streams.add(controller); send(controller, "global", { type: "server.connected", properties: {} }); },
        cancel() { if (own) streams.delete(own); },
      }), { headers: { "content-type": "text/event-stream" } });
    }
    if (request.method === "GET" && url.pathname === "/path" && options.defaultDirectory) return Response.json({ directory: reportedDirectory(options.defaultDirectory) });
    const response = await handler(request);
    const directory = url.searchParams.get("directory") ?? options.defaultDirectory;
    if (request.method === "POST" && url.pathname === "/instance/dispose" && response.ok && directory) {
      const reported = reportedDirectory(directory);
      setTimeout(() => { for (const controller of [...streams]) send(controller, reported, { type: "server.instance.disposed", properties: { directory: reported } }); }, options.disposedDelayMs ?? 0);
    }
    return response;
  };
}
