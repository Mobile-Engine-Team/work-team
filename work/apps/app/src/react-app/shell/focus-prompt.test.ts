import { describe, expect, test, beforeEach, afterEach, spyOn } from "bun:test";

import { focusPromptSoon } from "./session-route-session-utils";
import { installWindowMock, type MockHandle } from "@/test/helpers/mock-window";

describe("focusPromptSoon", () => {
  let mockHandle: MockHandle;
  let dispatchCalls: Array<{ type: string }>;
  let rafQueue: Array<() => void>;
  let timeoutQueue: Array<{ callback: () => void; delay: number }>;

  beforeEach(() => {
    dispatchCalls = [];
    rafQueue = [];
    timeoutQueue = [];

    mockHandle = installWindowMock({
      dispatchEvent: (event: Event) => {
        dispatchCalls.push({ type: event.type });
        return true;
      },
      requestAnimationFrame: (callback: () => void) => {
        rafQueue.push(callback);
        return rafQueue.length;
      },
      setTimeout: (callback: () => void, delay: number) => {
        timeoutQueue.push({ callback, delay });
        return timeoutQueue.length;
      },
    });
  });

  afterEach(() => {
    mockHandle.restore();
  });

  test("dispatches exactly 2 focus events (rAF + 100ms fallback)", () => {
    focusPromptSoon();

    // First, the rAF callback should be queued
    expect(rafQueue).toHaveLength(1);
    expect(timeoutQueue).toHaveLength(0);

    // Execute the rAF callback — this should fire the first focus
    // and also queue the setTimeout fallback
    rafQueue[0]();
    expect(dispatchCalls).toHaveLength(1);
    expect(dispatchCalls[0].type).toBe("openwork:focusPrompt");
    expect(timeoutQueue).toHaveLength(1);
    expect(timeoutQueue[0].delay).toBe(100);

    // Execute the setTimeout callback — this should fire the second focus
    timeoutQueue[0].callback();
    expect(dispatchCalls).toHaveLength(2);
    expect(dispatchCalls[1].type).toBe("openwork:focusPrompt");
  });

  test("focus event type is openwork:focusPrompt", () => {
    focusPromptSoon();
    rafQueue[0]();
    timeoutQueue[0].callback();
    expect(dispatchCalls.every((c) => c.type === "openwork:focusPrompt")).toBe(true);
  });

  test("rAF and setTimeout are both triggered regardless of timing", () => {
    // Simulate rAF firing immediately (synchronous)
    let rafId = 0;
    let timeoutId = 0;

    mockHandle.restore();
    mockHandle = installWindowMock({
      dispatchEvent: (event: Event) => {
        dispatchCalls.push({ type: event.type });
        return true;
      },
      requestAnimationFrame: (callback: () => void) => {
        rafId++;
        callback(); // execute synchronously
        return rafId;
      },
      setTimeout: (callback: () => void, delay: number) => {
        timeoutId++;
        callback(); // execute synchronously
        return timeoutId;
      },
    });

    focusPromptSoon();

    // Both callbacks should have been executed
    expect(dispatchCalls).toHaveLength(2);
    expect(dispatchCalls[0].type).toBe("openwork:focusPrompt");
    expect(dispatchCalls[1].type).toBe("openwork:focusPrompt");
    expect(rafId).toBe(1);
    expect(timeoutId).toBe(1);
  });
});
