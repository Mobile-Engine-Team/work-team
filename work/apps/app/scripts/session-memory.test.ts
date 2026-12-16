import { afterAll, beforeEach, describe, expect, it } from "bun:test";

import {
  forgetWorkspaceMemory,
  readNewTaskDraftWorkspaceId,
  readNewTaskHomepageWorkspaceId,
  resolveNewTaskGuideChromeGate,
  writeLastSessionFor,
  writeNewTaskDraftWorkspaceId,
  writeNewTaskHomepageWorkspaceId,
} from "../src/react-app/shell/session-memory";

const originalWindow = globalThis.window;
const values = new Map<string, string>();

beforeEach(() => {
  values.clear();
  (globalThis as any).window = {
    localStorage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    },
  };
});

afterAll(() => {
  if (originalWindow === undefined) delete (globalThis as any).window;
  else (globalThis as any).window = originalWindow;
});

describe("new-task draft workspace memory", () => {
  it("round-trips a normalized workspace id and clears it", () => {
    expect(readNewTaskDraftWorkspaceId()).toBeNull();
    writeNewTaskDraftWorkspaceId("  workspace-a  ");
    expect(readNewTaskDraftWorkspaceId()).toBe("workspace-a");
    writeNewTaskDraftWorkspaceId(null);
    expect(readNewTaskDraftWorkspaceId()).toBeNull();
  });

  it("is cleared when its workspace is forgotten", () => {
    writeNewTaskDraftWorkspaceId("workspace-a");
    forgetWorkspaceMemory("workspace-a");
    expect(readNewTaskDraftWorkspaceId()).toBeNull();
  });
});

describe("new-task homepage workspace memory", () => {
  it("survives clearing the draft navigation latch", () => {
    writeNewTaskHomepageWorkspaceId("workspace-a");
    writeNewTaskDraftWorkspaceId("workspace-a");
    writeNewTaskDraftWorkspaceId(null);
    expect(readNewTaskHomepageWorkspaceId()).toBe("workspace-a");
    expect(readNewTaskDraftWorkspaceId()).toBeNull();
  });

  it("is cleared when its workspace is forgotten", () => {
    writeNewTaskHomepageWorkspaceId("workspace-a");
    forgetWorkspaceMemory("workspace-a");
    expect(readNewTaskHomepageWorkspaceId()).toBeNull();
  });
});

describe("resolveNewTaskGuideChromeGate", () => {
  const base = {
    loading: false,
    selectedSessionId: null as string | null,
    selectedWorkspaceId: "ws-a",
    creatingWorkspace: false,
    pendingOpenSession: false,
    pendingNewTaskDraft: false,
    newTaskDraftWorkspaceId: null as string | null,
    sessionIds: [] as string[],
    preferNewTaskDraft: false,
  };

  it("blocks when a remembered session will be restored after flashing new-task", () => {
    writeLastSessionFor("ws-a", "ses-1");
    expect(
      resolveNewTaskGuideChromeGate({
        ...base,
        sessionIds: ["ses-1", "ses-2"],
      }),
    ).toBe("blocked");
  });

  it("allows when user intentionally stays on new-task draft", () => {
    writeLastSessionFor("ws-a", "ses-1");
    expect(
      resolveNewTaskGuideChromeGate({
        ...base,
        sessionIds: ["ses-1"],
        newTaskDraftWorkspaceId: "ws-a",
      }),
    ).toBe("allowed");
    expect(
      resolveNewTaskGuideChromeGate({
        ...base,
        sessionIds: ["ses-1"],
        pendingNewTaskDraft: true,
      }),
    ).toBe("allowed");
  });

  it("stays pending while workspace list is still loading", () => {
    expect(resolveNewTaskGuideChromeGate({ ...base, loading: true })).toBe("pending");
  });
});
