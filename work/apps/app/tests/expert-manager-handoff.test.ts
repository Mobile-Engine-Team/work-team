import { describe, expect, test } from "bun:test";

import {
  buildExpertManagerEditPrompt,
  formatExpertManagerDraft,
  MOBILEWORK_EXPERT_MANAGER_SKILL_ID,
  peekPendingExpertManagerDraft,
  stageExpertManagerHandoff,
  type PendingExpertManagerDraft,
} from "../src/react-app/domains/experts/expert-manager-handoff";
import {
  consumePendingManagerComposerHandoff,
  peekPendingManagerComposerHandoff,
} from "../src/react-app/domains/experts/manager-composer-handoff";

import { installLocalStorageMock } from "../src/test/helpers/mock-window";


function customEventDetail(events: Event[], type: string): unknown {
  const event = events.find((candidate) => candidate.type === type);
  if (!(event instanceof CustomEvent)) return undefined;
  return event.detail;
}

describe("expert manager handoff", () => {
  test("builds a WorkBuddy-style edit prompt for an expert", () => {
    expect(buildExpertManagerEditPrompt("expert", "finance-data-team")).toBe(
      "帮我修改专家：[finance-data-team]，增加/优化[请补充你希望新增/优化的技能或知识领域等]方面的能力",
    );
  });

  test("builds a WorkBuddy-style edit prompt for a team", () => {
    expect(buildExpertManagerEditPrompt("team", "a-share-research-team")).toBe(
      "帮我修改专家团：[a-share-research-team]，增加/优化[请补充你希望新增/优化的技能或知识领域等]方面的能力",
    );
  });

  test("formats expert manager drafts with the skill chip marker", () => {
    const draft: PendingExpertManagerDraft = {
      kind: "expert",
      skillId: MOBILEWORK_EXPERT_MANAGER_SKILL_ID,
      prompt: buildExpertManagerEditPrompt("expert", "finance-data-team"),
    };

    expect(formatExpertManagerDraft(draft)).toBe(
      "[skill mobilework-expert-manager] 帮我修改专家：[finance-data-team]，增加/优化[请补充你希望新增/优化的技能或知识领域等]方面的能力",
    );
  });

  test("stages the matching skill template for all create and edit entries", () => {
    const { restore } = installLocalStorageMock({
      dispatchEvent: () => true,
    });
    try {
      const cases = [
        {
          stage: () => stageExpertManagerHandoff("workspace-1", "expert", undefined, "request-1"),
          expected:
            "[skill mobilework-expert-manager] 帮我创建一个 XXX 专家，擅长 XXXXX。我的经验是：[请补充你的行业背景、相关经验]",
        },
        {
          stage: () => stageExpertManagerHandoff("workspace-1", "team", undefined, "request-2"),
          expected:
            "[skill mobilework-expert-manager] 帮我创建一个 XXX 专家团，用于 XXXXX。团队成员和流程是：[请补充角色分工、SOP、资料来源]",
        },
        {
          stage: () => stageExpertManagerHandoff(
            "workspace-1",
            "expert",
            { action: "edit", id: "expert-1" },
            "request-3",
          ),
          expected:
            "[skill mobilework-expert-manager] 帮我修改专家：[expert-1]，增加/优化[请补充你希望新增/优化的技能或知识领域等]方面的能力",
        },
        {
          stage: () => stageExpertManagerHandoff(
            "workspace-1",
            "team",
            { action: "edit", id: "team-1" },
            "request-4",
          ),
          expected:
            "[skill mobilework-expert-manager] 帮我修改专家团：[team-1]，增加/优化[请补充你希望新增/优化的技能或知识领域等]方面的能力",
        },
      ];

      for (const testCase of cases) {
        testCase.stage();
        const draft = peekPendingExpertManagerDraft();
        if (!draft) throw new Error("missing manager draft");
        expect(formatExpertManagerDraft(draft)).toBe(testCase.expected);
      }
    } finally {
      restore();
    }
  });

  test("consumes a staged manager handoff once by request id", () => {
    const { restore, storage } = installLocalStorageMock({
      dispatchEvent: (event: Event) => {
        void 0;
        return true;
      },
    });
    try {
      stageExpertManagerHandoff("workspace-1", "expert", undefined, "request-1");

      expect(consumePendingManagerComposerHandoff("request-1")).toEqual({
        requestId: "request-1",
        workspaceId: "workspace-1",
        action: "create-expert",
        skillId: MOBILEWORK_EXPERT_MANAGER_SKILL_ID,
        prompt: "帮我创建一个 XXX 专家，擅长 XXXXX。我的经验是：[请补充你的行业背景、相关经验]",
      });
      expect(consumePendingManagerComposerHandoff("request-1")).toBeNull();
      expect(storage.getItem("mobilework.pendingExpertManagerDraft")).toBeNull();
      expect(storage.getItem("mobilework.pendingManagerComposerHandoff")).toBeNull();
    } finally {
      restore();
    }
  });

  test("ignores a malformed stored manager draft", () => {
    const { restore, storage } = installLocalStorageMock({
      dispatchEvent: (event: Event) => {
        void 0;
        return true;
      },
    });
    try {
      storage.setItem("mobilework.pendingExpertManagerDraft", "{");

      expect(peekPendingExpertManagerDraft()).toBeNull();
      expect(peekPendingManagerComposerHandoff()).toBeNull();
    } finally {
      restore();
    }
  });

  test("clears previous expert selection when preparing a manager draft", () => {
    const events: Event[] = [];
    const { restore, storage } = installLocalStorageMock({
      dispatchEvent: (event: Event) => {
        events.push(event);
        return true;
      },
    });
    try {
      storage.setItem("mobilework.pendingExpert", JSON.stringify({ kind: "team", agentId: "stock-lead" }));
      storage.setItem(
        "mobilework.activeLeadAgent",
        JSON.stringify({ agentId: "stock-lead", kind: "team", name: "A股研究团队" }),
      );

      stageExpertManagerHandoff("workspace-1", "expert", undefined, "request-1");

      expect(storage.getItem("mobilework.pendingExpert")).toBeNull();
      expect(storage.getItem("mobilework.activeLeadAgent")).toBeNull();
      expect(customEventDetail(events, "mobilework:expert-selected")).toBeNull();
      expect(customEventDetail(events, "mobilework:active-lead-agent")).toBeNull();

      const rawDraft = storage.getItem("mobilework.pendingManagerComposerHandoff");
      if (!rawDraft) throw new Error("missing manager draft");
      expect(JSON.parse(rawDraft)).toEqual({
        requestId: "request-1",
        workspaceId: "workspace-1",
        action: "create-expert",
        skillId: MOBILEWORK_EXPERT_MANAGER_SKILL_ID,
        prompt: "帮我创建一个 XXX 专家，擅长 XXXXX。我的经验是：[请补充你的行业背景、相关经验]",
      });
    } finally {
      restore();
    }
  });
});
