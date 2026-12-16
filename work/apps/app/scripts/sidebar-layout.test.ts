import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const appSidebarSource = readFileSync(
  resolve(import.meta.dir, "../src/react-app/domains/session/sidebar/app-sidebar.tsx"),
  "utf8",
);
const accountFooterSource = readFileSync(
  resolve(import.meta.dir, "../src/react-app/domains/session/sidebar/account-footer-item.tsx"),
  "utf8",
);
const moduleNavSource = readFileSync(
  resolve(import.meta.dir, "../src/react-app/shell/module-nav.tsx"),
  "utf8",
);
const brandBarSource = readFileSync(
  resolve(import.meta.dir, "../src/react-app/shell/sidebar-brand-bar.tsx"),
  "utf8",
);

describe("sidebar region layout", () => {
  test("keeps a single main scroll region with sticky-stacked headers", () => {
    // 单主滚动 + 三级 sticky 堆叠：sidebar-regions 自身 overflow-y-auto，内层不再各自滚动。
    expect(appSidebarSource.match(/overflow-y-auto/g)).toHaveLength(1);
    const tasksIndex = appSidebarSource.indexOf('data-testid="recent-tasks-scroll"');
    const workspaceIndex = appSidebarSource.indexOf('data-testid="workspace-scroll"');
    const footerIndex = appSidebarSource.indexOf('data-testid="sidebar-account-footer"');
    expect(tasksIndex).toBeGreaterThan(-1);
    expect(workspaceIndex).toBeGreaterThan(tasksIndex);
    expect(footerIndex).toBeGreaterThan(workspaceIndex);
    expect(appSidebarSource).toContain('data-testid="sidebar-regions"');
  });

  test("L1 task title is a direct sticky child pinned at top-0 across the whole scroll", () => {
    // 需求 1：工作任务标题固定冻结在顶部（直接子节点，含块=整个滚动容器 → 永驻顶）。
    // z-index L1>L2>L3：上一条二级标题离场上滑穿越 L2/L1 区时被其遮挡，避免覆盖冻结标题。
    expect(appSidebarSource).toContain('id="recent-tasks-heading"');
    expect(appSidebarSource).toContain("sticky top-0 z-40");
  });

  test("L2 workspace section header freezes at constant offset TASK_HEADER_HEIGHT", () => {
    // 需求 3：工作空间标题滚动到任务标题时冻结在其下方（sticky top=TASK_HEADER_HEIGHT，常量）。
    expect(appSidebarSource).toContain('data-testid="workspace-section-header"');
    expect(appSidebarSource).toContain("style={{ top: TASK_HEADER_HEIGHT }}");
  });

  test("L3 workspace row header is sticky at constant ctx.workspaceRowStickyTop", () => {
    // 需求 4：二级标题（工作空间行头）冻结于 L2 下方，逐条天然替换；单滚动后不再有双模式门控。
    expect(appSidebarSource).toContain('data-workspace-row-header');
    // 行头背景随深色/浅色视觉核对移入 WorkspaceHeader（bg-sidebar）；sticky 语义未变。
    expect(appSidebarSource).toContain('"sticky z-20",');
    expect(appSidebarSource).toContain("bg-sidebar");
    expect(appSidebarSource).toContain("ctx.workspaceRowStickyTop");
    expect(appSidebarSource).not.toContain("regionPriority");
    expect(appSidebarSource).not.toContain("enterModeB");
  });

  test("auto-collapses task body when workspace title scrolls into the sticky zone", () => {
    // 需求 3：L2 进入粘附区且任务展开中 → setTasksCollapsed(true)（一次性，可手动再展开）。
    expect(appSidebarSource).toContain("workspaceTitleRef");
    expect(appSidebarSource).toContain("autoCollapseOverriddenRef");
    expect(appSidebarSource).toContain("toggleTasksCollapsed");
  });

  test("freezes workspace section to bottom when expanded task overflows the remaining height", () => {
    // 需求 6：任务展开且任务体 > 剩余最大高度（容器高 − L1 − 工作空间紧凑条）
    // → 工作空间 section sticky bottom-0 冻结到 sidebar-account-footer 上方为紧凑标题条；
    // 点击 → 收起任务 + 展开工作空间，回到正常流。
    expect(appSidebarSource).toContain("taskBodyRef");
    expect(appSidebarSource).toContain("taskOverflows");
    // 背景随视觉核对移入 section 内层（bg-sidebar），冻结语义未变。
    expect(appSidebarSource).toContain('taskOverflows && "sticky bottom-0 z-30"');
    expect(appSidebarSource).toContain("!taskOverflows && spacesOpen");
    expect(appSidebarSource).toContain("onWorkspaceBarActivate");
  });

  test("renders inline task/workspace counts in section titles", () => {
    expect(appSidebarSource).toContain("sidebar.work_tasks_title_with_count");
    expect(appSidebarSource).toContain("sidebar.workspaces_title_with_count");
    expect(appSidebarSource).not.toContain("SidebarSectionCountBadge");
  });

  test("restores view-more / collapse toggle for task list beyond TASKS_MIN_COUNT", () => {
    // 任务条目 > TASKS_MIN_COUNT 时显示二元按钮：
    // 默认前 5 条 + 查看更多(N)，展开后全部 + 收起。
    expect(appSidebarSource).toContain("taskListExpanded");
    expect(appSidebarSource).toContain("TASKS_MIN_COUNT");
    expect(appSidebarSource).toContain("recentTasks.slice(0, TASKS_MIN_COUNT)");
    expect(appSidebarSource).toContain('t("sidebar.view_more_count"');
    expect(appSidebarSource).toContain('t("sidebar.collapse")');
  });

  test("workspace title click collapses expanded task list to 5 + view-more and opens workspace", () => {
    // 需求 7：点击工作空间标题，若任务处于查看更多展开态(taskListExpanded)
    // → 收为前 5 条 + 查看更多(setTaskListExpanded(false))，并展开工作空间(setSpacesOpen(true))。
    expect(appSidebarSource).toContain("onWorkspaceBarActivate");
    expect(appSidebarSource).toMatch(/if \(taskListExpanded\) \{/);
    expect(appSidebarSource).toContain("setTaskListExpanded(false)");
  });

  test("workspace folder expand state survives shell remount when switching tasks", () => {
    // 点「任务」切到另一工作区会话时，不得收起「空间」里已展开的文件夹。
    // 1) SandboxProvider 不得 key={selectedWorkspaceId}（会重挂侧栏清空展开态）
    // 2) 展开集合有模块级持久化，即使侧栏重挂也能恢复
    const sessionRouteSource = readFileSync(
      resolve(import.meta.dir, "../src/react-app/shell/session-route.tsx"),
      "utf8",
    );
    expect(sessionRouteSource).not.toMatch(/<SandboxProvider\s+key=\{selectedWorkspaceId\}/);
    expect(appSidebarSource).toContain("persistedExpandedWorkspaceIds");
    expect(appSidebarSource).toContain("setExpandedWorkspaceIdsPersisted");
  });

  test("scrolls to top when task body shown but not on view-more expand", () => {
    // 需求 8：工作任务显示任务体（tasksCollapsed: true → false）时，滚动条回到顶部。
    // 仅在"显示任务体"方向触发；隐藏任务体、查看更多展开/收起不触发。
    expect(appSidebarSource).toContain("regionsScrollRef.current?.scrollTo({ top: 0 })");
    // 显示任务体方向：tasksCollapsed 取反为 true 时触发
    expect(appSidebarSource).toMatch(/if \(!tasksCollapsed\) regionsScrollRef\.current\?\.scrollTo\(\{ top: 0 \}\)/);
    // 查看更多展开方向不触发滚动
    expect(appSidebarSource).not.toMatch(/if \(taskListExpanded\) regionsScrollRef\.current\?\.scrollTo\(\{ top: 0 \}\)/);
  });

  test("uses content height for the collapsed and expanded navigation states", () => {
    expect(moduleNavSource).toContain('data-testid="module-function-nav"');
    expect(moduleNavSource).not.toContain('h-[300px]');
  });

  test("案例库移除后保留专家工作区、自动化、看板和知识中心顺序", () => {
    const expertWorkspace = moduleNavSource.indexOf('id: "expert-workspace"');
    const caseLibrary = moduleNavSource.indexOf('id: "case-library"');
    const automation = moduleNavSource.indexOf('id: "automation"');
    const kanban = moduleNavSource.indexOf('id: "kanban"');
    const knowledgeCenter = moduleNavSource.indexOf('id: "knowledge-center"');
    expect(expertWorkspace).toBeGreaterThan(-1);
    expect(caseLibrary).toBe(-1);
    expect(automation).toBeGreaterThan(expertWorkspace);
    expect(kanban).toBeGreaterThan(automation);
    expect(knowledgeCenter).toBeGreaterThan(kanban);
    expect(moduleNavSource).not.toContain("CaseLibraryGlyph");
    expect(moduleNavSource).toContain("KnowledgeCenterGlyph");
  });

  test("orders brand-bar actions as search, filter, then collapse", () => {
    const search = brandBarSource.indexOf("<SidebarSearchIcon");
    const filter = brandBarSource.indexOf("<SidebarTaskFilterMenu");
    const collapse = brandBarSource.indexOf("<SidebarCollapseIcon");
    const logo = brandBarSource.indexOf("src={SIDEBAR_BRAND_MARK_SRC}");
    expect(search).toBeGreaterThan(-1);
    expect(filter).toBeGreaterThan(search);
    expect(collapse).toBeGreaterThan(filter);
    expect(logo).toBeGreaterThan(collapse);
    expect(brandBarSource).toContain("mac:hidden");
  });

  test("draws a divider above the account footer username", () => {
    const footer = appSidebarSource.indexOf('data-testid="sidebar-account-footer"');
    const divider = appSidebarSource.indexOf("h-px bg-[#EEF1F9]", footer);
    const accountItem = appSidebarSource.indexOf("<AccountFooterItem", footer);
    expect(footer).toBeGreaterThan(-1);
    expect(divider).toBeGreaterThan(footer);
    expect(accountItem).toBeGreaterThan(divider);
  });

  test("separates projects from workspaces with a divider", () => {
    const workspaceSection = appSidebarSource.indexOf('data-testid="workspace-section"');
    const workspaceHeader = appSidebarSource.indexOf('data-testid="workspace-section-header"');
    const dividerBetween = appSidebarSource.indexOf("h-px bg-[var(--mw-divider)]", workspaceSection);
    expect(workspaceSection).toBeGreaterThan(-1);
    expect(workspaceHeader).toBeGreaterThan(workspaceSection);
    expect(dividerBetween).toBeGreaterThan(workspaceSection);
    expect(dividerBetween).toBeLessThan(workspaceHeader);
  });

  test("lists usage balance above settings in the account menu", () => {
    const usageIndex = accountFooterSource.indexOf("AccountUsageBalanceMenuItem");
    const settingsIndex = accountFooterSource.indexOf("status.settings");
    const hookIndex = accountFooterSource.indexOf("useAccountUsageBalance");
    const refetchIndex = accountFooterSource.indexOf("onRefresh={refetch}");
    expect(usageIndex).toBeGreaterThan(-1);
    expect(settingsIndex).toBeGreaterThan(usageIndex);
    expect(hookIndex).toBeGreaterThan(-1);
    expect(refetchIndex).toBeGreaterThan(-1);
    expect(accountFooterSource).not.toContain("openUsageBalance");
  });

  test("does not render the mobile remote control entry", () => {
    expect(accountFooterSource).not.toContain("RemoteControlNavButton");
    expect(accountFooterSource).not.toContain("remote-control");
  });

  test("account name row has no hover background", () => {
    expect(accountFooterSource).toContain("hover:!bg-transparent");
    expect(accountFooterSource).toContain("mac:hover:!bg-transparent");
    expect(accountFooterSource).toContain("data-open:hover:!bg-transparent");
  });

  test("keeps logout icon red under menu-item :focus descendants", () => {
    expect(accountFooterSource).toContain("focus:**:text-[var(--mw-error)]!");
    expect(accountFooterSource).toContain("data-highlighted:**:text-[var(--mw-error)]!");
  });
});

describe("sidebar dark theme matches MasterGo 1038:47769", () => {
  test("new-task button uses sidebar tokens instead of dls-hover/dls-text in dark", () => {
    expect(appSidebarSource).toContain("bg-[var(--mw-new-task-bg)]");
    expect(appSidebarSource).toContain("text-[var(--mw-new-task-fg)]");
    expect(appSidebarSource).toContain("border-[var(--mw-new-task-border)]");
    expect(appSidebarSource).not.toContain("dark:bg-dls-hover dark:text-dls-text");
  });

  test("module nav titles use the sidebar nav token and keep trailing hints + hover tip", () => {
    expect(moduleNavSource).toContain("text-[var(--mw-sidebar-nav-title)]");
    expect(moduleNavSource).toContain("text-[var(--mw-sidebar-nav-hint)]");
    expect(moduleNavSource).toContain("[font-family:var(--mw-font-family-cn)]");
    expect(moduleNavSource).toContain("hintKey");
    expect(moduleNavSource).toContain("TooltipContent");
    expect(moduleNavSource).toContain('side="bottom"');
    expect(moduleNavSource).toContain("showArrow");
  });

  test("module nav titles match MasterGo 1220:48160 at 14px with 12px hints", () => {
    expect(moduleNavSource).toContain("text-[14px] leading-[22px]");
    expect(moduleNavSource).toContain("text-[12px] leading-5");
    expect(moduleNavSource).not.toContain("text-[13px]");
    expect(moduleNavSource).not.toContain("text-[11px]");
  });
});

describe("sidebar section typography matches MasterGo 1220:48160", () => {
  test("work-task and workspace section headers use 12px Gray3", () => {
    expect(appSidebarSource).toContain(
      'className="sticky top-0 z-40 flex w-full flex-none items-center justify-between gap-2 px-4 text-[12px] leading-5 bg-sidebar"',
    );
    expect(appSidebarSource).toContain(
      "min-w-0 flex-1 truncate text-left text-[12px] leading-5 text-[var(--mw-gray-3)]",
    );
    expect(appSidebarSource).toContain(
      'className="flex min-w-0 flex-1 items-center gap-1 text-left text-[12px] leading-5 text-[var(--mw-gray-3)] dark:text-[var(--mw-gray-3)]"',
    );
  });

  test("left insets match MasterGo sidebar column at 16px", () => {
    // 选中底比新建任务宽（-mx-2 + calc(100%+16px) 对称外扩）；icon/文字对齐新建任务框。
    expect(appSidebarSource).toContain('className="flex h-[45px] flex-none flex-col px-4"');
    expect(appSidebarSource).toContain('className="flex flex-col px-4"');
    expect(appSidebarSource).toContain("w-[calc(100%+16px)] items-center gap-2 rounded-[6px] -mx-2 px-2 py-2");
    expect(appSidebarSource).toContain("bg-[var(--mw-row-active-bg)]");
    expect(appSidebarSource).not.toContain("bg-[image:var(--mw-row-active-bg)]");
    expect(appSidebarSource).not.toContain("shadow-[inset_1px_0_0_var(--mw-brand)]");
    expect(appSidebarSource).not.toContain("rounded-[6px] border-l px-2");
    expect(appSidebarSource).toContain('cn("px-4", className)');
    expect(appSidebarSource).toContain("ps-0!");
    expect(appSidebarSource).not.toContain('depth > 0 && "ps-6"');
    expect(appSidebarSource).toContain("absolute right-1 top-1/2 flex size-5");
    expect(appSidebarSource).not.toContain("ps-13");
    expect(moduleNavSource).toContain('className="flex-none overflow-hidden px-4 pb-2"');
    expect(moduleNavSource).toContain("w-[calc(100%+16px)] flex-none items-center justify-between");
    expect(moduleNavSource).toContain("rounded-[6px] -mx-2 px-2 text-[14px]");
    expect(moduleNavSource).toContain(
      "bg-[var(--mw-row-active-bg)] text-[var(--mw-brand)] dark:text-[var(--mw-sidebar-nav-title)]",
    );
    expect(moduleNavSource).toContain("text-right text-[12px] leading-5 text-[var(--mw-sidebar-nav-hint)]");
    expect(moduleNavSource).not.toContain("rounded-lg -ml-1 ps-1 pe-1 text-[14px]");
    expect(moduleNavSource).not.toContain("w-auto flex-none");
    const sidebarUi = readFileSync(
      resolve(import.meta.dir, "../src/components/ui/sidebar.tsx"),
      "utf8",
    );
    expect(sidebarUi).toContain("flex h-7 w-[calc(100%+16px)] -mx-2 px-2 min-w-0 items-center");
    expect(sidebarUi).not.toContain("rounded-md px-3 text-sidebar-foreground");
    expect(sidebarUi).not.toContain("ps-9");
    expect(sidebarUi).not.toContain("translate-x-px");
  });

  test("workspace folder name uses 说明3 12px Gray3", () => {
    expect(appSidebarSource).toContain(
      "block truncate text-[12px] leading-5 text-[var(--mw-gray-3)] dark:text-[var(--mw-gray-3)]",
    );
  });

  test("expand chevrons stay size-5 and right-aligned Gray3", () => {
    expect(appSidebarSource).toContain(
      'className={cn("size-5 transition-transform duration-200", expanded && "rotate-90")}',
    );
    expect(appSidebarSource).toContain(
      'className={cn("size-5 transition-transform duration-200", isExpanded && "rotate-90")}',
    );
    expect(appSidebarSource).toContain(
      "flex size-5 shrink-0 items-center justify-end text-[var(--mw-gray-3)]",
    );
    expect(appSidebarSource).toContain(
      "flex size-5 -translate-y-1/2 shrink-0 items-center justify-end text-[var(--mw-gray-3)]",
    );
  });

  test("account footer avatar is 32px per MasterGo 627:31810", () => {
    expect(accountFooterSource).toContain("size={32}");
    expect(accountFooterSource).not.toContain("size={36}");
  });
});
