import { describe, expect, test } from "bun:test";

import {
  beginMyExpertDeletion,
  beginMyExpertSend,
  finishMyExpertDeletion,
  hasRunningMyExpertSession,
  isMyExpertDeleting,
} from "../src/react-app/domains/experts/expert-package-lifecycle";
import type { SessionExpertBinding } from "../src/react-app/domains/experts/expert-manager-session";
import type { SessionActivityStatus } from "../src/react-app/domains/session/status/session-activity-store";

function binding(slug: string, workspaceId = "workspace-a", sessionId = "session-a"): SessionExpertBinding {
  return {
    workspaceId,
    sessionId,
    packageSource: "my-experts",
    kind: "expert",
    slug,
    primaryAgentId: `${slug}-agent`,
    displayName: slug,
    revision: "revision-a",
  };
}

describe("expert package lifecycle", () => {
  test("blocks only a matching expert with an unfinished session run", () => {
    const bindings = [
      binding("contract-review", "workspace-a", "shared"),
      binding("research", "workspace-b", "shared"),
    ];
    const activeStatuses: Record<string, Record<string, SessionActivityStatus>> = {
      "workspace-a": { shared: "waiting" },
      "workspace-b": { shared: "idle" },
    };

    expect(hasRunningMyExpertSession("contract-review", bindings, activeStatuses)).toBe(true);
    expect(hasRunningMyExpertSession("research", bindings, activeStatuses)).toBe(false);
    expect(hasRunningMyExpertSession("contract-review", bindings, {
      "workspace-a": { shared: "error" },
    })).toBe(false);
  });

  test("makes deletion and same-slug sends mutually exclusive", () => {
    const releaseSend = beginMyExpertSend(binding("contract-review"));
    expect(beginMyExpertDeletion("contract-review", false)).toEqual({
      ok: false,
      errorCode: "expert-running",
    });
    releaseSend();

    expect(beginMyExpertDeletion("contract-review", false)).toEqual({ ok: true });
    expect(isMyExpertDeleting("contract-review")).toBe(true);
    expect(() => beginMyExpertSend(binding("contract-review"))).toThrow("专家正在删除");

    const releaseOther = beginMyExpertSend(binding("research"));
    releaseOther();
    finishMyExpertDeletion("contract-review");
    expect(isMyExpertDeleting("contract-review")).toBe(false);
  });

  test("blocks deletion when the latest activity check reports a running session", () => {
    expect(beginMyExpertDeletion("launch-team", true)).toEqual({
      ok: false,
      errorCode: "expert-running",
    });
    expect(isMyExpertDeleting("launch-team")).toBe(false);
  });
});
