// 钉住 buildOpenworkEnvSystemContext 的缓存语义：
// - 非 pending：缓存命中直接返回，不重复请求；
// - pending（设置页有未保存改动）：回退到最后一次成功的缓存清单，而非整段撤下
//   ——整段消失会让 system 串在两个形态间切换，逐轮击穿 KV 前缀缓存；
// - pending 且从未缓存过：返回 undefined（无可兜底）。

import { afterEach, describe, expect, test } from "bun:test";

import type { OpenworkServerClient } from "../../../../app/lib/openwork-server";
import {
  buildOpenworkEnvSystemContext,
  clearOpenworkEnvSystemContextCache,
} from "./env-context";

function stubClient(keys: string[], calls: { count: number }) {
  const client = {
    baseUrl: "http://env-context-test",
    listUserEnvKeys: async () => {
      calls.count += 1;
      return { keys };
    },
  } as unknown as OpenworkServerClient;
  return client;
}

afterEach(() => {
  clearOpenworkEnvSystemContextCache();
});

describe("buildOpenworkEnvSystemContext", () => {
  test("pending + 已有缓存：返回缓存文本，不重新请求", async () => {
    const calls = { count: 0 };
    const client = stubClient(["FOO", "BAR"], calls);
    const first = await buildOpenworkEnvSystemContext(client, {
      readPendingChanges: () => false,
    });
    expect(first).toContain("FOO");
    expect(calls.count).toBe(1);

    const pending = await buildOpenworkEnvSystemContext(client, {
      readPendingChanges: () => true,
    });
    expect(pending).toBe(first);
    expect(calls.count).toBe(1);
  });

  test("pending + 无缓存：返回 undefined", async () => {
    const calls = { count: 0 };
    const client = stubClient(["FOO"], calls);
    const result = await buildOpenworkEnvSystemContext(client, {
      readPendingChanges: () => true,
    });
    expect(result).toBeUndefined();
    expect(calls.count).toBe(0);
  });

  test("非 pending + 已有缓存：直接命中缓存（回归）", async () => {
    const calls = { count: 0 };
    const client = stubClient(["FOO"], calls);
    await buildOpenworkEnvSystemContext(client, { readPendingChanges: () => false });
    const second = await buildOpenworkEnvSystemContext(client, {
      readPendingChanges: () => false,
    });
    expect(second).toContain("FOO");
    expect(calls.count).toBe(1);
  });
});
