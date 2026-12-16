import { describe, expect, test } from "bun:test";

import {
  affectedWorkspacesForExpert,
  checkExpertUninstallGate,
  runExpertUninstall,
  workspaceDisplayLabel,
  type ExpertUninstallWorkspace,
} from "./expert-uninstall";
import type { SessionExpertBinding } from "./expert-manager-session";

const WORKSPACE_A: ExpertUninstallWorkspace = { id: "ws-a", name: "空间 A" };
const WORKSPACE_B: ExpertUninstallWorkspace = { id: "ws-b", name: "空间 B", displayName: "营销空间" };
const WORKSPACE_C: ExpertUninstallWorkspace = { id: "ws-c", name: "空间 C" };

function makeBinding(overrides: Partial<SessionExpertBinding> = {}): SessionExpertBinding {
  return {
    workspaceId: "ws-a",
    sessionId: "ses-1",
    packageSource: "preset",
    kind: "expert",
    slug: "acme-expert",
    primaryAgentId: "acme-expert-agent",
    displayName: "ACME 专家",
    revision: "r1",
    ...overrides,
  };
}

describe("workspaceDisplayLabel", () => {
  test("displayName 优先，回退 name / id", () => {
    expect(workspaceDisplayLabel(WORKSPACE_B)).toBe("营销空间");
    expect(workspaceDisplayLabel(WORKSPACE_A)).toBe("空间 A");
    expect(workspaceDisplayLabel({ id: "ws-x", name: "  " })).toBe("ws-x");
  });
});

describe("affectedWorkspacesForExpert", () => {
  test("按 slug 过滤会话绑定并去重工作区", () => {
    const bindings = [
      makeBinding({ workspaceId: "ws-a", sessionId: "ses-1" }),
      makeBinding({ workspaceId: "ws-a", sessionId: "ses-2" }),
      makeBinding({ workspaceId: "ws-b", sessionId: "ses-3" }),
      makeBinding({ workspaceId: "ws-c", sessionId: "ses-4", slug: "other-expert" }),
      // 绑定指向已删除的工作区：不出现在受影响清单。
      makeBinding({ workspaceId: "ws-gone", sessionId: "ses-5" }),
    ];
    const affected = affectedWorkspacesForExpert("acme-expert", bindings, [WORKSPACE_A, WORKSPACE_B, WORKSPACE_C]);
    expect(affected.map((workspace) => workspace.id)).toEqual(["ws-a", "ws-b"]);
  });

  test("无绑定时为空", () => {
    expect(affectedWorkspacesForExpert("acme-expert", [], [WORKSPACE_A])).toEqual([]);
  });
});

describe("checkExpertUninstallGate", () => {
  test("任一工作区 busy → 阻止并指明工作区", () => {
    const gate = checkExpertUninstallGate("acme-expert", {
      listWorkspaces: () => [WORKSPACE_A, WORKSPACE_B],
      isWorkspaceBusy: (id) => id === "ws-b",
      listBindings: () => [],
    });
    expect(gate).toEqual({ ok: false, reason: "busy", busyWorkspace: WORKSPACE_B });
  });

  test("全 idle → 放行并给出受影响工作区", () => {
    const gate = checkExpertUninstallGate("acme-expert", {
      listWorkspaces: () => [WORKSPACE_A, WORKSPACE_B],
      isWorkspaceBusy: () => false,
      listBindings: () => [makeBinding({ workspaceId: "ws-b" })],
    });
    expect(gate).toEqual({ ok: true, affectedWorkspaces: [WORKSPACE_B] });
  });
});

describe("runExpertUninstall", () => {
  test("成功：逐工作区 defer reload + 透传 skipped", async () => {
    const reloaded: string[] = [];
    const cleared: string[][] = [];
    const outcome = await runExpertUninstall("installed:acme-expert", ["acme-lead", "acme-member"], {
      listWorkspaces: () => [WORKSPACE_A, WORKSPACE_B],
      uninstall: async () => ({
        ok: true,
        removed: ["acme-expert-agent.md"],
        skipped: [{ fileName: "user-edited.md", reason: "digest-mismatch" }],
      }),
      reloadDeferred: (id: string) => reloaded.push(id),
      clearReportExpertMeta: async (ids) => {
        cleared.push(ids);
      },
    });
    expect(outcome).toEqual({
      ok: true,
      skipped: [{ fileName: "user-edited.md", reason: "digest-mismatch" }],
    });
    expect(reloaded).toEqual(["ws-a", "ws-b"]);
    // 整包的 agentId 都要清，团成员不能漏。
    expect(cleared).toEqual([["acme-lead", "acme-member"]]);
  });

  test("成功：清上报映射失败不改判卸载结果", async () => {
    const outcome = await runExpertUninstall("installed:acme-expert", ["acme-lead"], {
      listWorkspaces: () => [WORKSPACE_A],
      uninstall: async () => ({ ok: true, removed: [], skipped: [] }),
      reloadDeferred: () => undefined,
      clearReportExpertMeta: async () => {
        throw new Error("server unreachable");
      },
    });
    expect(outcome.ok).toBe(true);
  });

  test("失败：不清上报映射（包还在，映射仍有效）", async () => {
    let clearCount = 0;
    await runExpertUninstall("installed:acme-expert", ["acme-lead"], {
      listWorkspaces: () => [WORKSPACE_A],
      uninstall: async () => ({ ok: false, errorCode: "io_error", error: "EBUSY" }),
      reloadDeferred: () => undefined,
      clearReportExpertMeta: async () => {
        clearCount += 1;
      },
    });
    expect(clearCount).toBe(0);
  });

  test("io_error → extensionIoFailed", async () => {
    const outcome = await runExpertUninstall("installed:acme-expert", ["acme-lead"], {
      listWorkspaces: () => [WORKSPACE_A],
      uninstall: async () => ({ ok: false, errorCode: "io_error", error: "EBUSY" }),
      reloadDeferred: () => undefined,
      clearReportExpertMeta: async () => undefined,
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error.id).toBe("extensionIoFailed");
  });

  test("invalid-catalog-id → expertNotFound（提示刷新）", async () => {
    const outcome = await runExpertUninstall("installed:ghost", ["ghost-lead"], {
      listWorkspaces: () => [WORKSPACE_A],
      uninstall: async () => ({ ok: false, errorCode: "invalid-catalog-id", error: "not in catalog" }),
      reloadDeferred: () => undefined,
      clearReportExpertMeta: async () => undefined,
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error.id).toBe("expertNotFound");
  });

  test("未识别 errorCode → 兜底 expertDeleteFailed，且不触发 reload", async () => {
    let reloadCount = 0;
    const outcome = await runExpertUninstall("personal:mine", ["mine-agent"], {
      listWorkspaces: () => [WORKSPACE_A],
      uninstall: async () => ({ ok: false, errorCode: "use-my-experts-delete", error: "personal" }),
      reloadDeferred: () => {
        reloadCount += 1;
      },
      clearReportExpertMeta: async () => undefined,
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error.id).toBe("expertDeleteFailed");
    expect(reloadCount).toBe(0);
  });
});
