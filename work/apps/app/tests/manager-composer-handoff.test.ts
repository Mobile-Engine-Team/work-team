import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import {
  MANAGER_HANDOFF_NAVIGATION_STATE_KEY,
  formatManagerComposerHandoff,
  type ManagerComposerHandoff,
  clearPendingManagerComposerHandoff,
  managerHandoffMatchesRoute,
  peekPendingManagerComposerHandoff,
  stageManagerComposerHandoff,
} from "../src/react-app/domains/experts/manager-composer-handoff";
import { useComposerStateStore } from "../src/react-app/domains/session/surface/composer-state-store";

class MemoryStorage implements Storage {
  private readonly items = new Map<string, string>();

  get length(): number {
    return this.items.size;
  }

  clear(): void {
    this.items.clear();
  }

  getItem(key: string): string | null {
    return this.items.get(key) ?? null;
  }

  key(index: number): string | null {
    return Array.from(this.items.keys())[index] ?? null;
  }

  removeItem(key: string): void {
    this.items.delete(key);
  }

  setItem(key: string, value: string): void {
    this.items.set(key, value);
  }
}

const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

beforeEach(() => {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: new MemoryStorage(),
  });
  useComposerStateStore.setState({ sessions: {} });
});

afterEach(() => {
  if (originalStorage) {
    Object.defineProperty(globalThis, "localStorage", originalStorage);
  } else {
    Reflect.deleteProperty(globalThis, "localStorage");
  }
});

describe("manager composer handoff", () => {
  test("commits only for the originating canonical new-task navigation", () => {
    const handoff = stageManagerComposerHandoff({
      requestId: "request-1",
      workspaceId: "workspace-1",
      action: "create-skill",
      skillId: "mobilework-skill-creator",
      prompt: "请帮我创建一个可以实现「……」的 skill",
    });

    expect(managerHandoffMatchesRoute(handoff, {
      workspaceId: "workspace-1",
      sessionId: null,
      navigationState: {
        [MANAGER_HANDOFF_NAVIGATION_STATE_KEY]: "request-1",
      },
    })).toBe(true);
    expect(managerHandoffMatchesRoute(handoff, {
      workspaceId: "workspace-1",
      sessionId: null,
      navigationState: null,
    })).toBe(false);
    expect(managerHandoffMatchesRoute(handoff, {
      workspaceId: "workspace-1",
      sessionId: "old-child-session",
      navigationState: {
        [MANAGER_HANDOFF_NAVIGATION_STATE_KEY]: "request-1",
      },
    })).toBe(false);
    expect(managerHandoffMatchesRoute(handoff, {
      workspaceId: "workspace-2",
      sessionId: null,
      navigationState: {
        [MANAGER_HANDOFF_NAVIGATION_STATE_KEY]: "request-1",
      },
    })).toBe(false);
  });

  test("replaces the complete new-task editor state atomically", () => {
    const store = useComposerStateStore.getState();
    store.setDraft("new-task", "旧草稿");
    store.setAttachments("new-task", [{
      id: "attachment-1",
      name: "old.txt",
      mimeType: "text/plain",
      size: 3,
      kind: "file",
      file: new File(["old"], "old.txt", { type: "text/plain" }),
    }]);
    store.setMentions("new-task", { "/old.md": "file" });
    store.setPasteParts("new-task", [{
      id: "paste-1",
      label: "old",
      text: "旧粘贴内容",
      lines: 1,
    }]);
    store.toggleToolSelection("new-task", "old-tool", true);

    store.replaceComposerContent(
      "new-task",
      "[skill mobilework-expert-manager] 帮我创建一个 XXX 专家，擅长 XXXXX。",
    );

    expect(useComposerStateStore.getState().sessions["new-task"]).toMatchObject({
      draft: "[skill mobilework-expert-manager] 帮我创建一个 XXX 专家，擅长 XXXXX。",
      attachments: [],
      mentions: {},
      pasteParts: [],
      selectedToolIds: [],
      selectedKnowledgeBaseIds: [],
      seeded: true,
    });
  });

  test("clears stale and legacy requests without touching unrelated storage", () => {
    localStorage.setItem("mobilework.pendingExpertManagerDraft", "{}");
    localStorage.setItem("mobilework.pendingMobileWorkSkillCreatorDraft", "{}");
    localStorage.setItem("mobilework.pendingSkillManagerDraft", "{}");
    localStorage.setItem("mobilework.pendingSkillCreatorDraft", "{}");
    localStorage.setItem("unrelated", "keep");

    clearPendingManagerComposerHandoff();

    expect(peekPendingManagerComposerHandoff()).toBeNull();
    expect(localStorage.getItem("mobilework.pendingExpertManagerDraft")).toBeNull();
    expect(localStorage.getItem("mobilework.pendingMobileWorkSkillCreatorDraft")).toBeNull();
    expect(localStorage.getItem("mobilework.pendingSkillManagerDraft")).toBeNull();
    expect(localStorage.getItem("mobilework.pendingSkillCreatorDraft")).toBeNull();
    expect(localStorage.getItem("unrelated")).toBe("keep");
  });
});


test("自动化入口复用草稿交接，不注入技能或自动发送", () => {
  const handoff: ManagerComposerHandoff = { requestId: "automation-request", workspaceId: "workspace-1", action: "create-automation", skillId: null, prompt: "帮我创建一个自动化任务：" };
  expect(formatManagerComposerHandoff(handoff)).toBe(handoff.prompt);
});
