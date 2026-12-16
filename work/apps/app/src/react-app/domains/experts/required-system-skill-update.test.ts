import { describe, expect, test } from "bun:test";

import type { PresetUpdateCheckResult, PresetVersionRecord } from "../shared/preset-update-check";
import { MOBILEWORK_KNOWLEDGE_SKILL_ID } from "../shared/skill-id-aliases";
import {
  deriveRequiredSystemSkillUpdateIds,
  reconcileRequiredSystemSkillUpdates,
} from "./required-system-skill-update";

const noUpdate: PresetUpdateCheckResult = { status: "no-update" };

function makeDeps(overrides: Partial<Parameters<typeof reconcileRequiredSystemSkillUpdates>[0]> = {}) {
  const downloads: Array<{ assetId: string; version: string }> = [];
  const marks: Array<{ skillId: string; assetId: string; version: string }> = [];
  const writes: Array<{ assetId: string; record: PresetVersionRecord }> = [];
  return {
    downloads,
    marks,
    writes,
    deps: {
      listSkills: async () => [
        { id: MOBILEWORK_KNOWLEDGE_SKILL_ID, version: "1.0.0", internal: true, requiredAtStartup: true },
        { id: "mindmap", version: "1.0.0", internal: true, requiredAtStartup: true },
        { id: "wiki-query", version: "1.0.0", internal: true, requiredAtStartup: true },
        { id: "public-skill", version: "1.0.0" },
      ],
      readAssetMapping: async () => ({ environment: "prod", mapping: { mindmap: "A1" } }),
      readRecords: async () => ({}) as Record<string, PresetVersionRecord>,
      writeRecord: async (assetId: string, record: PresetVersionRecord) => {
        writes.push({ assetId, record });
      },
      fetchRemoteVersion: async () => "1.5.0",
      downloadPackage: async (assetId: string, version: string) => {
        downloads.push({ assetId, version });
      },
      markPendingApply: async (input: { skillId: string; assetId: string; version: string }) => {
        marks.push(input);
      },
      ...overrides,
    },
  };
}

describe("deriveRequiredSystemSkillUpdateIds", () => {
  test("取 internal && requiredAtStartup，去掉知识百科（组 A 豁免）", () => {
    const ids = deriveRequiredSystemSkillUpdateIds([
      { id: MOBILEWORK_KNOWLEDGE_SKILL_ID, internal: true, requiredAtStartup: true },
      { id: "mindmap", internal: true, requiredAtStartup: true },
      { id: "wiki-query", requiredAtStartup: true }, // 非 internal
      { id: "public-skill" },
      { id: "internal-only", internal: true }, // 非 requiredAtStartup
    ]);
    expect(ids).toEqual(["mindmap"]);
  });
});

describe("reconcileRequiredSystemSkillUpdates", () => {
  test("组 C 全部 assetId 为空 → 不发起检查（零网络）", async () => {
    let checkCalls = 0;
    const { deps } = makeDeps({
      readAssetMapping: async () => ({ environment: "prod", mapping: {} }),
      checkUpdates: async () => {
        checkCalls += 1;
        return noUpdate;
      },
    });
    await reconcileRequiredSystemSkillUpdates(deps);
    expect(checkCalls).toBe(0);
  });

  test("命中更新 → 下载进缓存并标记待应用", async () => {
    const { deps, downloads, marks } = makeDeps({
      checkUpdates: async () => ({
        status: "update-available",
        updates: [{ assetId: "A1", localVersion: "1.0.0", latestVersion: "1.5.0" }],
      }),
    });
    const result = await reconcileRequiredSystemSkillUpdates(deps);
    expect(result.pending).toEqual(["mindmap"]);
    expect(result.failed).toEqual([]);
    expect(downloads).toEqual([{ assetId: "A1", version: "1.5.0" }]);
    expect(marks).toEqual([{ skillId: "mindmap", assetId: "A1", version: "1.5.0" }]);
  });

  test("无更新 → 不下载不标记", async () => {
    const { deps, downloads, marks } = makeDeps({ checkUpdates: async () => noUpdate });
    const result = await reconcileRequiredSystemSkillUpdates(deps);
    expect(result).toEqual({ updates: [], pending: [], failed: [] });
    expect(downloads).toEqual([]);
    expect(marks).toEqual([]);
  });

  test("下载失败 → 记 failed、不标记（fail-open）", async () => {
    const { deps, marks } = makeDeps({
      checkUpdates: async () => ({
        status: "update-available",
        updates: [{ assetId: "A1", localVersion: "1.0.0", latestVersion: "1.5.0" }],
      }),
      downloadPackage: async () => {
        throw new Error("network down");
      },
    });
    const result = await reconcileRequiredSystemSkillUpdates(deps);
    expect(result.pending).toEqual([]);
    expect(result.failed).toEqual(["mindmap"]);
    expect(marks).toEqual([]);
  });

  test("清单读取失败 → 空结果不抛", async () => {
    const { deps } = makeDeps({
      listSkills: async () => {
        throw new Error("ipc down");
      },
    });
    await expect(reconcileRequiredSystemSkillUpdates(deps)).resolves.toEqual({
      updates: [],
      pending: [],
      failed: [],
    });
  });
});
