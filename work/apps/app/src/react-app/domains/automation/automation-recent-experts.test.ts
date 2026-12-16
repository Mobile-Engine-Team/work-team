import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import {
  installLocalStorageMock,
  type LocalStorageMockHandle,
} from "../../../test/helpers/mock-window";
import {
  clearAutomationRecentExperts,
  getAutomationRecentExperts,
  pushAutomationRecentExpert,
} from "./automation-recent-experts";
import { getRecentExperts, pushRecentExpert, type PendingExpert } from "../experts/expert-handoff";

const docExpert: PendingExpert = {
  kind: "expert",
  id: "document-generation-expert",
  name: "文档生成专家",
  agentId: "document-generation-expert",
  expertSlug: "document-generation-expert",
  assetId: "EXPERT_DOC",
  packageInstalled: true,
};

let mock: LocalStorageMockHandle;

beforeEach(() => {
  mock = installLocalStorageMock({ dispatchEvent: () => true });
  clearAutomationRecentExperts();
});

afterEach(() => {
  mock.restore();
});

describe("automation-recent-experts", () => {
  test("写入自动化最近召唤不污染会话侧 MRU", () => {
    pushRecentExpert({
      kind: "expert",
      id: "session-only",
      name: "会话专家",
      agentId: "session-only",
      expertSlug: "session-only",
    });
    pushAutomationRecentExpert(docExpert);
    expect(getAutomationRecentExperts().map((item) => item.name)).toEqual(["文档生成专家"]);
    expect(getRecentExperts().map((item) => item.name)).toEqual(["会话专家"]);
  });

  test("同一专家去重并置顶", () => {
    pushAutomationRecentExpert(docExpert);
    pushAutomationRecentExpert({
      ...docExpert,
      id: "EXPERT_DOC",
      assetId: "EXPERT_DOC",
    });
    expect(getAutomationRecentExperts()).toHaveLength(1);
    expect(getAutomationRecentExperts()[0]?.id).toBe("EXPERT_DOC");
  });
});
