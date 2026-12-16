import { afterEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createOpencodeClient } from "@opencode-ai/sdk/v2/client";
import { OutputLengthContinuationCoordinator, mergeOutputLengthSse } from "./output-length-continuation.js";

const scope = { workspaceId: "workspace", sessionId: "ses_test" };
const root = "msg_000000000000root";
const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const fn of cleanup.splice(0)) await fn(); });

function user(id = root, structured = false) {
  return { info: { id, sessionID: scope.sessionId, role: "user", time: { created: 1 },
    agent: "expert", model: { providerID: "provider", modelID: "model", variant: "high" }, system: "original system",
    ...(structured ? { format: { type: "json_schema", schema: {} } } : {}) }, parts: [] };
}
function assistant(id: string, parentID = root, finish: string | null = "length", output = 100) {
  return { info: { id, sessionID: scope.sessionId, role: "assistant", parentID, time: { created: 2, completed: 3 },
    ...(finish === null ? {} : { finish }), tokens: { output } }, parts: [{ type: "text", text: "saved progress" }] };
}
function harness(options: { directory?: string; structured?: boolean; budgetMs?: number } = {}) {
  const coordinator = new OutputLengthContinuationCoordinator(options.directory, options.budgetMs);
  cleanup.push(() => coordinator.dispose());
  let messages: Array<{ info: Record<string, unknown>; parts: unknown[] }> = [user(root, options.structured)];
  let status = "busy";
  let pendingPermission = false;
  let snapshotFailures = false;
  let abortFailures = false;
  const requests: Record<string, unknown>[] = [];
  let aborts = 0;
  const reads = { messages: 0, status: 0, permissions: 0, questions: 0 };
  const sinks = new Set<ReadableStreamDefaultController<Uint8Array>>();
  const encoder = new TextEncoder();
  let onSend: (() => Promise<void>) | undefined;
  let inspectGate: Promise<void> | undefined;
  const transport = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const path = new URL(req.url).pathname;
    if (path === "/event") {
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          sinks.add(controller);
          controller.enqueue(encoder.encode('data: {"type":"server.connected","properties":{}}\n\n'));
          req.signal.addEventListener("abort", () => { sinks.delete(controller); controller.close(); }, { once: true });
        },
      }), { headers: { "content-type": "text/event-stream" } });
    }
    if (path.endsWith("/prompt_async")) {
      const body: Record<string, unknown> = await req.json();
      requests.push(body);
      if (typeof body.messageID !== "string") throw new Error("missing id");
      messages.push(user(body.messageID));
      // The real engine flips busy (and emits session.status busy) as soon as
      // prompt_async is accepted; the fake must model that or a later snapshot
      // re-derives a stale idle.
      status = "busy";
      emit({ type: "message.updated", properties: { info: messages.at(-1)?.info } });
      await onSend?.();
      return new Response(null, { status: 204 });
    }
    if (path.endsWith("/message")) { reads.messages++; await inspectGate; return Response.json(messages); }
    if (path.includes("/message/")) return Response.json(messages.find((message) => message.info.id === path.split("/").at(-1)));
    if (path.endsWith("/abort")) {
      aborts++;
      if (abortFailures) return Response.json({ message: "abort rejected" }, { status: 400 });
      status = "idle";
      return Response.json(true);
    }
    if (path === "/session/status") {
      reads.status++;
      if (snapshotFailures) return new Response(null, { status: 500 });
      return Response.json({ [scope.sessionId]: { type: status } });
    }
    if (path === "/permission") { reads.permissions++; return Response.json(pendingPermission ? [{ sessionID: scope.sessionId }] : []); }
    if (path === "/question") { reads.questions++; return Response.json([]); }
    throw new Error(`Unexpected request ${path}`);
  }, { preconnect: fetch.preconnect });
  const client = createOpencodeClient({ baseUrl: "http://engine.test", fetch: transport });
  function emit(event: unknown) {
    for (const sink of sinks) sink.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
    return coordinator.projectEvent(scope.workspaceId, event);
  }
  return { coordinator, client, requests, emit,
    reads: () => ({ ...reads }),
    aborts: () => aborts,
    start: () => coordinator.sendPrompt(scope, root, client, async () => new Response(null, { status: 204 })),
    setMessages: (value: typeof messages) => { messages = value; },
    setPermission: (value: boolean) => { pendingPermission = value; },
    failSnapshots: () => { snapshotFailures = true; },
    failAbort: () => { abortFailures = true; },
    setStatus: (value: string) => { status = value; },
    onSend: (fn: () => Promise<void>) => { onSend = fn; },
    inspectGate: (gate: Promise<void>) => { inspectGate = gate; },
    length(id = "msg_length", parentID = root, output = 100) {
      const message = assistant(id, parentID, "length", output);
      messages.push(message);
      return emit({ type: "message.updated", properties: { info: message.info } });
    },
    idle() { status = "idle"; return emit({ type: "session.status", properties: { sessionID: scope.sessionId, status: { type: "idle" } } }); },
    decision: (id = "msg_length") => coordinator.projectInfo(scope, { id }),
  };
}
async function until(predicate: () => boolean) {
  for (let i = 0; i < 300 && !predicate(); i++) await Bun.sleep(5);
  expect(predicate()).toBe(true);
}
function disposition(value: unknown) { return JSON.stringify(value); }

