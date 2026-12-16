import { describe, expect, test } from "bun:test";

import { EngineReloadCancelledError } from "@/react-app/kernel/engine-reload-cancelled";
import { t } from "@/i18n";
import type { ActiveLeadAgent, PendingExpert } from "@/react-app/domains/experts/expert-handoff";
import type { AssetExpertSummonInput, AssetExpertSummonDependencies } from "./asset-expert-summon";
import type { PresetUpdate } from "../shared/preset-update-check";

import { runPresetUpdates } from "./preset-update-run";

const ASSET_ID = "TEST_0000001";
const SKILL_ASSET_ID = "TEST_0000042";

function update(assetId: string, latestVersion = "1.3.0"): PresetUpdate {
  return { assetId, localVersion: "1.0.0", latestVersion };
}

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

type SummonCall = {
  assetId: string;
  packageVersion: string;
  workspaceRoot: string;
  assetName?: string;
};

type SkillInstallCall = {
  assetId: string;
  workspaceRoot: string;
  skillId: string;
  options?: { version?: string; overwrite?: boolean };
};

function harness(overrides?: {
  summonImpl?: (input: SummonCall) => Promise<{ primaryAgentId: string; reused: boolean }>;
  registerMetaImpl?: (meta: {
    agentId: string;
    assetId: string;
    assetName: string;
    kind: "expert" | "group";
    memberIds?: string[];
  }) => Promise<unknown>;
}) {
  const summonCalls: SummonCall[] = [];
  const skillCalls: SkillInstallCall[] = [];
  const records: Array<{ assetId: string; record: { version: string; checkedAt: number; failCount: number } }> = [];
  const pendingWrites: PendingExpert[] = [];
  const leadWrites: Array<Omit<ActiveLeadAgent, "scope">> = [];
  const agentUpdates: string[] = [];
  const progressDescriptions: Array<string | null> = [];
  const sleeps: number[] = [];
  const registerMetaCalls: Array<{
    agentId: string;
    assetId: string;
    assetName: string;
    kind: "expert" | "group";
    memberIds?: string[];
  }> = [];

  const deps = {
    summon: async (input: AssetExpertSummonInput) => {
      const { assetId, packageVersion, workspaceRoot, assetName, onProgress } = input;
      summonCalls.push({ assetId, packageVersion, workspaceRoot, ...(assetName ? { assetName } : {}) });
      const impl = overrides?.summonImpl;
      if (impl) return await impl({ assetId, packageVersion, workspaceRoot, assetName });
      onProgress?.({ phase: "downloading", label: "", loaded: 100, total: 200 });
      onProgress?.({ phase: "installing", label: "" });
      return { primaryAgentId: "cloud-mindmap-lead", reused: false };
    },
    summonDeps: {} as AssetExpertSummonDependencies,
    installSkill: async (
      assetId: string,
      workspaceRoot: string,
      skill: { id: string },
      _onProgress?: unknown,
      options?: { version?: string; overwrite?: boolean },
    ) => {
      skillCalls.push({ assetId, workspaceRoot, skillId: skill.id, options });
      return skill.id;
    },
    writeRecord: async (assetId: string, record: { version: string; checkedAt: number; failCount: number }) => {
      records.push({ assetId, record });
    },
    registerMeta: async (meta: {
      agentId: string;
      assetId: string;
      assetName: string;
      kind: "expert" | "group";
      memberIds?: string[];
    }) => {
      registerMetaCalls.push(meta);
      if (overrides?.registerMetaImpl) return overrides.registerMetaImpl(meta);
    },
    setPending: (preset: PendingExpert) => pendingWrites.push(preset),
    setDraftLead: (lead: Omit<ActiveLeadAgent, "scope">) => leadWrites.push(lead),
    onAgentUpdated: (agentId: string) => agentUpdates.push(agentId),
    now: () => 12_345,
    sleepFn: async (ms: number) => {
      sleeps.push(ms);
    },
  };
  const onProgress = (description: string | null) => progressDescriptions.push(description);
  return { deps, onProgress, summonCalls, skillCalls, records, pendingWrites, leadWrites, agentUpdates, progressDescriptions, sleeps, registerMetaCalls };
}

