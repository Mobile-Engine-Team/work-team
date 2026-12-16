import { beforeEach, describe, expect, test } from "bun:test";

import {
  registerSessionParent,
  resetSessionParentRegistry,
} from "../../../../app/lib/session-parent-registry";
import { resolveBrowserDisplayScope } from "./browser-display-scope";

const PROJECT_A = "project-a";
const PROJECT_B = "project-b";
const ROOT_A = "root-a";
const SELECTED_B = "selected-b";

beforeEach(() => {
  resetSessionParentRegistry();
});

describe("resolveBrowserDisplayScope", () => {
  test("uses the authorization project's known direct parent", () => {
    registerSessionParent(PROJECT_A, "child-a", ROOT_A);

    expect(resolveBrowserDisplayScope({
      scopeProjectId: PROJECT_A,
      ownerSessionId: "child-a",
      runtimeWorkspaceId: PROJECT_B,
      selectedSessionId: SELECTED_B,
    })).toEqual({
      projectId: PROJECT_A,
      displayRootSessionId: ROOT_A,
    });
  });

  test("uses the authorization project's known nested root", () => {
    registerSessionParent(PROJECT_A, "grandchild-a", "child-a");
    registerSessionParent(PROJECT_A, "child-a", ROOT_A);

    expect(resolveBrowserDisplayScope({
      scopeProjectId: PROJECT_A,
      ownerSessionId: "grandchild-a",
      runtimeWorkspaceId: PROJECT_B,
      selectedSessionId: SELECTED_B,
    })).toEqual({
      projectId: PROJECT_A,
      displayRootSessionId: ROOT_A,
    });
  });

  test("falls back to the complete current route when the parent chain is unknown", () => {
    const scope = resolveBrowserDisplayScope({
      scopeProjectId: PROJECT_A,
      ownerSessionId: "owner-a",
      runtimeWorkspaceId: PROJECT_B,
      selectedSessionId: SELECTED_B,
    });

    expect(scope).toEqual({
      projectId: PROJECT_B,
      displayRootSessionId: SELECTED_B,
    });
    expect(scope).not.toEqual({
      projectId: PROJECT_A,
      displayRootSessionId: SELECTED_B,
    });
  });

  test("falls back to the authorization owner when the current route is missing or invalid", () => {
    expect(resolveBrowserDisplayScope({
      scopeProjectId: PROJECT_A,
      ownerSessionId: "owner-a",
      runtimeWorkspaceId: PROJECT_B,
      selectedSessionId: "invalid session id",
    })).toEqual({
      projectId: PROJECT_A,
      displayRootSessionId: "owner-a",
    });

    expect(resolveBrowserDisplayScope({
      scopeProjectId: PROJECT_A,
      ownerSessionId: "owner-a",
      runtimeWorkspaceId: null,
      selectedSessionId: null,
    })).toEqual({
      projectId: PROJECT_A,
      displayRootSessionId: "owner-a",
    });
  });

  test("keeps parent resolution isolated by project", () => {
    registerSessionParent(PROJECT_A, "shared-child", ROOT_A);
    registerSessionParent(PROJECT_B, "shared-child", "root-b");

    expect(resolveBrowserDisplayScope({
      scopeProjectId: PROJECT_A,
      ownerSessionId: "shared-child",
      runtimeWorkspaceId: PROJECT_B,
      selectedSessionId: SELECTED_B,
    })).toEqual({
      projectId: PROJECT_A,
      displayRootSessionId: ROOT_A,
    });
    expect(resolveBrowserDisplayScope({
      scopeProjectId: PROJECT_B,
      ownerSessionId: "shared-child",
      runtimeWorkspaceId: PROJECT_A,
      selectedSessionId: "selected-a",
    })).toEqual({
      projectId: PROJECT_B,
      displayRootSessionId: "root-b",
    });
  });

  test("rejects an invalid authorization identity", () => {
    expect(resolveBrowserDisplayScope({
      scopeProjectId: "invalid project",
      ownerSessionId: "owner-a",
      runtimeWorkspaceId: PROJECT_B,
      selectedSessionId: SELECTED_B,
    })).toBeNull();
  });
});
