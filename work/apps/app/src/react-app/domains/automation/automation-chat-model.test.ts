import { describe, expect, test } from "bun:test";

import { automationJobModelValue, rememberedSessionModel, resolveAutomationChatModel } from "./automation-chat-model";

const SESSION_MODEL = { providerID: "moma-dsv4", modelID: "moma/dsv4" };
const STORED_MODEL = { providerID: "zhipuai", modelID: "glm-4" };
const AUTO_MODEL = { providerID: "mw-auto", modelID: "auto" };

describe("会话 → 定时任务模型选择", () => {
  test("会话模型在可选目录里就用会话模型", () => {
    expect(
      resolveAutomationChatModel({
        sessionModel: SESSION_MODEL,
        storedModel: STORED_MODEL,
        selectableValues: ["moma-dsv4/moma/dsv4", "zhipuai/glm-4"],
      }),
    ).toBe("moma-dsv4/moma/dsv4");
  });

  test("会话模型已下架时回退自动，不再用默认模型顶替", () => {
    expect(
      resolveAutomationChatModel({
        sessionModel: SESSION_MODEL,
        storedModel: STORED_MODEL,
        selectableValues: ["zhipuai/glm-4"],
      }),
    ).toBeNull();
  });

  test("会话没记模型时用默认模型（仍需可选）", () => {
    expect(
      resolveAutomationChatModel({
        sessionModel: null,
        storedModel: STORED_MODEL,
        selectableValues: ["zhipuai/glm-4"],
      }),
    ).toBe("zhipuai/glm-4");
    expect(
      resolveAutomationChatModel({
        sessionModel: null,
        storedModel: STORED_MODEL,
        selectableValues: ["moma-dsv4/moma/dsv4"],
      }),
    ).toBeNull();
  });

  test("会话选的是「自动」时就是自动", () => {
    expect(
      resolveAutomationChatModel({
        sessionModel: AUTO_MODEL,
        storedModel: STORED_MODEL,
        selectableValues: ["zhipuai/glm-4"],
      }),
    ).toBeNull();
  });

  test("目录没拿到时一律自动", () => {
    expect(
      resolveAutomationChatModel({
        sessionModel: SESSION_MODEL,
        storedModel: STORED_MODEL,
        selectableValues: null,
      }),
    ).toBeNull();
  });
});

describe("落库的 model 值", () => {
  test("自动落成引擎可见的 mw-auto/auto，具体模型原样保留", () => {
    expect(automationJobModelValue(null)).toBe("mw-auto/auto");
    expect(automationJobModelValue("moma-dsv4/moma/dsv4")).toBe("moma-dsv4/moma/dsv4");
  });
});

describe("从偏好里读会话模型", () => {
  const prefs = {
    sessionLastModelByKey: {
      "ws%3A%3A1::ses_1": { providerID: "moma-dsv4", modelID: "moma/dsv4", switchedAt: 1 },
    },
  };

  test("命中会话键返回模型", () => {
    expect(rememberedSessionModel(prefs, "ws%3A%3A1::ses_1")).toEqual(SESSION_MODEL);
  });

  test("键不存在 / 字段不完整返回 null", () => {
    expect(rememberedSessionModel(prefs, "missing")).toBeNull();
    expect(rememberedSessionModel({ sessionLastModelByKey: { k: { providerID: "p" } } }, "k")).toBeNull();
    expect(rememberedSessionModel(null, "k")).toBeNull();
  });
});
