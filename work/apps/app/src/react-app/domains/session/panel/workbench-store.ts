import { create } from "zustand";

import type { FilePreviewTarget } from "../artifacts/file-preview";
import type { OpenTarget } from "../artifacts/open-target";

/**
 * 右栏「工作台」的会话级状态。
 *
 * 常驻入口为「产物 / 待办 / 灵犀浏览器」（MasterGo 右侧边栏总菜单），
 * 展开默认落在「文件」。另有「工具调用详情」「文件预览」两个上下文视图。
 * 这里只保存**身份标识**（toolCallId 等），具体内容由 WorkbenchPanel 从
 * 实时 transcript 缓存按 id「复活」对应 part 再渲染。
 *
 * file-preview 模式承载两种来源:
 * - `filePreview`：可读取与展示的远端文件 URL（result_file 产出的交付物），只读；
 * - `artifactTarget`：一个工作区交付物(`OpenTarget`,kind==="file"),经 server client
 *   读取、可编辑——工作台接管 workspace 源后(Phase 3e),交付物卡/文件列表点击不再外跳
 *   Panel B,而是在此就地渲染 `ArtifactPanelView`。二者互斥。
 */
export type WorkbenchPrimaryMode = "files" | "todos" | "browser" | "inner-browser";
export type WorkbenchMode = WorkbenchPrimaryMode | "tool" | "file-preview";

/** 菜单只暴露灵犀；browser 模式仍由旧 browser.openUrl / onPanelOpened 兼容链路使用。 */
export function getWorkbenchMenuModes(isDesktop: boolean): WorkbenchPrimaryMode[] {
  return isDesktop ? ["files", "todos", "inner-browser"] : ["files", "todos"];
}

export type WorkbenchSessionState = {
  mode: WorkbenchMode;
  browserFitWidth: boolean;
  /** tool 模式下要展示的那次工具调用。 */
  toolCallId: string | null;
  /**
   * tool 模式下该工具调用所在会话的 transcript 来源。默认即面板会话；查看子会话时
   * 面板仍绑定主会话，但工具来自子会话，故单独记录。
   */
  toolSessionId: string | null;
  /** file-preview 模式下要预览的远端文件 URL(只读)。 */
  filePreview: FilePreviewTarget | null;
  /** file-preview 模式下要预览的工作区交付物(可编辑);与 filePreview 互斥。 */
  artifactTarget: OpenTarget | null;
  /**
   * 文件面板打开时自动展开 FilesPickerDropdown 的触发计数。
   * 每次 openWorkbenchFiles 调用 +1，WorkbenchPanel 监听变化后控制 DropdownMenu 展开。
   */
  forceOpenFilesPicker: number;
};

const DEFAULT_STATE: WorkbenchSessionState = {
  mode: "files",
  browserFitWidth: false,
  toolCallId: null,
  toolSessionId: null,
  filePreview: null,
  artifactTarget: null,
  forceOpenFilesPicker: 0,
};

const WORKBENCH_STATE_KEY = "openwork:workbench-sessions:v1";
const WORKBENCH_MODES = new Set<string>([
  "files",
  "todos",
  "browser",
  "inner-browser",
  "tool",
  "file-preview",
]);
const OPEN_TARGET_PREVIEWS = new Set<string>([
  "browser",
  "markdown",
  "sheet",
  "slides",
  "document",
  "image",
  "video",
  "pdf",
  "html",
  "text",
  "mindmap",
  "external",
]);

function isWorkbenchMode(value: string): value is WorkbenchMode {
  return WORKBENCH_MODES.has(value);
}

function isOpenTargetPreview(value: string): value is OpenTarget["preview"] {
  return OPEN_TARGET_PREVIEWS.has(value);
}

function readOpenTarget(value: unknown): OpenTarget | null {
  if (!value || typeof value !== "object") return null;
  if (!("id" in value) || !("kind" in value) || !("value" in value) || !("name" in value) || !("preview" in value)) {
    return null;
  }
  const id = value.id;
  const kind = value.kind;
  const path = value.value;
  const name = value.name;
  const preview = value.preview;
  if (typeof id !== "string" || typeof path !== "string" || typeof name !== "string") return null;
  if (kind !== "url" && kind !== "file") return null;
  if (typeof preview !== "string" || !isOpenTargetPreview(preview)) return null;
  const confidence = "confidence" in value && typeof value.confidence === "number" ? value.confidence : 1;
  const reason = "reason" in value && typeof value.reason === "string" ? value.reason : "";
  const target: OpenTarget = { id, kind, value: path, name, preview, confidence, reason };
  if ("exists" in value && typeof value.exists === "boolean") target.exists = value.exists;
  if ("size" in value && typeof value.size === "number") target.size = value.size;
  if ("updatedAt" in value && typeof value.updatedAt === "number") target.updatedAt = value.updatedAt;
  return target;
}

