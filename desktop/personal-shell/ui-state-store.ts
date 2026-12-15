import { create } from "zustand";
import { setDesktopGuideSidebarWidthMinimum } from "@/app/lib/desktop";
import {
  setSidebarConstraintMode,
  setSidebarOpen,
  setSidebarOverlayOpen,
  toggleSidebar,
} from "./sidebar-controller";
import { SIDEBAR_MIN_WIDTH } from "./sidebar-responsive";

export { setSidebarConstraintMode, setSidebarOpen, setSidebarOverlayOpen, toggleSidebar } from "./sidebar-controller";

export const PERSISTED_UI_STATE_KEY = "openwork:ui-state:v1";
const SIDEBAR_COOKIE_NAME = "sidebar_state";
const SIDEBAR_COOKIE_MAX_AGE = 60 * 60 * 24 * 7;
const LEGACY_WORKSPACE_RIGHT_SIDEBAR_EXPANDED_KEY = "openwork.workspace-shell.right-expanded.v3";
const LEGACY_WORKSPACE_RIGHT_SIDEBAR_WIDTH_KEY = "openwork.workspace-shell.right-width.v1";

export const DEFAULT_WORKSPACE_RIGHT_SIDEBAR_COLLAPSED_WIDTH = 72;
/** 与 WORKBENCH_RIGHT_DESIGN_PX 一致（MasterGo 331:30075 右侧边栏 580）。 */
export const DEFAULT_WORKSPACE_RIGHT_SIDEBAR_EXPANDED_WIDTH = 580;
/** 与右栏拖动下限 340 一致，避免把空内容宽度钳回更宽。 */
export const MIN_WORKSPACE_RIGHT_SIDEBAR_WIDTH = 340;
export const MAX_WORKSPACE_RIGHT_SIDEBAR_WIDTH = 960;

export const SIDE_PANEL_ITEMS = ["panel", "voice", "workbench"] as const;
export type SidePanelItem = (typeof SIDE_PANEL_ITEMS)[number];
export type SidePanelState = Record<string, SidePanelItem | null>;

/** 语音面板的 sidePanelState 槽位 key：全局唯一、不随会话切换（跨模块共享 SSOT）。 */
export const GLOBAL_VOICE_SIDE_PANEL_KEY = "__openwork_voice__";

export type PersistedUiState = {
  /** 左侧菜单开合。localStorage 优先；没有这份记录时才回退 cookie。 */
  sidebarOpen?: boolean;
  /** 每条任务的右栏开合。语音槽位不写入，冷启动语音面板保持关闭。 */
  sidePanelState?: SidePanelState;
  applicationMenuVisible?: boolean;
  workspaceRightSidebarExpanded?: boolean;
  workspaceRightSidebarExpandedWidth?: number;
};

export type UiState = {
  sidebarOpen: boolean;
  sidebarForceCollapsed: boolean;
  sidebarOverlayMode: boolean;
  sidebarOverlayOpen: boolean;
  sidePanelState: SidePanelState;
  applicationMenuVisible: boolean;
  workspaceRightSidebarExpanded: boolean;
  workspaceRightSidebarExpandedWidth: number;
  /**
   * Whether the home-page canvas is showing (首页, session, or 自动化).
   * Set by SessionPage and AutomationPage; consumed by AppShellLayout
   * to paint `--mw-home-page` behind the rounded white content pane.
   * Transient (never persisted).
   */
  homeSurfaceActive: boolean;
  /**
   * 新手指引可见。驱动 forceDocked，缩窗不收起左栏。
   * Transient（不持久化）；结束后清掉，但 sidebarOpen 保持。
   */
  homeGuideActive: boolean;
  /** 右栏全屏时左栏收起，顶部 base 仍要留在窗口顶栏。不持久化。 */
  workbenchFullscreen: boolean;
};

