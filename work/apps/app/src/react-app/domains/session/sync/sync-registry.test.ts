// 锁住「未答复 HITL 判定」——GC/保活与结算/裁决两类路径共用的唯一事实源
// （sync-registry.hasUnansweredHitl，原 turn-completion 侧的判定副本合一于此）。
// 缓存条目就是用户点击的审批卡：误判为「无」会让 GC 侧丢卡、结算侧把合法等待误判成中断。

import { afterEach, describe, expect, test } from "bun:test";

import { getReactQueryClient } from "../../../infra/query-client";
import { hasUnansweredHitl } from "./sync-registry";
import { permissionKey, questionKey } from "./sync-types";
import type { PendingPermission, PendingQuestion } from "@/app/types";

const WS = "ws_sr";
const SES = "ses_sr";

describe("hasUnansweredHitl —— 未答复权限/提问缓存判定", () => {
  const queryClient = getReactQueryClient();

  afterEach(() => {
    queryClient.removeQueries({ queryKey: permissionKey(WS, SES) });
    queryClient.removeQueries({ queryKey: questionKey(WS, SES) });
  });

  test("两个缓存都为空/缺失 → false", () => {
    expect(hasUnansweredHitl(WS, SES)).toBe(false);
    queryClient.setQueryData(permissionKey(WS, SES), []);
    queryClient.setQueryData(questionKey(WS, SES), []);
    expect(hasUnansweredHitl(WS, SES)).toBe(false);
  });

  test("有 pending 权限 → true", () => {
    // 与 turn-completion.test.ts 同一取舍：避免把整个 opencode 消息类型在测试里铺开，
    // 字段形状与判定逻辑实际读取的一致。
    queryClient.setQueryData<PendingPermission[]>(permissionKey(WS, SES), [
      { id: "perm_1", sessionID: SES, receivedAt: 1 } as PendingPermission,
    ]);
    expect(hasUnansweredHitl(WS, SES)).toBe(true);
  });

  test("有 pending 提问 → true", () => {
    queryClient.setQueryData<PendingQuestion[]>(questionKey(WS, SES), [
      { id: "q_1", sessionID: SES, receivedAt: 1 } as PendingQuestion,
    ]);
    expect(hasUnansweredHitl(WS, SES)).toBe(true);
  });
});
