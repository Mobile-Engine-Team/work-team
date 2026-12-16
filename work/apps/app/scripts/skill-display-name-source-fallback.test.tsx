import { beforeEach, describe, expect, test } from "bun:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { SkillToolPart } from "../src/lib/build-in-tools";
import { SkillTool } from "../src/components/tools/skill";
import {
  buildSessionSkillDisplayState,
  buildUserSkillPromptDisplayParts,
  readExpertSkillDisplayState,
  type ExpertSkillDisplaySources,
} from "../src/react-app/domains/shared/skill-display-names";
import type { SkillOverrides } from "../src/react-app/domains/shared/skill-enablement";

const machineId = "content-creator-cn";
const displayName = "中文内容创作者";

type PresetManifestFixture = {
  version: number;
  skills: Array<{
    id: string;
    name: string;
    icon?: string;
  }>;
  agents: [];
  mcp: [];
};

let listPresetsImpl: ExpertSkillDisplaySources["listPresets"];
let readOverridesImpl: ExpertSkillDisplaySources["readOverrides"];

function sources(): ExpertSkillDisplaySources {
  return {
    listPresets: listPresetsImpl,
    readOverrides: readOverridesImpl,
  };
}

function presetManifest(): PresetManifestFixture {
  return {
    version: 1,
    skills: [{ id: machineId, name: displayName }],
    agents: [],
    mcp: [],
  };
}

function customSkillRegistry(): SkillOverrides {
  return {
    [machineId]: {
      enabled: true,
      custom: {
        id: machineId,
        name: displayName,
        category: "内容创作",
        source: "自建技能",
        description: "中文内容创作",
        trustLevel: "verified",
        allowedTools: [],
        defaultEnabled: true,
      },
    },
  };
}

// 不能先攒 base 再展开：展开会丢掉返回类型提供的上下文类型，判别联合对不准成员。
// 详见 skill-message-render.test.tsx 同名函数的注释。
function skillPart(state: "output-available" | "output-error"): SkillToolPart {
  const toolCallId = `skill-${state}`;
  const input = { name: machineId };
  if (state === "output-available") {
    return { type: "dynamic-tool", toolName: "skill", toolCallId, input, state, output: "Skill loaded" };
  }
  return { type: "dynamic-tool", toolName: "skill", toolCallId, input, state, errorText: "Failed" };
}

beforeEach(() => {
  listPresetsImpl = async () => presetManifest();
  readOverridesImpl = async () => customSkillRegistry();
});

describe("skill display metadata source fallback", () => {
  test("uses registry metadata when presets fail", async () => {
    listPresetsImpl = async () => {
      throw new Error("presets unavailable");
    };

    const state = await readExpertSkillDisplayState("account-1", sources());

    expect(state.metadataByName.get(machineId)?.displayName).toBe(displayName);
    expect(state.overrides[machineId]?.enabled).toBe(true);
  });

  test("uses preset metadata when registry fails", async () => {
    readOverridesImpl = async () => {
      throw new Error("registry unavailable");
    };

    const state = await readExpertSkillDisplayState("account-1", sources());

    expect(state.metadataByName.get(machineId)?.displayName).toBe(displayName);
    expect(state.overrides).toEqual({});
  });

  test("keeps first history reopen localized for completed and error skill tools", async () => {
    readOverridesImpl = async () => {
      throw new Error("registry unavailable");
    };

    const displayState = await readExpertSkillDisplayState("account-1", sources());
    const reopened = buildSessionSkillDisplayState(
      [{ name: machineId, path: `/skills/${machineId}` }],
      displayState.metadataByName,
    );
    const historicalPrompt = `Load [skill ${machineId}] and follow its instructions.`;
    const completedHtml = renderToStaticMarkup(
      <SkillTool part={skillPart("output-available")} skillDisplayNames={reopened.displayNames} />,
    );
    const errorHtml = renderToStaticMarkup(
      <SkillTool part={skillPart("output-error")} skillDisplayNames={reopened.displayNames} />,
    );

    expect(buildUserSkillPromptDisplayParts(historicalPrompt, reopened.displayNames)[0]).toMatchObject({
      type: "skill",
      machineName: machineId,
      displayName,
    });
    expect(completedHtml).toContain(`加载技能 ${displayName}`);
    expect(errorHtml).toContain(`尝试加载技能 ${displayName}`);
    expect(completedHtml).not.toContain(`加载技能 ${machineId}`);
    expect(errorHtml).not.toContain(`尝试加载技能 ${machineId}`);
  });

  test("keeps picker cards usable from the surviving metadata source", async () => {
    listPresetsImpl = async () => {
      throw new Error("presets unavailable");
    };

    const displayState = await readExpertSkillDisplayState("account-1", sources());
    const pickerState = buildSessionSkillDisplayState(
      [{ name: machineId, path: `/skills/${machineId}` }],
      displayState.metadataByName,
    );

    expect(pickerState.skills).toEqual([
      expect.objectContaining({
        name: machineId,
        displayName,
      }),
    ]);
  });

  test("returns a safe base state when both optional metadata sources fail", async () => {
    listPresetsImpl = async () => {
      throw new Error("presets unavailable");
    };
    readOverridesImpl = async () => {
      throw new Error("registry unavailable");
    };

    const state = await readExpertSkillDisplayState("account-1", sources());

    expect(state.overrides).toEqual({});
    expect(state.metadataByName.has(machineId)).toBe(false);
  });
});
