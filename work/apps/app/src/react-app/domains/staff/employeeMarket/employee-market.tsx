/** @jsxImportSource react */
import "./market.css";
import { useCallback, useEffect, useRef, useState } from "react";

import { toast } from "@/components/ui/sonner";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "../components/select";
import { Switch } from "./market-switch";
import { cn } from "@/lib/utils";
import {
  queryAgentList,
  queryBusinessTypeCount,
  queryAgentIntention,
  queryCaseDetail,
  orderAgent,
  subscribeSuperAgent,
  unsubscribeSuperAgent,
} from "../staff-api";
import emptyIcon from "../assets/empty-icon.png";
import { AppCard } from "./employee-card";
import {
  useEmployeeDetailDialog,
  type EmployeeDetailTarget,
} from "../employeeDetail/employee-detail-dialog";
import type { AgentCaseDetail } from "../employeeDetail/agent-case-types";
import { OrgTree, type OrgTreeSelection } from "./org-tree";
import { SearchInput } from "./search-input";
import type { SearchSubmitReason } from "./search-input";

/** AgentVo（接口文档 1. 查询智能体(登录) 的响应元素）。 */
export interface MarketAgent {
  id: number;
  agentName: string;
  featureIntroduction: string;
  createUserName: string;
  createUserId: number;
  orgName: string;
  orgPathName: string;
  tagList: string[];
  collectionCount: number;
  useCount: number;
  orderCount: number;
  dialogueCount: number;
  businessTypeId: number;
  businessTypeName: string;
  isCollection: boolean;
  isOrder: boolean;
  isCreateUser: boolean;
  skillUseCount: number;
  isOriginal: boolean;
  agentFlag: number;
  agentType: number;
  maturity: string;
  aiComponent: number;
  isOffline: boolean;
  canOrder: boolean;
  levelLabel: string;
  distance: number;
  agentCaseType: number;
  isDomain: boolean;
  createTime: string;
  agentSlug: string;
}

export interface AreaOption {
  id: number | string;
  name: string;
}

interface MarketFilters {
  areaId: number | string;
  org: { firstOrgId?: number; secondOrgId?: number };
  keyword: string;
  employeeCategory: string;
  sort: string;
  searchMode: "exact" | "similar";
}

export interface EmployeeMarketProps {
  areas: AreaOption[];
  activeAreaId: number | string;
  onAreasChange: (areas: AreaOption[]) => void;
  onActiveAreaChange: (id: number | string) => void;
  onAreaLoadingChange: (loading: boolean) => void;
  searchMode: "exact" | "similar";
  onSearchModeChange: (mode: "exact" | "similar") => void;
  /** 详情弹窗底部「开始对话」。 */
  onStartChat?: (target: EmployeeDetailTarget) => void;
}

const PAGE_SIZE = 40;

const SORT_OPTIONS = [
  { value: "6", label: "订购量" },
  { value: "4", label: "技能调用量" },
  { value: "8", label: "分级" },
  { value: "7", label: "创建时间" },
];

const EMPLOYEE_CATEGORY_OPTIONS = [
  { value: "all", label: "全部" },
  // { value: "multi", label: "本地智能体数智员工" },
  // { value: "single", label: "SaaS智能体数智员工" },
  // { value: "rpa", label: "RPA数智员工" },
  { value: "single", label: "单智能体员工" },
];

/** UI 员工类别 → 接口 agentType（1-2.0, 2-3.0, 3-4.0）。 */
const AGENT_TYPE_MAP: Record<string, number | undefined> = {
  all: 2,
  multi: 3,
  single: 2,
  rpa: 1,
};

/**
 * 员工市场 Select 定制类（在共享 components/select 基础上通过 className 补齐：
 * 面板底色/阴影、箭头旋转、item 无勾号及选中/hover 配色）。
 */
const MARKET_SELECT_CONTENT_CLASSES =
  "min-w-max! flex flex-col rounded-[4px] border-none p-2 bg-[var(--staff-market-select-content-bg)]! [&_[data-slot=select-item]+[data-slot=select-item]]:mt-2 shadow-[var(--staff-market-select-shadow)]";
