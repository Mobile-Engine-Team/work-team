import { afterEach, describe, expect, test } from "bun:test";

import {
  accountLinkPaths,
  openUsageDetailsWithFeedback,
} from "../src/react-app/domains/settings/mobilework/lib/account-links";

import { installBridgeMock, type MockHandle } from "../src/test/helpers/mock-window";

// 走 installBridgeMock 而不是自己往 globalThis 赋 window：指南 §8 的渲染层测试
// mock 纪律——bun 下 window 只读，裸赋值会抛 TypeError，且不还原会泄漏到后续
// 测试文件。
let bridge: MockHandle | null = null;

afterEach(() => {
  bridge?.restore();
  bridge = null;
});

describe("account links", () => {
  test("targets the yunxi my-usage page path for web fallback", () => {
    expect(accountLinkPaths).toEqual({
      usageDetails: "/mw2yunxi/portalfront/#/agentCenter/myUsage?platform=mobilework",
    });
  });

  test("desktop usage details uses OIDC web login jump", async () => {
    const calls: Array<{ action: string; payload?: unknown }> = [];
    bridge = installBridgeMock((action, payload) => {
      calls.push({ action, payload });
      return Promise.resolve({ ok: true });
    });

    await openUsageDetailsWithFeedback(() => {
      throw new Error("should not fail");
    });

    expect(calls).toEqual([{ action: "account:openUsageExternal", payload: undefined }]);
  });
});
