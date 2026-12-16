import { describe, expect, test } from "bun:test";

import {
  applyExpertSkillDisplayMetadata,
  buildSessionSkillDisplayState,
  buildSkillDisplayMetadataMap,
  buildUserSkillPromptDisplayParts,
  readExpertSkillDisplayState,
  skillPromptRequestText,
  skillToolSummaryTitle,
  skillToolTitle,
  skillNameFromUserPromptToken,
  sortInstalledSkillsFirst,
} from "../src/react-app/domains/shared/skill-display-names";

function requiredSkillName(token: string): string {
  const skillName = skillNameFromUserPromptToken(token);
  if (!skillName) {
    throw new Error(`Expected a skill token, received: ${token}`);
  }
  return skillName;
}

describe("expert skill display metadata", () => {
  test("maps engine skill ids to the names and icons shown in the expert workspace", () => {
    const metadata = buildSkillDisplayMetadataMap([
      { id: "cmcc-ppt-builder", name: "PPT 生成", icon: "cmcc-ppt-builder.svg" },
      { id: "custom-report", name: "自定义报告" },
      {
        id: "asset-skill",
        name: "资产技能",
        iconDownloadUrl: "http://example.test/asset/api/v1/admin/files/icon.png",
      },
    ]);

    const result = applyExpertSkillDisplayMetadata([
      { name: "cmcc-ppt-builder", path: "/workspace/.opencode/skills/cmcc-ppt-builder" },
      { name: "unknown-skill", path: "/workspace/.opencode/skills/unknown-skill" },
      { name: "asset-skill", path: "/workspace/.opencode/skills/asset-skill" },
    ], metadata);

    expect(result[0]?.displayName).toBe("PPT 生成");
    expect(result[0]?.displayIcon).toBe("cmcc-ppt-builder.svg");
    expect(result[1]?.displayName).toBeUndefined();
    expect(result[1]?.displayIcon).toBeUndefined();
    expect(result[2]?.displayName).toBe("资产技能");
    expect(result[2]?.iconDownloadUrl).toBe("http://example.test/asset/api/v1/admin/files/icon.png");
  });

  test("keeps packaged preset metadata when reconciliation records the same skill as generic custom", async () => {
    const machineId = "reconciled-skill";
    const displayName = "Official preset display";
    const state = await readExpertSkillDisplayState("account-id", {
      listPresets: async () => ({
        skills: [{ id: machineId, name: displayName }],
      }),
      readOverrides: async () => ({
        [machineId]: {
          installed: true,
          enabled: true,
          custom: {
            id: machineId,
            name: machineId,
            category: "Local skill",
            source: "Local install",
            description: "Generic reconciled metadata",
            trustLevel: "third_party",
            allowedTools: [],
            defaultEnabled: true,
          },
        },
      }),
    });

    const settingsSkills = applyExpertSkillDisplayMetadata([
      { name: machineId, path: `/skills/${machineId}` },
    ], state.metadataByName);

    expect(state.metadataByName.get(machineId)?.displayName).toBe(displayName);
    expect(settingsSkills[0]?.displayName).toBe(displayName);
  });
});