const MARKET_SELECT_ITEM_CLASSES =
  "rounded-[4px] px-2! py-[5px] text-[14px] leading-[22px] font-normal text-[var(--mw-text-title)] focus:text-[var(--staff-market-brand)] focus:[&_*]:!text-[var(--staff-market-brand)] data-highlighted:!text-[var(--staff-market-brand)] data-highlighted:!bg-[var(--staff-market-select-hover-bg)] aria-[selected=true]:!bg-[var(--staff-market-select-selected-bg)] aria-[selected=true]:!text-[var(--staff-market-brand)] aria-[selected=true]:data-highlighted:!bg-[var(--staff-market-select-selected-bg)]";

function buildFilters(
  areaId: number | string,
  org: MarketFilters["org"],
  keyword: string,
  employeeCategory: string,
  sort: string,
  searchMode: "exact" | "similar",
): MarketFilters {
  return {
    areaId,
    org,
    keyword: keyword.trim(),
    employeeCategory,
    sort,
    searchMode,
  };
}

function toAgentParams(filters: MarketFilters, page: number) {
  return {
    pageNum: page,
    pageSize: PAGE_SIZE,
    businessTypeId: filters.areaId || undefined,
    key: filters.keyword || undefined,
    secondOrgId: filters.org.secondOrgId,
    firstOrgId: filters.org.firstOrgId,
    orderSort: Number(filters.sort),
    canOrder: true,
    levelLabel: 2,
  };
}

