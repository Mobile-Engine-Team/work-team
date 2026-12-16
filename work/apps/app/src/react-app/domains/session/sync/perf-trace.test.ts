import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import * as debugLog from "@/react-app/domains/settings/mobilework/debug-log/debug-log-store";
import { runFirstSendFlow } from "../chat/first-send-flow";
import { perfFirstOutput, perfMark, perfSendBegin, perfSendPhase, perfSendQueued, perfSendStart } from "./perf-trace";

let wall = 10_000;
let monotonic = 0;
let entries: Record<string, unknown>[] = [];
beforeEach(() => {
  wall = 10_000;
  monotonic = 0;
  entries = [];
  spyOn(Date, "now").mockImplementation(() => wall);
  spyOn(performance, "now").mockImplementation(() => monotonic);
  spyOn(debugLog, "logDebug").mockImplementation((category, _level, _message, detail) => {
    expect(category).toBe("perf");
    const parsed: unknown = JSON.parse(detail ?? "null");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid diagnostic fixture");
    entries.push(Object.fromEntries(Object.entries(parsed)));
  });
});
afterEach(() => mock.restore());
const advance = (ms: number) => { monotonic += ms; wall += ms; };

test("first-send preparation keeps its original t0 when the real message ID becomes available", async () => {
  const timing = perfSendBegin();
  advance(50); // balance and resource checks precede the first-send flow
  const result = await runFirstSendFlow({
    existingSession: null,
    prepare: async () => { advance(200); return "prepared"; },
    createSession: async () => { advance(100); return { id: "ses_first_timing" }; },
    initializeSession: async () => { advance(150); },
    onPhase: (phase) => perfSendPhase(timing, phase),
    send: async (_prepared, session) => {
      perfSendStart("ws_first_timing", session.id, "msg_original_first", timing);
      perfMark("ws_first_timing", session.id, "prompt-dispatch-entered");
      advance(25);
      perfMark("ws_first_timing", session.id, "prompt-dispatch-accepted");
    },
  });
  expect(result.ok).toBe(true);
  expect(entries.map((entry) => entry.stage)).toEqual([
    "send-entered", "preparing-workspace", "creating-session", "initializing-session",
    "sending-message", "prompt-dispatch-entered", "prompt-dispatch-accepted",
  ]);
  expect(entries.every((entry) => entry.startedAt === 10_000 && entry.messageID === "msg_original_first")).toBe(true);
  expect(entries[0].at).toBe(10_000);
  expect(entries.at(-1)?.elapsedMs).toBe(525);
});

test("queued messages preserve enqueue time without replacing the active run", () => {
  perfSendStart("ws_queue_timing", "ses_queue_timing", "msg_running");
  advance(100);
  perfSendQueued("ws_queue_timing", "ses_queue_timing", "msg_queued");
  advance(200);
  perfFirstOutput("ws_queue_timing", "ses_queue_timing", "part.updated");
  expect(entries.at(-1)?.messageID).toBe("msg_running");
  const pending = perfSendBegin("msg_queued");
  perfSendPhase(pending, "send-preparing");
  perfSendStart("ws_queue_timing", "ses_queue_timing", "msg_queued", pending);
  perfMark("ws_queue_timing", "ses_queue_timing", "prompt-dispatch-entered");
  expect(entries.at(-1)).toMatchObject({ messageID: "msg_queued", startedAt: 10_100, elapsedMs: 200 });
  expect(perfSendBegin("msg_queued")).toBe(pending); // retry/rebind does not invent another send
});

test("elapsed time is monotonic and first output is isolated per session and run", () => {
  perfSendStart("ws_clock_timing", "ses_one", "msg_one");
  perfSendStart("ws_clock_timing", "ses_two", "msg_two");
  monotonic = 125;
  wall = 1;
  perfFirstOutput("ws_clock_timing", "ses_one", "part.delta");
  perfFirstOutput("ws_clock_timing", "ses_one", "part.updated");
  perfFirstOutput("ws_clock_timing", "ses_two", "part.updated");
  expect(entries.slice(2).map((entry) => [entry.messageID, entry.elapsedMs])).toEqual([
    ["msg_one", 125], ["msg_two", 125],
  ]);
});

test("a queue dispatch with no observed enqueue clock does not invent a send-entry sample", () => {
  const timing = perfSendBegin("msg_unobserved_enqueue", "send-preparing");
  perfSendStart("ws_unobserved", "ses_unobserved", "msg_unobserved_enqueue", timing);
  perfMark("ws_unobserved", "ses_unobserved", "prompt-dispatch-entered");
  expect(entries.map((entry) => entry.stage)).toEqual(["send-preparing", "prompt-dispatch-entered"]);
});

test("diagnostics emit only allowed identifiers and stages, never arbitrary details", () => {
  perfSendStart("C:/private/path", "ses_safe", "Bearer private-canary");
  const timing = perfSendBegin();
  Reflect.apply(perfSendPhase, undefined, [timing, "private prompt content"]);
  perfSendStart("ws_safe", "ses_safe_extra", "msg_safe", timing);
  perfFirstOutput("ws_safe", "ses_safe_extra", "Bearer private-canary");
  expect(entries).toHaveLength(2);
  expect(Object.keys(entries[0]).sort()).toEqual(["at", "elapsedMs", "sessionId", "stage", "startedAt"]);
  expect(JSON.stringify(entries)).not.toContain("private");
});

test("logging and clock failures cannot fail sending or substitute a later t0", () => {
  spyOn(debugLog, "logDebug").mockImplementation(() => { throw new Error("diagnostic failure"); });
  expect(() => {
    perfSendQueued("ws_fault", "ses_fault", "msg_fault");
    perfSendStart("ws_fault", "ses_fault", "msg_fault");
    perfMark("ws_fault", "ses_fault", "prompt-dispatch-entered");
    perfFirstOutput("ws_fault", "ses_fault", "part.updated");
  }).not.toThrow();
  spyOn(Date, "now").mockImplementation(() => { throw new Error("clock failure"); });
  const failed = perfSendBegin();
  expect(failed).toBeNull();
  spyOn(Date, "now").mockImplementation(() => 20_000);
  expect(() => perfSendStart("ws_fault", "ses_missing", "msg_missing", failed)).not.toThrow();
  expect(entries).toEqual([]);
});