describe("user-visible skill names across the session lifecycle", () => {
  const machineId = "content-creator-cn";
  const displayName = "中文内容创作者";
  const secondMachineId = "chinese-writing";
  const secondDisplayName = "中文写作";
  const displayNames = {
    [machineId]: displayName,
    [secondMachineId]: secondDisplayName,
  };

  test("keeps ordinary prose and quoted skill phrases as text", () => {
    const quotedPhrase = `the "${machineId}" skill`;
    const prose = `普通正文会讨论 the "${machineId}" skill，但它不是应用生成的技能引用。`;
    expect(skillNameFromUserPromptToken(quotedPhrase)).toBeNull();
    expect(buildUserSkillPromptDisplayParts(quotedPhrase, displayNames)).toEqual([
      { type: "text", text: quotedPhrase },
    ]);
    expect(buildUserSkillPromptDisplayParts(prose, displayNames)).toEqual([
      { type: "text", text: prose },
    ]);
  });

  test("keeps unknown structured-looking references as text", () => {
    const text = "Load [skill missing-skill] and follow its instructions.";
    expect(skillNameFromUserPromptToken(text)).toBe("missing-skill");
    expect(buildUserSkillPromptDisplayParts(text, displayNames)).toEqual([
      { type: "text", text },
    ]);
  });

  test("renders multiple application skill references and preserves their machine ids", () => {
    const text = `[skill ${machineId}] [skill ${secondMachineId}] 写一篇文章`;
    expect(buildUserSkillPromptDisplayParts(text, displayNames)).toEqual([
      {
        type: "skill",
        machineName: machineId,
        displayName,
        source: `[skill ${machineId}]`,
      },
      { type: "text", text: " " },
      {
        type: "skill",
        machineName: secondMachineId,
        displayName: secondDisplayName,
        source: `[skill ${secondMachineId}]`,
      },
      { type: "text", text: " 写一篇文章" },
    ]);
  });

  test("supports compact and persisted historical structured references", () => {
    const compact = requiredSkillName(`[skill ${machineId}]`);
    const persisted = skillPromptRequestText(machineId);
    const completed = buildUserSkillPromptDisplayParts(persisted, displayNames);

    expect(compact).toBe(machineId);
    expect(persisted).toContain(machineId);
    expect(persisted).not.toContain(displayName);
    expect(completed).toEqual([{
      type: "skill",
      machineName: machineId,
      displayName,
      source: persisted,
    }]);
  });

  test("builds the SessionSurface state used again after reopening history", () => {
    const reopened = buildSessionSkillDisplayState(
      [{ name: machineId, path: `/skills/${machineId}` }],
      buildSkillDisplayMetadataMap([{ id: machineId, name: displayName }]),
    );

    expect(reopened.skills[0]?.name).toBe(machineId);
    expect(reopened.skills[0]?.displayName).toBe(displayName);
    expect(reopened.displayNames[machineId]).toBe(displayName);
  });

  test("sorts registry-installed skills first while keeping the rest in engine order", () => {
    const sorted = sortInstalledSkillsFirst([
      { name: "alpha", path: "/skills/alpha" },
      { name: "market-skill", path: "/skills/market-skill" },
      { name: "beta", path: "/skills/beta" },
      { name: "failed-skill", path: "/skills/failed-skill" },
    ], {
      "market-skill": { installed: true },
      "failed-skill": { installed: true, installFailed: true },
    });

    expect(sorted.map((skill) => skill.name)).toEqual([
      "market-skill",
      "alpha",
      "beta",
      "failed-skill",
    ]);
  });

  test("applies the installed-first order inside the session display state", () => {
    const state = buildSessionSkillDisplayState(
      [
        { name: "alpha", path: "/skills/alpha" },
        { name: "market-skill", path: "/skills/market-skill" },
      ],
      buildSkillDisplayMetadataMap([]),
      { "market-skill": { installed: true } },
    );

    expect(state.skills.map((skill) => skill.name)).toEqual(["market-skill", "alpha"]);
  });

  test("uses the localized name for skill summary, loading, completion, and error states", () => {
    expect(skillToolSummaryTitle(machineId, displayNames)).toBe(`加载技能 ${displayName}`);
    expect(skillToolTitle(machineId, "input-streaming", displayNames)).toBe(`正在加载技能 ${displayName}`);
    expect(skillToolTitle(machineId, "input-available", displayNames)).toBe(`正在加载技能 ${displayName}`);
    expect(skillToolTitle(machineId, "output-available", displayNames)).toBe(`加载技能 ${displayName}`);
    expect(skillToolTitle(machineId, "output-error", displayNames)).toBe(`尝试加载技能 ${displayName}`);
  });
});
