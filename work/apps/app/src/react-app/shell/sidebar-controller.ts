export type SidebarControllerState = {
  sidebarOpen: boolean;
  sidebarForceCollapsed: boolean;
  sidebarOverlayMode: boolean;
  sidebarOverlayOpen: boolean;
};

export function setSidebarOpen<T extends SidebarControllerState>(state: T, open: boolean): T {
  if (state.sidebarOpen === open) return state;
  return { ...state, sidebarOpen: open };
}

export function toggleSidebar<T extends SidebarControllerState>(state: T): T {
  if (state.sidebarOverlayMode) {
    return { ...state, sidebarOverlayOpen: !state.sidebarOverlayOpen };
  }
  return setSidebarOpen(state, !state.sidebarOpen);
}

export function setSidebarConstraintMode<T extends SidebarControllerState>(
  state: T,
  input: { forceCollapsed: boolean; overlayMode: boolean },
): T {
  const overlayOpen = input.overlayMode ? state.sidebarOverlayOpen : false;
  if (
    state.sidebarForceCollapsed === input.forceCollapsed &&
    state.sidebarOverlayMode === input.overlayMode &&
    state.sidebarOverlayOpen === overlayOpen
  ) {
    return state;
  }

  return {
    ...state,
    sidebarForceCollapsed: input.forceCollapsed,
    sidebarOverlayMode: input.overlayMode,
    sidebarOverlayOpen: overlayOpen,
  };
}

export function setSidebarOverlayOpen<T extends SidebarControllerState>(state: T, open: boolean): T {
  // Do not gate on sidebarOverlayMode here: the provider may already be in overlay
  // mode while the store flag is still catching up after a resize. Leaving overlay
  // mode clears overlayOpen via setSidebarConstraintMode.
  if (state.sidebarOverlayOpen === open) return state;
  return { ...state, sidebarOverlayOpen: open };
}

export function shouldCloseSidebarOverlayOnPathChange(
  previousPathname: string,
  pathname: string,
  overlayMode: boolean,
): boolean {
  return overlayMode && previousPathname !== pathname;
}
