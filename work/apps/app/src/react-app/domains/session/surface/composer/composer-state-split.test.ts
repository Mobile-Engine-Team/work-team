import { afterEach, describe, expect, test } from "bun:test";
import { useComposerStateStore } from "../composer-state-store";

const scope = "split-test";
const store = () => useComposerStateStore.getState();
const session = () => store().sessions[scope];

afterEach(() => useComposerStateStore.setState({ sessions: {}, attempts: {} }));

describe("草稿版本只属于用户内容", () => {
  test("草稿写入推进 draftRevision", () => {
    store().setDraft(scope, "草稿");
    expect(session()?.draftRevision).toBe(1);
    store().setAttachments(scope, []);
    expect(session()?.draftRevision).toBe(2);
  });

  test("工具/知识库投影写入不推进草稿版本，也不作废增强", () => {
    store().setDraft(scope, "草稿");
    store().beginEnhancement(scope, "req", "ctx");
    const before = session()!.draftRevision;
    store().reconcileToolSelection(scope, [{ id: "tool", connected: true }]);
    store().toggleToolSelection(scope, "tool", true);
    store().toggleKnowledgeBaseSelection(scope, "kb", true);
    store().setSelectedKnowledgeBaseIds(scope, ["kb"]);
    expect(session()?.draftRevision).toBe(before);
    // 投影刷新不得作废运行中的增强（apply 仍能落地）。
    expect(store().applyEnhancedDraft(scope, "req", "增强后")).toBe(true);
    expect(session()?.draft).toBe("增强后");
  });

  test("选择转移到目标 scope 不推进目标的草稿版本", () => {
    store().setDraft(scope, "草稿");
    store().toggleToolSelection(scope, "tool", true);
    const target = "split-target";
    store().transferToolSelection(scope, target);
    store().transferKnowledgeBaseSelection(scope, target);
    expect(store().sessions[target]?.draftRevision).toBe(0);
    expect(store().sessions[target]?.selectedToolIds).toEqual(["tool"]);
  });
});

describe("增强元数据清理不推进草稿版本", () => {
  test("invalidate 已 idle 时 no-op", () => {
    store().setDraft(scope, "草稿");
    const before = JSON.stringify(session());
    store().invalidateEnhancement(scope);
    expect(JSON.stringify(session())).toBe(before);
  });

  test("运行中/已应用的增强可被作废，但草稿版本不动", () => {
    store().setDraft(scope, "草稿");
    store().beginEnhancement(scope, "req", "ctx");
    const before = session()!.draftRevision;
    store().invalidateEnhancement(scope);
    expect(session()?.draftRevision).toBe(before);
    expect(session()?.enhancement.phase).toBe("idle");
  });

  test("apply / revert 各推进一次草稿版本，历史版本各加一", () => {
    store().setDraft(scope, "原文");
    store().beginEnhancement(scope, "req", "ctx");
    const base = session()!.draftRevision;
    expect(store().applyEnhancedDraft(scope, "req", "增强后")).toBe(true);
    expect(session()?.draftRevision).toBe(base + 1);
    expect(session()?.historyRevision).toBe(1);
    store().revertEnhancedDraft(scope);
    expect(session()?.draft).toBe("原文");
    expect(session()?.draftRevision).toBe(base + 2);
    expect(session()?.historyRevision).toBe(2);
  });

  test("增强运行中用户编辑后 apply 失败（内容版本已前进）", () => {
    store().setDraft(scope, "原文");
    store().beginEnhancement(scope, "req", "ctx");
    store().setDraft(scope, "新输入");
    expect(store().applyEnhancedDraft(scope, "req", "增强后")).toBe(false);
  });
});
