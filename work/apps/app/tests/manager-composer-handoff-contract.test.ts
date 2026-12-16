import { describe, expect, test } from "bun:test";

import {
  MANAGER_HANDOFF_NAVIGATION_STATE_KEY,
  MOBILEWORK_MANAGER_HANDOFF_STORAGE_KEY,
  clearManagerComposerHandoffStorage,
  consumeManagerComposerHandoffInStorage,
  createManagerHandoffRequestIdWith,
  formatManagerComposerHandoff,
  managerHandoffMatchesRoute,
  managerHandoffNavigationRequestId,
  managerHandoffNavigationState,
  parseManagerComposerHandoff,
  peekManagerComposerHandoffInStorage,
  stageManagerComposerHandoffInStorage,
  type ManagerComposerHandoff,
} from "../src/react-app/domains/experts/manager-composer-handoff-contract";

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

const validHandoff: ManagerComposerHandoff = {
  requestId: "request-1",
  workspaceId: "workspace-1",
  action: "create-skill",
  skillId: "mobilework-skill-creator",
  prompt: "创建一个技能",
};

describe("manager composer handoff contract", () => {
  test("validates every persisted identity field and trims stable identifiers", () => {
    expect(parseManagerComposerHandoff(null)).toBeNull();
    expect(parseManagerComposerHandoff("invalid")).toBeNull();
    for (const invalid of [
      { ...validHandoff, requestId: " " },
      { ...validHandoff, workspaceId: " " },
      { ...validHandoff, action: "delete-skill" },
      { ...validHandoff, skillId: "other-skill" },
      { ...validHandoff, prompt: " " },
    ]) {
      expect(parseManagerComposerHandoff(invalid)).toBeNull();
    }
    expect(parseManagerComposerHandoff({
      ...validHandoff,
      requestId: " request-1 ",
      workspaceId: " workspace-1 ",
    })).toEqual(validHandoff);
  });

  test("stages a canonical request and consumes it exactly once", () => {
    const storage = new MemoryStorage();
    storage.setItem("mobilework.pendingExpertManagerDraft", "{}");

    expect(stageManagerComposerHandoffInStorage(storage, validHandoff)).toEqual(validHandoff);
    expect(storage.getItem("mobilework.pendingExpertManagerDraft")).toBeNull();
    expect(peekManagerComposerHandoffInStorage(storage)).toEqual(validHandoff);
    expect(consumeManagerComposerHandoffInStorage(storage, "wrong-request")).toBeNull();
    expect(peekManagerComposerHandoffInStorage(storage)).toEqual(validHandoff);
    expect(consumeManagerComposerHandoffInStorage(storage, "request-1")).toEqual(validHandoff);
    expect(consumeManagerComposerHandoffInStorage(storage, "request-1")).toBeNull();
  });

  test("clears malformed canonical and unattributed legacy requests", () => {
    const storage = new MemoryStorage();
    storage.setItem(MOBILEWORK_MANAGER_HANDOFF_STORAGE_KEY, "{");
    storage.setItem("mobilework.pendingSkillCreatorDraft", "{}");
    expect(peekManagerComposerHandoffInStorage(storage)).toBeNull();
    expect(storage.length).toBe(0);

    storage.setItem("mobilework.pendingExpertManagerDraft", "{}");
    expect(peekManagerComposerHandoffInStorage(storage)).toBeNull();
    expect(storage.length).toBe(0);
  });

  test("ignores cleanup failures while failing closed on unreadable storage", () => {
    const storage = new MemoryStorage();
    const removeItem = storage.removeItem.bind(storage);
    Object.defineProperty(storage, "removeItem", {
      configurable: true,
      value() {
        throw new Error("read only");
      },
    });
    expect(() => clearManagerComposerHandoffStorage(storage)).not.toThrow();
    Object.defineProperty(storage, "removeItem", {
      configurable: true,
      value: removeItem,
    });
    Object.defineProperty(storage, "getItem", {
      configurable: true,
      value() {
        throw new Error("unreadable");
      },
    });
    expect(peekManagerComposerHandoffInStorage(storage)).toBeNull();
  });

  test("binds navigation to request, workspace, and a new-task route", () => {
    expect(createManagerHandoffRequestIdWith(() => "request-1")).toBe("request-1");
    expect(managerHandoffNavigationState(validHandoff)).toEqual({
      [MANAGER_HANDOFF_NAVIGATION_STATE_KEY]: "request-1",
    });
    expect(managerHandoffNavigationRequestId(null)).toBeNull();
    expect(managerHandoffNavigationRequestId({ [MANAGER_HANDOFF_NAVIGATION_STATE_KEY]: " " }))
      .toBeNull();
    expect(managerHandoffNavigationRequestId({
      [MANAGER_HANDOFF_NAVIGATION_STATE_KEY]: " request-1 ",
    })).toBe("request-1");
    expect(managerHandoffMatchesRoute(validHandoff, {
      workspaceId: " workspace-1 ",
      sessionId: null,
      navigationState: managerHandoffNavigationState(validHandoff),
    })).toBe(true);
    expect(managerHandoffMatchesRoute(validHandoff, {
      workspaceId: "workspace-2",
      sessionId: null,
      navigationState: managerHandoffNavigationState(validHandoff),
    })).toBe(false);
    expect(managerHandoffMatchesRoute(validHandoff, {
      workspaceId: "workspace-1",
      sessionId: "existing-session",
      navigationState: managerHandoffNavigationState(validHandoff),
    })).toBe(false);
    expect(formatManagerComposerHandoff(validHandoff))
      .toBe("[skill mobilework-skill-creator] 创建一个技能");
  });
});
