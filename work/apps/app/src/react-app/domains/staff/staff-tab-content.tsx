/** @jsxImportSource react */
import "./staff.css";
import { useState, useEffect, useRef, useMemo, useCallback } from "react";
import { useSearchParams } from "react-router-dom";
import { Search, X } from "lucide-react";
import { toast } from "@/components/ui/sonner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "./components/select";
import { DigitalEmployee, type DigitalEmployeeRef } from './employee2.0/digital-employee';
import { getResolvedThemeMode, subscribeToTheme } from "@/app/theme";
import { staffThemeMap } from "./staff-theme-types";

import { t } from "@/i18n";
import { cn } from "@/lib/utils";

import mineIcon from "./assets/mine.png";
import mineActiveIcon from "./assets/mine-active.png";
import marketIcon from "./assets/market.png";
import marketActiveIcon from "./assets/market-active.png";
import selectIcon from "./assets/icon-select.png";
import selectWhiteIcon from "./assets/icon-select-white.png";
import { IframeOverlay } from "./iframe-overlay";
import emptyIcon from "./assets/empty-icon.png"
import { useStaffMembers } from "./staff-utils";
import { StaffCard } from "./staff-card";
import { getStaffBearerToken, hasDesktopBridge, staffApiBaseUrl } from "./staff-http";
import { orderAgent, subscribeSuperAgent, unsubscribeSuperAgent } from "./staff-api";
import type { StaffMember } from "./staff-types";
import {
  EmployeeMarket,
  type AreaOption,
} from "./employeeMarket/employee-market";
import type { EmployeeDetailTarget } from "./employeeDetail/employee-detail-dialog";
import { useEmployeeDetailDialog } from "./employeeDetail/employee-detail-dialog";
import { DomainCategoryTabs } from "./employeeMarket/domain-category-tabs";
import { WORKSPACE_SUBHEAD_OFFSET_CLASS } from "../experts/workspace-ui";

/**
 * min-height:0，不依赖百分比高度解析），强制内层成为唯一滚动容器；按钮改
 * position:sticky 锚定到滚动容器底边（紧贴输入框上沿，与输入区实际高度解耦）。
 */
const CHAT_SCROLL_FIX_CSS = `
  .chat-area { display: flex !important; flex-direction: column !important; align-items: stretch !important; }
  .messages-container { flex: 1 1 0 !important; min-height: 0 !important; height: auto !important; overflow-y: auto !important; }
  .backbottom { position: sticky !important; bottom: 16px !important; z-index: 10 !important; }
  .back-to-bottom-btn { position: static !important; }
`;