describe("runPresetUpdates → updating-resources 执行器（PRD §5/§6.2/§6.4）", () => {
  test("pending 在：summon 成功 → 重写 pending + 写版本记录", async () => {
    const h = harness();
    const outcome = await runPresetUpdates(
      {
        updates: [update(ASSET_ID)],
        collected: [{ assetId: ASSET_ID, manifestVersion: "1.0.0" }],
        pending: presetPending(),
        draftLead: null,
        workspaceRoot: "D:/ws",
        onProgress: h.onProgress,
      },
      h.deps,
    );
    expect(outcome).toEqual({ updated: [ASSET_ID], failed: [] });
    expect(h.summonCalls).toEqual([
      { assetId: ASSET_ID, packageVersion: "1.3.0", workspaceRoot: "D:/ws", assetName: "脑图生成" },
    ]);
    expect(h.pendingWrites).toEqual([
      presetPending({ packageInstalled: true, agentId: "cloud-mindmap-lead" }),
    ]);
    expect(h.leadWrites).toEqual([]);
    expect(h.agentUpdates).toEqual([]);
    expect(h.records).toEqual([
      { assetId: ASSET_ID, record: { version: "1.3.0", checkedAt: 12_345, failCount: 0 } },
    ]);
    // 下载安装完成即注册上报身份；专家无 memberIds。
    expect(h.registerMetaCalls).toEqual([
      { agentId: "cloud-mindmap-lead", assetId: ASSET_ID, assetName: "脑图生成", kind: "expert" },
    ]);
  });

  test("专家团（kind=team）：注册 kind=group 并携带静态成员 memberIds", async () => {
    const h = harness();
    const outcome = await runPresetUpdates(
      {
        updates: [update(ASSET_ID)],
        collected: [{ assetId: ASSET_ID, manifestVersion: "1.0.0" }],
        pending: presetPending({
          kind: "team",
          name: "标书编写团",
          memberIds: ["tender-writer-a", "tender-writer-b"],
        }),
        draftLead: null,
        workspaceRoot: "D:/ws",
      },
      h.deps,
    );
    expect(outcome).toEqual({ updated: [ASSET_ID], failed: [] });
    expect(h.registerMetaCalls).toEqual([
      {
        agentId: "cloud-mindmap-lead",
        assetId: ASSET_ID,
        assetName: "标书编写团",
        kind: "group",
        memberIds: ["tender-writer-a", "tender-writer-b"],
      },
    ]);
  });

  test("纯 lead 路径（pending 已消费）也注册上报身份，assetName 取 lead", async () => {
    const h = harness();
    const outcome = await runPresetUpdates(
      {
        updates: [update(ASSET_ID)],
        collected: [{ assetId: ASSET_ID, manifestVersion: "1.0.0" }],
        pending: null,
        draftLead: draftLead({ kind: "team", name: "标书编写团" }),
        workspaceRoot: "D:/ws",
      },
      h.deps,
    );
    expect(outcome).toEqual({ updated: [ASSET_ID], failed: [] });
    // lead 无 memberIds → 不携带（成员清单口径保持不变），kind 由 lead.kind 派生。
    expect(h.registerMetaCalls).toEqual([
      { agentId: "cloud-mindmap-lead", assetId: ASSET_ID, assetName: "标书编写团", kind: "group" },
    ]);
  });

  test("pending 已被 eager 消费：刷新 draft lead + 选中 agent，不重写 pending", async () => {
    const h = harness();
    const outcome = await runPresetUpdates(
      {
        updates: [update(ASSET_ID)],
        collected: [{ assetId: ASSET_ID, manifestVersion: "1.0.0" }],
        pending: null,
        draftLead: draftLead(),
        workspaceRoot: "D:/ws",
        onProgress: h.onProgress,
      },
      h.deps,
    );
    expect(outcome).toEqual({ updated: [ASSET_ID], failed: [] });
    expect(h.pendingWrites).toEqual([]);
    expect(h.leadWrites).toEqual([
      { ...draftLead(), agentId: "cloud-mindmap-lead", primaryAgentId: "cloud-mindmap-lead" },
    ]);
    expect(h.agentUpdates).toEqual(["cloud-mindmap-lead"]);
  });

  test("pending 的 assetId 与待更新条目不同（另有专家在跑）→ 只更新匹配条目", async () => {
    const h = harness();
    const outcome = await runPresetUpdates(
      {
        updates: [update(ASSET_ID)],
        collected: [{ assetId: ASSET_ID, manifestVersion: "1.0.0" }],
        pending: presetPending({ assetId: "OTHER_ASSET" }),
        draftLead: null,
        workspaceRoot: "D:/ws",
      },
      h.deps,
    );
    // pending 不匹配且无 lead/skillId → 无身份可路由，按降级处理。
    expect(outcome).toEqual({ updated: [], failed: [ASSET_ID] });
    expect(h.summonCalls).toEqual([]);
  });

  test("技能条目：installSkill 收 overwrite:true + 云端版本，写记录", async () => {
    const h = harness();
    const outcome = await runPresetUpdates(
      {
        updates: [update(SKILL_ASSET_ID)],
        collected: [{ assetId: SKILL_ASSET_ID, manifestVersion: "1.2.0", skillId: "web-design-layout" }],
        pending: null,
        draftLead: null,
        workspaceRoot: "D:/ws",
      },
      h.deps,
    );
    expect(outcome).toEqual({ updated: [SKILL_ASSET_ID], failed: [] });
    expect(h.skillCalls).toEqual([
      {
        assetId: SKILL_ASSET_ID,
        workspaceRoot: "D:/ws",
        skillId: "web-design-layout",
        options: { version: "1.3.0", overwrite: true },
      },
    ]);
    expect(h.records).toEqual([
      { assetId: SKILL_ASSET_ID, record: { version: "1.3.0", checkedAt: 12_345, failCount: 0 } },
    ]);
    // 技能路径不注册专家上报身份。
    expect(h.registerMetaCalls).toEqual([]);
  });

  test("registerMeta 抛错 → 不阻塞更新（best-effort，资源仍计入 updated）", async () => {
    const h = harness({
      registerMetaImpl: async () => {
        throw new Error("registration failed");
      },
    });
    const outcome = await runPresetUpdates(
      {
        updates: [update(ASSET_ID)],
        collected: [{ assetId: ASSET_ID, manifestVersion: "1.0.0" }],
        pending: presetPending(),
        draftLead: null,
        workspaceRoot: "D:/ws",
      },
      h.deps,
    );
    expect(outcome).toEqual({ updated: [ASSET_ID], failed: [] });
    expect(h.pendingWrites).toEqual([
      presetPending({ packageInstalled: true, agentId: "cloud-mindmap-lead" }),
    ]);
  });

  test("首装失败按 backoff 原语重试一次，第二次成功 → updated", async () => {
    let attempts = 0;
    const h = harness({
      summonImpl: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error("network down");
        return { primaryAgentId: "cloud-mindmap-lead", reused: false };
      },
    });
    const outcome = await runPresetUpdates(
      {
        updates: [update(ASSET_ID)],
        collected: [{ assetId: ASSET_ID, manifestVersion: "1.0.0" }],
        pending: presetPending(),
        draftLead: null,
        workspaceRoot: "D:/ws",
      },
      h.deps,
    );
    expect(outcome).toEqual({ updated: [ASSET_ID], failed: [] });
    expect(attempts).toBe(2);
    expect(h.sleeps).toEqual([1_000]);
  });

  test("重试后仍失败 → failed（不写记录、不重写身份）", async () => {
    const h = harness({
      summonImpl: async () => {
        throw new Error("network down");
      },
    });
    const outcome = await runPresetUpdates(
      {
        updates: [update(ASSET_ID)],
        collected: [{ assetId: ASSET_ID, manifestVersion: "1.0.0" }],
        pending: presetPending(),
        draftLead: null,
        workspaceRoot: "D:/ws",
      },
      h.deps,
    );
    expect(outcome).toEqual({ updated: [], failed: [ASSET_ID] });
    expect(h.records).toEqual([]);
    expect(h.pendingWrites).toEqual([]);
  });

  test("门禁取消（EngineReloadCancelledError）→ 不重试直接降级", async () => {
    const h = harness({
      summonImpl: async () => {
        throw new EngineReloadCancelledError();
      },
    });
    const outcome = await runPresetUpdates(
      {
        updates: [update(ASSET_ID)],
        collected: [{ assetId: ASSET_ID, manifestVersion: "1.0.0" }],
        pending: presetPending(),
        draftLead: null,
        workspaceRoot: "D:/ws",
      },
      h.deps,
    );
    expect(outcome).toEqual({ updated: [], failed: [ASSET_ID] });
    expect(h.sleeps).toEqual([]);
  });

  test("多个资源顺序执行，单个失败不影响其余（逐个降级）", async () => {
    const h = harness({
      summonImpl: async (input) => {
        if (input.assetId === ASSET_ID) throw new Error("network down");
        return { primaryAgentId: "cloud-team-lead", reused: false };
      },
    });
    const outcome = await runPresetUpdates(
      {
        updates: [update(ASSET_ID), update("TEST_0000009", "2.0.0")],
        collected: [
          { assetId: ASSET_ID, manifestVersion: "1.0.0" },
          { assetId: "TEST_0000009", manifestVersion: "1.0.0", skillId: "mindmap" },
        ],
        pending: presetPending(),
        draftLead: null,
        workspaceRoot: "D:/ws",
      },
      h.deps,
    );
    expect(outcome).toEqual({ updated: ["TEST_0000009"], failed: [ASSET_ID] });
    expect(h.skillCalls).toEqual([
      {
        assetId: "TEST_0000009",
        workspaceRoot: "D:/ws",
        skillId: "mindmap",
        options: { version: "2.0.0", overwrite: true },
      },
    ]);
  });

  test("下载字节进度经 onProgress 透传，安装阶段回落当前资源类型文案", async () => {
    const h = harness();
    await runPresetUpdates(
      {
        updates: [update(ASSET_ID)],
        collected: [{ assetId: ASSET_ID, manifestVersion: "1.0.0" }],
        pending: presetPending(),
        draftLead: null,
        workspaceRoot: "D:/ws",
        onProgress: h.onProgress,
      },
      h.deps,
    );
    // 进入 update → 类型文案（专家）；downloading → 字节进度；installing → 回落类型文案。
    const expertDetail = t("progress.send.updating_resources_detail_expert");
    expect(h.progressDescriptions.length).toBe(3);
    expect(h.progressDescriptions[0]).toBe(expertDetail);
    expect(h.progressDescriptions[1]).toContain("100");
    expect(h.progressDescriptions[2]).toBe(expertDetail);
  });

  test("写版本记录失败不影响降级结论（best-effort）", async () => {
    const h = harness();
    const failingWrite = {
      ...h.deps,
      writeRecord: async () => {
        throw new Error("ipc down");
      },
    };
    const outcome = await runPresetUpdates(
      {
        updates: [update(ASSET_ID)],
        collected: [{ assetId: ASSET_ID, manifestVersion: "1.0.0" }],
        pending: presetPending(),
        draftLead: null,
        workspaceRoot: "D:/ws",
      },
      failingWrite,
    );
    expect(outcome).toEqual({ updated: [ASSET_ID], failed: [] });
  });
});
