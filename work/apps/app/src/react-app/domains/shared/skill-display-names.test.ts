import { describe, expect, test } from "bun:test";

import {
  buildSkillPickerSkillList,
  buildVisibleSessionSkillDisplayState,
  hideSupersededLegacySkills,
  type ExpertSkillDisplayState,
} from "./skill-display-names";
import type { SkillPreset } from "./builtin-presets";
import type { SkillOverrides } from "./skill-enablement";

const skill = (name: string) => ({
  name,
  path: `/skills/${name}/SKILL.md`,
  description: `${name} description`,
});

describe("legacy skill display policy", () => {
  test("keeps legacy available when canonical migration failed", () => {
    expect(hideSupersededLegacySkills([
      skill("skill-manager"),
      skill("skill-creator"),
    ])).toEqual([
      skill("skill-manager"),
      skill("skill-creator"),
    ]);
  });

  test("hides legacy from the picker when canonical is available", () => {
    expect(hideSupersededLegacySkills([
      skill("alpha"),
      skill("skill-manager"),
      skill("skill-creator"),
      skill("mobilework-skill-creator"),
    ]).map((entry) => entry.name)).toEqual([
      "alpha",
      "mobilework-skill-creator",
    ]);
  });
});

describe("visible session skill display policy", () => {
  test("uses the engine list and removes skills disabled in the shared registry", () => {
    const result = buildVisibleSessionSkillDisplayState(
      [skill("installed"), skill("removed"), skill("mobilework-skill-creator"), skill("skill-creator")],
      {
        metadataByName: new Map([
          ["installed", { displayName: "已安装技能" }],
          ["removed", { displayName: "已移除技能" }],
        ]),
        overrides: {
          removed: { enabled: false },
        },
        presetSkillIds: new Set(),
        bundledExpertSkillIds: new Set(),
      },
    );

    expect(result.skills.map((entry) => entry.name)).toEqual([
      "installed",
      "mobilework-skill-creator",
    ]);
    expect(result.skills[0]?.displayName).toBe("已安装技能");
  });

  test("同时给出收窄后的选择器两档列表，会话视图仍保留未收窄的 skills", () => {
    const result = buildVisibleSessionSkillDisplayState(
      [skill("sdd"), skill("mobilework-expert-manager")],
      {
        metadataByName: new Map(),
        overrides: {},
        presetSkillIds: new Set(["sdd"]),
        bundledExpertSkillIds: new Set(),
      },
    );

    expect(result.skills.map((entry) => entry.name)).toEqual([
      "sdd",
      "mobilework-expert-manager",
    ]);
    expect(result.pickerSkills.map((entry) => entry.name)).toEqual([
      "mobilework-expert-manager",
    ]);
  });
});

