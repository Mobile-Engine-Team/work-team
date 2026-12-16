import { describe, expect, test } from "bun:test";

import { automationTaskToolsFor, rememberAutomationTaskTools } from "./session-display";

describe("自动化会话的任务工具显示缓存", () => {
  test("按 sessionId 记录并读回（与 workspace 无关）", () => {
    rememberAutomationTaskTools("ses-1", ["CONNECTOR_1", " "]);
    expect(automationTaskToolsFor("ses-1")).toEqual(["CONNECTOR_1"]);
    expect(automationTaskToolsFor("ses-other")).toEqual([]);
  });

  test("空工具列表不覆盖已有记录", () => {
    rememberAutomationTaskTools("ses-2", ["CONNECTOR_A"]);
    rememberAutomationTaskTools("ses-2", []);
    expect(automationTaskToolsFor("ses-2")).toEqual(["CONNECTOR_A"]);
  });
});