const initialState: UiState = {
  sidebarOpen: true,
  sidebarForceCollapsed: false,
  sidebarOverlayMode: false,
  sidebarOverlayOpen: false,
  sidePanelState: {},
  applicationMenuVisible: false,
  workspaceRightSidebarExpanded: false,
  workspaceRightSidebarExpandedWidth: DEFAULT_WORKSPACE_RIGHT_SIDEBAR_EXPANDED_WIDTH,
  homeSurfaceActive: false,
  homeGuideActive: false,
  workbenchFullscreen: false,
};

function clampNumber(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function normalizeNumber(value: unknown, min: number, max: number) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return null;
  }

  return clampNumber(value, min, max);
}

function readLegacyNumber(key: string, min: number, max: number) {
  if (globalThis.window === undefined) {
    return null;
  }

  const parsed = Number(window.localStorage.getItem(key));
  if (!Number.isFinite(parsed)) {
    return null;
  }

  return clampNumber(parsed, min, max);
}

function readLegacyWorkspaceLayoutState() {
  if (globalThis.window === undefined) {
    return {};
  }

  const rightSidebarExpanded = window.localStorage.getItem(LEGACY_WORKSPACE_RIGHT_SIDEBAR_EXPANDED_KEY);

  return {
    workspaceRightSidebarExpanded: rightSidebarExpanded == null ? undefined : rightSidebarExpanded === "1",
    workspaceRightSidebarExpandedWidth: readLegacyNumber(
      LEGACY_WORKSPACE_RIGHT_SIDEBAR_WIDTH_KEY,
      MIN_WORKSPACE_RIGHT_SIDEBAR_WIDTH,
      MAX_WORKSPACE_RIGHT_SIDEBAR_WIDTH,
    ) ?? undefined,
  } satisfies Partial<PersistedUiState>;
}

function readSidebarCookieOpen(): boolean | null {
  if (globalThis.window === undefined) {
    return null;
  }

  const prefix = `${SIDEBAR_COOKIE_NAME}=`;
  const cookie = window.document.cookie
    .split("; ")
    .find((row) => row.startsWith(prefix));

  if (!cookie) {
    return null;
  }

  return cookie.slice(prefix.length) === "true";
}

const SIDE_PANEL_ITEM_SET = new Set<string>(SIDE_PANEL_ITEMS);

function isSidePanelItem(value: string): value is SidePanelItem {
  return SIDE_PANEL_ITEM_SET.has(value);
}

/** 只保留合法的任务右栏开合；语音槽位与空值不落盘。 */
export function normalizePersistedSidePanelState(value: unknown): SidePanelState {
  if (!value || typeof value !== "object") return {};
  const next: SidePanelState = {};
  for (const [key, panel] of Object.entries(value)) {
    if (!key || key === GLOBAL_VOICE_SIDE_PANEL_KEY) continue;
    if (typeof panel !== "string" || !isSidePanelItem(panel)) continue;
    next[key] = panel;
  }
  return next;
}

export function readPersistedUiState(): UiState {
  if (globalThis.window === undefined) {
    return initialState;
  }

  try {
    const raw = window.localStorage.getItem(PERSISTED_UI_STATE_KEY);
    const sidebarFromCookie = readSidebarCookieOpen();
    const legacyLayoutState = readLegacyWorkspaceLayoutState();

    if (!raw) {
      return {
        ...initialState,
        sidebarOpen: sidebarFromCookie ?? initialState.sidebarOpen,
        workspaceRightSidebarExpanded:
          legacyLayoutState.workspaceRightSidebarExpanded ?? initialState.workspaceRightSidebarExpanded,
        workspaceRightSidebarExpandedWidth:
          legacyLayoutState.workspaceRightSidebarExpandedWidth ?? initialState.workspaceRightSidebarExpandedWidth,
      };
    }

    const parsed: PersistedUiState = JSON.parse(raw);
    const sidebarOpen = typeof parsed.sidebarOpen === "boolean"
      ? parsed.sidebarOpen
      : sidebarFromCookie ?? initialState.sidebarOpen;

    return {
      ...initialState,
      sidebarOpen,
      sidePanelState: normalizePersistedSidePanelState(parsed.sidePanelState),
      applicationMenuVisible: parsed.applicationMenuVisible ?? initialState.applicationMenuVisible,
      workspaceRightSidebarExpanded:
        parsed.workspaceRightSidebarExpanded ??
        legacyLayoutState.workspaceRightSidebarExpanded ??
        initialState.workspaceRightSidebarExpanded,
      workspaceRightSidebarExpandedWidth: normalizeNumber(
        parsed.workspaceRightSidebarExpandedWidth,
        MIN_WORKSPACE_RIGHT_SIDEBAR_WIDTH,
        MAX_WORKSPACE_RIGHT_SIDEBAR_WIDTH,
      ) ?? legacyLayoutState.workspaceRightSidebarExpandedWidth ?? initialState.workspaceRightSidebarExpandedWidth,
    };
  } catch {
    return initialState;
  }
}

