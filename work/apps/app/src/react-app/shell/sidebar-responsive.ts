export const SIDEBAR_MIN_WIDTH = 1118;
export const SIDEBAR_RESTORE_WIDTH = SIDEBAR_MIN_WIDTH;

export type SidebarViewportMode = {
  constrained: boolean;
  forceCollapsed: boolean;
  overlayMode: boolean;
};

export type SidebarPresentation = {
  open: boolean;
  forceCollapsed: boolean;
  overlayMode: boolean;
};

export function resolveSidebarViewportMode(input: {
  width: number;
  height: number;
  desktop: boolean;
  previouslyConstrained: boolean;
}): SidebarViewportMode {
  const entersConstraint = input.width < SIDEBAR_MIN_WIDTH;
  const leavesConstraint = input.width >= SIDEBAR_RESTORE_WIDTH;
  const constrained = input.previouslyConstrained ? !leavesConstraint : entersConstraint;

  return {
    constrained,
    forceCollapsed: false,
    overlayMode: constrained && !input.desktop,
  };
}

export function resolveSidebarPresentation(input: {
  viewportMode: SidebarViewportMode;
  sidebarOpen: boolean;
  forceDockedOpen: boolean;
}): SidebarPresentation {
  if (input.forceDockedOpen) {
    return {
      open: true,
      forceCollapsed: false,
      overlayMode: false,
    };
  }

  return {
    open: input.sidebarOpen && !input.viewportMode.forceCollapsed && !input.viewportMode.constrained,
    forceCollapsed: input.viewportMode.forceCollapsed,
    overlayMode: input.viewportMode.overlayMode,
  };
}
