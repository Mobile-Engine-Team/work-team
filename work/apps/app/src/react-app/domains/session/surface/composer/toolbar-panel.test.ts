import { describe, expect, test } from "bun:test";

import {
  isAnyToolbarPanelOpen,
  isCapabilityOpen,
  type CapabilityMenuView,
  type ToolbarPanel,
} from "./toolbar-panel";

const capabilityPanel = (view: CapabilityMenuView): ToolbarPanel => ({
  kind: "capability",
  view,
});

describe("isCapabilityOpen", () => {
  test("capability 面板返回 true，并保留 view 信息", () => {
    const panel = capabilityPanel("skills");
    expect(isCapabilityOpen(panel)).toBe(true);
    if (isCapabilityOpen(panel)) {
      expect(panel.view).toBe("skills");
    }
  });

  test("非 capability 面板返回 false", () => {
    expect(isCapabilityOpen({ kind: "modelBehavior" })).toBe(false);
    expect(isCapabilityOpen(null)).toBe(false);
  });
});

describe("isAnyToolbarPanelOpen", () => {
  test("仅 null 视为未打开", () => {
    expect(isAnyToolbarPanelOpen(null)).toBe(false);
    expect(isAnyToolbarPanelOpen({ kind: "modelBehavior" })).toBe(true);
    expect(isAnyToolbarPanelOpen(capabilityPanel("root"))).toBe(true);
  });
});
