/** @jsxImportSource react */
import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import type { DynamicToolUIPart, ToolUIPart, UIMessage } from "ai";
import {
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  Circle,
  Clock3,
  List,
  Maximize2,
  Minimize2,
  Wrench,
  X,
} from "lucide-react"
import { SidebarFilterIcon } from "@/react-app/domains/shared/sidebar-brand-icons";
import { SessionRightRailGlyph } from "../../../design-system/mw-glyphs";

import { t } from "@/i18n";
import { revealDesktopItemInDir } from "@/app/lib/desktop";
import type { OpenworkServerClient } from "@/app/lib/openwork-server";
import type { TodoItem } from "@/app/types";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu";
import { toast } from "@/components/ui/sonner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { WorkbenchToolDetail, toolDetailMeta } from "./workbench-tool-detail";
import { ArtifactIcon } from "../artifacts/artifact-icon";
import {
  deriveArtifactMenuState,
  quoteArtifactFileMatched,
  quoteArtifactToComposer,
  revealArtifactInFolder,
  saveArtifactAs,
} from "../artifacts/artifact-actions";
import { ArtifactContextMenuContent, type ArtifactMenuBridge } from "../artifacts/artifact-context-menu";
import type { OpenTarget } from "../artifacts/open-target";
import type { SessionSurfaceProps } from "../surface/session-surface";
import { FilePreviewView } from "../artifacts/remote-file-preview";
import {
  resultFilePreviewUrl,
  type FilePreviewTarget,
} from "../artifacts/file-preview";
import { ArtifactPanelView } from "../artifacts/artifact-panel";
import BrowserPlaceholder from "../../browser/BrowserPlaceholder";
import {clearBrowserStartup} from "../../browser/browser-startup-store";
import fullscreenExitIcon from "../../browser/assets/browserPlaceholder/fullscreen-exit-icon.svg";
import fullscreenIcon from "../../browser/assets/browserPlaceholder/fullscreen-icon.svg";
import webAdaptIcon from "../../browser/assets/browserPlaceholder/web-adapt-icon.svg";
import webRestoreIcon from "../../browser/assets/browserPlaceholder/web-restore-icon.svg";
import { browserErrorMessage, useBrowserDisplayState } from "../../browser/utils/useBrowserDisplayState";
import { useSessionQueueStore } from "../surface/session-queue-store";
import { createPromptMessageId } from "../sync/prompt-request-id";
import { SidePanel } from "./side-panel";
import { transcriptKey } from "../sync/session-sync";
import {
  OPEN_WORKBENCH_EVENT,
  getWorkbenchMenuModes,
  useWorkbenchSession,
  useWorkbenchStore,
  type OpenWorkbenchDetail,
  type WorkbenchMode,
  type WorkbenchPrimaryMode,
} from "./workbench-store";
import { resolveWorkspaceFileAbsolutePath } from "../artifacts/workspace-file-path";
import { getResolvedThemeMode } from "@/app/theme";
import { isElectronRuntime } from "@/app/utils";
import {
  browserScopeIsActive,
  type BrowserPanelScope,
  usePanelTabStore,
  useSessionPanelState,
} from "./panel-tab-store";
import { getElectronBrowser, getNativeMenuBounds } from "./utils";
import { FilesEmptyIllustration } from "./files-empty-illustration";

/** 与会话页 transcript / 文件预览画布一致的细滚动条（MasterGo：6px · #DCE1E6 · 圆角 10）。 */
const WORKBENCH_SCROLLBAR_CLASS =
  "[scrollbar-width:thin] [scrollbar-color:var(--mw-gray-6)_transparent] " +
  "[&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar]:h-1.5 [&::-webkit-scrollbar-track]:bg-transparent " +
  "[&::-webkit-scrollbar-thumb]:rounded-[10px] [&::-webkit-scrollbar-thumb]:bg-[var(--mw-gray-6)] " +
  "hover:[&::-webkit-scrollbar-thumb]:bg-[var(--mw-gray-4)]";

/** MasterGo「打开所在文件夹」图标（对话-预览pdf文件-展开 · 236:14810，文件夹形态）。 */
function RevealInFolderIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 11.73 11.2"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden
    >
      <path
        d="M5.172267,0C5.6384244,-0.00001502037,6.0917568,0.15265666,6.4629335,0.43466663L7.4421334,1.1789334L9.0666666,1.1789334C10.539466,1.1789334,11.733333,2.3728001,11.733333,3.8456001L11.733333,8.5333338C11.733333,10.006133,10.539466,11.2,9.0666666,11.2L2.6666667,11.2C1.1938666,11.2,0,10.006133,0,8.5333338L0,2.6666667C0,1.1938667,1.1938666,0,2.6666667,0L5.172267,0Z M5.172267,0.93333322L2.6666667,0.93333322C1.7335352,0.93330783,0.96784937,1.6720017,0.93440002,2.6045334L0.9333334,2.6666667L0.9333334,8.5333338C0.93330824,9.466465,1.6720018,10.232151,2.6045332,10.265601L2.6666667,10.266666L9.0666666,10.266666C9.9997978,10.266692,10.765483,9.527998,10.798933,8.5954666L10.8,8.5333338L10.8,3.8456001C10.800025,2.9124691,10.061332,2.1467831,9.1288004,2.1133335L9.0666666,2.1122668L7.4421334,2.1122668C7.2591243,2.1122844,7.0801477,2.0584989,6.9274669,1.9576L6.8773332,1.9221334L5.8984008,1.1781334C5.7073779,1.0329083,5.4772024,0.94828779,5.2376003,0.93520015L5.172267,0.93333322Z"
        fill="currentColor"
      />
      <path
        d="M5.3331902375,7C5.5833649375,7.00011520386,5.7889447375,7.19748764,5.7992463375,7.44745025C5.8095479375,7.69741291,5.6209068375,7.91103286,5.3715901375,7.93173373L5.3331902375,7.93333358L3.1998569675,7.93333358C2.9496822375,7.93321842,2.7441024785,7.73584598,2.73380088806,7.48588333C2.7234989163,7.23592071,2.9121402775,7.022301484,3.1614570575,7.001600647L3.1998565775,7L5.3331902375,7Z"
        fill="currentColor"
      />
    </svg>
  );
}

/**
 * 右栏工作台 —— MasterGo「右侧边栏」：顶部总菜单切换 产物 / 待办 / 灵犀浏览器，
 * 展开默认「文件」。另有工具调用详情 / 文件预览两个上下文视图。
 */
