import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { Window } from "happy-dom";

/**
 * portal-links 的 openHelpFeedback 回归测试。openFeedbackExternal 走
 * `window.__MOBILEWORK__` preload bridge（desktop only），先装 happy-dom 全局
 * window 再动态 import 被测模块，与其它 DOM 依赖测试同模式。
 */

type BridgeStub = {
  invoke: (action: string, payload?: unknown) => Promise<unknown>;
};

type FeedbackWindow = { __MOBILEWORK__?: BridgeStub };

let openHelpFeedback: (onFailure: () => void) => Promise<void>;
let feedbackWindow: FeedbackWindow;

beforeAll(async () => {
  const window = new Window();
  Object.assign(globalThis, { window, document: window.document });
  feedbackWindow = window as unknown as FeedbackWindow;
  ({ openHelpFeedback } = await import("./portal-links"));
});

afterAll(() => {
  // 不污染同进程内其他测试文件的环境判定。
  Reflect.deleteProperty(globalThis, "window");
  Reflect.deleteProperty(globalThis, "document");
});

describe("openHelpFeedback", () => {
  it("bridge 返回 ok 时正常 resolve，不触发 onFailure", async () => {
    const actions: string[] = [];
    feedbackWindow.__MOBILEWORK__ = {
      invoke: async (action) => {
        actions.push(action);
        return { ok: true };
      },
    };
    let failures = 0;
    await openHelpFeedback(() => {
      failures += 1;
    });
    expect(actions).toEqual(["feedback:open"]);
    expect(failures).toBe(0);
  });

  it("bridge 返回失败时触发 onFailure，不向调用方抛主进程 diagnostic", async () => {
    feedbackWindow.__MOBILEWORK__ = {
      invoke: async () => ({ ok: false, error: "kf token 获取失败" }),
    };
    let failures = 0;
    await openHelpFeedback(() => {
      failures += 1;
    });
    expect(failures).toBe(1);
  });

  it("bridge invoke 抛错时同样收口为 onFailure", async () => {
    feedbackWindow.__MOBILEWORK__ = {
      invoke: async () => {
        throw new Error("ipc broken");
      },
    };
    let failures = 0;
    await openHelpFeedback(() => {
      failures += 1;
    });
    expect(failures).toBe(1);
  });

  it("无 bridge（web/dev）时触发 onFailure 而不是抛出", async () => {
    feedbackWindow.__MOBILEWORK__ = undefined;
    let failures = 0;
    await openHelpFeedback(() => {
      failures += 1;
    });
    expect(failures).toBe(1);
  });
});