describe("application output length recovery", () => {
  test("raw length stays intact; server-owned stream continues with agent/model/variant and synthetic prompt", async () => {
    const h = harness(); await h.start();
    const frame = h.length();
    expect(frame).toMatchObject({ properties: { info: { finish: "length", outputLengthRecovery: { state: "pending" } } } });
    expect(h.idle()).toMatchObject({ type: "session.status", properties: { status: { type: "busy" } } });
    await until(() => disposition(h.decision()).includes('"continued"'));
    expect(h.requests).toHaveLength(1);
    expect(h.requests[0]).toMatchObject({ agent: "expert", model: { providerID: "provider", modelID: "model" },
      variant: "high", system: "original system", parts: [{ type: "text", synthetic: true }] });
    expect(h.requests[0].messageID).not.toBe(root);
    expect(h.coordinator.projectInfo(scope, { id: h.requests[0].messageID, role: "user" })).toMatchObject({ outputLengthContinuation: true });
  });
  test("repeated frames and concurrent readers dispatch one continuation", async () => {
    const h = harness(); await h.start(); h.length(); h.length(); h.idle(); h.idle();
    await until(() => disposition(h.decision()).includes('"continued"'));
    expect(h.requests).toHaveLength(1);
  });
  test("ordinary running heartbeats do not start heavyweight reconciliation", async () => {
    const h = harness(); await h.start();
    await Bun.sleep(20);
    const before = h.reads();
    h.emit({ type: "server.heartbeat", properties: {} });
    await Bun.sleep(20);
    expect(h.reads()).toEqual(before);
  });
  test("ordinary completion closes after messages and status without HITL list reads", async () => {
    const h = harness(); await h.start();
    await Bun.sleep(20);
    const before = h.reads();
    h.setMessages([user(), assistant("msg_done", root, "stop")]);
    h.idle();
    await until(() => h.reads().messages > before.messages);
    const after = h.reads();
    expect(after.messages - before.messages).toBe(1);
    expect(after.status - before.status).toBe(1);
    expect(after.permissions - before.permissions).toBe(0);
    expect(after.questions - before.questions).toBe(0);
  });
  test("SSE completion before HTTP acknowledgement preserves both decisions", async () => {
    const h = harness(); await h.start();
    h.onSend(async () => {
      const id = h.requests.at(-1)?.messageID;
      if (typeof id !== "string") throw new Error("missing id");
      if (h.requests.length === 1) h.length("msg_second", id);
      else h.setMessages([user(id), assistant("msg_final", id, "stop")]);
      h.idle();
    });
    h.length(); h.idle();
    await until(() => !h.coordinator.busy(scope));
    expect(h.requests).toHaveLength(2);
    expect(h.decision()).toMatchObject({ outputLengthRecovery: { state: "continued" } });
    expect(h.decision("msg_second")).toMatchObject({ outputLengthRecovery: { state: "continued" } });
  });
  test("lost acknowledgement resolves reserved message identity without resending", async () => {
    const h = harness(); await h.start();
    h.onSend(async () => { throw new Error("response lost after acceptance"); });
    h.length(); h.idle();
    await until(() => disposition(h.decision()).includes('"continued"'));
    expect(h.requests).toHaveLength(1);
  });
  test("native repeated truncations latch the budget even before idle", async () => {
    const h = harness(); await h.start();
    for (let index = 0; index < 6; index++) h.length(`msg_native_${index}`);
    await until(() => disposition(h.decision("msg_native_3")).includes("budget-exhausted"));
    expect(h.requests).toHaveLength(0);
    expect(h.aborts()).toBe(1);
    expect(h.decision("msg_native_4")).not.toHaveProperty("outputLengthRecovery");
  });
  test("four consecutive truncations consume exactly three continuations", async () => {
    const h = harness(); await h.start();
    let parent = root;
    for (let i = 0; i < 4; i++) {
      h.length(`length_${i}`, parent); h.idle();
      if (i < 3) {
        await until(() => disposition(h.decision(`length_${i}`)).includes('"continued"'));
        const next = h.requests[i].messageID;
        if (typeof next !== "string") throw new Error("missing continuation id");
        parent = next;
      }
    }
    await until(() => disposition(h.decision("length_3")).includes("budget-exhausted"));
    expect(h.requests).toHaveLength(3);
    expect(h.coordinator.busy(scope)).toBe(false);
  });
  test("关闭后拒绝新发送，不能借订阅失败旁路发出请求", async () => {
    const h = harness();
    await h.coordinator.dispose();
    let sends = 0;
    await expect(h.coordinator.sendPrompt(scope, root, h.client, async () => { sends++; return new Response(); })).rejects.toThrow("服务已停止");
    expect(sends).toBe(0);
  });

  test("关闭时不等待旧快照，旧快照返回不能再发续跑", async () => {
    const h = harness(); await h.start();
    let release!: () => void;
    h.inspectGate(new Promise<void>(resolve => { release = resolve; }));
    h.length(); h.idle();
    await until(() => h.reads().messages > 0);
    await h.coordinator.dispose();
    release();
    await Bun.sleep(10);
    expect(h.requests).toHaveLength(0);
    expect(h.decision()).toMatchObject({ outputLengthRecovery: { state: "failed", reason: "server-stopped" } });
  });

  test("关闭终态写盘失败保留归属，重试补写且不增加停止次数", async () => {
    mkdirSync("outputs", { recursive: true });
    const directory = mkdtempSync(join("outputs", "continuation-close-"));
    const h = harness({ directory });
    cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
    await h.start(); h.length();
    await until(() => disposition(h.decision()).includes('"pending"'));
    const original = fs.writeFileSync;
    const fail = spyOn(fs, "writeFileSync").mockImplementation((...args: Parameters<typeof fs.writeFileSync>) => {
      if (String(args[0]).startsWith(directory)) throw new Error("模拟写盘失败");
      return original(...args);
    });
    try { await expect(h.coordinator.dispose()).rejects.toMatchObject({ errors: [expect.objectContaining({ message: "模拟写盘失败" })] }); }
    finally { fail.mockRestore(); }
    await h.coordinator.dispose();
    const files = readdirSync(directory).filter(file => file.endsWith(".json"));
    expect(files).toHaveLength(1);
    const ledger = JSON.parse(readFileSync(join(directory, files[0]), "utf8"));
    expect(ledger.msg_length).toMatchObject({ state: "failed", reason: "server-stopped" });
    expect(h.aborts()).toBe(0);
  });

  test("普通会话停止不写续跑账本，磁盘故障不阻挡停止", async () => {
    mkdirSync("outputs", { recursive: true });
    const directory = mkdtempSync(join("outputs", "continuation-stop-"));
    const h = harness({ directory });
    cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
    await h.start();
    const fail = spyOn(fs, "writeFileSync").mockImplementation(() => { throw new Error("磁盘故障"); });
    let sends = 0;
    try {
      await h.coordinator.stop(scope, async () => { sends++; return Response.json(true); });
      expect(sends).toBe(1);
      expect(fail).not.toHaveBeenCalled();
      expect(readdirSync(directory)).toEqual([]);
    } finally { fail.mockRestore(); }
  });

  test("stop during pending snapshot prevents dispatch", async () => {
    const h = harness(); await h.start();
    let release!: () => void;
    h.inspectGate(new Promise<void>((resolve) => { release = resolve; }));
    h.length(); h.idle();
    const stop = h.coordinator.stop(scope, async () => new Response(null, { status: 200 }));
    release(); await stop;
    expect(h.requests).toHaveLength(0);
    expect(h.decision()).toMatchObject({ outputLengthRecovery: { state: "cancelled", reason: "user-stopped" } });
  });
  test("stop after dispatch waits for acceptance before sending abort", async () => {
    const h = harness(); await h.start();
    let release!: () => void;
    const accepted = new Promise<void>((resolve) => { release = resolve; });
    h.onSend(() => accepted); h.length(); h.idle();
    await until(() => h.requests.length === 1);
    let aborted = false;
    const stop = h.coordinator.stop(scope, async () => { aborted = true; return new Response(null, { status: 200 }); });
    expect(aborted).toBe(false); release(); await stop;
    expect(aborted).toBe(true); expect(h.requests).toHaveLength(1);
  });
  test("new user prompt supersedes a pending continuation", async () => {
    const h = harness(); await h.start(); h.length();
    await h.coordinator.sendPrompt(scope, "msg_new", h.client, async () => new Response(null, { status: 204 }));
    expect(h.decision()).toMatchObject({ outputLengthRecovery: { state: "cancelled", reason: "superseded" } });
    expect(h.requests).toHaveLength(0);
  });
  test("zero output and structured output terminate explicitly", async () => {
    for (const structured of [false, true]) {
      const h = harness({ structured }); await h.start(); h.length("msg_length", root, structured ? 100 : 0); h.idle();
      await until(() => disposition(h.decision()).includes('"failed"'));
      expect(h.requests).toHaveLength(0);
    }
  });
  test("pending permission prevents automatic prompts until idle after answer", async () => {
    const h = harness(); await h.start(); h.setPermission(true); h.length(); h.idle();
    await Bun.sleep(20); expect(h.requests).toHaveLength(0);
    h.setPermission(false); h.idle();
    await until(() => h.requests.length === 1);
  });
  test("terminal dispositions survive restart and pending state is never replayed blindly", async () => {
    const directory = mkdtempSync(join(tmpdir(), "mw-output-length-test-"));
    cleanup.unshift(() => rmSync(directory, { recursive: true, force: true }));
    const h = harness({ directory }); await h.start(); h.length();
    const restarted = new OutputLengthContinuationCoordinator(directory);
    expect(restarted.projectInfo(scope, { id: "msg_length" })).toMatchObject({ outputLengthRecovery: { state: "pending" } });
    await restarted.settleRestarted(scope, h.client);
    expect(restarted.projectInfo(scope, { id: "msg_length" })).toMatchObject({ outputLengthRecovery: { state: "failed", reason: "server-restarted" } });
    expect(h.aborts()).toBe(1);
    await restarted.dispose();
  });
  test("restarted pending work stays pending when abort cannot be confirmed", async () => {
    const directory = mkdtempSync(join(tmpdir(), "mw-output-length-restart-stop-test-"));
    cleanup.unshift(() => rmSync(directory, { recursive: true, force: true }));
    const h = harness({ directory }); await h.start(); h.length(); h.failAbort();
    const restarted = new OutputLengthContinuationCoordinator(directory);
    await restarted.settleRestarted(scope, h.client);
    expect(h.aborts()).toBe(2);
    expect(restarted.projectInfo(scope, { id: "msg_length" })).toMatchObject({ outputLengthRecovery: { state: "pending" } });
    h.setStatus("idle");
    await restarted.settleRestarted(scope, h.client);
    expect(restarted.projectInfo(scope, { id: "msg_length" })).toMatchObject({ outputLengthRecovery: { state: "failed", reason: "server-restarted" } });
    await restarted.dispose();
  });
  test("total deadline ends pending recovery rather than letting the renderer guess", async () => {
    const h = harness({ budgetMs: 40 }); await h.start(); h.length();
    await until(() => disposition(h.decision()).includes('"deadline"'));
    expect(h.requests).toHaveLength(0);
  });
  test("idle completed assistant without a finish reason releases logical busy", async () => {
    const h = harness(); await h.start(); h.length(); h.idle();
    await until(() => disposition(h.decision()).includes('"continued"'));
    const continuationId = h.requests[0]?.messageID;
    if (typeof continuationId !== "string") throw new Error("missing continuation id");
    h.setMessages([user(continuationId), assistant("msg_no_finish", continuationId, null)]);
    h.idle();
    await until(() => !h.coordinator.busy(scope));
  });
  test("history reverted behind the continuation anchor releases logical busy", async () => {
    const h = harness(); await h.start(); h.length(); h.idle();
    await until(() => h.requests.length === 1);
    h.setMessages([user(root), assistant("msg_original", root, "stop")]);
    h.idle();
    await until(() => !h.coordinator.busy(scope));
  });
  test("invalid persisted ledger is quarantined and does not break projection", async () => {
    const directory = mkdtempSync(join(tmpdir(), "mw-output-length-corrupt-test-"));
    cleanup.unshift(() => rmSync(directory, { recursive: true, force: true }));
    const h = harness({ directory }); await h.start(); h.length();
    await h.coordinator.dispose();
    const ledgerName = readdirSync(directory).find((name) => name.endsWith(".json"));
    if (!ledgerName) throw new Error("missing recovery ledger");
    writeFileSync(join(directory, ledgerName), "{broken");
    const restarted = new OutputLengthContinuationCoordinator(directory);
    cleanup.push(() => restarted.dispose());
    expect(restarted.projectInfo(scope, { id: "msg_length" })).toEqual({ id: "msg_length" });
    expect(readdirSync(directory).some((name) => name.includes(".json.corrupt-"))).toBe(true);
  });
  test("presentation SSE forwards [DONE], keep-alive and malformed frames verbatim without dying", async () => {
    const h = harness();
    const encoder = new TextEncoder();
    const upstream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.enqueue(encoder.encode('data: {"type":"message.updated","properties":{"info":{"sessionID":"ses_test","id":"msg_probe","role":"user"}}}\n\n'));
        controller.enqueue(encoder.encode(": keep-alive comment\n\n"));
        controller.enqueue(encoder.encode("data: {oops\n\n"));
        controller.close();
      },
    });
    const chunks: string[] = [];
    const reader = mergeOutputLengthSse(upstream, scope.workspaceId, h.coordinator).getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(new TextDecoder().decode(value));
    }
    const text = chunks.join("");
    expect(text).toContain("data: [DONE]");
    expect(text).toContain(": keep-alive comment");
    expect(text).toContain("data: {oops");
    expect(text).toContain('"message.updated"');
  });
  test("prompt still sends when the recovery listener cannot start", async () => {
    const coordinator = new OutputLengthContinuationCoordinator();
    cleanup.push(() => coordinator.dispose());
    let aborts = 0;
    const transport = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(input, init);
      const path = new URL(req.url).pathname;
      if (path.endsWith("/abort")) { aborts++; return Response.json(true); }
      throw new Error(`Unexpected request ${path}`);
    }, { preconnect: fetch.preconnect });
    const client = createOpencodeClient({ baseUrl: "http://engine.test", fetch: transport });
    Object.defineProperty(client.event, "subscribe", {
      value: async () => { throw new Error("subscription unavailable"); },
    });
    let sent = 0;
    const response = await coordinator.sendPrompt(scope, root, client, async () => {
      sent += 1;
      return new Response(null, { status: 204 });
    });
    expect(response.status).toBe(204);
    expect(sent).toBe(1);
    expect(coordinator.busy(scope)).toBe(false);
    expect(aborts).toBe(0);
  });
  test("reconciliation failure after dispatch stops the live segment and settles idle", async () => {
    const h = harness(); await h.start(); h.length(); h.idle();
    await until(() => disposition(h.decision()).includes('"continued"'));
    h.failSnapshots();
    const events: unknown[] = [];
    const off = h.coordinator.subscribe((_, event) => { events.push(event); });
    h.emit({ type: "server.connected", properties: {} });
    await until(() => h.aborts() === 1);
    await until(() => !h.coordinator.busy(scope));
    off();
    expect(h.requests).toHaveLength(1);
    expect(events.some((event) => (event as { type?: string }).type === "session.status")).toBe(true);
  });
  test("rejected post-failure abort never fabricates engine idle", async () => {
    const h = harness(); await h.start(); h.length(); h.idle();
    await until(() => disposition(h.decision()).includes('"continued"'));
    h.failAbort(); h.failSnapshots();
    const events: unknown[] = [];
    const off = h.coordinator.subscribe((_, event) => { events.push(event); });
    h.emit({ type: "server.connected", properties: {} });
    await until(() => h.aborts() === 2);
    await Bun.sleep(20);
    off();
    expect(events.some((event) => (event as { type?: string }).type === "session.status")).toBe(false);
    expect(h.coordinator.busy(scope)).toBe(true);
    expect(h.decision()).toMatchObject({ outputLengthRecovery: { state: "continued" } });
  });
  test("server disposal keeps a live continuation non-terminal when abort is rejected", async () => {
    const h = harness(); await h.start(); h.length(); h.idle();
    await until(() => disposition(h.decision()).includes('"continued"'));
    h.failAbort();
    await h.coordinator.dispose();
    expect(h.aborts()).toBe(2);
    expect(h.decision()).toMatchObject({ outputLengthRecovery: { state: "continued" } });
  });
});