export type WorkbenchPanelProps = {
  sessionId: string;
  workspaceId: string;
  serverWorkspaceId: string;
  /** Workspace root abs path — needed to open workspace artifacts externally. */
  workspaceRoot: string;
  todos: TodoItem[];
  fileTargets: OpenTarget[];
  onOpenTarget: (target: OpenTarget) => void;
  onClose: () => void;
  /** Used to fetch a subagent child session's transcript on demand. */
  client: OpenworkServerClient | null;
  /** Disables the local file-catalog tree (远程暂不支持). */
  isRemoteWorkspace: boolean;
  /**
   * 「添加到对话框」引用值同源的数据源（引擎 file.list 列表，与 composer @ 引用
   * 同一封装/缓存）。文件产物的 quote 须经列表匹配取 @ 同形态路径（FILE-33）；
   * 缺失时文件产物的菜单项置灰，URL 产物不受影响。
   */
  searchFiles?: SessionSurfaceProps["searchFiles"];
  /** 右栏是否处于全屏放大态（由 session-page 布局驱动，避免本地状态与布局脱节）。 */
  expanded?: boolean;
};

function useTranscript(workspaceId: string, sessionId: string): UIMessage[] {
  const query = useQuery<UIMessage[]>({
    queryKey: transcriptKey(workspaceId, sessionId),
    queryFn: async () => [],
    enabled: false,
  });
  return query.data ?? [];
}

function findToolPart(
  messages: UIMessage[],
  toolCallId: string,
): ToolUIPart | DynamicToolUIPart | null {
  for (const message of messages) {
    for (const part of message.parts) {
      if ("toolCallId" in part && part.toolCallId === toolCallId) {
        return part as ToolUIPart | DynamicToolUIPart;
      }
    }
  }
  return null;
}

/** MasterGo「对话-预览工作台-待办」状态色。 */
const TODO_PENDING = "#87A0CF";
const TODO_RUNNING = "var(--mw-brand)";
const TODO_DONE = "#22CE76";
const TODO_PENDING_BG = "var(--mw-gray-9)";
const TODO_RUNNING_BG = "var(--mw-brand-bg)";
const TODO_DONE_BG = "#ECFCF4";

function todoStatusKey(status: string): "pending" | "in_progress" | "completed" {
  if (status === "completed" || status === "cancelled") return "completed";
  if (status === "in_progress") return "in_progress";
  return "pending";
}

function TodoStatusIcon({ status }: { status: string }) {
  const key = todoStatusKey(status);
  if (key === "completed") {
    return <CheckCircle2 className="size-[14px] shrink-0" style={{ color: TODO_DONE }} aria-hidden />;
  }
  if (key === "in_progress") {
    return <Clock3 className="size-[14px] shrink-0" style={{ color: TODO_RUNNING }} aria-hidden />;
  }
  return <Circle className="size-[14px] shrink-0" style={{ color: TODO_PENDING }} aria-hidden />;
}

function TodoStatusBadge({ status }: { status: string }) {
  const key = todoStatusKey(status);
  const styles =
    key === "completed"
      ? { background: TODO_DONE_BG, color: TODO_DONE }
      : key === "in_progress"
        ? { background: TODO_RUNNING_BG, color: TODO_RUNNING }
        : { background: TODO_PENDING_BG, color: TODO_PENDING };
  const label =
    key === "completed"
      ? t("workbench.todo_status_completed")
      : key === "in_progress"
        ? t("workbench.todo_status_in_progress")
        : t("workbench.todo_status_pending");
  return (
    <span
      className="mt-2 inline-flex h-[22px] items-center rounded-[4px] px-1 text-[12px] leading-[20px]"
      style={styles}
    >
      {label}
    </span>
  );
}

/** 待办统计超过 99 时显示 99+。 */
function formatTodoCount(count: number): string {
  return count > 99 ? "99+" : String(count);
}

type TodoFilter = "all" | "pending" | "in_progress" | "completed";

const TODO_FILTERS: TodoFilter[] = ["all", "pending", "in_progress", "completed"];

function todoFilterLabel(filter: TodoFilter): string {
  if (filter === "all") return t("workbench.todo_filter_all");
  if (filter === "completed") return t("workbench.todo_status_completed");
  if (filter === "in_progress") return t("workbench.todo_status_in_progress");
  return t("workbench.todo_status_pending");
}

