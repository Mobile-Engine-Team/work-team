import { describe, expect, test } from "bun:test";

import type { PresetVersionRecord } from "../shared/preset-update-check";
import { installSystemSkillCloudUpdateOnUse } from "./system-skill-usage-update";

type Deps = Parameters<typeof installSystemSkillCloudUpdateOnUse>[2];

function makeDeps(overrides: Partial<Deps> = {}) {
  const installs: Array<{ assetId: string; root: string; skillId: string; version: string }> = [];
  const writes: Array<{ assetId: string; record: PresetVersionRecord }> = [];
  return {
    installs,
    writes,
    deps: {
      listSkills: async () => [{ id: "mobilework-skill-creator", version: "1.0.0" }],
      readAssetMapping: async () => ({
        environment: "prod",
        mapping: { "mobilework-skill-creator": "A1" },
      }),
      readRecords: async () => ({}) as Record<string, PresetVersionRecord>,
      writeRecord: async (assetId: string, record: PresetVersionRecord) => {
        writes.push({ assetId, record });
      },
      fetchRemoteVersion: async () => "2.0.0",
      install: async (assetId: string, root: string, skillId: string, version: string) => {
        installs.push({ assetId, root, skillId, version });
      },
      ...overrides,
    } satisfies Deps,
  };
}

describe("installSystemSkillCloudUpdateOnUse", () => {
  test("assetId 未登记 → no-op（不安装）", async () => {
    const { deps, installs } = makeDeps({
      readAssetMapping: async () => ({ environment: "prod", mapping: {} }),
    });
    const result = await installSystemSkillCloudUpdateOnUse("mobilework-skill-creator", "/ws", deps);
    expect(result).toEqual({ updated: false });
    expect(installs).toEqual([]);
  });

  test("命中更新 → 安装并写记录（复用 checkPresetUpdates 判定）", async () => {
    const { deps, installs, writes } = makeDeps();
    const result = await installSystemSkillCloudUpdateOnUse("mobilework-skill-creator", "/ws", deps);
    expect(result).toEqual({ updated: true });
    expect(installs).toEqual([
      { assetId: "A1", root: "/ws", skillId: "mobilework-skill-creator", version: "2.0.0" },
    ]);
    expect(writes.length).toBe(1);
    expect(writes[0]?.assetId).toBe("A1");
    expect(writes[0]?.record.version).toBe("2.0.0");
  });

  test("无更新（本地已是最新）→ no-op", async () => {
    const { deps, installs } = makeDeps({
      fetchRemoteVersion: async () => "2.0.0",
      readRecords: async () => ({ A1: { version: "2.0.0", checkedAt: 1, failCount: 0 } }),
    });
    const result = await installSystemSkillCloudUpdateOnUse("mobilework-skill-creator", "/ws", deps);
    expect(result).toEqual({ updated: false });
    expect(installs).toEqual([]);
  });

  test("安装失败 → no-op（fail-open）", async () => {
    const { deps } = makeDeps({
      install: async () => {
        throw new Error("install failed");
      },
    });
    const result = await installSystemSkillCloudUpdateOnUse("mobilework-skill-creator", "/ws", deps);
    expect(result).toEqual({ updated: false });
  });

  test("空 workspaceRoot → no-op", async () => {
    const { deps, installs } = makeDeps();
    const result = await installSystemSkillCloudUpdateOnUse("mobilework-skill-creator", "", deps);
    expect(result).toEqual({ updated: false });
    expect(installs).toEqual([]);
  });

  test("清单缺该技能版本 → no-op", async () => {
    const { deps, installs } = makeDeps({ listSkills: async () => [] });
    const result = await installSystemSkillCloudUpdateOnUse("mobilework-skill-creator", "/ws", deps);
    expect(result).toEqual({ updated: false });
    expect(installs).toEqual([]);
  });
});
