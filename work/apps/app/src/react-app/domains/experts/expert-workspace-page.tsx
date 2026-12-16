/** @jsxImportSource react */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { LoaderCircle, Plus, Upload } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

import { ExpertsTabContent } from "./tabs-experts";
import { SkillsTabContent } from "./tabs-skills";
import { ConnectorsTabContent, type ConnectorsView } from "./tabs-connectors";
// TODO(2026-10-26): 按当前需求暂停 RPA流程助手，暂留页面接入代码；恢复开放并验收时一并取消相关注释。
// import { StaffTabContent } from "../staff";
import { IframeOverlay } from "../staff/iframe-overlay";
import { OutlineButton, OUTLINE_ACTION_BUTTON_CLASS, TopTabs, TopTabsMenu, WorkspaceSearch, WORKSPACE_DEFAULT_TAB, type WorkspaceTabKey } from "./workspace-ui";
import { ModuleCollapsedHeaderActions } from "../../shell/module-layout";
import { useUiStateStore } from "../../shell/ui-state-store";

const VALID: WorkspaceTabKey[] = [/* "staff", */ "experts", "skills", "connectors"];
const SEARCH_PLACEHOLDER: Record<WorkspaceTabKey, string> = {
  staff: "请输入关键词查询",
  experts: "请输入关键词查询",
  skills: "请输入关键词查询",
  connectors: "请输入关键词查询",
};



function resolveTab(raw: string | undefined): WorkspaceTabKey {
  if (!raw || !(VALID as string[]).includes(raw)) return WORKSPACE_DEFAULT_TAB;
  return raw as WorkspaceTabKey;
}

type SkillCreateMode = "create" | "upload";

/**
 * 专家工作区 — the unified workspace from the 中移信息设计规范 hi-fi. Four pill
 * tabs (技能 / RPA流程助手 / 专家 / 工具) live here; 技能 and 连接器 used to be
 * standalone sidebar modules and now fold into this surface.
 */
