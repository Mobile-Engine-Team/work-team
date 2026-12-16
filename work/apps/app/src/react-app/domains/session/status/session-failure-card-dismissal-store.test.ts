import { expect, test } from "bun:test";

import {
  dismissSessionFailureCard,
  forgetSessionFailureCardDismissal,
  resetSessionFailureCardDismissal,
  selectSessionFailureCardDismissed,
  sessionFailureCardKey,
  SESSION_FAILURE_CARD_SESSION_KEY,
  useSessionFailureCardDismissalStore,
} from "./session-failure-card-dismissal-store";

const dismissed = (workspaceId: string, sessionId: string, turnKey: string | null) =>
  selectSessionFailureCardDismissed(
    useSessionFailureCardDismissalStore.getState(),
    workspaceId,
    sessionId,
    turnKey,
  );

test("没有转录位置的会话级错误固定在会话级键上", () => {
  expect(sessionFailureCardKey(null)).toBe(SESSION_FAILURE_CARD_SESSION_KEY);
  expect(sessionFailureCardKey("msg-1")).toBe("turn:msg-1");
});

test("按轮次收起：只影响那一轮，别的轮与会话级仍出卡", () => {
  dismissSessionFailureCard("w1", "s1", sessionFailureCardKey("msg-1"));

  expect(dismissed("w1", "s1", "msg-1")).toBe(true);
  expect(dismissed("w1", "s1", "msg-2")).toBe(false);
  expect(dismissed("w1", "s1", null)).toBe(false);
  expect(dismissed("w2", "s1", "msg-1")).toBe(false);
});

test("会话级错误收起后，会话级键命中所有轮；新错误到达时复位", () => {
  dismissSessionFailureCard("w1", "s2", SESSION_FAILURE_CARD_SESSION_KEY);
  expect(dismissed("w1", "s2", null)).toBe(true);
  // 同一页面上只有一张卡：会话级收起也代表「这次失败」已被处理。
  expect(dismissed("w1", "s2", "msg-1")).toBe(true);

  resetSessionFailureCardDismissal("w1", "s2", SESSION_FAILURE_CARD_SESSION_KEY);
  expect(dismissed("w1", "s2", null)).toBe(false);
  expect(dismissed("w1", "s2", "msg-1")).toBe(false);
});

test("复位只清指定键：轮次上的收起不会被会话级复位带走", () => {
  dismissSessionFailureCard("w1", "s3", sessionFailureCardKey("msg-1"));
  resetSessionFailureCardDismissal("w1", "s3", SESSION_FAILURE_CARD_SESSION_KEY);

  expect(dismissed("w1", "s3", "msg-1")).toBe(true);
});

test("重复收起不改写状态引用（避免无意义重渲染）", () => {
  dismissSessionFailureCard("w1", "s4", sessionFailureCardKey("msg-1"));
  const first = useSessionFailureCardDismissalStore.getState().dismissedByWorkspaceId;
  dismissSessionFailureCard("w1", "s4", sessionFailureCardKey("msg-1"));
  expect(useSessionFailureCardDismissalStore.getState().dismissedByWorkspaceId).toBe(first);
});

test("会话删除时清掉该会话的标记，别的会话不受影响", () => {
  dismissSessionFailureCard("w1", "s5", sessionFailureCardKey("msg-1"));
  dismissSessionFailureCard("w1", "s6", sessionFailureCardKey("msg-1"));

  forgetSessionFailureCardDismissal("w1", "s5");

  expect(dismissed("w1", "s5", "msg-1")).toBe(false);
  expect(dismissed("w1", "s6", "msg-1")).toBe(true);
});
