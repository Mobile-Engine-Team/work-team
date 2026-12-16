import { expect, test } from "bun:test";
import { createServer, type ServerResponse } from "node:http";
import { once } from "node:events";
import type { Socket } from "node:net";
import type { UIMessage } from "ai";
import { installLocalStorageMock } from "../src/test/helpers/mock-window";
import { registerSessionDirectory, forgetSessionDirectory } from "../src/app/lib/session-directory-registry";
import { getReactQueryClient } from "../src/react-app/infra/query-client";
import { useSessionActivityStore } from "../src/react-app/domains/session/status/session-activity-store";
import { useSessionRecoveryStore } from "../src/react-app/domains/session/status/session-recovery-store";
import { __startWorkspaceSessionSyncForTest } from "../src/react-app/domains/session/sync/session-sync";
import { permissionKey, transcriptKey } from "../src/react-app/domains/session/sync/sync-types";

const workspaceId = "http-reconnect-fixture";
const sessionId = "session-http";
const messageId = "assistant-http";

async function until(condition: () => boolean, description: string, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() >= deadline) throw new Error(`等待超时：${description}`);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

// 真实本机 HTTP + SDK SSE 解码 + SyncEngine；不注入 subscribe，不访问模型或远程服务。
test.each(["eof", "socket-reset"])("%s 后快照补齐正文及丢失审批，批准事件可继续处理", async mode => {
  const query = getReactQueryClient();
  query.clear();
  const frames: FrameRequestCallback[] = [];
  const windowMock = installLocalStorageMock({
    requestAnimationFrame: (callback: FrameRequestCallback) => { frames.push(callback); return frames.length; },
    cancelAnimationFrame: () => {}, addEventListener: () => {}, removeEventListener: () => {},
  });
  const sockets = new Set<Socket>();
  const streams: ServerResponse[] = [];
  const paths: string[] = [];
  let snapshotText = "前缀";
  let pending = false;
  const permission = { id: "permission-lost", sessionID: sessionId, permission: "write", patterns: ["*"], metadata: {}, always: [] };
  const server = createServer((request, response) => {
    const url = new URL(request.url!, "http://127.0.0.1");
    paths.push(url.pathname);
    if (url.pathname === "/event") {
      response.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
      response.write(": connected\n\n"); streams.push(response); return;
    }
    const body = url.pathname === "/session/status" ? { [sessionId]: { type: pending ? "idle" : "busy" } }
      : url.pathname === `/session/${sessionId}/message` ? [{
        info: { id: messageId, role: "assistant", sessionID: sessionId, parentID: "user-http", time: { created: 1 },
          agent: "build", mode: "build", modelID: "fixture", providerID: "fixture", path: { cwd: "/fixture", root: "/fixture" },
          cost: 0, tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } } },
        parts: [{ id: "part-http", type: "text", text: snapshotText, sessionID: sessionId, messageID: messageId }],
      }]
      : url.pathname === "/permission" ? (pending ? [permission] : []) : url.pathname === "/question" ? [] : undefined;
    response.writeHead(body === undefined ? 404 : 200, { "Content-Type": "application/json" });
    response.end(JSON.stringify(body ?? {}));
  });
  server.on("connection", socket => { sockets.add(socket); socket.on("close", () => sockets.delete(socket)); });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("测试 HTTP 地址无效");
  const started = __startWorkspaceSessionSyncForTest({ workspaceId, baseUrl: `http://127.0.0.1:${address.port}` }, {
    addConnectivityListener: () => {}, removeConnectivityListener: () => {}, visibilityState: () => "visible",
    isWindowsDesktop: () => false, isBrowserOnline: () => true, probeDesktopInternetReachability: async () => null,
  });
  const send = (stream: ServerResponse, type: string, properties: object) => stream.write(`data: ${JSON.stringify({ type, properties })}\n\n`);
  const text = () => query.getQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId))?.[0]?.parts[0];
  try {
    started.entry.refs = 1;
    started.entry.trackedSessionRefs.set(sessionId, 1);
    registerSessionDirectory(workspaceId, sessionId, "/fixture");
    query.setQueryData<UIMessage[]>(transcriptKey(workspaceId, sessionId), [{ id: messageId, role: "assistant",
      parts: [{ type: "text", text: "前缀", providerMetadata: { opencode: { partId: "part-http" } } }] }]);
    await until(() => streams.length === 1, "首条 HTTP 事件流");
    send(streams[0], "message.part.delta", { sessionID: sessionId, messageID: messageId, partID: "part-http", delta: "尾部" });
    await until(() => started.entry.deltaFlushBuffer.length > 0, "增量进入合帧缓冲");
    snapshotText = "前缀尾部断流期间补齐"; pending = true;
    if (mode === "eof") streams[0].end(); else streams[0].destroy();
    await until(() => streams.length >= 2, "HTTP 重连");
    await until(() => query.getQueryData<unknown[]>(permissionKey(workspaceId, sessionId))?.length === 1, "断流窗口审批快照");
    expect(paths).toContain(`/session/${sessionId}/message`);
    for (const frame of frames) frame(0);
    expect(text()).toMatchObject({ text: snapshotText });
    expect(started.entry.deltaFlushBuffer).toEqual([]);
    send(streams.at(-1)!, "permission.replied", { sessionID: sessionId, requestID: permission.id, reply: "once" });
    await until(() => query.getQueryData<unknown[]>(permissionKey(workspaceId, sessionId))?.length === 0, "批准事件清理审批卡");
    send(streams.at(-1)!, "message.part.delta", { sessionID: sessionId, messageID: messageId, partID: "part-http", delta: "继续" });
    await until(() => { const part = text(); return part?.type === "text" && part.text.endsWith("继续"); }, "批准后继续输出");
    expect(streams).toHaveLength(2);
  } finally {
    started.dispose();
    for (const socket of sockets) socket.destroy();
    server.close(); await once(server, "close");
    forgetSessionDirectory(workspaceId, sessionId);
    query.clear(); useSessionActivityStore.getState().removeSession(workspaceId, sessionId);
    useSessionRecoveryStore.getState().reset(); windowMock.restore();
  }
}, 15000);
