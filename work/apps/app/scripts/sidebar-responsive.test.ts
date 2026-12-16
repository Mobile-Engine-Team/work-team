import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  SIDEBAR_MIN_WIDTH,
  SIDEBAR_RESTORE_WIDTH,
  resolveSidebarPresentation,
  resolveSidebarViewportMode,
} from "../src/react-app/shell/sidebar-responsive";
import {
  setSidebarConstraintMode,
  setSidebarOverlayOpen,
  shouldCloseSidebarOverlayOnPathChange,
  toggleSidebar,
  type SidebarControllerState,
} from "../src/react-app/shell/sidebar-controller";

const sharedSidebarSource = readFileSync(
  resolve(import.meta.dir, "../src/components/ui/sidebar.tsx"),
  "utf8",
);
const appCssSource = readFileSync(
  resolve(import.meta.dir, "../src/app/index.css"),
  "utf8",
);
const appShellLayoutSource = readFileSync(
  resolve(import.meta.dir, "../src/react-app/shell/app-shell-layout.tsx"),
  "utf8",
);
const collapsedChromeSource = readFileSync(
  resolve(import.meta.dir, "../src/react-app/shell/sidebar-collapsed-chrome.tsx"),
  "utf8",
);
const brandBarSource = readFileSync(
  resolve(import.meta.dir, "../src/react-app/shell/sidebar-brand-bar.tsx"),
  "utf8",
);
const uiStateStoreSource = readFileSync(
  resolve(import.meta.dir, "../src/react-app/shell/ui-state-store.ts"),
  "utf8",
);

function uiState(overrides: Partial<SidebarControllerState> = {}): SidebarControllerState {
  return {
    sidebarOpen: true,
    sidebarForceCollapsed: false,
    sidebarOverlayMode: false,
    sidebarOverlayOpen: false,
    ...overrides,
  };
}

