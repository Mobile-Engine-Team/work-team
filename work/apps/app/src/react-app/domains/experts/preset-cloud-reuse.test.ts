import { describe, expect, test } from "bun:test";

import type { PendingExpert } from "@/react-app/domains/experts/expert-handoff";
import { pendingExpertSelectionKey } from "@/react-app/shell/pending-expert-preparation";

import { reuseCloudInstalledPreset } from "./preset-cloud-reuse";
import type { PresetVersionRecord } from "../shared/preset-update-check";

const ASSET_ID = "TEST_0000001";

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

function record(version: string, extra?: Partial<PresetVersionRecord>): PresetVersionRecord {
  return { version, checkedAt: 1_000, failCount: 0, ...extra };
}

function deps(
  records: Record<string, PresetVersionRecord>,
  inspected?: { ok: boolean; installed: boolean; primaryAgentId?: string } | null,
) {
  const calls: Array<{ assetId: string; packageVersion: string }> = [];
  return {
    calls,
    readRecords: async () => records,
    inspect: async (input: { assetId: string; packageVersion: string }) => {
      calls.push(input);
      if (inspected === null) throw new Error("inspect failed");
      return inspected ?? { ok: true, installed: true, primaryAgentId: "cloud-mindmap-lead" };
    },
  };
}

describe("reuseCloudInstalledPreset → 状态 C 路由（PRD §6.3）", () => {
  test("命中：record>manifest 且 inspect installed → 重写 pending 并返回云包主 agent", async () => {
    const d = deps({ [ASSET_ID]: record("1.3.0") }, { ok: true, installed: true, primaryAgentId: "cloud-mindmap-lead" });
    const result = await reuseCloudInstalledPreset(presetPending(), d);
    expect(result).toEqual({
      reused: true,
      pending: presetPending({ packageInstalled: true, agentId: "cloud-mindmap-lead" }),
      primaryAgentId: "cloud-mindmap-lead",
    });
    expect(d.calls).toEqual([{ assetId: ASSET_ID, packageVersion: "1.3.0" }]);
  });

  test("重写后 selectionKey 变化：旧 preparation 不复用（PRD §12）", async () => {
    const original = presetPending();
    const d = deps({ [ASSET_ID]: record("1.3.0") });
    const result = await reuseCloudInstalledPreset(original, d);
    if (!result.reused) throw new Error("expected reuse");
    expect(pendingExpertSelectionKey(result.pending)).not.toBe(pendingExpertSelectionKey(original));
  });

  test("无 assetId（env 映射缺失）→ 不读记录不 inspect，走内置包", async () => {
    const d = deps({ [ASSET_ID]: record("1.3.0") });
    const result = await reuseCloudInstalledPreset(presetPending({ assetId: undefined }), d);
    expect(result).toEqual({ reused: false });
    expect(d.calls).toEqual([]);
  });

  test("无 version（存量召唤未透传）→ 不读记录不 inspect", async () => {
    const d = deps({ [ASSET_ID]: record("1.3.0") });
    const result = await reuseCloudInstalledPreset(presetPending({ version: undefined }), d);
    expect(result).toEqual({ reused: false });
    expect(d.calls).toEqual([]);
  });

  test("packageInstalled（云包/资产召唤路径）→ 直接短路", async () => {
    const d = deps({ [ASSET_ID]: record("1.3.0") });
    const result = await reuseCloudInstalledPreset(presetPending({ packageInstalled: true }), d);
    expect(result).toEqual({ reused: false });
    expect(d.calls).toEqual([]);
  });

  test("record 缺失 / record ≤ manifest（相等或更低）→ 状态 A，不 inspect", async () => {
    const cases: Array<Record<string, PresetVersionRecord>> = [
      {},
      { [ASSET_ID]: record("1.0.0") },
      { [ASSET_ID]: record("0.9.9") },
      { [ASSET_ID]: record("1.0.0-alpha") },
    ];
    for (const records of cases) {
      const d = deps(records);
      const result = await reuseCloudInstalledPreset(presetPending(), d);
      expect(result).toEqual({ reused: false });
      expect(d.calls).toEqual([]);
    }
  });

  test("record.version 为空串（检查过但从未装云包）→ 状态 A", async () => {
    const d = deps({ [ASSET_ID]: record("", { failCount: 2 }) });
    expect(await reuseCloudInstalledPreset(presetPending(), d)).toEqual({ reused: false });
    expect(d.calls).toEqual([]);
  });

  test("inspect 未命中（ok:false / installed:false / 无 primaryAgentId）→ 回落内置包", async () => {
    for (const inspected of [
      { ok: false, installed: false },
      { ok: true, installed: false },
      { ok: true, installed: true, primaryAgentId: "  " },
    ]) {
      const d = deps({ [ASSET_ID]: record("1.3.0") }, inspected);
      expect(await reuseCloudInstalledPreset(presetPending(), d)).toEqual({ reused: false });
    }
  });

  test("inspect 抛错 / readRecords 抛错 → fail-open 回落内置包", async () => {
    const throwInspect = {
      readRecords: async () => ({ [ASSET_ID]: record("1.3.0") }),
      inspect: async () => {
        throw new Error("ipc down");
      },
    };
    expect(await reuseCloudInstalledPreset(presetPending(), throwInspect)).toEqual({ reused: false });

    const throwRead = {
      readRecords: async () => {
        throw new Error("ipc down");
      },
      inspect: async () => ({ ok: true, installed: true, primaryAgentId: "cloud-lead" }),
    };
    expect(await reuseCloudInstalledPreset(presetPending(), throwRead)).toEqual({ reused: false });
  });

  test("版本比较走 semver：1.10.0 > 1.9.0（不是字典序）", async () => {
    const d = deps({ [ASSET_ID]: record("1.10.0") });
    const result = await reuseCloudInstalledPreset(presetPending(), d);
    expect(result.reused).toBe(true);
  });
});
