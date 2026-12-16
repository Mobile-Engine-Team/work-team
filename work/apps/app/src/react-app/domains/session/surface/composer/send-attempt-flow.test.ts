import { afterEach, describe, expect, test } from "bun:test";
import { useComposerStateStore } from "../composer-state-store";
import { claimComposerPayload, restoreComposerPayload } from "./claim-composer-payload";
import { getActiveSendAttempt, getSendAttempt } from "./send-attempt-store";
import type { ComposerDraft } from "@/app/types";

const scope = "claim-test";
const store = () => useComposerStateStore.getState();
const draft = (text: string): ComposerDraft => ({
  mode: "prompt",
  parts: [{ type: "text", text }],
  attachments: [],
  text,
});

afterEach(() => useComposerStateStore.setState({ sessions: {}, attempts: {} }));

describe("输入认领与回填", () => {
  test("认领冻结内容并清空输入框，失败回填原内容", () => {
    store().setDraft(scope, "原始输入");
    store().toggleToolSelection(scope, "tool", true);
    const claimed = claimComposerPayload(scope, draft("原始输入"));
    expect(claimed.text).toBe("原始输入");
    expect(store().sessions[scope]?.draft).toBe("");
    // 工具选择不是输入内容，认领后保留。
    expect(store().sessions[scope]?.selectedToolIds).toEqual(["tool"]);

    expect(restoreComposerPayload(scope, claimed)).toBe(true);
    expect(store().sessions[scope]?.draft).toBe("原始输入");
  });

  test("用户重新输入后不回填，避免覆盖新内容", () => {
    store().setDraft(scope, "原始输入");
    const claimed = claimComposerPayload(scope, draft("原始输入"));
    store().setDraft(scope, "用户新输入");
    expect(restoreComposerPayload(scope, claimed)).toBe(false);
    expect(store().sessions[scope]?.draft).toBe("用户新输入");
  });

  test("scope 已不存在时回填安全失败", () => {
    store().setDraft(scope, "原始输入");
    const claimed = claimComposerPayload(scope, draft("原始输入"));
    useComposerStateStore.setState({ sessions: {} });
    expect(restoreComposerPayload(scope, claimed)).toBe(false);
  });
});

describe("发送与增强互斥", () => {
  test("在途发送阻止增强；发送结束后恢复", () => {
    store().setDraft(scope, "内容");
    const attempt = store().beginSendAttempt({ kind: "session-send", scope, draft: draft("内容") });
    expect(attempt).not.toBeNull();
    expect(store().beginEnhancement(scope, "req", "ctx")).toBeNull();
    store().acceptSendAttempt(scope);
    expect(store().beginEnhancement(scope, "req", "ctx")).not.toBeNull();
  });

  test("增强运行中不允许开始发送", () => {
    store().setDraft(scope, "内容");
    store().beginEnhancement(scope, "req", "ctx");
    expect(store().beginSendAttempt({ kind: "session-send", scope, draft: draft("内容") })).toBeNull();
  });

  test("同一 scope 同时只有一个在途发送；取消后可重新开始", () => {
    store().setDraft(scope, "内容");
    const first = store().beginSendAttempt({ kind: "first-send", scope, draft: draft("内容") });
    expect(first).not.toBeNull();
    expect(store().beginSendAttempt({ kind: "first-send", scope, draft: draft("内容") })).toBeNull();
    store().cancelSendAttempt(scope);
    expect(getActiveSendAttempt(useComposerStateStore.getState(), scope)).toBeNull();
    expect(store().beginSendAttempt({ kind: "first-send", scope, draft: draft("内容") })).not.toBeNull();
  });

  test("首发阶段可前进并附带会话，失败保留可重试的 payload", () => {
    store().setDraft(scope, "内容");
    const attempt = store().beginSendAttempt({
      kind: "first-send",
      scope,
      draft: draft("内容"),
      model: { providerID: "p", modelID: "m" },
    });
    if (!attempt) throw new Error("attempt missing");
    store().advanceSendAttempt(scope, "initializing");
    store().attachSendAttemptSession(scope, "session-1");
    store().failSendAttempt(scope, new Error("boom"));
    const failed = getSendAttempt(useComposerStateStore.getState(), scope);
    expect(failed?.phase).toBe("initializing");
    expect(failed?.sessionId).toBe("session-1");
    expect(failed?.status).toBe("failed");
    expect(failed?.draft.text).toBe("内容");
  });
});
