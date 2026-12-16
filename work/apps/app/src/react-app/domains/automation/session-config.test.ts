import { describe, expect, test } from "bun:test";

import { expertPresetFromJob } from "./session-config";

describe("自动化任务专家回显", () => {
  test("资产专家：映射成会话 pending 专家，保留 prompt / assetId / 版本", () => {
    expect(
      expertPresetFromJob({
        expertSummon: {
          id: "asset-expert",
          label: "文档生成专家",
          kind: "asset",
          prompt: "你负责写文档",
          assetId: "asset-1",
          packageVersion: "1.2.0",
        },
      }),
    ).toEqual({
      kind: "expert",
      id: "asset-expert",
      name: "文档生成专家",
      agentId: "asset-expert",
      prompt: "你负责写文档",
      assetId: "asset-1",
      version: "1.2.0",
    });
  });

  test("专家团映射成 team", () => {
    const preset = expertPresetFromJob({
      expertSummon: { id: "team-1", label: "写作团", kind: "team" },
    });
    expect(preset?.kind).toBe("team");
    expect(preset?.agentId).toBe("team-1");
  });

  test("只有 experts[0] 时按单专家处理，名称回退到 id", () => {
    expect(expertPresetFromJob({ experts: ["legacy-expert"] })).toEqual({
      kind: "expert",
      id: "legacy-expert",
      name: "legacy-expert",
      agentId: "legacy-expert",
    });
  });

  test("没有专家时返回 null", () => {
    expect(expertPresetFromJob(null)).toBeNull();
    expect(expertPresetFromJob({})).toBeNull();
    expect(expertPresetFromJob({ experts: [] })).toBeNull();
  });
});