export function persistUiState(state: UiState): void {
  if (globalThis.window === undefined) {
    return;
  }

  try {
    window.localStorage.setItem(
      PERSISTED_UI_STATE_KEY,
      JSON.stringify({
        sidebarOpen: state.sidebarOpen,
        sidePanelState: normalizePersistedSidePanelState(state.sidePanelState),
        applicationMenuVisible: state.applicationMenuVisible,
        workspaceRightSidebarExpanded: state.workspaceRightSidebarExpanded,
        workspaceRightSidebarExpandedWidth: state.workspaceRightSidebarExpandedWidth,
      } satisfies PersistedUiState),
    );
  } catch {
    return;
  }
}

function writeSidebarCookieOpen(open: boolean): void {
  if (globalThis.window === undefined) return;
  window.document.cookie = `${SIDEBAR_COOKIE_NAME}=${open}; path=/; max-age=${SIDEBAR_COOKIE_MAX_AGE}`;
}

export function getSidePanelState(state: UiState, sessionId: string | null | undefined): SidePanelItem | null {
  if (!sessionId) {
    return null;
  }

  return state.sidePanelState[sessionId] ?? null;
}

export function setSidePanelState(
  state: UiState,
  sessionId: string | null | undefined,
  panel: SidePanelItem | null,
): UiState {
  if (!sessionId || getSidePanelState(state, sessionId) === panel) {
    return state;
  }

  return {
    ...state,
    sidePanelState: {
      ...state.sidePanelState,
      [sessionId]: panel,
    },
  };
}

export function toggleSidePanelState(
  state: UiState,
  sessionId: string | null | undefined,
  panel: SidePanelItem,
): UiState {
  return setSidePanelState(state, sessionId, getSidePanelState(state, sessionId) === panel ? null : panel);
}

export function setApplicationMenuVisible(state: UiState, visible: boolean): UiState {
  if (state.applicationMenuVisible === visible) {
    return state;
  }

  return {
    ...state,
    applicationMenuVisible: visible,
  };
}

export function setWorkspaceRightSidebarExpanded(state: UiState, expanded: boolean): UiState {
  if (state.workspaceRightSidebarExpanded === expanded) {
    return state;
  }

  return {
    ...state,
    workspaceRightSidebarExpanded: expanded,
  };
}

export function setWorkspaceRightSidebarExpandedWidth(state: UiState, width: number): UiState {
  const nextWidth = clampNumber(width, MIN_WORKSPACE_RIGHT_SIDEBAR_WIDTH, MAX_WORKSPACE_RIGHT_SIDEBAR_WIDTH);
  if (state.workspaceRightSidebarExpandedWidth === nextWidth) {
    return state;
  }

  return {
    ...state,
    workspaceRightSidebarExpandedWidth: nextWidth,
  };
}

export function toggleWorkspaceRightSidebar(state: UiState): UiState {
  return setWorkspaceRightSidebarExpanded(state, !state.workspaceRightSidebarExpanded);
}

function syncApplicationMenuVisible(visible: boolean): void {
  void globalThis.window?.__MOBILEWORK_ELECTRON__?.invokeDesktop?.("__setApplicationMenuVisible", visible);
}

