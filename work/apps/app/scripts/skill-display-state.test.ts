import { afterEach, expect, test } from "bun:test";

import { installBridgeMock, type MockHandle } from "../src/test/helpers/mock-window";

// 桥按测试安装/还原(mobilework-client 的 bridge() 逐调用读 window.__MOBILEWORK__),
// 代替 mock.module —— 进程级遮蔽会泄漏到随后加载的测试文件。
let bridgeMock: MockHandle;

afterEach(() => {
  bridgeMock.restore();
});

const { readExpertSkillDisplayState } = await import(
  "../src/react-app/domains/shared/skill-display-names"
);

test("expert skill display state combines presets and account custom skills", async () => {
  bridgeMock = installBridgeMock(async (action, payload) => {
    if (action === "presets:list") {
      return {
        version: 1,
        skills: [
          {
            id: "preset-skill",
            name: "预置技能",
            icon: "preset.svg",
          },
        ],
        agents: [],
        mcp: [],
      };
    }
    if (action === "store:read") {
      return {
        value: {
          "custom-skill": {
            installed: true,
            enabled: true,
            custom: {
              id: "custom-skill",
              name: "自定义技能",
              icon: "custom.svg",
            },
          },
        },
      };
    }
    throw new Error(`unexpected bridge action: ${action} ${JSON.stringify(payload)}`);
  });

  const state = await readExpertSkillDisplayState("account-a");

  expect(state.metadataByName.get("preset-skill")).toEqual({
    displayName: "预置技能",
    displayIcon: "preset.svg",
  });
  expect(state.metadataByName.get("custom-skill")).toEqual({
    displayName: "自定义技能",
    displayIcon: "custom.svg",
  });
  expect(state.overrides["custom-skill"]?.enabled).toBe(true);
});