function readFilePreview(value: unknown): FilePreviewTarget | null {
  if (!value || typeof value !== "object") return null;
  if (!("url" in value) || !("name" in value)) return null;
  if (typeof value.url !== "string" || typeof value.name !== "string") return null;
  const target: FilePreviewTarget = { url: value.url, name: value.name };
  if ("asWebpage" in value && value.asWebpage === true) target.asWebpage = true;
  return target;
}

function isDefaultWorkbenchSession(session: WorkbenchSessionState): boolean {
  return session.mode === "files"
    && session.toolCallId === null
    && session.toolSessionId === null
    && session.filePreview === null
    && session.artifactTarget === null;
}

/** 右栏正在看的产物 / 模式。触发计数不落盘。空的默认「产物」档省略。 */
export function normalizePersistedWorkbenchSessions(value: unknown): Record<string, WorkbenchSessionState> {
  if (!value || typeof value !== "object") return {};
  const next: Record<string, WorkbenchSessionState> = {};
  for (const [sessionId, raw] of Object.entries(value)) {
    if (!sessionId || !raw || typeof raw !== "object") continue;
    const modeValue = "mode" in raw && typeof raw.mode === "string" ? raw.mode : "";
    if (!isWorkbenchMode(modeValue)) continue;
    const toolCallId = "toolCallId" in raw && typeof raw.toolCallId === "string" ? raw.toolCallId : null;
    const toolSessionId = "toolSessionId" in raw && typeof raw.toolSessionId === "string" ? raw.toolSessionId : null;
    const filePreview = "filePreview" in raw ? readFilePreview(raw.filePreview) : null;
    const artifactTarget = "artifactTarget" in raw ? readOpenTarget(raw.artifactTarget) : null;
    const session: WorkbenchSessionState = {
      mode: modeValue,
      // 刻意不持久化：宽度适应只在当次生效，重载后回到默认，方便按宽度定位页面元素。
      browserFitWidth: DEFAULT_STATE.browserFitWidth,
      toolCallId,
      toolSessionId,
      filePreview,
      artifactTarget,
      forceOpenFilesPicker: 0,
    };
    if (isDefaultWorkbenchSession(session)) continue;
    next[sessionId] = session;
  }
  return next;
}

function workbenchStorage(): Storage | null {
  if (globalThis.window === undefined) return null;
  return window.localStorage;
}

function readPersistedWorkbenchSessions(): Record<string, WorkbenchSessionState> {
  const storage = workbenchStorage();
  if (!storage) return {};
  try {
    const raw = storage.getItem(WORKBENCH_STATE_KEY);
    if (!raw) return {};
    return normalizePersistedWorkbenchSessions(JSON.parse(raw));
  } catch {
    return {};
  }
}

function persistWorkbenchSessions(sessions: Record<string, WorkbenchSessionState>): void {
  const storage = workbenchStorage();
  if (!storage) return;
  try {
    storage.setItem(WORKBENCH_STATE_KEY, JSON.stringify(normalizePersistedWorkbenchSessions(sessions)));
  } catch {
    return;
  }
}

type WorkbenchStore = {
  sessions: Record<string, WorkbenchSessionState>;
  setMode: (sessionId: string, mode: WorkbenchPrimaryMode) => void;
  setBrowserFitWidth: (sessionId: string, enabled: boolean) => void;
  openTool: (sessionId: string, toolCallId: string, toolSessionId?: string | null) => void;
  openFilePreview: (sessionId: string, target: FilePreviewTarget) => void;
  openArtifact: (sessionId: string, target: OpenTarget) => void;
  incrementForceOpenFilesPicker: (sessionId: string) => void;
};

function patch(
  state: WorkbenchStore,
  sessionId: string,
  next: Partial<WorkbenchSessionState>,
): Partial<WorkbenchStore> {
  const current = state.sessions[sessionId] ?? DEFAULT_STATE;
  return {
    sessions: { ...state.sessions, [sessionId]: { ...current, ...next } },
  };
}

export const useWorkbenchStore = create<WorkbenchStore>((set) => ({
  setBrowserFitWidth: (sessionId, enabled) =>
    set((state) => patch(state, sessionId, { browserFitWidth: enabled })),
  sessions: readPersistedWorkbenchSessions(),
  setMode: (sessionId, mode) =>
    set((state) => patch(state, sessionId, { mode, toolCallId: null, toolSessionId: null, filePreview: null, artifactTarget: null })),
  openTool: (sessionId, toolCallId, toolSessionId = null) =>
    set((state) => patch(state, sessionId, { mode: "tool", toolCallId, toolSessionId, filePreview: null, artifactTarget: null })),
  openFilePreview: (sessionId, target) =>
    set((state) => patch(state, sessionId, { mode: "file-preview", toolCallId: null, toolSessionId: null, filePreview: target, artifactTarget: null })),
  openArtifact: (sessionId, target) =>
    set((state) => patch(state, sessionId, { mode: "file-preview", toolCallId: null, toolSessionId: null, filePreview: null, artifactTarget: target })),
  incrementForceOpenFilesPicker: (sessionId) =>
    set((state) => {
      const current = state.sessions[sessionId] ?? DEFAULT_STATE;
      return {
        sessions: {
          ...state.sessions,
          [sessionId]: { ...current, forceOpenFilesPicker: current.forceOpenFilesPicker + 1 },
        },
      };
    }),
}));

