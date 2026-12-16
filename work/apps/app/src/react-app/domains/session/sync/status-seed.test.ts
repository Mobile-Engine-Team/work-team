import { expect, test, describe, beforeEach } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import type { SessionStatus } from "@opencode-ai/sdk/v2/client";

import { useSessionRecoveryStore } from "../status/session-recovery-store";
import { seedSnapshotSessionStatus } from "./status-seed";
import { statusKey } from "./sync-types";

const WS = "ws_1";
const S1 = "ses_1";
// registerRun 只接受 opencode 形态的 message id（12 hex + 14 alnum），且字典序递增。
const MSG_A = "msg_000000000001aaaaaaaaaaaaaa";
const MSG_B = "msg_000000000002aaaaaaaaaaaaaa";

const busy = { type: "busy" } as const;
const retry = { type: "retry", attempt: 1, message: "m", next: 0 } as const;
const idle = { type: "idle" } as const;

let queryClient: QueryClient;

const cached = () => queryClient.getQueryData<SessionStatus>(statusKey(WS, S1));

beforeEach(() => {
  queryClient = new QueryClient();
  useSessionRecoveryStore.getState().reset();
});

describe("seedSnapshotSessionStatus —— 快照状态回写的升降级规则", () => {
  test("缓存为空时 idle / busy 都直接写入", () => {
    expect(seedSnapshotSessionStatus(queryClient, WS, S1, idle)).toBe(true);
    expect(cached()).toEqual(idle);
    expect(seedSnapshotSessionStatus(queryClient, WS, S1, busy)).toBe(true);
    expect(cached()).toEqual(busy);
  });

  test("缓存 idle 时快照 busy 永远写入（点亮）", () => {
    useSessionRecoveryStore.getState().registerRun(WS, S1, MSG_A);
    queryClient.setQueryData(statusKey(WS, S1), idle);
    expect(seedSnapshotSessionStatus(queryClient, WS, S1, busy)).toBe(true);
    expect(cached()).toEqual(busy);
  });

  test("缓存 busy + 本地在跑（live recovery）时，快照 idle 不得熄灭", () => {
    useSessionRecoveryStore.getState().registerRun(WS, S1, MSG_A);
    queryClient.setQueryData(statusKey(WS, S1), busy);
    expect(seedSnapshotSessionStatus(queryClient, WS, S1, idle)).toBe(false);
    expect(cached()).toEqual(busy);
  });

  test("缓存 retry（同为 live）时，快照 idle 同样不得熄灭", () => {
    useSessionRecoveryStore.getState().registerRun(WS, S1, MSG_A);
    queryClient.setQueryData(statusKey(WS, S1), retry);
    expect(seedSnapshotSessionStatus(queryClient, WS, S1, idle)).toBe(false);
    expect(cached()).toEqual(retry);
  });

  test("缓存 busy + 无 recovery 记录时，快照 idle 写入（清跨端陈旧 busy）", () => {
    queryClient.setQueryData(statusKey(WS, S1), busy);
    expect(seedSnapshotSessionStatus(queryClient, WS, S1, idle)).toBe(true);
    expect(cached()).toEqual(idle);
  });

  test("recovery 已终结（exhausted / fatal / stopped / policy-blocked）时不再保护，快照 idle 写入", () => {
    const store = useSessionRecoveryStore.getState();
    store.registerRun(WS, S1, MSG_A);
    store.markPolicyBlocked(WS, S1, MSG_A);
    queryClient.setQueryData(statusKey(WS, S1), busy);
    expect(seedSnapshotSessionStatus(queryClient, WS, S1, idle)).toBe(true);
    expect(cached()).toEqual(idle);
  });

  test("恢复对账结算同 run（settlingMessageId 匹配）允许权威熄灭", () => {
    useSessionRecoveryStore.getState().registerRun(WS, S1, MSG_A);
    queryClient.setQueryData(statusKey(WS, S1), busy);
    expect(
      seedSnapshotSessionStatus(queryClient, WS, S1, idle, { settlingMessageId: MSG_A }),
    ).toBe(true);
    expect(cached()).toEqual(idle);
  });

  test("对账途中用户发了新消息（messageId 不匹配），快照 idle 仍跳过", () => {
    useSessionRecoveryStore.getState().registerRun(WS, S1, MSG_B);
    queryClient.setQueryData(statusKey(WS, S1), busy);
    expect(
      seedSnapshotSessionStatus(queryClient, WS, S1, idle, { settlingMessageId: MSG_A }),
    ).toBe(false);
    expect(cached()).toEqual(busy);
  });
});
