import { afterEach, describe, expect, test } from "bun:test";

import { fetchRemainTokenPoint } from "../src/react-app/domains/auth/mobilework-client";

type Captured = { action: string; payload: unknown };
type BridgeInvoke = (action: string, payload?: unknown) => Promise<unknown>;
type WindowWithBridge = Window & { __MOBILEWORK__?: { invoke: BridgeInvoke } };

const globalWithWindow = globalThis as unknown as { window?: WindowWithBridge };

function stubBridge(): Captured[] {
  const captures: Captured[] = [];
  globalWithWindow.window = {
    __MOBILEWORK__: {
      async invoke(action: string, payload?: unknown) {
        captures.push({ action, payload });
        return { ok: true, balance: 1 };
      },
    },
  } as unknown as WindowWithBridge;
  return captures;
}

afterEach(() => {
  delete globalWithWindow.window;
});

describe("fetchRemainTokenPoint 会话上下文透传", () => {
  test("带 sessionId 时原样带给 IPC，供主进程统一提供 traceparent", async () => {
    const captures = stubBridge();
    await fetchRemainTokenPoint({ sessionId: "ses_x" });
    expect(captures).toEqual([{ action: "account:fetchRemainTokenPoint", payload: { sessionId: "ses_x" } }]);
  });

  test("无 sessionId 时 payload 为空，保持独立 root trace", async () => {
    const captures = stubBridge();
    await fetchRemainTokenPoint();
    expect(captures).toEqual([{ action: "account:fetchRemainTokenPoint", payload: undefined }]);
  });
});
