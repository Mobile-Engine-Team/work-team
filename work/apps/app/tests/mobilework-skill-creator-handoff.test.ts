import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import {
  buildMobileWorkSkillCreatorDraft,
  clearPendingMobileWorkSkillCreatorDraft,
  formatMobileWorkSkillCreatorDraft,
  peekPendingMobileWorkSkillCreatorDraft,
  stageMobileWorkSkillCreatorHandoff,
} from "../src/react-app/domains/experts/mobilework-skill-creator-handoff";
import {
  peekPendingManagerComposerHandoff,
} from "../src/react-app/domains/experts/manager-composer-handoff";
import {
  buildSkillTryoutDraft,
  peekPendingSkillTryoutDraft,
  setPendingSkillTryoutDraft,
} from "../src/react-app/domains/experts/skill-tryout-handoff";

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
});

afterEach(() => {
  if (originalStorage) {
    Object.defineProperty(globalThis, "localStorage", originalStorage);
  } else {
    Reflect.deleteProperty(globalThis, "localStorage");
  }
});

describe("MobileWork skill creator handoff", () => {
  test("formats the exact conversational creation draft", () => {
    expect(formatMobileWorkSkillCreatorDraft(buildMobileWorkSkillCreatorDraft())).toBe(
      "[skill mobilework-skill-creator] 请帮我创建一个可以实现「……」的 skill",
    );
  });

  test("stores a workspace-bound one-shot creation handoff", () => {
    stageMobileWorkSkillCreatorHandoff("workspace-1", "request-1");

    expect(peekPendingMobileWorkSkillCreatorDraft()).toEqual(buildMobileWorkSkillCreatorDraft());
    expect(peekPendingManagerComposerHandoff()).toEqual({
      requestId: "request-1",
      workspaceId: "workspace-1",
      action: "create-skill",
      skillId: "mobilework-skill-creator",
      prompt: "请帮我创建一个可以实现「……」的 skill",
    });
  });

  test("clears canonical and legacy pending drafts without touching unrelated storage", () => {
    localStorage.setItem(
      "mobilework.pendingManagerComposerHandoff",
      JSON.stringify(stageMobileWorkSkillCreatorHandoff("workspace-1", "request-1")),
    );
    localStorage.setItem(
      "mobilework.pendingSkillManagerDraft",
      JSON.stringify(buildMobileWorkSkillCreatorDraft()),
    );
    localStorage.setItem(
      "mobilework.pendingSkillCreatorDraft",
      JSON.stringify(buildMobileWorkSkillCreatorDraft()),
    );
    localStorage.setItem("unrelated", "keep");

    clearPendingMobileWorkSkillCreatorDraft();

    expect(peekPendingMobileWorkSkillCreatorDraft()).toBeNull();
    expect(localStorage.getItem("mobilework.pendingMobileWorkSkillCreatorDraft")).toBeNull();
    expect(localStorage.getItem("mobilework.pendingSkillManagerDraft")).toBeNull();
    expect(localStorage.getItem("mobilework.pendingSkillCreatorDraft")).toBeNull();
    expect(localStorage.getItem("unrelated")).toBe("keep");
  });

  test("ignores stale or malformed handoff payloads", () => {
    localStorage.setItem(
      "mobilework.pendingMobileWorkSkillCreatorDraft",
      JSON.stringify({ skillId: "other-skill", prompt: "unexpected" }),
    );

    expect(peekPendingMobileWorkSkillCreatorDraft()).toBeNull();
  });

  test("clears legacy pending keys instead of reviving an unattributed navigation", () => {
    localStorage.setItem(
      "mobilework.pendingSkillManagerDraft",
      JSON.stringify({
        skillId: "skill-manager",
        prompt: "请帮我创建一个可以实现「……」的 skill",
      }),
    );

    expect(peekPendingMobileWorkSkillCreatorDraft()).toBeNull();
    expect(localStorage.getItem("mobilework.pendingSkillManagerDraft")).toBeNull();

    localStorage.setItem(
      "mobilework.pendingSkillCreatorDraft",
      JSON.stringify({
        skillId: "skill-creator",
        prompt: "请帮我创建一个可以实现「……」的 skill",
      }),
    );

    expect(peekPendingMobileWorkSkillCreatorDraft()).toBeNull();
    expect(localStorage.getItem("mobilework.pendingSkillCreatorDraft")).toBeNull();
  });

  test("the built-in Use handoff writes only the canonical skill id", () => {
    expect(buildSkillTryoutDraft({ id: "mobilework-skill-creator" })).toBe(
      "[skill mobilework-skill-creator] ",
    );
    setPendingSkillTryoutDraft("[skill skill-manager] [skill skill-creator] ");
    expect(peekPendingSkillTryoutDraft()).toBe(
      "[skill mobilework-skill-creator] [skill mobilework-skill-creator] ",
    );
  });
});
