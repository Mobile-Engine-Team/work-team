import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { installBridgeMock, type MockHandle } from "@/test/helpers/mock-window";

import type { SkillPreset } from "./builtin-presets";
import type { SkillOverrides } from "./skill-enablement";
import {
  EXPERT_ORIGIN,
  loadBundledExpertSkillIds,
  loadBundledExpertSkillOrigins,
  markSkillOriginsAfterReconcile,
  markStoreExpertSkillOrigins,
  resetBundledExpertSkillOriginsCacheForTests,
} from "./skill-origin-marking";
import { resetScopedRegistryMutationQueuesForTests } from "./scoped-registry-mutation";

/**
 * 技能来源打标回归封口：三源聚合的 canonical 映射（preset 优先、store 仅回填），
 * 对账后只给「已有 custom」的条目补标，以及云端单包/全量清单的两条打标路径。
 */

/** 构造一个最小但类型完整的 custom 快照。 */
function skillPreset(id: string, extra: Partial<SkillPreset> = {}): SkillPreset {
  return {
    id,
    name: `技能 ${id}`,
    category: "测试",
    source: "测试",
    description: "测试技能",
    trustLevel: "official",
    allowedTools: [],
    defaultEnabled: true,
    ...extra,
  };
}

type OriginHarnessOptions = {
  registry?: SkillOverrides;
  experts?: Array<{ id: string; skills?: string[] }>;
  teams?: Array<{ slug: string; skills?: string[] }>;
  /** slug → 单包技能引用；缺省 slug 命中为空列表（触发退回全量清单）。 */
  singleRefsBySlug?: Record<string, string[]>;
  /** 无 slug 参数（全量）调用返回的技能引用。 */
  storeRefsAll?: string[];
};

function installHarness(options: OriginHarnessOptions) {
  let persisted: SkillOverrides = options.registry ?? {};
  const writes: SkillOverrides[] = [];
  /** 记录 experts:storeSkillRefs 的 slug 参数（undefined = 无参数的全量调用）。 */
  const storeRefCalls: Array<string | undefined> = [];
  const handle: MockHandle = installBridgeMock(async (action, payload) => {
    const request = payload as { value?: unknown; slug?: string } | undefined;
    if (action === "store:read") return { value: persisted };
    if (action === "store:write") {
      const next = (request?.value ?? {}) as SkillOverrides;
      writes.push(next);
      persisted = next;
      return {};
    }
    if (action === "presets:listExperts") return { experts: options.experts ?? [] };
    if (action === "presets:listTeams") return { teams: options.teams ?? [] };
    if (action === "experts:storeSkillRefs") {
      const slug = request?.slug?.trim();
      storeRefCalls.push(slug || undefined);
      if (slug) return { skills: options.singleRefsBySlug?.[slug] ?? [] };
      return { skills: options.storeRefsAll ?? [] };
    }
    throw new Error(`unexpected ipc action: ${action}`);
  });
  return { handle, writes, storeRefCalls };
}

let handle: MockHandle | null = null;

function install(options: OriginHarnessOptions) {
  const harness = installHarness(options);
  handle = harness.handle;
  return harness;
}

// 缓存是模块级单例，会被同进程其他用例/文件填充；每个用例前先清空，避免顺序依赖。
beforeEach(() => {
  resetBundledExpertSkillOriginsCacheForTests();
});

afterEach(() => {
  handle?.restore();
  handle = null;
  resetScopedRegistryMutationQueuesForTests();
  resetBundledExpertSkillOriginsCacheForTests();
});

describe("loadBundledExpertSkillOrigins", () => {
  test("聚合三源为 canonical id → 包标识映射，preset 优先、store 仅回填", async () => {
    install({
      experts: [{ id: "expert-a", skills: ["expert-skill", "skill-creator"] }],
      teams: [{ slug: "team-b", skills: ["team-skill"] }],
      storeRefsAll: ["expert-skill", "store-only-skill"],
    });

    const map = await loadBundledExpertSkillOrigins();

    expect(map.get("expert-skill")).toBe("expert-a");
    // legacy creator id 归一后落入 canonical 键，且保留专家包标识。
    expect(map.get("mobilework-skill-creator")).toBe("expert-a");
    expect(map.has("skill-creator")).toBe(false);
    expect(map.get("team-skill")).toBe("team-b");
    // store 只在 preset 未覆盖时回填，且无包标识（空串）。
    expect(map.get("store-only-skill")).toBe("");
  });
});

describe("loadBundledExpertSkillIds", () => {
  test("返回三源映射的键集合", async () => {
    install({
      experts: [{ id: "expert-a", skills: ["expert-skill"] }],
      teams: [{ slug: "team-b", skills: ["team-skill"] }],
      storeRefsAll: ["store-only-skill"],
    });

    const ids = await loadBundledExpertSkillIds();

    expect([...ids].sort()).toEqual(["expert-skill", "store-only-skill", "team-skill"]);
  });
});

describe("markSkillOriginsAfterReconcile", () => {
  test("只给已有 custom 的条目打标，无 custom 的条目不动，且保留 origin/originRef", async () => {
    const REF = "expert-pkg";
    const { writes } = install({
      registry: {
        "with-custom": { installed: true, custom: skillPreset("with-custom") },
        "without-custom": { installed: true },
      },
    });

    await markSkillOriginsAfterReconcile({
      accountId: "acct-origin-reconcile",
      origin: EXPERT_ORIGIN,
      skills: [
        { id: "with-custom", originRef: REF },
        { id: "without-custom" },
      ],
    });

    // 只有 with-custom 被 updateKey，无 custom 的条目整条跳过。
    expect(writes).toHaveLength(1);
    const value = writes[0];
    expect(value["with-custom"]?.custom?.origin).toBe("expert");
    expect(value["with-custom"]?.custom?.originRef).toBe(REF);
    expect(value["with-custom"]?.installed).toBe(true);
    expect(value["without-custom"]).toEqual({ installed: true });
  });
});

describe("markStoreExpertSkillOrigins", () => {
  test("单包清单命中时按 slug 打 originRef，不退回全量清单", async () => {
    const SLUG = "cloud-slug";
    const { writes, storeRefCalls } = install({
      registry: { "ref-a": { installed: true, custom: skillPreset("ref-a") } },
      singleRefsBySlug: { [SLUG]: ["ref-a"] },
      storeRefsAll: ["should-not-be-used"],
    });

    await markStoreExpertSkillOrigins({ accountId: "acct-origin-store-hit", slug: SLUG });

    expect(storeRefCalls).toEqual([SLUG]);
    expect(writes).toHaveLength(1);
    const value = writes[0];
    expect(value["ref-a"]?.custom?.origin).toBe("expert");
    expect(value["ref-a"]?.custom?.originRef).toBe(SLUG);
  });

  test("单包清单为空时退回全量清单，只打 expert 来源不带 originRef", async () => {
    const SLUG = "missing-slug";
    const { writes, storeRefCalls } = install({
      registry: { "full-a": { installed: true, custom: skillPreset("full-a") } },
      singleRefsBySlug: {},
      storeRefsAll: ["full-a"],
    });

    await markStoreExpertSkillOrigins({ accountId: "acct-origin-store-fallback", slug: SLUG });

    // 先按 slug 查单包（空），再退回无参数全量查询。
    expect(storeRefCalls).toEqual([SLUG, undefined]);
    expect(writes).toHaveLength(1);
    const value = writes[0];
    expect(value["full-a"]?.custom?.origin).toBe("expert");
    expect("originRef" in (value["full-a"]?.custom ?? {})).toBe(false);
  });
});
