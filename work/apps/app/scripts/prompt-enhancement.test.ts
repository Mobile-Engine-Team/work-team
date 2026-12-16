import { afterEach, expect, test } from "bun:test";
import { useComposerStateStore } from "../src/react-app/domains/session/surface/composer-state-store";
import { getActiveSendAttempt } from "../src/react-app/domains/session/surface/composer/send-attempt-store";
import { parseComposerPrompt, protectPromptSegments, restorePromptReferences } from "../src/react-app/domains/session/surface/composer/prompt-segments";
import { PROMPT_ENHANCEMENT_ERRORS, promptEnhancementError } from "@openwork/types/prompt-enhancement";
import { formatMobileWorkError, resolveMobileWorkBoundaryError } from "../src/react-app/domains/shared/errors/mobilework-error";

const scope = "test-prompt-enhancement";
const store = () => useComposerStateStore.getState();
const session = () => store().sessions[scope];
afterEach(() => useComposerStateStore.setState({ sessions: {} }));
function start(text = "  原文\n第二行  ", id = "a") { store().setDraft(scope, text); store().beginEnhancement(scope, id, "context"); }

test("skills, command and file references alone contain no task body; plain @text remains prose", () => {
  for (const text of [" ", "[skill office]", "@file.txt", "/plan [skill office]"]) {
    expect(parseComposerPrompt(text, { "file.txt": "file" }).some((s) => s.type === "text" && s.raw.trim())).toBe(false);
  }
  expect(parseComposerPrompt("@unknown 写周报", {}).some((s) => s.type === "text" && s.raw.trim())).toBe(true);
});

test("references and paste contents remain opaque and restore verbatim", () => {
  const original = "/plan [skill 周报] @a%20b.txt [pasted text 1] 整理周报";
  const protectedInput = protectPromptSegments(parseComposerPrompt(original, { "a b.txt": "file" }, [{ label: "1", lines: 2 }]), crypto.randomUUID());
  expect(protectedInput.input.protectedTokens).toHaveLength(4);
  expect(protectedInput.input.text).not.toContain("a%20b.txt");
  expect(restorePromptReferences(protectedInput.input.text, protectedInput.originals)).toBe(original);
});

test("replacement and undo retain all bindings and exact original whitespace", () => {
  store().setMentions(scope, { "file.txt": "file" });
  store().setPasteParts(scope, [{ id: "paste", label: "1", text: "private content", lines: 2 }]);
  store().toggleToolSelection(scope, "tool", true);
  store().toggleKnowledgeBaseSelection(scope, "kb", true);
  start(); const before = session();
  expect(store().applyEnhancedDraft(scope, "a", "增强后")).toBe(true);
  expect(session().mentions).toBe(before.mentions); expect(session().pasteParts).toBe(before.pasteParts);
  expect(session().attachments).toBe(before.attachments); expect(session().selectedToolIds).toBe(before.selectedToolIds);
  expect(session().selectedKnowledgeBaseIds).toBe(before.selectedKnowledgeBaseIds);
  store().revertEnhancedDraft(scope); expect(session().draft).toBe(before.draft);
  expect(session().historyRevision).toBe(before.historyRevision + 2);
});

test("secondary edits invalidate one-click undo, including editing back to identical text", () => {
  start(); store().applyEnhancedDraft(scope, "a", "增强后");
  store().setDraft(scope, "增强后修改"); store().setDraft(scope, "增强后");
  store().revertEnhancedDraft(scope); expect(session().draft).toBe("增强后"); expect(session().enhancement.phase).toBe("idle");
});

test("late A results/failures cannot overwrite B or recreate a cleared scope", () => {
  start(); store().setDraft(scope, "新草稿"); store().beginEnhancement(scope, "b", "context");
  expect(store().applyEnhancedDraft(scope, "a", "旧结果")).toBe(false);
  store().finishEnhancement(scope, "a", true); expect(session().enhancement).toMatchObject({ phase: "running", requestId: "b" });
  useComposerStateStore.setState({ sessions: {} }); expect(store().applyEnhancedDraft(scope, "b", "晚到结果")).toBe(false); expect(session()).toBeUndefined();
});

test("attachment/context changes invalidate an in-flight enhancement without altering draft", () => {
  start(); store().setAttachments(scope, []);
  expect(store().applyEnhancedDraft(scope, "a", "旧结果")).toBe(false);
  store().beginEnhancement(scope, "b", "context"); store().invalidateEnhancement(scope);
  expect(store().applyEnhancedDraft(scope, "b", "旧结果")).toBe(false); expect(session().draft).toBe("  原文\n第二行  ");
});

test("同一 scope 只允许一个在途发送，增强与发送互斥", () => {
  store().setDraft(scope, "准备发送");
  const first = store().beginSendAttempt({ kind: "session-send", scope, draft: { mode: "prompt", parts: [], attachments: [], text: "准备发送" } });
  expect(first).not.toBeNull();
  expect(store().beginSendAttempt({ kind: "session-send", scope, draft: { mode: "prompt", parts: [], attachments: [], text: "第二条" } })).toBeNull();
  expect(store().beginEnhancement(scope, "a", "context")).toBeNull();
  store().acceptSendAttempt(scope);
  expect(store().beginEnhancement(scope, "a", "context")).not.toBeNull();
});

test("发送在途时用户继续编辑不会取消这次发送", () => {
  store().setDraft(scope, "准备发送");
  const attempt = store().beginSendAttempt({ kind: "session-send", scope, draft: { mode: "prompt", parts: [], attachments: [], text: "准备发送" } });
  expect(attempt).not.toBeNull();
  store().setDraft(scope, "用户新输入");
  expect(getActiveSendAttempt(useComposerStateStore.getState(), scope)?.id).toBe(attempt?.id);
  store().failSendAttempt(scope, new Error("boom"));
  expect(session().draft).toBe("用户新输入");
});

test("semantic errors survive the IPC boundary with localized messages and no provider text", () => {
  for (const cause of Object.keys(PROMPT_ENHANCEMENT_ERRORS) as Array<keyof typeof PROMPT_ENHANCEMENT_ERRORS>) {
    const error = resolveMobileWorkBoundaryError(promptEnhancementError(cause, "private provider text"), "promptEnhancementFailed");
    expect(error.code).toBe(PROMPT_ENHANCEMENT_ERRORS[cause].code);
    expect(formatMobileWorkError(error)).not.toContain("private provider text");
    expect(formatMobileWorkError(error)).not.toContain("errors.prompt_enhancement");
  }
});