export function useWorkbenchSession(sessionId: string): WorkbenchSessionState {
  return useWorkbenchStore((state) => state.sessions[sessionId] ?? DEFAULT_STATE);
}

/**
 * 工作台的打开是由布局（session-page）掌管右栏开关的，深层的对话流卡片
 * 无法直接 setSidePanelState，因此复用现有的 window 事件模式（参考
 * `openwork-close-right-pane`）：卡片 dispatch，本会话的 session-page 监听
 * 后把右栏切到工作台。
 */
export const OPEN_WORKBENCH_EVENT = "openwork-open-workbench";

/** `expand` 为真时拉宽右栏；`toggleExpand` 在放大/默认宽度间切换；`keepWidth` 时不改宽度；
 *  `toggle` 为真时切换工作台开关（已开则关，已关则开），由步骤条入口使用。 */
export type OpenWorkbenchDetail = {
  sessionId: string;
  expand?: boolean;
  toggleExpand?: boolean;
  keepWidth?: boolean;
  toggle?: boolean;
};

function requestOpenWorkbench(
  sessionId: string,
  options: boolean | { expand?: boolean; toggleExpand?: boolean; keepWidth?: boolean; toggle?: boolean } = false,
): void {
  if (typeof window === "undefined") return;
  const detail: OpenWorkbenchDetail = typeof options === "boolean"
    ? { sessionId, expand: options }
    : { sessionId, ...options };
  window.dispatchEvent(
    new CustomEvent<OpenWorkbenchDetail>(OPEN_WORKBENCH_EVENT, { detail }),
  );
}

/** Select the owning task's browser; the mounted page decides whether to reveal it. */
export function openWorkbenchInnerBrowser(sessionId: string): void {
  useWorkbenchStore.getState().setMode(sessionId, "inner-browser");
  requestOpenWorkbench(sessionId, { keepWidth: true });
}

/**
 * 对话流里点击某次工具调用卡片 → 在工作台展示其详情。
 * `panelSessionId` 是面板绑定的会话（通常即当前选中会话）；查看子会话时工具来自
 * 子会话，用 `toolSessionId` 指明其 transcript 来源。
 */
export function openWorkbenchTool(
  panelSessionId: string,
  toolCallId: string,
  toolSessionId?: string | null,
): void {
  useWorkbenchStore.getState().openTool(panelSessionId, toolCallId, toolSessionId ?? null);
  requestOpenWorkbench(panelSessionId);
}

/** 对话流里点击 result_file 的「预览」→ 在工作台直接预览该交付物（有内容，常规 580）。 */
export function openWorkbenchFilePreview(
  sessionId: string,
  target: FilePreviewTarget,
  options?: { expand?: boolean },
): void {
  useWorkbenchStore.getState().openFilePreview(sessionId, target);
  // `expand: false`：侧栏「文件/产物」下拉选择，保持窄栏；拉宽由右上角按钮显式切换。
  if (options?.expand === false) {
    requestOpenWorkbench(sessionId, { keepWidth: true });
    return;
  }
  requestOpenWorkbench(sessionId);
}

/** 对话流里点击 result_url 的「打开」→ 在工作台用 iframe 打开该网页（有内容，常规 580）。 */
export function openWorkbenchUrlPreview(sessionId: string, target: { url: string; name: string }): void {
  useWorkbenchStore.getState().openFilePreview(sessionId, { ...target, asWebpage: true });
  requestOpenWorkbench(sessionId);
}

/**
 * 点击工作区交付物(交付物卡 / 文件列表的 file target)→ 在工作台就地预览/编辑。
 * 选中文件不改变侧栏宽度（放大由右上角按钮显式切换）。
 */
export function openWorkbenchArtifact(sessionId: string, target: OpenTarget): void {
  useWorkbenchStore.getState().openArtifact(sessionId, target);
  requestOpenWorkbench(sessionId, { keepWidth: true });
}

/**
 * 点击「第 N 步 / 共 M 步」步骤条 → 切换工作台开关（已开则关，已关则开）。
 * 打开时切到代办（todos）面板；关闭时仅收起右栏。
 */
export function toggleWorkbenchTodos(sessionId: string): void {
  useWorkbenchStore.getState().setMode(sessionId, "todos");
  requestOpenWorkbench(sessionId, { toggle: true, keepWidth: true });
}

/**
 * 点击「查看所有产物」→ 在工作台打开文件面板（默认 mode 即 "files"）。
 * 切换 primary mode 为 "files" 并请求展开右栏，同时触发文件选择器自动展开。
 */
export function openWorkbenchFiles(sessionId: string): void {
  useWorkbenchStore.getState().setMode(sessionId, "files");
  useWorkbenchStore.getState().incrementForceOpenFilesPicker(sessionId);
  requestOpenWorkbench(sessionId);
}

useWorkbenchStore.subscribe((state) => {
  persistWorkbenchSessions(state.sessions);
});
