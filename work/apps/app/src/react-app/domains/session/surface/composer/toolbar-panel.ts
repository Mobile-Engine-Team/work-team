/** Nested composer toolbar panel (「+」上传菜单 / 模式 / 技能 / 专家 / 工具 / 模型 / 知识库). */
export type CapabilityMenuView = "root" | "modes" | "experts" | "skills" | "tools" | "model" | "knowledge";

/** Mutually exclusive composer toolbar panels (issue #136). */
export type ToolbarPanel =
  | { kind: "capability"; view: CapabilityMenuView }
  | { kind: "modelBehavior" }
  | null;

export function isCapabilityOpen(
  panel: ToolbarPanel,
): panel is { kind: "capability"; view: CapabilityMenuView } {
  return panel?.kind === "capability";
}

export function isAnyToolbarPanelOpen(panel: ToolbarPanel): boolean {
  return panel !== null;
}