describe("首页技能选择器两档列表", () => {
  const names = (skills: readonly { name: string }[]) => skills.map((entry) => entry.name);

  const pickerState = (options: {
    overrides?: SkillOverrides;
    presetSkillIds?: readonly string[];
    bundledExpertSkillIds?: readonly string[];
  } = {}): ExpertSkillDisplayState => ({
    metadataByName: new Map(),
    overrides: options.overrides ?? {},
    presetSkillIds: new Set(options.presetSkillIds ?? []),
    bundledExpertSkillIds: new Set(options.bundledExpertSkillIds ?? []),
  });

  const customSnapshot = (id: string, origin: "user_import" | "market"): SkillPreset => ({
    id,
    name: id,
    category: "测试",
    source: "测试",
    description: "",
    trustLevel: "third_party",
    allowedTools: [],
    defaultEnabled: false,
    origin,
  });

  const builtinIds = [
    "mobilework-expert-manager",
    "mobilework-skill-creator",
    "mobilework-knowledge",
  ];

  test("只保留两档：用户技能在前，三个内置技能按固定顺序在后，其余预置技能隐藏", () => {
    const result = buildSkillPickerSkillList(
      [
        skill("market-installed"),
        skill("sdd"),
        ...builtinIds.map((id) => skill(id)),
        skill("doc-gen"),
      ],
      pickerState({
        overrides: { "market-installed": { installed: true } },
        presetSkillIds: [...builtinIds, "sdd", "doc-gen"],
      }),
    );

    expect(names(result)).toEqual(["market-installed", ...builtinIds]);
  });

  test("安装失败的技能不进入选择器（与「已安装技能」页签口径一致）", () => {
    const result = buildSkillPickerSkillList(
      [skill("failed"), skill("ok")],
      pickerState({
        overrides: { failed: { installed: false, installFailed: true }, ok: { installed: true } },
      }),
    );

    expect(names(result)).toEqual(["ok"]);
  });

  test("随包技能默认隐藏，用户主动导入的同名技能仍展示", () => {
    const result = buildSkillPickerSkillList(
      [skill("team-report"), skill("team-brief")],
      pickerState({
        overrides: {
          "team-report": { installed: true, custom: customSnapshot("team-report", "user_import") },
          "team-brief": { installed: true },
        },
        bundledExpertSkillIds: ["team-report", "team-brief"],
      }),
    );

    expect(names(result)).toEqual(["team-report"]);
  });

  test("预设技能默认隐藏，用户主动导入的同名技能仍展示（SKL-38）", () => {
    const result = buildSkillPickerSkillList(
      [skill("sdd"), skill("github")],
      pickerState({
        overrides: {
          github: { installed: true, custom: customSnapshot("github", "user_import") },
          sdd: { installed: true },
        },
        presetSkillIds: ["sdd", "github"],
      }),
    );

    expect(names(result)).toEqual(["github"]);
  });

  test("历史存量条目没有 origin/assetId 标记，仍按排除法归入用户技能档", () => {
    const result = buildSkillPickerSkillList(
      [skill("legacy-imported"), skill("mobilework-expert-manager")],
      pickerState({
        // 存量数据只有 installed 标记，既无 origin 也无 assetId
        overrides: { "legacy-imported": { installed: true } },
        presetSkillIds: ["mobilework-expert-manager"],
      }),
    );

    expect(names(result)).toEqual(["legacy-imported", "mobilework-expert-manager"]);
  });

  test("用户技能档按最近使用→安装→上传时间倒序，缺时间戳的保持原序排在末尾", () => {
    const result = buildSkillPickerSkillList(
      [
        skill("no-timestamp-a"),
        skill("installed-new"),
        skill("uploaded-old"),
        skill("used-recently"),
        skill("no-timestamp-b"),
      ],
      pickerState({
        overrides: {
          "installed-new": { installed: true, installedAt: 300 },
          "uploaded-old": { installed: true, uploadedAt: 100 },
          "used-recently": { installed: true, installedAt: 400, lastUsedAt: 900 },
        },
      }),
    );

    expect(names(result)).toEqual([
      "used-recently",
      "installed-new",
      "uploaded-old",
      "no-timestamp-a",
      "no-timestamp-b",
    ]);
  });

  test("内置技能用过也不上浮，始终按固定顺序排在用户技能之后", () => {
    const result = buildSkillPickerSkillList(
      [skill("user-installed"), ...builtinIds.map((id) => skill(id))],
      pickerState({
        overrides: {
          "user-installed": { installed: true, installedAt: 100 },
          "mobilework-expert-manager": { installed: true, lastUsedAt: 2000 },
          "mobilework-knowledge": { installed: true, lastUsedAt: 1000 },
        },
        presetSkillIds: builtinIds,
      }),
    );

    expect(names(result)).toEqual(["user-installed", ...builtinIds]);
  });

  test("没有预设清单数据（降级）时不误隐藏引擎技能", () => {
    const result = buildSkillPickerSkillList(
      [skill("anything")],
      pickerState({ overrides: { anything: { installed: true } } }),
    );

    expect(names(result)).toEqual(["anything"]);
  });
});
