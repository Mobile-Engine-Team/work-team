import { describe, expect, test } from "bun:test";

import {
  buildServerRecoveryControlUrl,
  requestServerRecoveryControl,
} from "../src/react-app/domains/session/sync/session-sync";
import {
  getSessionRecovery,
  useSessionRecoveryStore,
} from "../src/react-app/domains/session/status/session-recovery-store";
import { terminateToolAndContinue } from "../src/react-app/domains/session/sync/retry-policy";

const messageId = "msg_018bcfe568001234567890ABCD";

describe("server recovery control", () => {
  test("builds only mounted OpenWork control URLs and encodes identities", () => {
    expect(buildServerRecoveryControlUrl(
      "http://127.0.0.1:8787/workspace/ws_1/opencode/",
      "session with spaces",
      messageId,
      "retry-now",
    )).toBe(`http://127.0.0.1:8787/workspace/ws_1/run-recovery/session%20with%20spaces/${messageId}/retry-now`);
    expect(buildServerRecoveryControlUrl(
      "http://127.0.0.1:8787/w/ws_1/opencode",
      "session-a",
      messageId,
      "force-retry",
    )).toBe(`http://127.0.0.1:8787/w/ws_1/run-recovery/session-a/${messageId}/force-retry`);
    expect(buildServerRecoveryControlUrl(
      "http://127.0.0.1:8787/w/ws_1/opencode",
      "session-a",
      messageId,
      "stop",
    )).toBe(`http://127.0.0.1:8787/w/ws_1/run-recovery/session-a/${messageId}/stop`);
    expect(buildServerRecoveryControlUrl("http://127.0.0.1:4096", "session", messageId, "stop")).toBeNull();
  });

  test("sends an authenticated control request for a server-owned run", async () => {
    let authorization = "";
    let requestedUrl = "";
    const request: typeof fetch = async (input, init) => {
      requestedUrl = String(input);
      authorization = new Headers(init?.headers).get("authorization") ?? "";
      return Response.json({ ok: true }, { status: 202 });
    };
    const result = await requestServerRecoveryControl(
      { baseUrl: "http://127.0.0.1:8787/workspace/ws_1/opencode", openworkToken: "test-token" },
      { sessionId: "session-a", messageId, source: "server-run" },
      "stop",
      request,
    );

    expect(result).toBe("accepted");
    expect(requestedUrl).toContain(`/run-recovery/session-a/${messageId}/stop`);
    expect(authorization).toBe("Bearer test-token");
  });

  test("does not send client-stream controls unless reconciliation opts in", async () => {
    let requests = 0;
    const request: typeof fetch = async () => {
      requests += 1;
      return new Response(null, { status: 202 });
    };
    const input = { baseUrl: "http://127.0.0.1:8787/workspace/ws_1/opencode", openworkToken: "test-token" };

    expect(await requestServerRecoveryControl(
      input,
      { sessionId: "session-a", messageId, source: "client-stream" },
      "retry-now",
      request,
    )).toBe("unsupported");
    expect(await requestServerRecoveryControl(
      input,
      { sessionId: "session-a", messageId, source: "client-stream" },
      "retry-now",
      request,
      true,
    )).toBe("accepted");
    expect(await requestServerRecoveryControl(
      input,
      { sessionId: "session-a", messageId, source: "client-stream" },
      "force-retry",
      request,
      true,
    )).toBe("accepted");
    expect(await requestServerRecoveryControl(
      input,
      { sessionId: "session-a", messageId, source: "client-stream" },
      "stop",
      request,
      true,
    )).toBe("accepted");
    expect(requests).toBe(3);
  });
});

describe("session recovery ownership", () => {
  test("marks server progress without changing the stable message identity", () => {
    const store = useSessionRecoveryStore.getState();
    store.reset();
    store.registerRun("workspace-a", "session-a", messageId);
    store.markServerControlled("workspace-a", "session-a", messageId);

    expect(getSessionRecovery("workspace-a", "session-a")).toMatchObject({
      messageId,
      source: "server-run",
      phase: "active",
    });
    store.reset();
  });

  test("retries a paused tool run only after forced abort succeeds", async () => {
    const calls: string[] = [];
    expect(await terminateToolAndContinue(
      async () => {
        calls.push("abort");
        return true;
      },
      async () => {
        calls.push("retry");
        return true;
      },
    )).toBe(true);
    expect(calls).toEqual(["abort", "retry"]);

    calls.length = 0;
    expect(await terminateToolAndContinue(
      async () => {
        calls.push("abort");
        return false;
      },
      async () => {
        calls.push("retry");
        return true;
      },
    )).toBe(false);
    expect(calls).toEqual(["abort"]);

    calls.length = 0;
    expect(await terminateToolAndContinue(
      async () => {
        calls.push("abort");
        return true;
      },
      async () => {
        calls.push("retry");
        return false;
      },
    )).toBe(false);
    expect(calls).toEqual(["abort", "retry"]);
  });
});