function requestDesktopSidebarExpansion(): boolean {
  // 嵌入的个人办公使用弹出侧栏；宿主窗口不走原版的独立窗口扩宽分支。
  if (globalThis.window && Reflect.get(window, "__MOBILEWORK_PERSONAL_EMBED__") === true) return false;
  const invokeDesktop = globalThis.window?.__MOBILEWORK_ELECTRON__?.invokeDesktop;
  if (!invokeDesktop || window.innerWidth >= SIDEBAR_MIN_WIDTH) return false;
  void invokeDesktop("__ensureSidebarDockedContentWidth").catch(() => undefined);
  return true;
}

type UiStateStore = UiState & {
  setSidebarOpen: (open: boolean) => void;
  toggleSidebar: () => void;
  setSidebarConstraintMode: (input: { forceCollapsed: boolean; overlayMode: boolean }) => void;
  setSidebarOverlayOpen: (open: boolean) => void;
  setSidePanelState: (sessionId: string | null | undefined, panel: SidePanelItem | null) => void;
  toggleSidePanelState: (sessionId: string | null | undefined, panel: SidePanelItem) => void;
  setApplicationMenuVisible: (visible: boolean) => void;
  setWorkspaceRightSidebarExpanded: (expanded: boolean) => void;
  setWorkspaceRightSidebarExpandedWidth: (width: number) => void;
  toggleWorkspaceRightSidebar: () => void;
  setHomeSurfaceActive: (active: boolean) => void;
  setHomeGuideActive: (active: boolean) => void;
  setWorkbenchFullscreen: (active: boolean) => void;
};

export const useUiStateStore = create<UiStateStore>((set) => ({
  ...readPersistedUiState(),
  setSidebarOpen: (open) => set((state) => setSidebarOpen(state, open)),
  toggleSidebar: () => {
    if (requestDesktopSidebarExpansion()) {
      set((state) => setSidebarOpen(state, true));
      return;
    }
    set((state) => toggleSidebar(state));
  },
  setSidebarConstraintMode: (input) => set((state) => setSidebarConstraintMode(state, input)),
  setSidebarOverlayOpen: (open) => set((state) => setSidebarOverlayOpen(state, open)),
  setSidePanelState: (sessionId, panel) => set((state) => setSidePanelState(state, sessionId, panel)),
  toggleSidePanelState: (sessionId, panel) => set((state) => toggleSidePanelState(state, sessionId, panel)),
  setApplicationMenuVisible: (visible) => {
    set((state) => setApplicationMenuVisible(state, visible));
    syncApplicationMenuVisible(visible);
  },
  setWorkspaceRightSidebarExpanded: (expanded) => set((state) => setWorkspaceRightSidebarExpanded(state, expanded)),
  setWorkspaceRightSidebarExpandedWidth: (width) => set((state) => setWorkspaceRightSidebarExpandedWidth(state, width)),
  toggleWorkspaceRightSidebar: () => set((state) => toggleWorkspaceRightSidebar(state)),
  setHomeSurfaceActive: (active) =>
    set((state) => (state.homeSurfaceActive === active ? state : { ...state, homeSurfaceActive: active })),
  setHomeGuideActive: (active) =>
    set((state) => {
      if (state.homeGuideActive === active) return state;
      if (active) {
        return { ...state, homeGuideActive: true };
      }
      void setDesktopGuideSidebarWidthMinimum(false);
      return { ...state, homeGuideActive: false };
    }),
  setWorkbenchFullscreen: (active) =>
    set((state) => (state.workbenchFullscreen === active ? state : { ...state, workbenchFullscreen: active })),
}));

syncApplicationMenuVisible(useUiStateStore.getState().applicationMenuVisible);

useUiStateStore.subscribe((state, previous) => {
  persistUiState(state);
  if (state.sidebarOpen !== previous.sidebarOpen) {
    writeSidebarCookieOpen(state.sidebarOpen);
  }
});
