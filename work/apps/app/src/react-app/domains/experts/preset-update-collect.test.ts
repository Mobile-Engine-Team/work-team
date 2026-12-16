import { describe, expect, test } from "bun:test";

import type { ActiveLeadAgent, PendingExpert } from "@/react-app/domains/experts/expert-handoff";

import { collectPresetUpdateAssets } from "./preset-update-collect";

const ASSET_ID = "TEST_0000001";
const SKILL_ASSET_ID = "TEST_0000042";

function presetPending(extra?: Partial<PendingExpert>): PendingExpert {
  return {
    kind: "expert",
    id: "mindmap-generation",
    name: "脑图生成",
    agentId: "mindmap-lead",
    expertSlug: "mindmap-generation",
    packageSource: "preset",
    assetId: ASSET_ID,
    version: "1.0.0",
    ...extra,
  };
}

function draftLead(extra?: Partial<ActiveLeadAgent>): ActiveLeadAgent {
  return {
    agentId: "mindmap-lead",
    name: "脑图生成",
    kind: "expert",
    packageSource: "preset",
    slug: "mindmap-generation",
    primaryAgentId: "mindmap-lead",
    assetId: ASSET_ID,
    version: "1.0.0",
    scope: { kind: "draft" },
    ...extra,
  };
}

function deps(overrides?: {
  pending?: PendingExpert | null;
  lead?: ActiveLeadAgent | null;
  skills?: Array<{ id: string; version?: string }>;
  mapping?: Record<string, string>;
}) {
  return {
    peekPending: () => overrides?.pending === undefined ? null : overrides.pending,
    readDraftLead: () => overrides?.lead === undefined ? null : overrides.lead,
    listPresetSkills: async () =>
      overrides?.skills ?? [{ id: "web-design-layout", version: "1.2.0" }],
    readAssetMapping: async () => ({
      environment: "prod",
      mapping: overrides?.mapping ?? { "web-design-layout": SKILL_ASSET_ID },
    }),
  };
}

describe("collectPresetUpdateAssets → 收集本次发送引用的内置资源（PRD §2 步骤①）", () => {
  test("pending 有 assetId+version → 产出专家条目（pending 优先于 lead）", async () => {
    const d = deps({ pending: presetPending(), lead: draftLead({ assetId: "OTHER" }) });
    const assets = await collectPresetUpdateAssets({ draftText: "" }, d);
    expect(assets).toEqual([{ assetId: ASSET_ID, manifestVersion: "1.0.0" }]);
  });

  test("pending 无身份（云目录召唤不写 assetId/version）→ 回落 draft lead", async () => {
    const d = deps({
      pending: presetPending({ assetId: undefined, version: undefined }),
      lead: draftLead(),
    });
    const assets = await collectPresetUpdateAssets({ draftText: "" }, d);
    expect(assets).toEqual([{ assetId: ASSET_ID, manifestVersion: "1.0.0" }]);
  });

  test("pending 是 seedance 视频模式 → 跳过，回落 draft lead", async () => {
    const d = deps({
      pending: presetPending({ videoMode: "seedance" }),
      lead: draftLead(),
    });
    const assets = await collectPresetUpdateAssets({ draftText: "" }, d);
    expect(assets).toEqual([{ assetId: ASSET_ID, manifestVersion: "1.0.0" }]);
  });

  test("pending/lead 都无身份且草稿无技能标记 → 空数组（零网络零比对，§3.5）", async () => {
    let mappingCalls = 0;
    let skillsCalls = 0;
    const d = {
      peekPending: () => presetPending({ assetId: undefined, version: undefined }),
      readDraftLead: () => draftLead({ assetId: undefined, version: undefined }),
      listPresetSkills: async () => {
        skillsCalls += 1;
        return [];
      },
      readAssetMapping: async () => {
        mappingCalls += 1;
        return { environment: null, mapping: {} };
      },
    };
    const assets = await collectPresetUpdateAssets({ draftText: "普通文本，没有技能标记" }, d);
    expect(assets).toEqual([]);
    expect(mappingCalls).toBe(0);
    expect(skillsCalls).toBe(0);
  });

  test("草稿技能标记：manifest version + 环境映射 assetId 齐备才纳入", async () => {
    const d = deps({
      skills: [
        { id: "web-design-layout", version: "1.2.0" },
        { id: "email-official", version: "1.0.0" },
        { id: "mindmap", version: "" }, // manifest 无 version
      ],
      mapping: {
        "web-design-layout": SKILL_ASSET_ID,
        "email-official": "", // 映射缺失
        mindmap: "TEST_0000043",
      },
    });
    const assets = await collectPresetUpdateAssets(
      { draftText: "[skill web-design-layout] [skill email-official] [skill mindmap]" },
      d,
    );
    expect(assets).toEqual([
      { assetId: SKILL_ASSET_ID, manifestVersion: "1.2.0", skillId: "web-design-layout" },
    ]);
  });

  test("重复技能标记去重（同一次发送重复引用同一资源）", async () => {
    const d = deps();
    const assets = await collectPresetUpdateAssets(
      { draftText: "[skill web-design-layout] … [skill web-design-layout]" },
      d,
    );
    expect(assets).toEqual([
      { assetId: SKILL_ASSET_ID, manifestVersion: "1.2.0", skillId: "web-design-layout" },
    ]);
  });

  test("pending 专家 + 草稿技能 → 两条（专家条目无 skillId）", async () => {
    const d = deps({ pending: presetPending() });
    const assets = await collectPresetUpdateAssets(
      { draftText: "[skill web-design-layout]" },
      d,
    );
    expect(assets).toEqual([
      { assetId: ASSET_ID, manifestVersion: "1.0.0" },
      { assetId: SKILL_ASSET_ID, manifestVersion: "1.2.0", skillId: "web-design-layout" },
    ]);
  });

  test("listPresetSkills / readAssetMapping 抛错 → fail-open 跳过技能（不影响专家条目）", async () => {
    const d = {
      peekPending: () => presetPending(),
      readDraftLead: () => null,
      listPresetSkills: async () => {
        throw new Error("ipc down");
      },
      readAssetMapping: async () => {
        throw new Error("ipc down");
      },
    };
    const assets = await collectPresetUpdateAssets(
      { draftText: "[skill web-design-layout]" },
      d,
    );
    expect(assets).toEqual([{ assetId: ASSET_ID, manifestVersion: "1.0.0" }]);
  });
});