/** MasterGo 右侧边栏「待办」：筛选下拉 + 统计胶囊 + 卡片列表。 */
function TodosView({ todos }: { todos: TodoItem[] }) {
  const [filter, setFilter] = React.useState<TodoFilter>("all");
  const counts = {
    pending: todos.filter((todo) => todoStatusKey(todo.status) === "pending").length,
    in_progress: todos.filter((todo) => todoStatusKey(todo.status) === "in_progress").length,
    completed: todos.filter((todo) => todoStatusKey(todo.status) === "completed").length,
  };
  const visibleTodos =
    filter === "all" ? todos : todos.filter((todo) => todoStatusKey(todo.status) === filter);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 space-y-4 px-4 py-3">
        <div className="flex items-center justify-between">
          <span className="text-[14px] leading-[22px] text-[var(--mw-gray-1)]">
            {t("workbench.mode_todos")}
          </span>
          <DropdownMenu>
            <DropdownMenuTrigger
              className="inline-flex items-center gap-2 bg-transparent p-0 text-left text-[14px] leading-[22px] text-[var(--mw-gray-1)] outline-none transition-colors hover:text-[var(--mw-brand)] focus-visible:text-[var(--mw-brand)] data-popup-open:text-[var(--mw-brand)]"
              aria-label={t("workbench.todo_filter")}
            >
              <span>{todoFilterLabel(filter)}</span>
              <SidebarFilterIcon className="size-4 shrink-0 text-[var(--mw-gray-3)]" aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              side="bottom"
              sideOffset={6}
              className="w-[100px] min-w-[100px] rounded-[4px] border border-[var(--mw-gray-6)] bg-[var(--mw-surface)] p-1 shadow-[0px_2px_8px_0px_rgba(0,0,0,0.15)] dark:border-[color:var(--mw-divider)] dark:bg-[var(--mw-dropdown-surface)] dark:shadow-[0_0_10px_rgba(0,0,0,0.1)]"
            >
              {TODO_FILTERS.map((option) => {
                const active = option === filter;
                return (
                  <DropdownMenuItem
                    key={option}
                    onClick={() => setFilter(option)}
                    className={cn(
                      "cursor-pointer rounded-[3px] px-2 py-1.5 text-[13px] outline-none",
                      active
                        ? "bg-[var(--mw-brand-bg)] text-[var(--mw-brand)] focus:bg-[var(--mw-brand-bg)] focus:text-[var(--mw-brand)] data-highlighted:bg-[var(--mw-brand-bg)] data-highlighted:text-[var(--mw-brand)]"
                        : "text-[var(--mw-gray-1)] focus:bg-[var(--mw-gray-9)] data-highlighted:bg-[var(--mw-gray-9)]",
                    )}
                  >
                    {todoFilterLabel(option)}
                  </DropdownMenuItem>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <div className="flex flex-wrap gap-3">
          {filter === "all" || filter === "pending" ? (
            <CountChip
              style={{ background: TODO_PENDING_BG, color: TODO_PENDING }}
              icon={<Circle className="size-3.5" aria-hidden />}
              label={t("workbench.todo_count_pending", { count: formatTodoCount(counts.pending) })}
            />
          ) : null}
          {filter === "all" || filter === "in_progress" ? (
            <CountChip
              style={{ background: TODO_RUNNING_BG, color: TODO_RUNNING }}
              icon={<Clock3 className="size-3.5" aria-hidden />}
              label={t("workbench.todo_count_running", { count: formatTodoCount(counts.in_progress) })}
            />
          ) : null}
          {filter === "all" || filter === "completed" ? (
            <CountChip
              style={{ background: TODO_DONE_BG, color: TODO_DONE }}
              icon={<CheckCircle2 className="size-3.5" aria-hidden />}
              label={t("workbench.todo_count_completed", { count: formatTodoCount(counts.completed) })}
            />
          ) : null}
        </div>
      </div>
      {visibleTodos.length === 0 ? (
        <WorkbenchEmptyState />
      ) : (
        <div
          className={cn(
            "min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-y-contain px-4 pb-4",
            WORKBENCH_SCROLLBAR_CLASS,
          )}
        >          {visibleTodos.map((todo, index) => (
            <div
              key={`${todo.id || todo.content}-${index}`}
              className="flex items-start gap-2 rounded-[6px] border border-[var(--mw-gray-7)] bg-transparent px-3 py-3"
            >
              <div className="mt-0.5 flex size-3.5 shrink-0 items-center justify-center">
                <TodoStatusIcon status={todo.status} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="break-words text-[14px] leading-[22px] font-medium text-[var(--mw-gray-1)]">
                  {todo.content}
                </div>
                <TodoStatusBadge status={todo.status} />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** 「文件」下拉：无背景触发器；选项为会话产出文件。 */
function FilesPickerDropdown({
  fileTargets,
  activeId,
  onSelect,
  forceOpenTrigger,
  artifactMenu,
}: {
  fileTargets: OpenTarget[];
  activeId: string | null;
  onSelect: (target: OpenTarget) => void;
  /** 每次 +1 触发 DropdownMenu 自动展开（从消息气泡「查看所有产物」入口）。 */
  forceOpenTrigger?: number;
  /** 产物右键菜单桥；缺省（如桥不可用）不挂右键菜单。 */
  artifactMenu?: ArtifactMenuBridge;
}) {
  const labelClass =
    "inline-flex items-center gap-2 bg-transparent p-0 text-left text-[14px] leading-[22px] text-[var(--mw-gray-1)]";

  const [open, setOpen] = React.useState(false);

  // forceOpenTrigger 变化时自动展开 DropdownMenu（打开工作台查看产物场景）。
  React.useEffect(() => {
    if (forceOpenTrigger && forceOpenTrigger > 0) {
      setOpen(true);
    }
  }, [forceOpenTrigger]);

  // 下方已有空状态时，「文件」仅作标题，不再弹出「暂无产出文件」下拉。
  if (fileTargets.length === 0) {
    return (
      <div className={labelClass} aria-label={t("workbench.mode_files")}>
        <span>{t("workbench.mode_files")}</span>
        <ChevronDown className="size-3.5 shrink-0 text-[var(--mw-gray-3)]" aria-hidden />
      </div>
    );
  }

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger
        className={cn(
          labelClass,
          "outline-none transition-colors hover:text-[var(--mw-brand)] focus-visible:text-[var(--mw-brand)] data-popup-open:text-[var(--mw-brand)]",
        )}
        aria-label={t("workbench.mode_files")}
      >
        <span>{t("workbench.mode_files")}</span>
        <ChevronDown className="size-3.5 shrink-0 text-[var(--mw-gray-3)]" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        side="bottom"
        sideOffset={6}
        className="max-h-72 w-[230px] overflow-y-auto rounded-[4px] border border-[var(--mw-gray-6)] bg-[var(--mw-surface)] p-1 shadow-[0px_2px_8px_0px_rgba(0,0,0,0.15)] dark:border-[color:var(--mw-divider)] dark:bg-[var(--mw-dropdown-surface)] dark:shadow-[0_0_10px_rgba(0,0,0,0.1)]"
      >
        {fileTargets.map((target) => {
          const active = target.id === activeId;
          const item = (
            <DropdownMenuItem
              key={target.id}
              onClick={() => onSelect(target)}
              className={cn(
                "cursor-pointer gap-2 rounded-[3px] px-2 py-1.5 text-[13px] outline-none",
                active
                  ? "bg-[var(--mw-brand-bg)] text-[var(--mw-brand)] focus:bg-[var(--mw-brand-bg)] focus:text-[var(--mw-brand)] data-highlighted:bg-[var(--mw-brand-bg)] data-highlighted:text-[var(--mw-brand)]"
                  : "text-[var(--mw-gray-1)] focus:bg-[var(--mw-gray-9)] data-highlighted:bg-[var(--mw-gray-9)]",
              )}
            >
              <ArtifactIcon type={target.preview} className="size-4 shrink-0" />
              <span className="min-w-0 flex-1 truncate">{target.name}</span>
            </DropdownMenuItem>
          );
          if (!artifactMenu) return item;
          // 右键菜单经 ContextMenuTrigger render 透传挂在下拉项上（Base UI 组合）。
          return (
            <ContextMenu key={target.id}>
              <ContextMenuTrigger render={item}>
                <ArtifactIcon type={target.preview} className="size-4 shrink-0" />
                <span className="min-w-0 flex-1 truncate">{target.name}</span>
              </ContextMenuTrigger>
              <ArtifactContextMenuContent
                state={artifactMenu.stateFor(target)}
                onOpen={() => artifactMenu.onOpen(target)}
                onReveal={() => artifactMenu.onReveal(target)}
                onSaveAs={() => artifactMenu.onSaveAs(target)}
                onQuote={() => artifactMenu.onQuote(target)}
              />
            </ContextMenu>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** MasterGo 侧栏空状态：与文件/待办无数据一致（插画 +「暂无数据」）。 */
function WorkbenchEmptyState() {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 px-6 pb-16">
      <FilesEmptyIllustration />
      <p className="text-center text-[13px] leading-[22px] text-[var(--mw-gray-3)]">
        {t("workbench.files_no_data")}
      </p>
    </div>
  );
}

/** 顶部菜单栏右侧：已打开/选中文件的标题标签；点击靠右的标签时滚到可视区中间。 */
function OpenFileTabs({
  tabs,
  activeId,
  compact,
  onSelect,
  onCloseTab,
  artifactMenu,
}: {
  tabs: OpenTarget[];
  activeId: string | null;
  /** 侧栏未放大时标题更窄，放大后放宽。 */
  compact?: boolean;
  onSelect: (target: OpenTarget) => void;
  onCloseTab: (target: OpenTarget) => void;
  /** 产物右键菜单桥；缺省不挂右键菜单。 */
  artifactMenu?: ArtifactMenuBridge;
}) {
  const scrollerRef = React.useRef<HTMLDivElement>(null);
  const tabRefs = React.useRef(new Map<string, HTMLDivElement>());

  const scrollTabIntoCenter = React.useCallback((tabId: string) => {
    const scroller = scrollerRef.current;
    const tabEl = tabRefs.current.get(tabId);
    if (!scroller || !tabEl) return;
    const scrollerRect = scroller.getBoundingClientRect();
    const tabRect = tabEl.getBoundingClientRect();
    const nextLeft =
      scroller.scrollLeft +
      (tabRect.left - scrollerRect.left) -
      (scrollerRect.width - tabRect.width) / 2;
    scroller.scrollTo({ left: Math.max(0, nextLeft), behavior: "smooth" });
  }, []);

  React.useEffect(() => {
    if (!activeId) return;
    const handle = requestAnimationFrame(() => scrollTabIntoCenter(activeId));
    return () => cancelAnimationFrame(handle);
  }, [activeId, tabs.length, scrollTabIntoCenter]);

  if (tabs.length === 0) return null;
  return (
    <div
      ref={scrollerRef}
      className="no-scrollbar flex min-w-0 flex-1 items-center gap-1 overflow-x-auto scroll-smooth"
    >
      {tabs.map((tab) => {
        const active = tab.id === activeId;
        const tabContent = (
          <>
            <button
              type="button"
              className="flex min-w-0 flex-1 items-center gap-1 text-left"
              onClick={() => {
                onSelect(tab);
                requestAnimationFrame(() => scrollTabIntoCenter(tab.id));
              }}
            >
              <ArtifactIcon type={tab.preview} className="size-3.5 shrink-0" />
              <span className="truncate">{tab.name}</span>
            </button>
            <button
              type="button"
              className="flex size-4 shrink-0 items-center justify-center rounded text-[var(--mw-gray-3)] opacity-0 transition-opacity hover:text-[var(--mw-gray-1)] group-hover:opacity-100"
              onClick={() => onCloseTab(tab)}
              aria-label={t("workbench.close_file_tab", undefined, { name: tab.name })}
            >
              <X className="size-3" aria-hidden />
            </button>
          </>
        );
        const tabClassName = cn(
          "group flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-xs transition-[max-width] duration-300 ease-out",
          compact ? "max-w-[92px]" : "max-w-[220px]",
          active
            ? "bg-[var(--mw-gray-8)] text-[var(--mw-gray-1)]"
            : "text-[var(--mw-gray-3)] hover:bg-[var(--mw-gray-9)]",
        );
        const setTabRef = (node: HTMLDivElement | null) => {
          if (node) tabRefs.current.set(tab.id, node);
          else tabRefs.current.delete(tab.id);
        };
        if (!artifactMenu) {
          return (
            <div key={tab.id} ref={setTabRef} className={tabClassName}>
              {tabContent}
            </div>
          );
        }
        // 右键菜单经 ContextMenuTrigger render 透传挂在标签 div 上（Base UI
        // 组合；ref 保留供滚动定位）。
        return (
          <ContextMenu key={tab.id}>
            <ContextMenuTrigger render={<div ref={setTabRef} className={tabClassName} />}>
              {tabContent}
            </ContextMenuTrigger>
            <ArtifactContextMenuContent
              state={artifactMenu.stateFor(tab)}
              onOpen={() => artifactMenu.onOpen(tab)}
              onReveal={() => artifactMenu.onReveal(tab)}
              onSaveAs={() => artifactMenu.onSaveAs(tab)}
              onQuote={() => artifactMenu.onQuote(tab)}
            />
          </ContextMenu>
        );
      })}
    </div>
  );
}

function ToolDetailView({
  workspaceId,
  sessionId,
  toolCallId,
}: {
  workspaceId: string;
  sessionId: string;
  toolCallId: string | null;
}) {
  const messages = useTranscript(workspaceId, sessionId);
  const part = toolCallId ? findToolPart(messages, toolCallId) : null;
  if (!part) {
    return <EmptyHint icon={<Wrench className="size-5" />} text="该工具调用已不在当前会话中" />;
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <WorkbenchToolDetail part={part} />
    </div>
  );
}

function CountChip({
  style,
  icon,
  label,
}: {
  style: React.CSSProperties;
  icon: React.ReactNode;
  label: string;
}) {
  return (
    <span
      className="inline-flex h-[26px] items-center gap-1 rounded-full px-2 text-[12px] leading-[20px]"
      style={style}
    >
      {icon}
      {label}
    </span>
  );
}

function EmptyHint({ icon, text }: { icon: React.ReactNode; text: string }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center text-[var(--mw-gray-3)]">
      <span className="text-[var(--mw-gray-4)]">{icon}</span>
      <span className="text-[14px] leading-[22px]">{text}</span>
    </div>
  );
}

const CONTEXTUAL_TITLE_KEYS: Record<Extract<WorkbenchMode, "tool" | "file-preview">, string> = {
  tool: "workbench.tool_call_detail_title",
  "file-preview": "workbench.file_preview_title",
};

const PRIMARY_MODES = getWorkbenchMenuModes(isElectronRuntime());

const PRIMARY_MODE_LABEL_KEY: Record<WorkbenchPrimaryMode, string> = {
  files: "workbench.mode_files",
  todos: "workbench.mode_todos",
  browser: "workbench.mode_browser",
  "inner-browser": "workbench.mode_inner_browser",
};

function primaryModeLabel(mode: WorkbenchPrimaryMode): string {
  return t(PRIMARY_MODE_LABEL_KEY[mode]);
}

function isPrimaryMode(mode: WorkbenchMode): mode is WorkbenchPrimaryMode {
  return mode === "files" || mode === "todos" || mode === "browser" || mode === "inner-browser";
}

/** 判断 OpenTarget 是否对应当前 `filePreview`（URL 预览没有 artifactTarget）。 */
function matchesFilePreview(target: OpenTarget, preview: FilePreviewTarget): boolean {
  if (target.name === preview.name) return true;
  if (target.value === preview.url) return true;
  const previewUrl = resultFilePreviewUrl(target.value);
  return previewUrl !== null && previewUrl === preview.url;
}

function findTabForFilePreview(
  tabs: OpenTarget[],
  preview: FilePreviewTarget | null,
): OpenTarget | null {
  if (!preview) return null;
  return tabs.find((tab) => matchesFilePreview(tab, preview)) ?? null;
}

/** 右栏展开后，收起按钮在侧栏顶栏最右侧（MasterGo 右侧收起）。hover 提示同会话顶栏搜索 tip。 */
function WorkbenchRailCloseButton({ onClose }: { onClose: () => void }) {
  return (
    <Tooltip disableHoverablePopup>
      <TooltipTrigger
        render={(
          <button
            type="button"
            onClick={onClose}
            aria-label={t("session.hide_right_rail")}
            className="flex size-4 shrink-0 items-center justify-center text-[var(--mw-gray-3)] transition-colors hover:text-[var(--mw-brand)] dark:text-dls-secondary dark:hover:text-dls-accent"
          >
            <SessionRightRailGlyph className="size-4" />
          </button>
        )}
      />
      <TooltipContent side="left" sideOffset={6} showArrow>
        {t("session.hide_right_rail")}
      </TooltipContent>
    </Tooltip>
  );
}

/** MasterGo 右侧边栏总菜单：点击菜单 icon 弹出产物、待办和灵犀浏览器。 */
function WorkbenchModeMenu({
  mode,
  onSelect,
}: {
  mode: WorkbenchPrimaryMode;
  onSelect: (mode: WorkbenchPrimaryMode) => void;
}) {
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const [open, setOpen] = React.useState(false);
  const showNativeOverlay = isElectronRuntime()
    && typeof window.__MOBILEWORK_ELECTRON__?.menuOverlay?.show === "function";

  const openNativeMenu = React.useCallback(async () => {
    const trigger = triggerRef.current;
    const show = window.__MOBILEWORK_ELECTRON__?.menuOverlay?.show;
    if (!trigger || !show || open) return;

    const itemCount = PRIMARY_MODES.length;
    // 与面板 DOM 一致：p-3 / 行高 22 + py-0.5 / gap-2 / 1px border；外圈 8px 给阴影
    const panelPad = 12;
    const itemHeight = 22 + 4; // leading-22 + py-0.5
    const itemGap = 8;
    const border = 2;
    const shadowPad = 8;
    const width = 128 + shadowPad * 2;
    const height = shadowPad * 2
      + border
      + panelPad * 2
      + itemCount * itemHeight
      + Math.max(0, itemCount - 1) * itemGap;
    setOpen(true);
    try {
      const itemId = await show({
        source: "workbench-mode",
        variant: "workbench",
        // overlay 独立文档不跟主窗主题切换；浅色必须仍是浅底，深色才用 dropdown-surface。
        theme: getResolvedThemeMode(),
        // 阴影 gutter 向左/上各偏 8px，面板视觉仍贴在 trigger 下方 8px
        bounds: getNativeMenuBounds(
          trigger,
          { width, height },
          { x: -shadowPad, y: 8 - shadowPad },
        ),
        items: PRIMARY_MODES.map((option) => ({
          id: option,
          label: primaryModeLabel(option),
          active: option === mode,
        })),
      });
      const selectedMode = PRIMARY_MODES.find((option) => option === itemId);
      if (selectedMode) {
        onSelect(selectedMode);
      }
    } finally {
      setOpen(false);
    }
  }, [mode, onSelect, open]);

  // Electron：用顶层 WebContentsView overlay，盖在原生浏览器之上，无需 hide 浏览器。
  if (showNativeOverlay) {
    return (
      <button
        ref={triggerRef}
        type="button"
        onClick={() => {
          void openNativeMenu();
        }}
        className={cn(
          "flex size-4 items-center justify-center text-[var(--mw-gray-1)] outline-none transition-colors hover:text-[var(--mw-brand)] focus-visible:ring-2 focus-visible:ring-[rgba(var(--dls-accent-rgb),0.24)]",
          open && "text-[var(--mw-brand)]",
        )}
        aria-label={t("workbench.switch_mode")}
        aria-expanded={open}
        aria-haspopup="menu"
      >
        <List className="size-4" strokeWidth={2} aria-hidden />
      </button>
    );
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className="flex size-4 items-center justify-center text-[var(--mw-gray-1)] outline-none transition-colors hover:text-[var(--mw-brand)] focus-visible:ring-2 focus-visible:ring-[rgba(var(--dls-accent-rgb),0.24)] data-popup-open:text-[var(--mw-brand)]"
        aria-label={t("workbench.switch_mode")}
      >
        <List className="size-4" strokeWidth={2} aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        side="bottom"
        sideOffset={8}
        className="z-[100] min-w-[128px] rounded-[4px] border border-[var(--mw-gray-6)] bg-[var(--mw-surface)] p-3 shadow-[0px_2px_8px_0px_rgba(0,0,0,0.15)] dark:border-[color:var(--mw-divider)] dark:bg-[var(--mw-dropdown-surface)] dark:shadow-[0_0_10px_rgba(0,0,0,0.1)]"
      >
        <div className="flex flex-col gap-2">
          {PRIMARY_MODES.map((option) => {
            const active = option === mode;
            return (
              <DropdownMenuItem
                key={option}
                onClick={() => onSelect(option)}
                className={cn(
                  "cursor-pointer whitespace-nowrap rounded-[3px] px-2 py-0.5 text-[14px] leading-[22px] outline-none",
                  active
                    ? "bg-[var(--mw-brand-bg)] text-[var(--mw-brand)] focus:bg-[var(--mw-brand-bg)] focus:text-[var(--mw-brand)] data-highlighted:bg-[var(--mw-brand-bg)] data-highlighted:text-[var(--mw-brand)]"
                    : "text-[var(--mw-gray-1)] focus:bg-[var(--mw-gray-9)] focus:text-[var(--mw-gray-1)] data-highlighted:bg-[var(--mw-gray-9)] data-highlighted:text-[var(--mw-gray-1)]",
                )}
              >
                {primaryModeLabel(option)}
              </DropdownMenuItem>
            );
          })}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function WorkbenchPanel(props: WorkbenchPanelProps) {
  // 标签与下拉框等临时状态属于当前任务。统一在入口按工作区、会话重建，
  // 避免切换任务复用组件时，把上一任务的文件交给当前任务读取。
  return <WorkbenchSessionPanel key={JSON.stringify([props.workspaceId, props.sessionId])} {...props} />;
}

function WorkbenchSessionPanel({
  sessionId,
  workspaceId,
  serverWorkspaceId,
  workspaceRoot,
  todos,
  fileTargets,
  onOpenTarget,
  onClose,
  client,
  isRemoteWorkspace,
  searchFiles,
  expanded = false,
}: WorkbenchPanelProps) {
  // 全屏稿面内容距窗口左右各 16px，不跟字号缩放。
  const horizontalInset = expanded ? "px-[16px]" : "px-4";
  const {
    mode, browserFitWidth, toolCallId, toolSessionId,
    filePreview, artifactTarget, forceOpenFilesPicker,
  } = useWorkbenchSession(sessionId);
  const setMode = useWorkbenchStore((state) => state.setMode);
  const setBrowserFitWidth = useWorkbenchStore((state) => state.setBrowserFitWidth);
  const browserPanelScope = React.useMemo<BrowserPanelScope>(() => ({
    projectId: workspaceId,
    displayRootSessionId: sessionId,
  }), [sessionId, workspaceId]);
  const sessionPanelState = useSessionPanelState(browserPanelScope);
  const [openFileTabs, setOpenFileTabs] = React.useState<OpenTarget[]>([]);
  // 选中文件/URL 预览后仍走文件 chrome（「文件」下拉在上、标题在下）；仅工具详情用上下文返回条。
  const hasFileSelection = mode === "file-preview" && (artifactTarget !== null || filePreview !== null);
  const isContextual = mode === "tool";
  const primaryMode: WorkbenchPrimaryMode = isPrimaryMode(mode) ? mode : "files";
  const showFilesChrome = mode === "files" || hasFileSelection;
  const { state: browserState, error: browserError, retry: retryBrowser } = useBrowserDisplayState(sessionId, mode === "inner-browser", true);
  const [isClosingBrowser, setIsClosingBrowser] = React.useState(false);
  React.useEffect(() => {
    if (browserError) toast.error(browserError);
  }, [browserError]);
  const handleCloseBrowser = async () => {
    if (isClosingBrowser) return;
    setIsClosingBrowser(true);
    try {
      await window.electronAPIBrower.deleteView(sessionId);
      clearBrowserStartup(sessionId);
      setBrowserFitWidth(sessionId, false);
      onClose();
    } catch (error) {
      toast.error(browserErrorMessage(error));
    } finally {
      setIsClosingBrowser(false);
    }
  };
  const activePreviewTab = findTabForFilePreview(openFileTabs, filePreview);
  const activeFileId = artifactTarget?.id ?? activePreviewTab?.id ?? null;
  const selectedFileTitle = artifactTarget?.name ?? filePreview?.name ?? null;
  // 工具所在会话：默认即面板会话；查看子会话时工具来自子会话。
  const toolTranscriptSessionId = toolSessionId ?? sessionId;

  // 工具详情：把工具名称 / 图标 / 状态整合进「返回条」（替换原「工具调用详情」文字），
  // 不再单独占一行。仅当能在该会话定位到该工具调用时才整合展示。
  const transcript = useTranscript(workspaceId, toolTranscriptSessionId);
  const toolPart = mode === "tool" && toolCallId ? findToolPart(transcript, toolCallId) : null;
  const toolMeta = toolPart ? toolDetailMeta(toolPart) : null;
  const contextualTitle =
    mode === "tool"
      ? t(CONTEXTUAL_TITLE_KEYS.tool)
      : filePreview?.asWebpage
        ? t("workbench.webpage_preview_title")
        : t(CONTEXTUAL_TITLE_KEYS["file-preview"]);

  React.useEffect(() => {
    if (!artifactTarget) return;
    setOpenFileTabs((prev) => (
      prev.some((tab) => tab.id === artifactTarget.id) ? prev : [...prev, artifactTarget]
    ));
  }, [artifactTarget]);

  // 远端交付物走 `filePreview` 时，把对应文件目标同步进顶部标签，关闭标签才能清掉预览。
  React.useEffect(() => {
    if (!filePreview) return;
    const match = fileTargets.find((target) => matchesFilePreview(target, filePreview));
    if (!match) return;
    setOpenFileTabs((prev) => (
      prev.some((tab) => tab.id === match.id) ? prev : [...prev, match]
    ));
  }, [filePreview, fileTargets]);

  const openFile = React.useCallback((target: OpenTarget) => {
    setOpenFileTabs((prev) => (
      prev.some((tab) => tab.id === target.id) ? prev : [...prev, target]
    ));
    onOpenTarget(target);
  }, [onOpenTarget]);

  const selectPrimaryMode = React.useCallback(
    (next: WorkbenchPrimaryMode) => {
      // 离开浏览器模式时清空地址并隐藏原生层，回到浏览器时显示空白页。
      if (primaryMode === "browser" && next !== "browser") {
        const browser = getElectronBrowser();
        void browser?.navigate?.("about:blank");
        void browser?.hide?.();
      }
      if (next === "browser" && isElectronRuntime()) {
        const hasBrowserTab = sessionPanelState.tabs.some((tab) => tab.type === "browser");
        if (
          !hasBrowserTab &&
          browserScopeIsActive(usePanelTabStore.getState(), browserPanelScope)
        ) {
          void window.__MOBILEWORK_ELECTRON__?.browser?.createTab?.();
        }
      }
      // 菜单选中「产物」时直接打开下拉里的第一条，避免落到空态。
      if (next === "files") {
        const firstFile = fileTargets[0];
        if (firstFile) {
          openFile(firstFile);
          return;
        }
      }
      setMode(sessionId, next);
    },
    [browserPanelScope, fileTargets, openFile, primaryMode, sessionId, sessionPanelState.tabs, setMode],
  );

  // 上下文返回条箭头：直接折叠右栏（与顶栏开关一致），并清回「文件」以免再次展开仍停在工具详情。
  const closeContextualSidebar = React.useCallback(() => {
    setMode(sessionId, "files");
    onClose();
  }, [onClose, sessionId, setMode]);

  const returnToPrimary = React.useCallback(() => {
    setMode(sessionId, "files");
  }, [sessionId, setMode]);

  // 产物右键菜单桥：文件下拉项与已打开文件标签共用。reveal/saveAs/quote 的
  // 实现收敛在 artifact-actions（与消息列表右键菜单同一份），这里只绑定当前
  // 会话上下文；远端工作区/Web 端「打开所在文件夹」置灰（FILE-27）。
  // quote 分口径：URL 产物以裸链接追加；文件产物统一经引擎文件列表匹配取
  // @ 同形态路径（不直接引用 target.value——catalog 形态可能是裸文件名，
  // 发送拼工作区根会错过会话子目录），列表缺失时菜单项置灰（FILE-33）。
  const artifactMenu = React.useMemo<ArtifactMenuBridge>(() => {
    const canReveal = isElectronRuntime() && !isRemoteWorkspace && Boolean(client);
    return {
      stateFor: (target) =>
        deriveArtifactMenuState({
          kind: target.kind,
          // 工作台的 fileTargets 均为已核验可收集（exists）的目标，可直接打开。
          canPreview: true,
          canReveal,
          canSaveAs: Boolean(client),
          canQuote: target.kind === "url" ? true : Boolean(searchFiles),
        }),
      onOpen: openFile,
      onReveal: (target) => {
        if (!client || target.kind !== "file") return;
        void revealArtifactInFolder({
          client,
          workspaceId: serverWorkspaceId,
          sessionId,
          path: target.value,
          remoteWorkspace: isRemoteWorkspace,
        });
      },
      onSaveAs: (target) => {
        if (!client) return;
        void saveArtifactAs({
          client,
          workspaceId: serverWorkspaceId,
          sessionId,
          input:
            target.kind === "url"
              ? { kind: "url", url: target.value, name: target.name }
              : { kind: "file", path: target.value, name: target.name },
        });
      },
      onQuote: (target) => {
        if (target.kind === "file" && searchFiles) {
          void quoteArtifactFileMatched({ searchFiles, sessionId, path: target.value, client, workspaceId: serverWorkspaceId });
          return;
        }
        quoteArtifactToComposer(sessionId, target);
      },
    };
  }, [client, isRemoteWorkspace, openFile, searchFiles, sessionId, serverWorkspaceId]);

  const closeFileTab = React.useCallback((target: OpenTarget) => {
    setOpenFileTabs((prev) => {
      const next = prev.filter((tab) => tab.id !== target.id);
      const closingActiveArtifact = artifactTarget?.id === target.id;
      const closingActivePreview = Boolean(
        filePreview && matchesFilePreview(target, filePreview),
      );
      if (closingActiveArtifact || closingActivePreview) {
        const fallback = next[next.length - 1];
        if (fallback) {
          onOpenTarget(fallback);
        } else {
          // 切回 files 会清掉 artifactTarget / filePreview，避免标签关了内容还在。
          setMode(sessionId, "files");
        }
      }
      return next;
    });
  }, [artifactTarget?.id, filePreview, onOpenTarget, sessionId, setMode]);

  const togglePanelExpand = React.useCallback(() => {
    if (typeof window === "undefined") return;
    window.dispatchEvent(
      new CustomEvent<OpenWorkbenchDetail>(OPEN_WORKBENCH_EVENT, {
        detail: { sessionId, toggleExpand: true },
      }),
    );
  }, [sessionId]);

  return (
    <div
      className={cn(
        "flex h-full min-h-0 flex-col bg-[var(--mw-home-pane)]",
        // 全屏深色最底层 #191B1F；收起时栏体仍是 #2F3034。
        expanded ? "dark:bg-[var(--mw-home-pane)]" : "dark:bg-[var(--mw-home-page)]",
      )}
    >
      {/* 顶部：模式菜单；上下文场景下仍保留（对齐 MasterGo 会话侧栏） */}
      {!isContextual ? (
        <div className="shrink-0">
          <div className={cn("flex items-center gap-2 border-b border-[var(--mw-gray-7)] py-3", horizontalInset)}>
            <WorkbenchModeMenu mode={primaryMode} onSelect={selectPrimaryMode} />
            {showFilesChrome ? (
              <OpenFileTabs
                tabs={openFileTabs}
                activeId={activeFileId}
                compact={!expanded}
                onSelect={openFile}
                onCloseTab={closeFileTab}
                artifactMenu={artifactMenu}
              />
            ) : null}
            <div className={cn("ml-auto flex shrink-0 items-center", mode === "inner-browser" ? "gap-1" : "gap-4")}>
              {mode === "inner-browser" ? (
                <>
                  <div className="flex h-6 shrink-0 items-center">
                    <Tooltip disableHoverablePopup>
                      <TooltipTrigger render={(
                        <button
                          type="button"
                          onClick={() => setBrowserFitWidth(sessionId, !browserFitWidth)}
                          className={cn(
                            "flex size-8 shrink-0 items-center justify-center rounded transition-colors hover:bg-[var(--mw-gray-9)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--mw-brand)]",
                            browserFitWidth
                              ? "text-[var(--mw-brand)]"
                              : "text-[var(--mw-gray-3)] hover:text-[var(--mw-gray-1)]",
                          )}
                          aria-label={t(browserFitWidth
                            ? "workbench.browser_restore_zoom"
                            : "workbench.browser_fit_width")}
                          aria-pressed={browserFitWidth}
                        >
                          <img
                            src={browserFitWidth ? webRestoreIcon : webAdaptIcon}
                            alt=""
                            aria-hidden="true"
                          />
                        </button>
                      )} />
                      <TooltipContent side="bottom" sideOffset={6} showArrow>
                        {t(browserFitWidth
                          ? "workbench.browser_restore_zoom"
                          : "workbench.browser_fit_width")}
                      </TooltipContent>
                    </Tooltip>
                    <Tooltip disableHoverablePopup>
                      <TooltipTrigger render={(
                        <button
                          type="button"
                          onClick={togglePanelExpand}
                          className="flex size-8 shrink-0 items-center justify-center rounded text-[var(--mw-gray-3)] transition-colors hover:bg-[var(--mw-gray-9)] hover:text-[var(--mw-gray-1)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--mw-brand)]"
                          aria-label={t(expanded ? "workbench.browser_exit_fullscreen" : "workbench.browser_enter_fullscreen")}
                          aria-pressed={expanded}
                        >
                          <img
                            src={expanded ? fullscreenExitIcon : fullscreenIcon}
                            alt=""
                            aria-hidden="true"
                          />
                        </button>
                      )} />
                      <TooltipContent side="bottom" sideOffset={6} showArrow>
                        {t(expanded ? "workbench.browser_exit_fullscreen" : "workbench.browser_enter_fullscreen")}
                      </TooltipContent>
                    </Tooltip>
                    <Tooltip disableHoverablePopup>
                      <TooltipTrigger render={(
                        <button
                          type="button"
                          onClick={() => void handleCloseBrowser()}
                          disabled={isClosingBrowser}
                          className="flex size-8 shrink-0 items-center justify-center rounded text-[var(--mw-gray-3)] transition-colors hover:bg-[var(--mw-gray-9)] hover:text-[var(--mw-gray-1)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--mw-brand)] disabled:opacity-50"
                          aria-label={t("workbench.close_inner_browser")}
                        >
                          <X className="size-4" aria-hidden />
                        </button>
                      )} />
                      <TooltipContent side="bottom" sideOffset={6} showArrow>
                        {t("workbench.close_inner_browser")}
                      </TooltipContent>
                    </Tooltip>
                  </div>
                  <span aria-hidden className="h-4 w-px shrink-0 bg-[var(--mw-divider)]" />
                </>
              ) : null}
              {showFilesChrome ? (
                <button
                  type="button"
                  onClick={togglePanelExpand}
                  className="flex size-6 shrink-0 items-center justify-center rounded text-[var(--mw-gray-3)] transition-colors hover:bg-[var(--mw-gray-9)] hover:text-[var(--mw-gray-1)]"
                  aria-label={t("workbench.toggle_panel_width")}
                  aria-pressed={expanded}
                >
                  {expanded ? (
                    <Minimize2 className="size-3.5" aria-hidden />
                  ) : (
                    <Maximize2 className="size-3.5" aria-hidden />
                  )}
                </button>
              ) : null}
              <WorkbenchRailCloseButton onClose={onClose} />
            </div>
          </div>
          {showFilesChrome ? (
            <div className={cn("space-y-2 py-3", horizontalInset)}>
              <FilesPickerDropdown
                fileTargets={fileTargets}
                activeId={activeFileId}
                onSelect={openFile}
                forceOpenTrigger={forceOpenFilesPicker}
                artifactMenu={artifactMenu}
              />
              {selectedFileTitle ? (
                <div className="flex items-center gap-3">
                  <span className="min-w-0 flex-1 truncate text-[14px] leading-[22px] text-[var(--mw-gray-1)]">
                    {selectedFileTitle}
                  </span>
                  {/*
                    「在文件夹中显示」只对本地工作区产物文件展示。
                    粘贴图等 data:/blob 走 filePreview、没有本机路径，点了也打不开，必须隐藏。
                  */}
                  {!isRemoteWorkspace && artifactTarget?.kind === "file" && client ? (
                    <button
                      type="button"
                      className="flex size-4 shrink-0 items-center justify-center text-[var(--mw-gray-1)] transition-colors hover:text-[var(--mw-brand)]"
                      aria-label={t("workbench.reveal_in_folder")}
                      onClick={() => {
                        // 绝对路径必须问服务端：默认工作空间的文件在会话子目录里，
                        // 渲染层算不出 dirId。见 artifacts/workspace-file-path.ts。
                        void resolveWorkspaceFileAbsolutePath(
                          client,
                          serverWorkspaceId,
                          artifactTarget.value,
                          sessionId,
                        )
                          .then((absolutePath) => revealDesktopItemInDir(absolutePath))
                          .catch((error) => {
                            toast.error(t("workbench.reveal_in_folder_failed"), {
                              description: error instanceof Error ? error.message : String(error),
                            });
                          });
                      }}
                    >
                      <RevealInFolderIcon className="size-4" />
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : (
        <div className={cn("flex shrink-0 items-center gap-2 border-b border-[var(--mw-gray-7)] py-3", horizontalInset)}>
          <WorkbenchModeMenu mode={primaryMode} onSelect={selectPrimaryMode} />
          <div className="ml-auto flex shrink-0 items-center">
            <WorkbenchRailCloseButton onClose={onClose} />
          </div>
        </div>
      )}

      {/* 上下文返回条（仅工具详情）—— MasterGo：返回箭头 + 彩色图标 + 标题；文件预览已并入上方「文件」chrome */}
      {isContextual ? (
        <div className={cn("flex shrink-0 items-center gap-1.5 py-3", horizontalInset)}>
          <button
            type="button"
            onClick={closeContextualSidebar}
            className="flex size-[18px] shrink-0 items-center justify-center text-[var(--mw-gray-1)] transition-colors hover:text-[var(--mw-brand)]"
            aria-label="关闭侧边栏"
          >
            <ArrowLeft className="size-4" strokeWidth={2} />
          </button>
          {toolPart && toolMeta ? (
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
              <span className="mt-1 shrink-0">{toolMeta.icon}</span>
              <span className="min-w-0 flex-1 truncate text-[14px] font-medium leading-[22px] text-[var(--mw-gray-1)]">
                {toolMeta.title}
              </span>
            </div>
          ) : (
            <span className="text-[14px] font-medium leading-[22px] text-[var(--mw-gray-1)]">
              {contextualTitle}
            </span>
          )}
        </div>
      ) : null}

      {/* 内容：预览区占满剩余空间 */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {mode === "todos" ? <TodosView todos={todos} /> : null}
        {mode === "files" ? <WorkbenchEmptyState /> : null}
        {mode === "browser" ? (
          <SidePanel projectId={workspaceId} sessionId={sessionId} onClose={onClose} insetClassName={horizontalInset} />
        ) : null}
        {mode === "inner-browser" ? (
          <BrowserPlaceholder
            key={sessionId}
            id={sessionId}
            state={browserState}
            fitWidth={browserFitWidth}
            startupError={browserError}
            onRetry={retryBrowser}
            onClose={() => {
              clearBrowserStartup(sessionId);
              setBrowserFitWidth(sessionId, false);
              onClose();
            }}
            sendTakeoverMessage={(draft, targetSessionId) => {
              const messageId = createPromptMessageId();
              useSessionQueueStore.getState().enqueue(workspaceId, targetSessionId, {
                id: messageId,
                draft: { ...draft, promptMessageId: messageId },
              });
            }}
          />
        ) : null}
        {mode === "tool" ? (
          <ToolDetailView workspaceId={workspaceId} sessionId={toolTranscriptSessionId} toolCallId={toolCallId} />
        ) : null}
        {mode === "file-preview" ? (
          // 收起：灰底贴齐左右，底留 16。全屏：左右底各 16，灰底 #F9FAFC（容器 119105）。
          <div
            className={cn(
              "flex min-h-0 flex-1 flex-col overflow-hidden",
              expanded ? cn(horizontalInset, "pb-[16px]") : "pb-4",
            )}
          >
            <div
              className={cn(
                "min-h-0 flex-1 overflow-hidden rounded-lg bg-[var(--mw-gray-10)]",
                // 全屏深色二层画布 #2F3034；收起时内容区整块 #3A3B3F。
                expanded ? "mw-workbench-preview-expanded dark:bg-[var(--mw-home-page)]" : "dark:bg-[var(--mw-composer-inner)]",
              )}
            >
              {artifactTarget && client ? (
                <ArtifactPanelView
                  client={client}
                  workspaceId={workspaceId}
                  serverWorkspaceId={serverWorkspaceId}
                  workspaceRoot={workspaceRoot}
                  isRemoteWorkspace={isRemoteWorkspace}
                  sessionId={sessionId}
                  target={artifactTarget}
                  onClose={returnToPrimary}
                  hideChrome
                  previewOnly
                />
              ) : filePreview ? (
                <FilePreviewView target={filePreview} />
              ) : (
                <EmptyHint icon={<Wrench className="size-5" />} text="未选择要预览的文件" />
              )}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