test("一个续跑账本关闭失败不阻挡其它会话收尾，重试只完成残留归属", async () => {
  const outputs = fileURLToPath(new URL("../outputs/", import.meta.url));
  mkdirSync(outputs, { recursive: true });
  const directory = mkdtempSync(join(outputs, "continuation-multiple-close-"));
  const h = harness({ directory });
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
  const other = { workspaceId: "workspace-other", sessionId: scope.sessionId };
  await h.start();
  await h.coordinator.sendPrompt(other, root, h.client, async () => new Response(null, { status: 204 }));
  h.length();
  await until(() => disposition(h.coordinator.projectInfo(other, { id: "msg_length" })).includes('"pending"'));
  const original = fs.writeFileSync;
  let failOnce = true;
  const fail = spyOn(fs, "writeFileSync").mockImplementation((...args: Parameters<typeof fs.writeFileSync>) => {
    if (String(args[0]).startsWith(directory) && failOnce) { failOnce = false; throw new Error("第一份账本写入失败"); }
    return original(...args);
  });
  try {
    await expect(h.coordinator.dispose()).rejects.toMatchObject({ errors: [expect.objectContaining({ message: "第一份账本写入失败" })] });
    expect(h.decision()).toMatchObject({ outputLengthRecovery: { state: "pending" } });
    expect(h.coordinator.projectInfo(other, { id: "msg_length" })).toMatchObject({ outputLengthRecovery: { state: "failed", reason: "server-stopped" } });
  } finally { fail.mockRestore(); }
  await h.coordinator.dispose();
  expect(h.decision()).toMatchObject({ outputLengthRecovery: { state: "failed", reason: "server-stopped" } });
  expect(h.coordinator.projectInfo(other, { id: "msg_length" })).toMatchObject({ outputLengthRecovery: { state: "failed", reason: "server-stopped" } });
  expect(h.aborts()).toBe(0);
});
