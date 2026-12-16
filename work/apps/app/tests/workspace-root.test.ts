import { describe, expect, it } from "bun:test";

import { localWorkspaceRoot } from "../src/react-app/domains/shared/use-workspace-root";

describe("localWorkspaceRoot", () => {
  it("never borrows another local path while a remote workspace is active", () => {
    expect(
      localWorkspaceRoot(
        { id: "ws_remote", workspaceType: "remote", path: "/remote/project" },
        [{ id: "ws_local", workspaceType: "local", path: "/Users/demo/local" }],
      ),
    ).toBe("");
  });

  it("returns the active local workspace path", () => {
    expect(
      localWorkspaceRoot(
        { id: "ws_local", workspaceType: "local", path: " /Users/demo/local " },
        [],
      ),
    ).toBe("/Users/demo/local");
  });

  it("falls back to a local workspace only when there is no active workspace", () => {
    expect(
      localWorkspaceRoot(null, [
        { id: "ws_remote", workspaceType: "remote", path: "/remote/project" },
        { id: "ws_local", workspaceType: "local", path: "/Users/demo/local" },
      ]),
    ).toBe("/Users/demo/local");
  });
});