export function ExpertWorkspacePage() {
  const navigate = useNavigate();
  const setHomeSurfaceActive = useUiStateStore((state) => state.setHomeSurfaceActive);
  useEffect(() => {
    setHomeSurfaceActive(true);
    return () => setHomeSurfaceActive(false);
  }, [setHomeSurfaceActive]);
  const { tab } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const active = resolveTab(tab);
  // const [staffType, setStaffType] = useState<"single" | "rpa">("single");
  const [queries, setQueries] = useState<Record<WorkspaceTabKey, string>>({
    staff: "",
    experts: "",
    skills: "",
    connectors: "",
  });
  const [connectorsView, setConnectorsView] = useState<ConnectorsView>("market");
  // 技能详情 / 我的工具：隐藏顶部 专家/技能/工具 Tab 行，改由子页自带返回栏贴顶。
  const [skillDetailOpen, setSkillDetailOpen] = useState(false);
  const [skillCreateBusy, setSkillCreateBusy] = useState(false);

  useEffect(() => {
    if (active !== "connectors") setConnectorsView("market");
    // 切换顶部 tab 时清空搜索框，避免带着上一个 tab 的关键词过滤新列表。
    setQueries({ staff: "", experts: "", skills: "", connectors: "" });
  }, [active]);

  // Lets the page header's contextual button trigger the active tab's create
  // flow (技能 → 添加技能 modal; 连接器 → 自定义连接器 modal).
  const createHandler = useRef<((mode?: SkillCreateMode) => void) | null>(null);
  const registerCreate = useCallback((
    open: (mode?: SkillCreateMode) => void,
    state?: { busy: boolean },
  ) => {
    createHandler.current = open;
    setSkillCreateBusy(state?.busy ?? false);
  }, []);

  const goTab = (key: WorkspaceTabKey) =>
    navigate(key === WORKSPACE_DEFAULT_TAB ? "/experts" : `/experts/${key}`);
  const handleCreateSkillRequest = useCallback(() => {
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      next.delete("create");
      return next;
    }, { replace: true });
  }, [setSearchParams]);
  const setActiveQuery = (query: string) => {
    setQueries((current) => (current[active] === query ? current : { ...current, [active]: query }));
  };

  const hideWorkspaceTopTabs =
    (active === "skills" && skillDetailOpen)
    || (active === "connectors" && connectorsView !== "market");

  // 顶栏单行策略：左右两组 shrink-0 不换行，空间不足时把 4 个 Tab 折叠成
  // 「当前 Tab 胶囊 + 更多下拉」（其余 Tab 收进下拉，见 TopTabsMenu），
  // 搜索框与动作按钮恒在。
  // 判定用两侧自然宽求和（offsetWidth 在 justify-between 下依旧精确），且必须
  // 计入行自身的水平 padding（ps-6/mw-module-pe）与两组间 column-gap——否则在
  // "还差一点才放不下"的边界宽度会误判放得下，保持展开并把右侧按钮挤出窗缘、
  // 与下方面板右缘错位。折叠→展开要求"换回 Tab 后仍放得下"并留 4px 滞回，
  // 避免临界宽度下抖动。
  const [tabsCollapsed, setTabsCollapsed] = useState(false);
  const headerRowRef = useRef<HTMLDivElement | null>(null);
  const leftGroupRef = useRef<HTMLDivElement | null>(null);
  const rightGroupRef = useRef<HTMLDivElement | null>(null);
  const tabsSlotRef = useRef<HTMLDivElement | null>(null);
  const tabsNaturalWidthRef = useRef(0);

  const syncTabsCollapse = useCallback(() => {
    const row = headerRowRef.current;
    const left = leftGroupRef.current;
    const right = rightGroupRef.current;
    const slot = tabsSlotRef.current;
    if (!row || !left || !right || !slot) return;
    // 行内固定开销：左右 padding + 两组间 gap（gap-3 是 justify-between 的下限）。
    const rowStyle = getComputedStyle(row);
    const rowChrome =
      (parseFloat(rowStyle.paddingLeft) || 0)
      + (parseFloat(rowStyle.paddingRight) || 0)
      + (parseFloat(rowStyle.columnGap) || 0);
    if (!tabsCollapsed) {
      tabsNaturalWidthRef.current = slot.offsetWidth;
      if (left.offsetWidth + right.offsetWidth + rowChrome > row.clientWidth) setTabsCollapsed(true);
      return;
    }
    const expandedLeft = left.offsetWidth - slot.offsetWidth + tabsNaturalWidthRef.current;
    if (expandedLeft + right.offsetWidth + rowChrome + 4 <= row.clientWidth) setTabsCollapsed(false);
  }, [tabsCollapsed]);

  useLayoutEffect(syncTabsCollapse, [syncTabsCollapse, active, skillCreateBusy, connectorsView, hideWorkspaceTopTabs]);

  useEffect(() => {
    const row = headerRowRef.current;
    if (!row) return;
    const observer = new ResizeObserver(syncTabsCollapse);
    observer.observe(row);
    return () => observer.disconnect();
  }, [syncTabsCollapse]);

  return (
    // 容器 119023：--mw-home-page 上左上圆角 20 面板（深色 #191B1F）。模块垫固定 24px：
    // 顶栏（mw-module-pe）与下方卡片面板（mw-module-px）同垫，不随侧栏收起放大到 100px。
    <div className="relative flex h-full w-full flex-col overflow-hidden bg-[var(--mw-home-page)]">
      <div className="mw-experts-module-pad flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-tl-[20px] bg-[var(--mw-home-pane)] [font-family:var(--mw-font-family-cn)]">
      {/* 顶栏固定：卡片区单独滚动，避免浏览专家列表时菜单跟着滚走。 */}
      {hideWorkspaceTopTabs ? null : (
        <div className="z-20 shrink-0">
          <div ref={headerRowRef} className="mw-module-pe flex items-center justify-between gap-3 ps-6 pt-7 pb-0">
            <div ref={leftGroupRef} className="flex shrink-0 items-center gap-10">
              <ModuleCollapsedHeaderActions />
              <div ref={tabsSlotRef} className="shrink-0">
                {tabsCollapsed ? (
                  <TopTabsMenu value={active} onChange={goTab} />
                ) : (
                  <TopTabs value={active} onChange={goTab} />
                )}
              </div>
            </div>
            <div ref={rightGroupRef} className="ml-auto flex shrink-0 items-center justify-end gap-3">
              {active !== "staff" && (
                <WorkspaceSearch
                  value={queries[active]}
                  onChange={setActiveQuery}
                  placeholder={SEARCH_PLACEHOLDER[active]}
                  /* 1118 = SIDEBAR_MIN_WIDTH（shell/sidebar-responsive.ts）：<1118 侧栏隐藏、
                     顶栏出现收起侧 chrome，横排预算最紧，搜索框让位 260→200（高保真窄档同向）。 */
                  className="h-10 w-[260px] max-[1118px]:w-[200px] rounded-[8px]"
                />
              )}
              <div className="flex items-center justify-end gap-3">
                {renderHeaderActions(
                  active,
                  navigate,
                  createHandler,
                  skillCreateBusy,
                  setConnectorsView,
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 卡片适配规则：面板外两侧 24px 固定（页根已覆盖 --mw-module-pad-x），不随侧栏状态变化。 */}
      {/* data-mw-module-scroll：模块内虚拟滚动（VirtualCardGrid）定位滚动容器的标记。 */}
      <div data-mw-module-scroll className="min-h-0 flex-1 overflow-y-auto [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden">
        <div
          className={
            active === "staff"
              ? // staff：整页高度锁定，卡片内内容区单独滚动，头部（tab/搜索/筛选）固定在顶部
                "flex h-full flex-col"
              : "flex min-h-full flex-col"
          }
        >
          {/* {active === "staff" ? <StaffTabContent staffType={staffType} onStaffTypeChange={setStaffType} /> : null} */}
          {active === "experts" ? <ExpertsTabContent query={queries.experts} /> : null}
          {active === "skills" ? (
            <SkillsTabContent
              query={queries.skills}
              registerCreate={registerCreate}
              openCreate={searchParams.get("create") === "1"}
              onCreateRequestHandled={handleCreateSkillRequest}
              onDetailOpenChange={setSkillDetailOpen}
            />
          ) : null}
          {active === "connectors" ? (
            <ConnectorsTabContent
              query={queries.connectors}
              view={connectorsView}
              onViewChange={setConnectorsView}
            />
          ) : null}
        </div>
      </div>
      </div>
    </div>
  );
}

function renderHeaderActions(
  active: WorkspaceTabKey,
  navigate: ReturnType<typeof useNavigate>,
  createHandler: React.MutableRefObject<((mode?: SkillCreateMode) => void) | null>,
  skillCreateBusy: boolean,
  setConnectorsView: (view: ConnectorsView) => void,
) {
  if (active === "experts") {
    return <OutlineButton onClick={() => navigate("/experts/my")}>我的专家</OutlineButton>;
  }
  if (active === "skills") {
    return (
      <DropdownMenu>
        <DropdownMenuTrigger
          disabled={skillCreateBusy}
          className={`${OUTLINE_ACTION_BUTTON_CLASS} px-[17px] disabled:cursor-not-allowed disabled:opacity-60`}
        >
          {skillCreateBusy ? (
            <LoaderCircle className="size-[18px] animate-spin" />
          ) : (
            <Plus className="size-[18px]" />
          )}
          {skillCreateBusy ? "正在准备..." : "添加技能"}
        </DropdownMenuTrigger>
        {/* 与触发按钮同宽（按钮相对默认 px-3 左右各 +5 → 共加宽 10）。 */}
        <DropdownMenuContent align="end" sideOffset={8} className="w-(--anchor-width) min-w-(--anchor-width) rounded-[12px]">
          <DropdownMenuItem disabled={skillCreateBusy} onClick={() => createHandler.current?.("upload")}>
            <Upload className="size-4" />
            上传技能
          </DropdownMenuItem>
          <DropdownMenuItem disabled={skillCreateBusy} onClick={() => createHandler.current?.("create")}>
            <Plus className="size-4" />
            创建技能
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }
  if (active === "connectors") {
    return (
      <>
        <OutlineButton onClick={() => setConnectorsView("my-tools")}>我的工具</OutlineButton>
      </>
    );
  }
  return null;
}
