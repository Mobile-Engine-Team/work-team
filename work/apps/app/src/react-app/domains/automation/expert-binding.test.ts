import { describe, expect, test } from "bun:test";

import type { ExpertCatalogEntryView } from "../auth/mobilework-client";
import { automationExpertBindingFromCatalog } from "./expert-binding";

const entry = (overrides: Partial<ExpertCatalogEntryView>): ExpertCatalogEntryView => ({
  id: "preset:demo",
  kind: "preset",
  slug: "demo-expert",
  packageType: "expert",
  name: "演示专家",
  primaryAgentId: "demo-agent",
  agentIds: ["demo-agent"],
  subagentIds: [],
  memberCount: 1,
  skillIds: [],
  installedAt: "",
  updatedAt: "",
  ...overrides,
});

describe("自动化任务专家绑定身份", () => {
  test("按 primaryAgentId 命中目录条目", () => {
    expect(
      automationExpertBindingFromCatalog(
        { id: "demo-agent", label: "演示专家（任务）", kind: "asset" },
        [entry({ packageRevision: "rev-1" })],
      ),
    ).toEqual({
      kind: "expert",
      slug: "demo-expert",
      primaryAgentId: "demo-agent",
      displayName: "演示专家（任务）",
      revision: "rev-1",
    });
  });

  test("按 assetId 命中，专家团返回 team", () => {
    const team = entry({
      id: "preset:demo-team",
      slug: "demo-team",
      packageType: "team",
      name: "演示专家团",
      primaryAgentId: "team-lead",
      assetId: "EXPERT_0000105",
    });
    expect(
      automationExpertBindingFromCatalog(
        { id: "unknown", kind: "team", assetId: "EXPERT_0000105" },
        [team],
      ),
    ).toEqual({
      kind: "team",
      slug: "demo-team",
      primaryAgentId: "team-lead",
      displayName: "演示专家团",
      revision: "",
    });
  });

  test("数智员工不绑定", () => {
    expect(
      automationExpertBindingFromCatalog({ id: "staff-1", kind: "staff" }, [entry({})]),
    ).toBeNull();
  });

  test("目录里查不到、或没有专家时返回 null", () => {
    expect(automationExpertBindingFromCatalog({ id: "missing", kind: "asset" }, [])).toBeNull();
    expect(automationExpertBindingFromCatalog(undefined, [entry({})])).toBeNull();
  });
});