describe("resolveSidebarViewportMode", () => {
  test("honors an explicit desktop false while retaining the omitted mobile fallback", () => {
    expect(sharedSidebarSource).toContain("overlayMode ?? isMobile");
    expect(sharedSidebarSource).not.toContain("overlayMode || isMobile");
  });

  test("uses the 1118px expanded-sidebar threshold", () => {
    expect(SIDEBAR_MIN_WIDTH).toBe(1118);
    expect(SIDEBAR_RESTORE_WIDTH).toBe(1118);
    expect(appCssSource).toContain("--mw-sidebar-width: 258px;");
    expect(appCssSource).toContain("--mw-module-pad-x: 1.5rem;");

    const entered = resolveSidebarViewportMode({
      width: 1117,
      height: 900,
      desktop: false,
      previouslyConstrained: false,
    });
    expect(entered).toEqual({ constrained: true, forceCollapsed: false, overlayMode: true });

    expect(resolveSidebarViewportMode({
      width: 1118,
      height: 900,
      desktop: false,
      previouslyConstrained: false,
    }).constrained).toBe(false);
    expect(resolveSidebarViewportMode({
      width: 1117,
      height: 900,
      desktop: false,
      previouslyConstrained: true,
    }).constrained).toBe(true);
    expect(resolveSidebarViewportMode({
      width: 1118,
      height: 900,
      desktop: false,
      previouslyConstrained: true,
    }).constrained).toBe(false);
  });

  test("does not constrain a cold start above the docked width", () => {
    expect(resolveSidebarViewportMode({
      width: 1122,
      height: 900,
      desktop: false,
      previouslyConstrained: false,
    }).constrained).toBe(false);
  });

  test("collapses narrow desktop without switching to an overlay", () => {
    expect(resolveSidebarViewportMode({
      width: 1118,
      height: 900,
      desktop: true,
      previouslyConstrained: false,
    })).toEqual({ constrained: false, forceCollapsed: false, overlayMode: false });

    expect(resolveSidebarViewportMode({
      width: 1117,
      height: 900,
      desktop: true,
      previouslyConstrained: false,
    })).toEqual({ constrained: true, forceCollapsed: false, overlayMode: false });

    expect(resolveSidebarViewportMode({
      width: 1117,
      height: 900,
      desktop: true,
      previouslyConstrained: true,
    })).toEqual({ constrained: true, forceCollapsed: false, overlayMode: false });

    expect(resolveSidebarViewportMode({
      width: 1118,
      height: 900,
      desktop: true,
      previouslyConstrained: true,
    })).toEqual({ constrained: false, forceCollapsed: false, overlayMode: false });
  });

  test("does not collapse desktop when only height is reduced", () => {
    expect(resolveSidebarViewportMode({
      width: 1200,
      height: 648,
      desktop: true,
      previouslyConstrained: false,
    })).toEqual({ constrained: false, forceCollapsed: false, overlayMode: false });

    expect(resolveSidebarViewportMode({
      width: 1200,
      height: 400,
      desktop: true,
      previouslyConstrained: false,
    })).toEqual({ constrained: false, forceCollapsed: false, overlayMode: false });
  });

  test("keeps narrow desktop visually collapsed until native expansion changes the viewport", () => {
    const narrow = resolveSidebarViewportMode({
      width: 1117,
      height: 900,
      desktop: true,
      previouslyConstrained: false,
    });
    expect(resolveSidebarPresentation({
      viewportMode: narrow,
      sidebarOpen: true,
      forceDockedOpen: false,
    }).open).toBe(false);

    const expanded = resolveSidebarViewportMode({
      width: 1118,
      height: 900,
      desktop: true,
      previouslyConstrained: true,
    });
    expect(resolveSidebarPresentation({
      viewportMode: expanded,
      sidebarOpen: true,
      forceDockedOpen: false,
    }).open).toBe(true);
  });

  test("restores and persists the user's sidebar intent across cold starts", () => {
    expect(uiStateStoreSource).toContain('const SIDEBAR_COOKIE_NAME = "sidebar_state";');
    // localStorage 优先，cookie 仅作无 v1 落盘时的回退。
    expect(uiStateStoreSource).toContain("sidebarOpen: state.sidebarOpen");
    expect(uiStateStoreSource).toContain('typeof parsed.sidebarOpen === "boolean"');
    expect(uiStateStoreSource).toContain("useUiStateStore.subscribe((state, previous) => {");
    expect(uiStateStoreSource).toContain("if (state.sidebarOpen !== previous.sidebarOpen)");
    expect(uiStateStoreSource).toContain("writeSidebarCookieOpen(state.sidebarOpen);");
    expect(uiStateStoreSource).not.toContain("左侧栏开合也不跨启动恢复");
  });

  test("forces home-guide to a docked open sidebar without changing the stored preference", () => {
    const constrainedWeb = resolveSidebarViewportMode({
      width: 900,
      height: 600,
      desktop: false,
      previouslyConstrained: false,
    });
    expect(resolveSidebarPresentation({
      viewportMode: constrainedWeb,
      sidebarOpen: false,
      forceDockedOpen: true,
    })).toEqual({ open: true, forceCollapsed: false, overlayMode: false });
    expect(resolveSidebarPresentation({
      viewportMode: constrainedWeb,
      sidebarOpen: false,
      forceDockedOpen: false,
    })).toEqual({ open: false, forceCollapsed: false, overlayMode: true });

    expect(appShellLayoutSource).toContain("forceDockedOpen: homeGuideActive");
    expect(appShellLayoutSource).toContain("toggleDisabled={homeGuideActive}");
    expect(uiStateStoreSource).toContain("homeGuideActive");
    expect(uiStateStoreSource).toContain("setHomeGuideActive");
    expect(uiStateStoreSource).toContain("setDesktopGuideSidebarWidthMinimum(false)");
  });

  test("routes every sidebar button through the centralized responsive toggle", () => {
    expect(sharedSidebarSource).toContain("onToggleSidebar?: () => void");
    expect(appShellLayoutSource).toContain("onToggleSidebar={toggleSidebar}");
    expect(uiStateStoreSource).toContain('invokeDesktop("__ensureSidebarDockedContentWidth")');
    expect(uiStateStoreSource).not.toContain("openSidebarOverlay");
    expect(sharedSidebarSource).toContain("width: sidebarWidth ?? SIDEBAR_WIDTH_MOBILE,");
    expect(collapsedChromeSource).toContain(
      "const { open, overlayMode, overlayOpen, toggleSidebar } = useSidebar();",
    );
    expect(collapsedChromeSource).toContain("open || (overlayMode && overlayOpen)");
    expect(collapsedChromeSource).toContain("onExpand={toggleSidebar}");
    expect(collapsedChromeSource).not.toContain("setOpen(true)");
    expect(collapsedChromeSource).not.toContain("export function SidebarCollapsedChrome");
    expect(brandBarSource).toContain("const { toggleSidebar, open, overlayMode } = useSidebar();");
    expect(brandBarSource).toContain("onClick={toggleSidebar}");
  });

  test("forceCollapsed no longer blocks expand toggles", () => {
    const state = uiState({ sidebarForceCollapsed: true, sidebarOpen: false });
    expect(toggleSidebar(state).sidebarOpen).toBe(true);
  });

  test("routes Web toggles to transient overlay state and closes it on exit", () => {
    const overlay = setSidebarConstraintMode(uiState(), {
      forceCollapsed: false,
      overlayMode: true,
    });
    const opened = toggleSidebar(overlay);
    expect(opened.sidebarOpen).toBe(true);
    expect(opened.sidebarOverlayOpen).toBe(true);
    expect(setSidebarConstraintMode(opened, {
      forceCollapsed: false,
      overlayMode: false,
    }).sidebarOverlayOpen).toBe(false);
  });

  test("honors overlay open before the store overlay flag catches up", () => {
    const stale = uiState({ sidebarOverlayMode: false, sidebarOverlayOpen: false });
    expect(setSidebarOverlayOpen(stale, true).sidebarOverlayOpen).toBe(true);
  });

  test("keeps overlay open on mount and closes it only after navigation", () => {
    expect(shouldCloseSidebarOverlayOnPathChange("/sessions", "/sessions", true)).toBe(false);
    expect(shouldCloseSidebarOverlayOnPathChange("/sessions", "/settings", true)).toBe(true);
    expect(shouldCloseSidebarOverlayOnPathChange("/sessions", "/settings", false)).toBe(false);
  });

  test("renders the docked sidebar below the md breakpoint", () => {
    expect(sharedSidebarSource).not.toContain("hidden md:block");
    expect(sharedSidebarSource).toContain('collapsible === "none" || !overlayMode ? "block" : "hidden"');
  });
});
