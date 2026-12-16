import { describe, expect, test } from "bun:test";

import {
  clearActiveLeadAgent,
  clearExpertSelectionEverywhere,
  consumePendingExpertPreset,
  getDraftActiveLeadAgent,
  getRecentExperts,
  getSessionActiveLeadAgent,
  peekPendingExpertPreset,
  setPendingExpertPreset,
  setDraftActiveLeadAgent,
  transferDraftActiveLeadAgentToSession,
  type PendingExpert,
} from "../src/react-app/domains/experts/expert-handoff";
import { getSessionExpertBinding } from "../src/react-app/domains/experts/expert-manager-session";

import { installLocalStorageMock } from "../src/test/helpers/mock-window";

/** my-experts 包永久删除的清理入口，与 my-experts-page / session-route 的调用同形。 */
function clearDeletedMyExpert(slug: string, primaryAgentId: string): void {
  clearExpertSelectionEverywhere({
    slug,
    catalogId: slug,
    primaryAgentId,
    packageSource: "my-experts",
  });
}

describe("expert handoff scope", () => {
  test("treats a legacy unscoped lead as draft-only", () => {
    const { restore, storage } = (() => {
      const handle = installLocalStorageMock({ dispatchEvent: () => true });
      return { restore: handle.restore, storage: handle.storage };
    })();
    try {
      storage.setItem(
        "mobilework.activeLeadAgent",
        JSON.stringify({ agentId: "ppt-lead", name: "PPT生成专家", kind: "expert" }),
      );

      expect(getDraftActiveLeadAgent()?.agentId).toBe("ppt-lead");
      expect(getSessionActiveLeadAgent("workspace-a", "ses_history")).toBeNull();
    } finally {
      restore();
    }
  });

  test("transfers a draft lead only to the created session", () => {
    const { restore } = (() => {
      const handle = installLocalStorageMock({ dispatchEvent: () => true });
      return { restore: handle.restore };
    })();
    try {
      setDraftActiveLeadAgent({ agentId: "pending-lead", name: "研究专家", kind: "expert" });

      const transferred = transferDraftActiveLeadAgentToSession("workspace-a", "ses_created", "installed-lead");

      expect(transferred?.scope).toEqual({ kind: "session", workspaceId: "workspace-a", sessionId: "ses_created" });
      expect(transferred?.agentId).toBe("installed-lead");
      expect(getDraftActiveLeadAgent()).toBeNull();
      expect(getSessionActiveLeadAgent("workspace-a", "ses_history")).toBeNull();
      expect(getSessionActiveLeadAgent("workspace-a", "ses_created")?.name).toBe("研究专家");
    } finally {
      restore();
    }
  });

  test("isolates identical session ids across workspaces", () => {
    const { restore } = (() => {
      const handle = installLocalStorageMock({ dispatchEvent: () => true });
      return { restore: handle.restore };
    })();
    try {
      setDraftActiveLeadAgent({ agentId: "lead-a", name: "专家 A", kind: "expert" });
      transferDraftActiveLeadAgentToSession("workspace-a", "ses_shared", "lead-a");
      setDraftActiveLeadAgent({ agentId: "lead-b", name: "专家 B", kind: "team" });
      transferDraftActiveLeadAgentToSession("workspace-b", "ses_shared", "lead-b");

      expect(getSessionActiveLeadAgent("workspace-a", "ses_shared")?.agentId).toBe("lead-a");
      expect(getSessionActiveLeadAgent("workspace-b", "ses_shared")?.agentId).toBe("lead-b");
      expect(getSessionActiveLeadAgent("workspace-c", "ses_shared")).toBeNull();
    } finally {
      restore();
    }
  });

  test("persists preset identity and clears only the selected session chip", () => {
    const { restore } = (() => {
      const handle = installLocalStorageMock({ dispatchEvent: () => true });
      return { restore: handle.restore };
    })();
    try {
      setDraftActiveLeadAgent({
        agentId: "market-lead",
        name: "市场专家",
        kind: "expert",
        packageSource: "preset",
        slug: "market-expert",
        primaryAgentId: "market-lead",
      });
      transferDraftActiveLeadAgentToSession("workspace-a", "ses_one", "market-lead");
      setDraftActiveLeadAgent({ agentId: "other-lead", name: "其他专家", kind: "expert" });
      transferDraftActiveLeadAgentToSession("workspace-a", "ses_two", "other-lead");

      expect(getSessionExpertBinding("workspace-a", "ses_one")?.packageSource).toBe("preset");
      clearActiveLeadAgent("workspace-a", "ses_one");
      expect(getSessionActiveLeadAgent("workspace-a", "ses_one")).toBeNull();
      expect(getSessionExpertBinding("workspace-a", "ses_one")).toBeNull();
      expect(getSessionActiveLeadAgent("workspace-a", "ses_two")?.agentId).toBe("other-lead");
    } finally {
      restore();
    }
  });

  test("clears every selection of a deleted my-expert, including session leads", () => {
    const { restore, storage } = installLocalStorageMock({ dispatchEvent: () => true });
    try {
      setDraftActiveLeadAgent({
        agentId: "deleted-lead",
        name: "待删除专家",
        kind: "expert",
        packageSource: "my-experts",
        slug: "deleted-expert",
        primaryAgentId: "deleted-lead",
      });
      transferDraftActiveLeadAgentToSession("workspace-a", "ses_history", "deleted-lead");
      setDraftActiveLeadAgent({
        agentId: "deleted-lead",
        name: "待删除专家",
        kind: "expert",
        packageSource: "my-experts",
        slug: "deleted-expert",
        primaryAgentId: "deleted-lead",
      });
      setPendingExpertPreset({
        kind: "expert",
        id: "deleted-expert",
        name: "待删除专家",
        agentId: "deleted-lead",
        packageSource: "my-experts",
        expertSlug: "deleted-expert",
      });
      storage.setItem(
        "mobilework.recentExperts",
        JSON.stringify([
          {
            kind: "expert",
            id: "deleted-expert",
            name: "待删除专家",
            agentId: "deleted-lead",
            packageSource: "my-experts",
            expertSlug: "deleted-expert",
          },
          {
            kind: "expert",
            id: "other-expert",
            name: "其他专家",
            agentId: "other-lead",
            packageSource: "my-experts",
            expertSlug: "other-expert",
          },
          {
            kind: "expert",
            id: "deleted-expert",
            name: "同名预置专家",
            agentId: "preset-lead",
            packageSource: "preset",
            expertSlug: "deleted-expert",
          },
        ]),
      );
      storage.setItem("mobilework.composer.draft", "用户尚未发送的输入");

      clearDeletedMyExpert("deleted-expert", "deleted-lead");

      expect(peekPendingExpertPreset()).toBeNull();
      expect(getDraftActiveLeadAgent()).toBeNull();
      // 「最近召唤」不随删除清理（本机卸载后仍可再召唤）：全部条目原样保留，
      // 不可用项由读取侧 filterAvailableRecentExperts 剔除；slug 撞名的预置条目同样保留。
      expect(getRecentExperts().map((expert) => expert.agentId)).toEqual([
        "deleted-lead",
        "other-lead",
        "preset-lead",
      ]);
      // 会话 lead 也要清：selectedSessionAgent 会回退到它，留着旧会话续聊照样撞未就绪。
      expect(getSessionActiveLeadAgent("workspace-a", "ses_history")).toBeNull();
      expect(getSessionExpertBinding("workspace-a", "ses_history")).toBeNull();
      expect(storage.getItem("mobilework.composer.draft")).toBe("用户尚未发送的输入");
    } finally {
      restore();
    }
  });

  test("keeps unrelated draft selections when another expert is deleted", () => {
    const { restore } = installLocalStorageMock({ dispatchEvent: () => true });
    try {
      const other: PendingExpert = {
        kind: "expert",
        id: "other-expert",
        name: "其他专家",
        agentId: "other-lead",
        packageSource: "my-experts",
        expertSlug: "other-expert",
      };
      setPendingExpertPreset(other);
      setDraftActiveLeadAgent({
        agentId: other.agentId,
        name: other.name,
        kind: other.kind,
        packageSource: other.packageSource,
        slug: other.expertSlug,
        primaryAgentId: other.agentId,
      });

      clearDeletedMyExpert("deleted-expert", "deleted-lead");

      expect(peekPendingExpertPreset()?.expertSlug).toBe("other-expert");
      expect(getDraftActiveLeadAgent()?.slug).toBe("other-expert");
      expect(getRecentExperts().map((expert) => expert.expertSlug)).toEqual(["other-expert"]);
    } finally {
      restore();
    }
  });

  test("consumes a pending preset once and tolerates damaged draft metadata", () => {
    const { restore, storage } = installLocalStorageMock({ dispatchEvent: () => true });
    try {
      const preset: PendingExpert = {
        kind: "expert",
        id: "preset-expert",
        name: "预置专家",
        agentId: "preset-lead",
        packageSource: "preset",
        expertSlug: "preset-expert",
      };
      setPendingExpertPreset(preset);

      // 同 slug 的预置条目不因 my-experts 包删除而消失。
      clearDeletedMyExpert("preset-expert", "preset-lead");
      expect(peekPendingExpertPreset()).toEqual(preset);
      expect(consumePendingExpertPreset()).toEqual(preset);
      expect(peekPendingExpertPreset()).toBeNull();
      expect(consumePendingExpertPreset()).toBeNull();

      storage.setItem("mobilework.pendingExpert", "{");
      storage.setItem("mobilework.recentExperts", "{");
      expect(peekPendingExpertPreset()).toBeNull();
      expect(getRecentExperts()).toEqual([]);
      expect(clearDeletedMyExpert("   ", "any-lead")).toBeUndefined();
    } finally {
      restore();
    }
  });

});
