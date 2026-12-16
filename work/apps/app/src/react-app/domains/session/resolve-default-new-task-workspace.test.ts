import { describe, expect, it } from "bun:test";

import { resolveNewTaskHomepageWorkspaceId } from "./resolve-default-new-task-workspace";

const AVAILABLE = ["ws-a", "ws-b", "ws-default"];

describe("resolveNewTaskHomepageWorkspaceId", () => {
  it("prefers an explicit still-available workspace over the remembered homepage pick", () => {
    expect(
      resolveNewTaskHomepageWorkspaceId({
        explicitWorkspaceId: "ws-b",
        rememberedWorkspaceId: "ws-a",
        currentWorkspaceId: "ws-default",
        defaultWorkspaceId: "ws-default",
        availableWorkspaceIds: AVAILABLE,
      }),
    ).toBe("ws-b");
  });

  it("restores the remembered homepage workspace when returning without an explicit target", () => {
    expect(
      resolveNewTaskHomepageWorkspaceId({
        rememberedWorkspaceId: "ws-a",
        currentWorkspaceId: "ws-b",
        defaultWorkspaceId: "ws-default",
        availableWorkspaceIds: AVAILABLE,
      }),
    ).toBe("ws-a");
  });

  it("falls back to the current workspace when the remembered id is gone", () => {
    expect(
      resolveNewTaskHomepageWorkspaceId({
        rememberedWorkspaceId: "deleted",
        currentWorkspaceId: "ws-b",
        defaultWorkspaceId: "ws-default",
        availableWorkspaceIds: AVAILABLE,
      }),
    ).toBe("ws-b");
  });

  it("skips membership checks while the workspace list is still empty", () => {
    expect(
      resolveNewTaskHomepageWorkspaceId({
        rememberedWorkspaceId: "ws-a",
        currentWorkspaceId: "ws-b",
        defaultWorkspaceId: "ws-default",
        availableWorkspaceIds: [],
      }),
    ).toBe("ws-a");
  });
});
