import { afterEach, describe, expect, test } from "bun:test";

import type { PendingPermission } from "@/app/types";
import {
  registerSessionDirectory,
  resetSessionDirectoryRegistry,
} from "@/app/lib/session-directory-registry";
import { resetSessionParentRegistry } from "@/app/lib/session-parent-registry";

import { classifyPendingPermission } from "./permission-decision-context";

function editPermission(filepath: string): PendingPermission {
  return {
    id: "per-1",
    sessionID: "ses_1",
    permission: "edit",
    patterns: [filepath],
    metadata: { filepath },
    always: [],
    receivedAt: 1761600000000,
  };
}

afterEach(() => {
  resetSessionDirectoryRegistry();
  resetSessionParentRegistry();
});

describe("权限判定的上下文装配", () => {
  test("调用方显式传 null 表示已确认拿不到空间根，不再回退重解析", () => {
    registerSessionDirectory("ws-1", "ses_1", "/ws");
    // 若退回解析，注册的 /ws 会把路径判成空间内（L1）；显式 null 必须判空间外（L3）。
    const decision = classifyPendingPermission("ws-1", "ses_1", editPermission("/ws/src/a.ts"), {
      workspaceRoot: null,
    });
    expect(decision.level).toBe("L3");
    expect(decision.location).toBe("outside");
  });

  test("未传 workspaceRoot 时才由上下文解析", () => {
    registerSessionDirectory("ws-1", "ses_1", "/ws");
    const decision = classifyPendingPermission("ws-1", "ses_1", editPermission("/ws/src/a.ts"));
    expect(decision.level).toBe("L1");
    expect(decision.location).toBe("workspace");
  });
});
