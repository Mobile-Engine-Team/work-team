import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import {
  installLocalStorageMock,
  type LocalStorageMockHandle,
} from "../../../test/helpers/mock-window";
import {
  abandonAutomationExpertPickIfPicking,
  clearAutomationExpertPickHandoff,
  completeAutomationExpertPick,
  consumeAutomationExpertPickResume,
  expertSummonFromPending,
  peekAutomationExpertPickHandoff,
  stageAutomationExpertPick,
} from "./automation-expert-pick-handoff";
import {
  clearAutomationRecentExperts,
  getAutomationRecentExperts,
} from "./automation-recent-experts";
import type { PendingExpert } from "../experts/expert-handoff";

const expert: PendingExpert = {
  kind: "expert",
  id: "prompt-engineer",
  name: "AI 图像提示词工程师",
  agentId: "prompt-engineer-agent",
  expertSlug: "prompt-engineer",
  assetId: "EXPERT_001",
  prompt: "帮我写提示词",
  packageInstalled: true,
};

let mock: LocalStorageMockHandle;

beforeEach(() => {
  mock = installLocalStorageMock({ dispatchEvent: () => true });
  clearAutomationExpertPickHandoff();
  clearAutomationRecentExperts();
});

afterEach(() => {
  mock.restore();
});

describe("automation-expert-pick-handoff", () => {
  test("stage → complete → consume 恢复草稿并带上 expertSummon", () => {
    stageAutomationExpertPick({ name: "周报", prompt: "写周报" });
    expect(peekAutomationExpertPickHandoff()?.phase).toBe("picking");
    expect(completeAutomationExpertPick(expert)).toBe(true);
    expect(peekAutomationExpertPickHandoff()?.phase).toBe("resume");
    expect(getAutomationRecentExperts().map((item) => item.name)).toEqual(["AI 图像提示词工程师"]);
    const draft = consumeAutomationExpertPickResume();
    expect(draft).toEqual({
      name: "周报",
      prompt: "写周报",
      experts: ["prompt-engineer-agent"],
      expertSummon: {
        id: "prompt-engineer-agent",
        label: "AI 图像提示词工程师",
        kind: "asset",
        prompt: "帮我写提示词",
        assetId: "EXPERT_001",
      },
    });
    expect(consumeAutomationExpertPickResume()).toBeNull();
  });

  test("无 picking 时 complete 返回 false", () => {
    expect(completeAutomationExpertPick(expert)).toBe(false);
  });

  test("abandon 只清 picking，不动 resume", () => {
    stageAutomationExpertPick({ name: "a" });
    abandonAutomationExpertPickIfPicking();
    expect(peekAutomationExpertPickHandoff()).toBeNull();

    stageAutomationExpertPick({ name: "b" });
    expect(completeAutomationExpertPick(expert)).toBe(true);
    abandonAutomationExpertPickIfPicking();
    expect(peekAutomationExpertPickHandoff()?.phase).toBe("resume");
  });

  test("staff 保留为 staff，执行只注入人设不装包", () => {
    expect(expertSummonFromPending({
      kind: "staff",
      id: "digital-employee:1",
      name: "客服",
      agentId: "staff-slug",
      assetId: "1",
      packageSource: "digital-employee",
      packageInstalled: true,
    })).toEqual({
      id: "staff-slug",
      label: "客服",
      kind: "staff",
      assetId: "1",
    });
  });
});