export function StaffTabContent({ staffType: staffTypeProp, onStaffTypeChange }: { staffType?: "single" | "rpa"; onStaffTypeChange?: (v: "single" | "rpa") => void }) {
  const { members, loading, loadingMore, error, hasMore, hasEverHadData, loadMore, search, remove } = useStaffMembers();
  const [searchParams, setSearchParams] = useSearchParams();
  const eeId = searchParams.get("eeId");
  const [taskListUrl, setTaskListUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!eeId) {
      setTaskListUrl(null);
      return;
    }
    let cancelled = false;
    void Promise.all([
      staffApiBaseUrl(),
      getStaffBearerToken().catch((error: unknown) => {
        toast.error(error instanceof Error ? error.message : "获取登录态失败");
        return null;
      }),
    ]).then(([base, bearerToken]) => {
      if (cancelled || !bearerToken) return;
      setTaskListUrl(`${base}/chatWeb/#/mw2pc/agentsList?type=toTask&eeId=${eeId}&clawToken=${encodeURIComponent(bearerToken)}&direct=clawClient&hideReturnBtn=1`);
    });
    return () => { cancelled = true; };
  }, [eeId]);
  const [query, setQuery] = useState('');
  const [subTab, setSubTab] = useState("mine");
  const [innerStaffType, setInnerStaffType] = useState<"single" | "rpa">(staffTypeProp ?? "single");
  const staffType = staffTypeProp ?? innerStaffType;
  const setStaffType = (v: "single" | "rpa") => {
    setInnerStaffType(v);
    onStaffTypeChange?.(v);
  };
  const containerRef = useRef<HTMLDivElement>(null);
  const digitalEmployeeRef = useRef<DigitalEmployeeRef>(null);
  const [rpaStatusFilter, setRpaStatusFilter] = useState<"all" | "running" | "idle">("all");
  // 领域分类栏（员工市场）状态：由外层组件持有，渲染在页面顶部
  const [marketAreas, setMarketAreas] = useState<AreaOption[]>([]);
  const [marketAreaId, setMarketAreaId] = useState<number | string>("");
  const [marketAreaLoading, setMarketAreaLoading] = useState(false);
  // 员工市场搜索模式（精确/相似）：相似推荐时隐藏领域栏（对齐 legacy shopCenter）
  const [marketSearchMode, setMarketSearchMode] = useState<"exact" | "similar">("exact");
  // 防scroll 事件会连续触发多次
  const loadingMoreRef = useRef(false);

  const [isDark, setIsDark] = useState(getResolvedThemeMode() === "dark");

  const styleVars = useMemo((): Record<string, string> => {
    return isDark ? staffThemeMap.dark : staffThemeMap.light;
  }, [isDark]);

  useEffect(() => {
    return subscribeToTheme(() => setIsDark(getResolvedThemeMode() === "dark"));
  }, []);

  // 滚动到底部加载下一页（仅 single 列表；rpa 由 DigitalEmployee 内部自行分页，
  // 否则 rpa 容器滚动会误触发 single 的 /chat/agents/pc 分页）
  useEffect(() => {
    if (staffType !== "single") return;
    const el = containerRef.current;
    if (!el) return;

    //回落时清掉重入标记，允许下次触发
    if (!loadingMore) loadingMoreRef.current = false;

    const handleScroll = (event: Event) => {
      const node = event.target as HTMLElement;
      // 只处理 containerRef 自身、后代或祖先链上的滚动，过滤无关滚动容器
      if (node !== el && !el.contains(node) && !node.contains(el)) return;

      const isAtBottom = node.scrollHeight - node.scrollTop - node.clientHeight < 100;
      if (isAtBottom && !loading && !loadingMore && hasMore && !loadingMoreRef.current) {
        loadingMoreRef.current = true;
        loadMore();
      }
    };

    document.addEventListener("scroll", handleScroll, true);
    return () => document.removeEventListener("scroll", handleScroll, true);
  }, [loading, loadingMore, hasMore, loadMore, staffType]);

  // 移除数智员工
  const handleDelete = async (member: StaffMember) => {
    try {
      const res = await remove(member.agentId);
      toast.success(res?.msg || "移除成功");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "移除失败");
    }
  };

  // 关闭任务列表：清掉 eeId 回到员工列表，返回按钮与面包屑首段共用
  const closeTaskList = () => {
    setSearchParams({});
    digitalEmployeeRef.current?.search(query);
  };

  const [chatUrl, setChatUrl] = useState<string | null>(null);

  // 防抖搜索：输入时自动触发，500ms 无新输入后执行
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const debouncedSearch = useCallback((value: string) => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      if (staffType === "single") {
        search(value);
      } else if (staffType === "rpa") {
        digitalEmployeeRef.current?.search(value);
      }
    }, 500);
  }, [staffType, search]);

  useEffect(() => () => { if (debounceRef.current) clearTimeout(debounceRef.current); }, []);

  const openChat = async (agentId: number | string) => {
    // staffApiBaseUrl 是 async（桌面端要经 IPC 取 CMCC_BASE 派生的 origin），必须 await；
    // clawToken 与直连请求同源，统一取主进程 OIDC access token
    const [base, bearerToken] = await Promise.all([
      staffApiBaseUrl(),
      getStaffBearerToken().catch((error: unknown) => {
        toast.error(error instanceof Error ? error.message : "获取登录态失败");
        return null;
      }),
    ]);
    if (!bearerToken) return;
    const src = `${base}/chatWeb/#/mw2pc/chat/${agentId}?clawToken=${encodeURIComponent(bearerToken)}&direct=clawClient&agentClient=1`;
    if (hasDesktopBridge()) {
      // 桌面端：聊天页带 X-Frame-Options: sameorigin，iframe 内嵌会被拒，用 webview 承载
      setChatUrl(src);
    } else {
      // web 模式：无 webview 可用，新开浏览器窗口直达
      window.open(src, "_blank", "noopener");
    }
  };
  const handleChat = (member: StaffMember) => openChat(member.agentId);
  const handleMarketChat = (target: EmployeeDetailTarget) => openChat(target.id);

  /** 页面自持员工详情弹窗实例（函数式封装，不共享宿主）；mine 卡片点击也复用同一弹窗。 */
  const detailDialog = useEmployeeDetailDialog({
    // mine 弹窗订购：单智能体员工按 3.0 走订购接口 orderAgent；RPA 按 4.0 走订阅/退订接口 subscribeSuperAgent / unsubscribeSuperAgent。
    onOrder: async (target, type) => {
      try {
        let res;
        if (["rpa", 'single'].some((item)=>item === staffType)) {
            res = await orderAgent({ agentId: target.id, type });
        } else {
           if (type === 1) {
            res = await subscribeSuperAgent({ agentId: target.id });
          } else {
            res = await unsubscribeSuperAgent({ agentId: target.id });
          }
        }
        if (res?.code === 200) {
          toast.success(res?.message || "操作成功");
          return true;
        }
        toast.error(res?.message || "操作失败，请稍后重试");
        return false;
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "操作失败，请稍后重试");
        return false;
      }
    },
    onStartChat: handleMarketChat,
  });

  return (
    <>
      <style>{`
        [data-sonner-toast][data-x-position="center"] {
          left: 50%;
          translate: -50% 0;
        }
      `}</style>
    <div className="flex flex-1 flex-col gap-0 overflow-hidden bg-[var(--mw-home-pane)]" style={styleVars}>
      <div className={`mw-staff-content mw-module-px flex min-h-0 flex-1 flex-col overflow-hidden pb-8 ${WORKSPACE_SUBHEAD_OFFSET_CLASS}`}>
          {subTab === "market" && marketSearchMode === "exact" && (
            <DomainCategoryTabs
              areas={marketAreas}
              activeId={marketAreaId}
              loading={marketAreaLoading}
              onSelect={setMarketAreaId}
            />
          )}
          <div className="relative z-0 flex shrink-0 flex-nowrap items-end justify-between gap-x-4 pb-4 after:pointer-events-none after:absolute after:inset-x-[4px] after:bottom-[1rem] after:translate-y-[50%] after:z-[-1] after:h-px after:bg-[var(--staff-card-divider)]">
            <Tabs value={subTab} onValueChange={(v) => {
              setSubTab(v);
              // 切换到 mine 时清空搜索并重新从第一页加载
              if (v === "mine") {
                setQuery("");
                if (staffType === "single") {
                  search("");
                } else if (staffType === "rpa") {
                  digitalEmployeeRef.current?.search("");
                }
              }
            }} className="shrink-0">
              <TabsList variant="line" className="gap-6 xl:gap-10">
                <TabsTrigger
                  value="mine"
                  className="gap-2 whitespace-nowrap px-0 pb-3 text-[18px] leading-[26px] font-semibold text-[#7C8085] data-active:text-[#121314] after:bg-[#1890FF]"
                >
                  <img src={subTab === "mine" ? mineActiveIcon : mineIcon} alt="" className="size-5 shrink-0" />
                  {t("staff.subtab.mine")}
                </TabsTrigger>
                <TabsTrigger
                  value="market"
                  className="gap-2 whitespace-nowrap px-0 pb-3 text-[18px] leading-[26px] font-semibold text-[#7C8085] data-active:text-[#121314] after:bg-[#1890FF]"
                >
                  <img src={subTab === "market" ? marketActiveIcon : marketIcon} alt="" className="size-5 shrink-0" />
                  {t("staff.subtab.market")}
                </TabsTrigger>
              </TabsList>
            </Tabs>

            {subTab === "mine" && (
            <div className="ml-auto flex min-w-0 flex-1 flex-nowrap items-center justify-end gap-3 pb-3">
              <div className="mw-staff-search flex h-9 w-[280px] items-center gap-2 rounded-[3px] border border-[var(--staff-card-divider)] bg-[var(--staff-card-input-bg)] px-2">
                <Search className="size-4 shrink-0 text-[var(--staff-card-gray)]" strokeWidth={2} />
                <input
                  type="text"
                  placeholder="输入员工名称搜索"
                  value={query}
                  onChange={(e) => {
                    const value = e.currentTarget.value;
                    setQuery(value);
                    debouncedSearch(value);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && debounceRef.current) {
                      clearTimeout(debounceRef.current);
                      if (staffType === "single") {
                        search(e.currentTarget.value);
                      } else if (staffType === "rpa") {
                        digitalEmployeeRef.current?.search(e.currentTarget.value);
                      }
                    }
                  }}
                  className="min-w-0 flex-1 bg-transparent text-[14px] leading-[22px] text-[var(--mw-gray-2)] outline-none placeholder:text-[var(--mw-gray-4)]"
                />
                {query ? (
                  <button
                    type="button"
                    aria-label="清除"
                    onClick={() => {
                      setQuery("");
                      if (staffType === "single") {
                        search("");
                      } else if (staffType === "rpa") {
                        digitalEmployeeRef.current?.search("");
                      }
                    }}
                    className="flex size-4 shrink-0 items-center justify-center rounded-full bg-[var(--mw-gray-6)] text-white transition-colors hover:bg-[var(--mw-gray-4)]"
                  >
                    <X className="size-3" strokeWidth={2.5} />
                  </button>
                ) : null}
              </div>
              {/* RPA 数智员工状态筛选：全部 / 运行中 / 空闲 */}
              {staffType === "rpa" && (
                <div className={cn(
                  "mw-staff-status-filter flex h-9 shrink-0 items-center rounded-[4px] p-1 w-[174px]",
                  isDark ? "bg-[#2F3034]" : "bg-[var(--staff-card-divider)]"
                )}>
                  {([
                    { key: "all", label: "全部" },
                    { key: "running", label: "运行中" },
                    { key: "idle", label: "空闲" },
                  ] as { key: "all" | "running" | "idle"; label: string }[]).map((opt) => (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => {
                        if (rpaStatusFilter === opt.key) return;
                        setRpaStatusFilter(opt.key);
                        digitalEmployeeRef.current?.setStatusFilter(opt.key);
                      }}
                      className={cn(
                        "flex-1 rounded-[4px] px-2 py-1 text-[12px] leading-[20px] transition-[background-color,color,box-shadow] duration-100 whitespace-nowrap text-center",
                        rpaStatusFilter === opt.key
                          ? cn("text-[var(--staff-card-text)] shadow-sm", isDark ? "bg-[#444548]" : "bg-white")
                          : "text-[#7C8085] hover:text-[var(--staff-card-text)]"
                      )}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              )}

              <Select
                value={staffType}
                onValueChange={(v) => {
                  const type = v ?? "single";
                  setStaffType(type);
                  setQuery("");
                  setRpaStatusFilter("all");
                  // 切换选项时触发对应查询
                  if (type === "single") {
                    search("");
                  } else if (type === "rpa") {
                    digitalEmployeeRef.current?.setStatusFilter("all");
                    digitalEmployeeRef.current?.search("");
                  }
                }}
              >
                <SelectTrigger
                  size="sm"
                  className="flex !h-[36px] w-[160px] shrink-0 items-center gap-1 rounded-[4px] border border-[var(--staff-card-divider)] bg-[var(--staff-card-input-bg)] px-3 py-[5px] shadow-none hover:border-[#1890FF]"
                >
                  <img src={isDark ? selectWhiteIcon : selectIcon} alt="" className="size-[14px] shrink-0" />
                  <span className="min-w-0 flex-1 truncate text-left text-[14px] font-normal leading-[22px] text-[var(--staff-card-select-text)]">
                     {staffType === "rpa" ? t("staff.staffType.rpa") : t("staff.staffType.single")}
                  </span>
                </SelectTrigger>
                <SelectContent
                  align="end"
                  className={
                    // 选项之间间隔 8px：Popup 是块级容器且选项外还包了一层 List，
                    // gap 不生效，所以用相邻兄弟选择器给除首项外的选项加 mt-2。
                    cn("w-[160px] rounded-[4px] border-none p-2 shadow-none [&_[data-slot=select-item]+[data-slot=select-item]]:mt-2", isDark ? "bg-[#3A3B3F]" : "bg-[#fff]")
                  }
                >
                  <SelectItem
                    value="single"
                    showIndicator={false}
                    className={
                      cn("rounded-[4px] px-2 py-[5px] text-[14px] font-normal leading-[22px] text-[var(--staff-card-text)] data-highlighted:!text-[#1890FF] aria-[selected=true]:!text-[#1890FF] hover:!text-[#1890FF] focus:!text-[#1890FF] focus:[&_*]:!text-[#1890FF]", isDark ? "aria-[selected=true]:!bg-[#2C4056]" : "aria-[selected=true]:!bg-[#E5F3FF]")
                    }
                  >
                    {t("staff.staffType.single")}
                  </SelectItem>
                  <SelectItem
                    value="rpa"
                    showIndicator={false}
                    className={
                      cn("rounded-[4px] px-2 py-[5px] text-[14px] font-normal leading-[22px] text-[var(--staff-card-text)] data-highlighted:!text-[#1890FF] aria-[selected=true]:!text-[#1890FF] hover:!text-[#1890FF] focus:!text-[#1890FF] focus:[&_*]:!text-[#1890FF]", isDark ? "aria-[selected=true]:!bg-[#2C4056]" : "aria-[selected=true]:!bg-[#E5F3FF]")
                    }
                  >
                    {t("staff.staffType.rpa")}
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
            )}
          </div>

          {
            subTab === 'mine' ? (
              <div ref={containerRef} className="mt-2 flex flex-1 flex-col gap-4 overflow-y-auto [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden">
                {/* tab 切换：market 显示 iframe，mine 显示员工列表 */}
                {chatUrl ? null : staffType === "rpa" ? (
                  <DigitalEmployee ref={digitalEmployeeRef} />
                ) : loading ? (
                  <div className="flex min-h-[160px] items-center justify-center text-[14px] text-[var(--mw-gray-3)]">
                    {t("staff.loading")}
                  </div>
                ) : !error && !query && members.length === 0 && !hasEverHadData ? (
                  <div className="flex flex-1 flex-col items-center justify-center">
                    <img className="w-[180px] h-[154px]" src={emptyIcon} alt="" />
                    <p className="text-[16px] leading-[24px] mt-[16px]" style={{ color: "var(--staff-card-text)" }}>还没有数智员工</p>
                    <p className="text-[14px] leading-[22px] mt-[8px]" style={{ color: "var(--staff-popover-title)" }}>前往数智员工市场，快速开启智能能力</p>
                    <button className="w-[171px] h-[40px] bg-[#1890FF] text-[16px] leading-[22px] text-white rounded-[4px] mt-[16px]">去员工市场订购</button>
                  </div>
                ) : (error || (query && members.length === 0)) ? (
                  <div className="flex flex-1 flex-col items-center justify-center">
                    <img className="w-[180px] h-[154px]" src={emptyIcon} alt="" />
                    <p className="text-[16px] font-medium leading-[24px] mt-[16px]" style={{ color: "var(--staff-card-text)" }}>暂无数据</p>
                    {/* <p className="text-[14px] leading-[22px] mt-[8px]" style={{ color: "var(--staff-popover-title)" }}>需更多领域请先进行关注领域设置</p> */}
                  </div>
                ) : (
                  <StaffCard members={members} loadingMore={loadingMore} hasMore={hasMore} onChat={(m) => handleChat(m)} onDelete={handleDelete} onDetail={(m) => detailDialog.open({ id: m.agentId, name: m.agentName, curPage: 'my' })} />
                )}
              </div>
            ) : (
              <EmployeeMarket
                areas={marketAreas}
                activeAreaId={marketAreaId}
                onAreasChange={setMarketAreas}
                onActiveAreaChange={setMarketAreaId}
                onAreaLoadingChange={setMarketAreaLoading}
                searchMode={marketSearchMode}
                onSearchModeChange={setMarketSearchMode}
                onStartChat={handleMarketChat}
              />
            )}
          
      </div>
      {/* 聊天页（mine / market 两个 tab 共用，放在 tab 条件外确保市场 tab 也能展示） */}
      {chatUrl && (
        <IframeOverlay src={chatUrl} onClose={() => setChatUrl(null)} title="聊天" showBack={true} embed="webview" webviewCss={CHAT_SCROLL_FIX_CSS}/>
      )}
      {/* 任务列表 */}
      <IframeOverlay
        src={taskListUrl}
        onClose={closeTaskList}
        title="列表详情"
        breadcrumb={[
          { label: "我的数智员工", onClick: closeTaskList },
          { label: "任务列表" },
        ]}
        showBack={true}
        headerBar={true}
        embed="webview"
      />
      {/* 员工详情弹窗 */}
      {detailDialog.host}
      </div>
    </>
  );
}
