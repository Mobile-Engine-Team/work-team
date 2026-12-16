import { describe, expect, it } from "bun:test";

import {
  createFirstSendGate,
  runFirstSendFlow,
  type FirstSendPhase,
} from "../src/react-app/domains/session/chat/first-send-flow";

describe("first send flow", () => {
  it("rejects a duplicate entry until the active send leaves", () => {
    const gate = createFirstSendGate();
    expect(gate.tryEnter()).toBe(true);
    expect(gate.tryEnter()).toBe(false);
    gate.leave();
    expect(gate.tryEnter()).toBe(true);
  });

  it("reports real phases in order", async () => {
    const phases: FirstSendPhase[] = [];
    const actions: string[] = [];
    const result = await runFirstSendFlow({
      existingSession: null,
      prepare: async () => {
        actions.push("prepare");
        return "prepared";
      },
      createSession: async () => {
        actions.push("create");
        return { id: "session-1" };
      },
      initializeSession: async () => {
        actions.push("initialize");
      },
      send: async () => {
        actions.push("send");
      },
      onPhase: (phase) => phases.push(phase),
    });
    expect(result).toEqual({ ok: true, session: { id: "session-1" } });
    expect(actions).toEqual(["prepare", "create", "initialize", "send"]);
    expect(phases).toEqual([
      "preparing-workspace",
      "creating-session",
      "initializing-session",
      "sending-message",
    ]);
  });

  it("returns the created session when send fails", async () => {
    const result = await runFirstSendFlow({
      existingSession: null,
      prepare: async () => undefined,
      createSession: async () => ({ id: "session-1" }),
      initializeSession: async () => undefined,
      send: async () => {
        throw new Error("offline");
      },
      onPhase: () => undefined,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.phase).toBe("sending-message");
      expect(result.session?.id).toBe("session-1");
    }
  });

  it("reuses an existing session on retry", async () => {
    let createCount = 0;
    const result = await runFirstSendFlow({
      existingSession: { id: "session-1" },
      prepare: async () => undefined,
      createSession: async () => {
        createCount += 1;
        return { id: "session-2" };
      },
      initializeSession: async () => undefined,
      send: async () => undefined,
      onPhase: () => undefined,
    });
    expect(result).toEqual({ ok: true, session: { id: "session-1" } });
    expect(createCount).toBe(0);
  });

  it("does not create or send after preparation fails", async () => {
    let createCount = 0;
    let sendCount = 0;
    const result = await runFirstSendFlow({
      existingSession: null,
      prepare: async () => {
        throw new Error("install failed");
      },
      createSession: async () => {
        createCount += 1;
        return { id: "session-1" };
      },
      initializeSession: async () => undefined,
      send: async () => {
        sendCount += 1;
      },
      onPhase: () => undefined,
    });
    expect(result.ok).toBe(false);
    expect(createCount).toBe(0);
    expect(sendCount).toBe(0);
  });

  it("does not send after session initialization fails", async () => {
    const phases: FirstSendPhase[] = [];
    let sendCount = 0;
    const result = await runFirstSendFlow({
      existingSession: null,
      prepare: async () => undefined,
      createSession: async () => ({ id: "session-1" }),
      initializeSession: async () => {
        throw new Error("sync unavailable");
      },
      send: async () => {
        sendCount += 1;
      },
      onPhase: (phase) => phases.push(phase),
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.phase).toBe("initializing-session");
      expect(result.session?.id).toBe("session-1");
    }
    expect(sendCount).toBe(0);
    expect(phases).toEqual([
      "preparing-workspace",
      "creating-session",
      "initializing-session",
    ]);
  });
});
