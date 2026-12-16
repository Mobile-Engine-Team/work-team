import { describe, expect, test } from "bun:test";

import {
  expertManagerInvocationError,
  expertManagerSkillCard,
  finalizeExpertManagerTransaction,
  getSessionExpertBinding,
  listSessionExpertBindings,
  setEffectiveExpertRevision,
  setSessionExpertBinding,
  shouldReloadExpertProjection,
  type SessionExpertBinding,
} from "../src/react-app/domains/experts/expert-manager-session";

import { installLocalStorageMock } from "../src/test/helpers/mock-window";


function binding(workspaceId: string): SessionExpertBinding {
  return {
    workspaceId,
    sessionId: "ses_shared",
    packageSource: "my-experts",
    kind: "expert",
    slug: "contract-review",
    primaryAgentId: "contract-reviewer",
    displayName: "合同审查专家",
    revision: "abc123",
  };
}

describe("session expert binding", () => {
  test("isolates the same session id by workspace without cross-workspace fallback", () => {
    const { restore } = installLocalStorageMock({ dispatchEvent: () => true });
    try {
      setSessionExpertBinding(binding("workspace-a"));
      setSessionExpertBinding({ ...binding("workspace-b"), slug: "research", primaryAgentId: "researcher" });
      expect(getSessionExpertBinding("workspace-a", "ses_shared")?.slug).toBe("contract-review");
      expect(getSessionExpertBinding("workspace-b", "ses_shared")?.slug).toBe("research");
      expect(getSessionExpertBinding("workspace-c", "ses_shared")).toBeNull();
      expect(listSessionExpertBindings().map((item) => `${item.workspaceId}:${item.slug}`).sort()).toEqual([
        "workspace-a:contract-review",
        "workspace-b:research",
      ]);
    } finally {
      restore();
    }
  });
});

describe("expert projection reload", () => {
  test("does not fail a verified reload when effective revision storage is unavailable", () => {
    const localStorageDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: { getItem: () => null, setItem: () => { throw new Error("quota"); } },
    });
    try {
      expect(() => setEffectiveExpertRevision("workspace-a", "contract-review", "revision-a")).not.toThrow();
    } finally {
      if (localStorageDescriptor) Object.defineProperty(globalThis, "localStorage", localStorageDescriptor);
      else Reflect.deleteProperty(globalThis, "localStorage");
    }
  });

  test("retries reload when an unchanged projection has not reached the effective revision", () => {
    expect(shouldReloadExpertProjection({
      action: "unchanged",
      effectiveRevision: "old-revision",
      sourceRevision: "new-revision",
      primaryAgentReadable: true,
    })).toBe(true);
    expect(shouldReloadExpertProjection({
      action: "unchanged",
      effectiveRevision: "new-revision",
      sourceRevision: "new-revision",
      primaryAgentReadable: true,
    })).toBe(false);
    expect(shouldReloadExpertProjection({
      action: "unchanged",
      effectiveRevision: "new-revision",
      sourceRevision: "new-revision",
      primaryAgentReadable: false,
    })).toBe(true);
  });
});

describe("expert manager invocation", () => {
  test("uses the dedicated current-expert label in the session skill menu", () => {
    expect(expertManagerSkillCard()).toMatchObject({
      name: "mobilework-expert-manager",
      displayName: "修改当前专家/专家团",
      path: "mobilework://builtin-skill/mobilework-expert-manager",
    });
  });

  test("rejects presets and remote workspaces", () => {
    expect(expertManagerInvocationError(binding("local"), "remote")).toContain("远程工作空间");
    expect(expertManagerInvocationError({ ...binding("local"), packageSource: "preset" }, "local")).toContain("市场预设");
  });

});

describe("expert manager finalization", () => {
  test("does not sync or reload when the confirmed run left source unchanged", async () => {
    const calls: string[] = [];
    const result = await finalizeExpertManagerTransaction({
      slug: "contract-review",
      kind: "expert",
      primaryAgentId: "contract-reviewer",
      previousRevision: "revision-a",
      inspect: async () => ({
        ok: true,
        slug: "contract-review",
        kind: "expert",
        primaryAgentId: "contract-reviewer",
        revision: "revision-a",
      }),
      sync: async () => { calls.push("sync"); return { ok: true }; },
      reload: async () => { calls.push("reload"); },
      readback: async () => { calls.push("readback"); return { agentIds: [], skillIds: [] }; },
    });
    expect(result).toEqual({ ok: true, status: "unchanged", revision: "revision-a", name: undefined });
    expect(calls).toEqual([]);
  });

  test("runs sync, reload, and agent/skill readback in order for a new revision", async () => {
    const calls: string[] = [];
    const result = await finalizeExpertManagerTransaction({
      slug: "contract-review",
      kind: "expert",
      primaryAgentId: "contract-reviewer",
      previousRevision: "revision-a",
      inspect: async () => {
        calls.push("inspect");
        return {
          ok: true,
          slug: "contract-review",
          kind: "expert",
          primaryAgentId: "contract-reviewer",
          revision: "revision-b",
          name: "合同审查专家",
        };
      },
      sync: async (revision) => {
        calls.push(`sync:${revision}`);
        return { ok: true, action: "updated", skillIds: ["contract-review-common"] };
      },
      reload: async () => { calls.push("reload"); },
      readback: async () => {
        calls.push("readback");
        return { agentIds: ["contract-reviewer"], skillIds: ["contract-review-common"] };
      },
    });
    expect(calls).toEqual(["inspect", "sync:revision-b", "reload", "readback"]);
    expect(result).toEqual({
      ok: true,
      status: "updated",
      revision: "revision-b",
      name: "合同审查专家",
      syncAction: "updated",
      skillIds: ["contract-review-common"],
    });
  });

  test("reports saved-but-not-effective when skill readback fails", async () => {
    const result = await finalizeExpertManagerTransaction({
      slug: "contract-review",
      kind: "expert",
      primaryAgentId: "contract-reviewer",
      previousRevision: "revision-a",
      inspect: async () => ({
        ok: true,
        slug: "contract-review",
        kind: "expert",
        primaryAgentId: "contract-reviewer",
        revision: "revision-b",
      }),
      sync: async () => ({ ok: true, action: "updated", skillIds: ["contract-review-common"] }),
      reload: async () => undefined,
      readback: async () => ({ agentIds: ["contract-reviewer"], skillIds: [] }),
    });
    expect(result).toEqual({
      ok: false,
      sourceChanged: true,
      error: "reload 后未读回 Skill：contract-review-common",
    });
  });
});