export function EmployeeMarket({
  areas,
  activeAreaId,
  onAreasChange,
  onActiveAreaChange,
  onAreaLoadingChange,
  searchMode,
  onSearchModeChange,
  onStartChat,
}: EmployeeMarketProps) {
  const [publishUnitEnabled, setPublishUnitEnabled] = useState(false);
  const [employeeCategory, setEmployeeCategory] = useState("all");
  const [sortBy, setSortBy] = useState("4");
  const [query, setQuery] = useState("");
  const [keyword, setKeyword] = useState("");
  const [orgFilter, setOrgFilter] = useState<MarketFilters["org"]>({});
  const [reloadTick, setReloadTick] = useState(0);

  const [agentList, setAgentList] = useState<MarketAgent[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [totalPageKey, setTotalPageKey] = useState(0);
  const [pageNum, setPageNum] = useState(1);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [orderingIds, setOrderingIds] = useState<number[]>([]);
  const [refreshingIds, setRefreshingIds] = useState<number[]>([]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const loadingMoreRef = useRef(false);
  const filtersRef = useRef<MarketFilters>(
    buildFilters("", {}, "", "all", "4", "exact"),
  );
  // 滚动监听器只在挂载时绑定一次，分页/加载态经 ref 读取最新值；
  // 避免依赖变化导致监听器反复 remove/add 的窗口期丢 scroll 事件（偶发“下滑加载更多”但无法触发加载）。
  const pageNumRef = useRef(pageNum);
  pageNumRef.current = pageNum;
  const totalPageKeyRef = useRef(totalPageKey);
  totalPageKeyRef.current = totalPageKey;
  const loadingRef = useRef(loading);
  loadingRef.current = loading;
  // 请求代次：每次新搜索（筛选/搜索变化）自增，响应返回时代次落后即丢弃，
  // 避免快速切换筛选时旧请求的乱序响应覆盖新结果、或提前关掉新请求的加载态。
  const reqSeqRef = useRef(0);
  // 订购中集合：ref 里做防重（state 会滞后一个 tick，双击会穿透旧闭包 guard）
  const orderingIdsRef = useRef<Set<number>>(new Set());
  // 响应返回时代次落后即丢弃。并发刷新不拦截，最终以最后一次发起的数据落地
  const refreshSeqRef = useRef<Map<number, number>>(new Map());

  const employeeCategoryLabel =
    EMPLOYEE_CATEGORY_OPTIONS.find((o) => o.value === employeeCategory)?.label ?? "全部";
  const sortLabel = SORT_OPTIONS.find((o) => o.value === sortBy)?.label ?? "技能调用量";
  const placeholder =
    searchMode === "exact"
      ? `支持发布人/名称搜索`
      : "支持描述搜索";

  /** 精确查找-分页查询智能体列表。 */
  const loadAgents = useCallback(async (page: number, append: boolean, filters: MarketFilters) => {
    const seq = reqSeqRef.current;
    if (append) {
      setLoadingMore(true);
    } else {
      setLoading(true);
    }
    try {
      const res = await queryAgentList(
        AGENT_TYPE_MAP[filters.employeeCategory],
        toAgentParams(filters, page),
      );
      if (seq !== reqSeqRef.current) return;
      const records = (res?.data ?? []) as MarketAgent[];
      const total = (res?.total ?? 0) as number;
      if (append) {
        setAgentList((prev) => [...prev, ...records]);
      } else {
        setAgentList(records);
      }
      setTotalCount(total);
      setTotalPageKey(Math.ceil(total / PAGE_SIZE));
      if (append) {
        pageNumRef.current = page;
        setPageNum(page);
      }
    } catch {
      if (seq === reqSeqRef.current) toast.error("加载失败，请稍后重试");
    } finally {
      if (seq === reqSeqRef.current) {
        setLoading(false);
        setLoadingMore(false);
        loadingMoreRef.current = false;
      }
    }
  }, []);

  /** 查询领域下智能体数量，通过外层组件更新顶部分类栏。 */
  const loadAreaCounts = useCallback(
    async (filters: MarketFilters) => {
      const seq = reqSeqRef.current;
      onAreaLoadingChange(true);
      try {
        const res = await queryBusinessTypeCount(
          AGENT_TYPE_MAP[filters.employeeCategory],
          {
            key: filters.keyword || undefined,
            secondOrgId: filters.org.secondOrgId,
            firstOrgId: filters.org.firstOrgId,
            canOrder: true,
            levelLabel: 2,
          },
        );
        if (seq !== reqSeqRef.current) return;
        const raw = (res?.data ?? []) as Array<{
          businessTypeId: number;
          businessTypeName: string;
          count: number;
        }>;
        let countSum = 0;
        raw.forEach((item) => {
          countSum += item.count;
        });
        const list: AreaOption[] = raw.map((item) => ({
          id: item.businessTypeId,
          name: `${item.businessTypeName}(${item.count})`,
        }));
        list.unshift({ id: "", name: `全部 (${countSum})` });
        onAreasChange(list);
      } catch {
        if (seq === reqSeqRef.current) onAreasChange([]);
      } finally {
        if (seq === reqSeqRef.current) onAreaLoadingChange(false);
      }
    },
    [onAreasChange, onAreaLoadingChange],
  );

  /** 相似推荐-意图识别查询。 */
  const loadSimilar = useCallback(async (filters: MarketFilters) => {
    const seq = reqSeqRef.current;
    setLoading(true);
    try {
      const res = await queryAgentIntention({
        key: filters.keyword,
        canOrder: true,
      });
      if (seq !== reqSeqRef.current) return;
      const records = (res?.data ?? []) as MarketAgent[];
      setAgentList(records);
      setTotalCount(records.length);
      setTotalPageKey(Math.ceil(records.length / PAGE_SIZE));
    } catch {
      if (seq !== reqSeqRef.current) return;
      toast.error("加载失败，请稍后重试");
      setAgentList([]);
      setTotalCount(0);
      setTotalPageKey(0);
    } finally {
      if (seq === reqSeqRef.current) {
        setLoading(false);
        loadingMoreRef.current = false;
      }
    }
  }, []);

  /** 任一筛选/领域/搜索词变化：重置分页并重查第一页。 */
  useEffect(() => {
    reqSeqRef.current += 1;
    const filters = buildFilters(
      activeAreaId,
      orgFilter,
      keyword,
      employeeCategory,
      sortBy,
      searchMode,
    );
    filtersRef.current = filters;
    setPageNum(1);
    pageNumRef.current = 1;
    setAgentList([]);
    setTotalCount(0);
    setTotalPageKey(0);
    totalPageKeyRef.current = 0;
    scrollRef.current?.scrollTo({ top: 0 });
    if (filters.searchMode === "similar") {
      if (!filters.keyword) return;
      void loadSimilar(filters);
    } else {
      void loadAreaCounts(filters);
      void loadAgents(1, false, filters);
    }
  }, [
    activeAreaId,
    orgFilter,
    keyword,
    employeeCategory,
    sortBy,
    searchMode,
    reloadTick,
    loadAgents,
    loadAreaCounts,
    loadSimilar,
  ]);

  /** 滚动到底部加载下一页（相似推荐不滚动加载）。 */
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    const handleScroll = () => {
      if (filtersRef.current.searchMode === "similar") return;
      if (loadingRef.current || loadingMoreRef.current) return;
      if (pageNumRef.current >= totalPageKeyRef.current) return;
      const isAtBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      if (isAtBottom) {
        loadingMoreRef.current = true;
        const next = pageNumRef.current + 1;
        void loadAgents(next, true, filtersRef.current);
      }
    };

    el.addEventListener("scroll", handleScroll);
    return () => el.removeEventListener("scroll", handleScroll);
  }, [loadAgents]);

  /** 触发重新搜索（可选重置领域为全部）。 */
  const reSearch = useCallback(
    (resetArea: boolean) => {
      if (resetArea && activeAreaId !== "") onActiveAreaChange("");
      setReloadTick((t) => t + 1);
    },
    [activeAreaId, onActiveAreaChange],
  );

  /** 搜索框提交：回车提交关键词并重查；清除则重置关键词、切回精确查找并重查全部。 */
  const handleQuerySubmit = useCallback(
    (value: string, reason: SearchSubmitReason) => {
      if (reason === "clear") {
        setKeyword("");
        onSearchModeChange("exact");
      } else {
        // 非 clear 提交一律以当前输入值作为关键词（含空值：手动清空后回车应重置关键词）
        setKeyword(value);
      }
      reSearch(false);
    },
    [onSearchModeChange, reSearch],
  );

  /** 切换精确查找 / 相似推荐：同步输入框内容为关键词并重查（保留当前领域）。 */
  const setActiveTab = useCallback(
    (mode: "exact" | "similar") => {
      // 相似推荐需基于关键词做意图识别，无关键词时不切换、保留当前列表（避免误清空+空态误导）。
      if (mode === "similar" && !query.trim()) {
        toast.warning("相似推荐需先输入关键词");
        return;
      }
      onSearchModeChange(mode);
      setKeyword(query);
      reSearch(false);
    },
    [onSearchModeChange, reSearch, query],
  );

  /** 员工类别切换：重置领域为全部并重查。 */
  const handleEmployeeCategory = useCallback(
    (value: string) => {
      setEmployeeCategory(value ?? "all");
      reSearch(true);
    },
    [reSearch],
  );

  /** 排序切换（保留当前领域）。 */
  const handleSort = useCallback(
    (value: string) => {
      setSortBy(value ?? "4");
      reSearch(false);
    },
    [reSearch],
  );

  /** 发布单位开关：开启显示组织树，关闭清空组织筛选。 */
  const handlePublishUnitToggle = useCallback((enabled: boolean) => {
    setPublishUnitEnabled(enabled);
    if (!enabled) {
      setOrgFilter({});
    }
  }, []);

  /** 组织树节点选择：按一级/二级组织过滤后重查。 */
  const handleOrgChange = useCallback((selection: OrgTreeSelection) => {
    setOrgFilter(selection);
  }, []);

  /**
   * 刷新单个员工：订阅/取消订阅成功后调案例详情接口回查该员工，
   * 用最新 orderCount字段替换列表数据（主要更新订购量）。
   * 并发刷新不拦截，用 refreshSeqRef 代次标记：响应返回时代次落后（非最后一次发起）即丢弃，
   * 避免过期响应覆盖新结果，最终以最后一次发起的数据落地。
   */
  const refreshAgent = useCallback(async (agentId: number) => {
    const seq = (refreshSeqRef.current.get(agentId) ?? 0) + 1;
    refreshSeqRef.current.set(agentId, seq);
    setRefreshingIds((prev) =>
      prev.includes(agentId) ? prev : [...prev, agentId],
    );
    try {
      const res = await queryCaseDetail(agentId);
      if (seq !== refreshSeqRef.current.get(agentId)) return; // 过期响应丢弃
      const fresh =
        res?.code === 200 ? ((res?.data ?? null) as AgentCaseDetail | null) : null;
      if (fresh && fresh.agentId === agentId) {
        setAgentList((prev) =>
          prev.map((a) =>
            a.id === agentId
              ? {
                  ...a,
                  orderCount: fresh.orderCount,
                }
              : a,
          ),
        );
      }
    } catch {
      // 刷新失败静默保留原数据，不打断列表
    } finally {
      // 仅最后一次发起的刷新负责清理，避免过期响应误清仍在新刷新的状态
      if (seq === refreshSeqRef.current.get(agentId)) {
        setRefreshingIds((prev) => prev.filter((id) => id !== agentId));
      }
    }
  }, []);

  /**
   * 订购 / 取消订购。
   * agentType: 1-3.0走订购接口, 2-2.0跳控制中心配置页, 3-4.0走订阅接口。
   */
    const handleOrder = useCallback(
    async (agent: MarketAgent, type: 1 | 2): Promise<MarketAgent | undefined> => {
      if (orderingIdsRef.current.has(agent.id)) return;
      orderingIdsRef.current.add(agent.id);
      setOrderingIds((prev) => [...prev, agent.id]);
      try {
        let ok = false;
        let msg = "";
        if (agent.agentType === 1) {
          const res = await orderAgent({ agentId: agent.id, type });
          ok = res?.code === 200;
          msg = res?.data || res?.msg || "";
        } else {
          const res =
            type === 1
              ? await subscribeSuperAgent({ agentId: agent.id })
              : await unsubscribeSuperAgent({ agentId: agent.id });
          ok = res?.code === 200;
          msg = res?.data || res?.msg || "";
        }
        if (ok) {
          toast.success(msg || "操作成功");
          const updated: MarketAgent = { ...agent, isOrder: type === 1, isCreateUser: false };
          setAgentList((prev) =>
            prev.map((a) => (a.id === agent.id ? updated : a)),
          );
          void refreshAgent(agent.id);
          return updated;
        } else {
          toast.error(msg || "操作失败，请稍后重试");
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "操作失败，请稍后重试");
      } finally {
        orderingIdsRef.current.delete(agent.id);
        setOrderingIds((prev) => prev.filter((id) => id !== agent.id));
      }
    },
    [refreshAgent],
  );

  /** 页面自持员工详情弹窗实例（函数式封装，不共享宿主）；open 只传 { id, name } 最小编制。 */
  const detailDialog = useEmployeeDetailDialog({
    // 弹窗回调只带 { id, name }，这里按 id 回取列表完整对象再走原有订购逻辑。
    onOrder: async (target, type) => {
      const agent = agentList.find((a) => a.id === target.id);
      if (!agent) return false;
      return (await handleOrder(agent, type)) !== undefined;
    },
    onStartChat,
  });

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <div className="flex flex-wrap shrink-0 items-center gap-[6px_16px]">
        <div
          className={cn(
            "flex items-center gap-[16px]",
            searchMode === "similar" && "hidden",
          )}
        >
          <label className="flex shrink-0 cursor-pointer select-none items-center gap-[8px] whitespace-nowrap leading-[22px] text-[14px] text-[var(--staff-market-label-text)]">
            发布单位
            <Switch
              size="sm"
              checked={publishUnitEnabled}
              onCheckedChange={handlePublishUnitToggle}
              className="data-[size=sm]:!h-4 data-[size=sm]:!w-[26px] data-checked:!border-[var(--staff-market-switch-checked)] data-checked:!bg-[var(--staff-market-switch-checked)] data-unchecked:!border-[var(--staff-market-switch-unchecked)] data-unchecked:!bg-[var(--staff-market-switch-unchecked)]"
              thumbClassName="group-data-[size=sm]/switch:!h-3 group-data-[size=sm]/switch:!w-3 data-checked:!translate-x-[10px] rtl:data-checked:!-translate-x-[10px]"
            />
          </label>
          <div className="flex shrink-0 items-center gap-[8px] whitespace-nowrap text-[14px] leading-[22px] text-[var(--staff-market-label-text)]">
            员工类别
            <Select
              value={employeeCategory}
              onValueChange={(v) => handleEmployeeCategory(v ?? "all")}
            >
              <SelectTrigger
                size="sm"
                className="!h-[32px] min-w-[102px] shrink-0 rounded-[4px] border border-[var(--staff-market-filter-border)] bg-[var(--staff-market-filter-bg)] px-3 text-[14px] leading-[22px] text-[var(--staff-market-filter-text)] shadow-none hover:border-[var(--mw-brand)] [&_svg]:text-[var(--staff-market-filter-text)] [&_svg]:transition-transform [&_svg]:group-data-[popup-open]/select:rotate-180"
                showIndicator
              >
                {employeeCategoryLabel}
              </SelectTrigger>
              <SelectContent
                align="start"
                className={MARKET_SELECT_CONTENT_CLASSES}
              >
                {EMPLOYEE_CATEGORY_OPTIONS.map((opt) => (
                  <SelectItem
                    key={opt.value}
                    value={opt.value}
                    className={MARKET_SELECT_ITEM_CLASSES}
                    showIndicator={false}
                  >
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex shrink-0 items-center gap-[8px] whitespace-nowrap text-[14px] leading-[22px] text-[var(--staff-market-label-text)]">
            排序方式
            <Select
                value={sortBy}
                onValueChange={(v) => handleSort(v ?? "4")}
              >
                <SelectTrigger
                  size="sm"
                  className="!h-[32px] w-[110px] shrink-0 rounded-[4px] border border-[var(--staff-market-filter-border)] bg-[var(--staff-market-filter-bg)] px-3 text-[14px] leading-[22px] text-[var(--staff-market-filter-text)] shadow-none hover:border-[var(--mw-brand)] [&_svg]:text-[var(--staff-market-filter-text)] [&_svg]:transition-transform [&_svg]:group-data-[popup-open]/select:rotate-180"
                  showIndicator
                >
                  {sortLabel}
                </SelectTrigger>
                <SelectContent
                  align="start"
                  className={MARKET_SELECT_CONTENT_CLASSES}
                >
                  {SORT_OPTIONS.map((opt) => (
                    <SelectItem
                      key={opt.value}
                      value={opt.value}
                      className={MARKET_SELECT_ITEM_CLASSES}
                      showIndicator={false}
                    >
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
          </div>
        </div>
        <SearchInput
          value={query}
          width="240px"
          minWidth={160}
          onChange={(v) => setQuery(v)}
          onSubmit={handleQuerySubmit}
          placeholder={placeholder}
          className={cn(
            searchMode === "similar" ? 'ml-auto' : '',
            "border-[var(--staff-market-filter-border)] bg-[var(--staff-market-filter-bg)] [&_input]:text-[var(--staff-market-filter-text)]",
          )}
        />

          <button
            type="button"
            onClick={() => setActiveTab("exact")}
            className={cn(
              "shrink-0 h-[32px] rounded-[4px] border px-4 text-[14px] leading-[22px] transition-colors",
              searchMode === "exact"
                ? "border-[var(--mw-brand)] bg-[var(--mw-brand)] text-white hover:bg-[var(--mw-brand-light)]"
                : "border-[var(--staff-market-filter-border)] bg-[var(--staff-market-filter-bg)] text-[var(--staff-market-filter-btn-text)] hover:border-[var(--mw-brand)] hover:text-[var(--mw-brand)]",
            )}
          >
            精确查找
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("similar")}
            className={cn(
              "shrink-0 h-[32px] rounded-[4px] border px-4 text-[14px] leading-[22px] transition-colors",
              searchMode === "similar"
                ? "border-[var(--mw-brand)] bg-[var(--mw-brand)] text-white hover:bg-[var(--mw-brand-light)]"
                : "border-[var(--staff-market-filter-border)] bg-[var(--staff-market-filter-bg)] text-[var(--staff-market-filter-btn-text)] hover:border-[var(--mw-brand)] hover:text-[var(--mw-brand)]",
            )}
          >
            相似推荐
          </button>
      </div>

      <div className="flex min-h-0 flex-1 gap-[16px]">
        {publishUnitEnabled && searchMode === "exact" && (
          <OrgTree
            businessTypeId={activeAreaId === "" ? undefined : activeAreaId}
            agentType={AGENT_TYPE_MAP[employeeCategory]}
            keyword={keyword}
            value={orgFilter}
            onChange={handleOrgChange}
          />
        )}
        <div className="min-h-0 flex-1">
          <div
            ref={scrollRef}
            className="-mx-3 px-3 h-full overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            {loading ? (
              <div className="flex min-h-[160px] items-center justify-center text-[14px] text-[var(--mw-gray-3)]">
                加载中...
              </div>
            ) : agentList.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-12">
                <img src={emptyIcon} alt="" className="h-[152px] w-[192px]" />
                <p className="mt-4 text-[16px] text-[var(--staff-market-text-title)]">暂无数据</p>
              </div>
            ) : (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(max(250px,calc((100%_-_32px)/3)),1fr))] gap-[16px] pb-2">
                {agentList.map((agent, index) => (
                  <AppCard
                    key={index}
                    agent={agent}
                    ordering={orderingIds.includes(agent.id)}
                    refreshing={refreshingIds.includes(agent.id)}
                    onOrder={(type) => void handleOrder(agent, type)}
                    onDetail={(a) => detailDialog.open({ id: a.id, name: a.agentName })}
                  />
                ))}
              </div>
            )}
            {agentList.length > 0 && (
              <div className="flex justify-center py-3 text-[13px] leading-[18px] text-[var(--mw-gray-4)]">
                {loadingMore ? "拼命加载中..." : pageNum >= totalPageKey ? "已经到底了~" : "下滑加载更多"}
              </div>
            )}
          </div>
        </div>
      </div>
      {detailDialog.host}
    </div>
  );
}
