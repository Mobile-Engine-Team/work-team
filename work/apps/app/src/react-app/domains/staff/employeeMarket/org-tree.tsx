/** @jsxImportSource react */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { cn } from "@/lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { getOrgSuperiorTree, queryOrgTreeCount } from "../staff-api";
import { SearchInput } from "./search-input";

/** 组织筛选结果：一级组织(firstOrgId) 或 二级组织(secondOrgId)。 */
export interface OrgTreeSelection {
  firstOrgId?: number;
  secondOrgId?: number;
}

interface OrgTreeNodeData {
  id: number | string;
  orgName: string;
  count?: number;
  children?: OrgTreeNodeData[];
}

interface OrgTreeProps {
  /** 一级领域 id，二级组织懒加载时透传给后端。 */
  businessTypeId?: number | string;
  /** 数智员工类别（agentType）。 */
  agentType?: number;
  canOrder?: boolean;
  keyword?: string;
  levelLabel?: number;
  /** 当前选中的组织筛选（受控）。 */
  value: OrgTreeSelection;
  onChange: (selection: OrgTreeSelection) => void;
}

const ALL_NODE: OrgTreeNodeData = { id: "all", orgName: "全部" };

/** 文本溢出时显示「…」，hover 展示完整内容的 tooltip。 */
function TruncatedText({ text }: { text: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [overflow, setOverflow] = useState(false);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      if (!ref.current) return;
      setOverflow(ref.current.scrollWidth > ref.current.clientWidth + 1);
    };
    measure();
    const ro = new ResizeObserver(() => requestAnimationFrame(measure));
    ro.observe(el);
    return () => ro.disconnect();
  }, [text]);

  return (
    <Tooltip disabled={!overflow}>
      <TooltipTrigger
        render={<span ref={ref} className="min-w-0 truncate" />}
      >
        {text}
      </TooltipTrigger>
      {overflow ? (
        <TooltipContent side="top" sideOffset={8} align="start">
          {text}
        </TooltipContent>
      ) : null}
    </Tooltip>
  );
}

/**
 * 发布单位组织树。
 *
 * 数据来源：
 * - 第一级：`/rbacmgr/api/web/org/superior/0`（无权限，返回第一级组织）。
 * - 第二级：展开一级节点时懒加载 `/agentmgr/client/org/tree/count`。
 *
 * 行为对齐 legacy shopCenter/SearchTree.vue：顶部「中国移动集团」标题 + 「全部」
 * 根节点 + 一级/二级组织；选中节点通过 {@link onChange} 回传 `{ firstOrgId, secondOrgId }`。
 */
export function OrgTree({
  businessTypeId,
  agentType,
  canOrder = true,
  keyword = "",
  levelLabel = 2,
  value,
  onChange,
}: OrgTreeProps) {
  const [roots, setRoots] = useState<OrgTreeNodeData[]>([ALL_NODE]);
  const [childrenMap, setChildrenMap] = useState<Record<string, OrgTreeNodeData[]>>({});
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  // 树内搜索：模糊匹配二级组织
  const [filterOrgList, setFilterOrgList] = useState<OrgTreeNodeData[]>([]);
  const [filterLoading, setFilterLoading] = useState(false);
  const [showFilter, setShowFilter] = useState(false);
  const loadedRef = useRef<Set<string>>(new Set());

  const currentId = value.secondOrgId ?? value.firstOrgId ?? "all";
  const showingFilter = showFilter;

  // 加载第一级组织
  useEffect(() => {
    let active = true;
    setLoading(true);
    getOrgSuperiorTree()
      .then((res) => {
        if (!active) return;
        const children = (res?.data?.[0]?.children ?? []) as OrgTreeNodeData[];
        setRoots([ALL_NODE, ...children]);
      })
      .catch(() => {
        if (active) setRoots([ALL_NODE]);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  // 懒加载二级组织
  const loadChildren = useCallback(
    async (nodeId: number | string) => {
      const key = String(nodeId);
      if (loadedRef.current.has(key)) return;
      loadedRef.current.add(key);
      try {
        const res = await queryOrgTreeCount(agentType, {
          type: 1,
          businessTypeId: businessTypeId || undefined,
          firstOrgId: nodeId,
          key: keyword || undefined,
          canOrder,
          levelLabel,
        });
        const children = (res?.data ?? []) as OrgTreeNodeData[];
        setChildrenMap((prev) => ({ ...prev, [key]: children }));
      } catch {
        setChildrenMap((prev) => ({ ...prev, [key]: [] }));
      }
    },
    [businessTypeId, keyword, canOrder, levelLabel, agentType],
  );

  // 上次已请求的组织名，blur 时值未变化则跳过重复回调
  const lastSearchRef = useRef<string | null>(null);

  // 树内搜索：按组织名称模糊匹配二级组织（Enter/失焦由 SearchInput 传入最新值）
  const handleOrgSearch = useCallback(async (name: string) => {
    const trimmed = name.trim();
    if (trimmed === lastSearchRef.current) return;
    lastSearchRef.current = trimmed;
    if (!trimmed) {
      setShowFilter(false);
      setFilterOrgList([]);
      if (value.firstOrgId !== undefined || value.secondOrgId !== undefined) {
        onChange({ firstOrgId: undefined, secondOrgId: undefined });
      }
      return;
    }
    setShowFilter(true);
    setFilterLoading(true);
    try {
      const res = await queryOrgTreeCount(agentType, {
        type: 1,
        orgName: trimmed,
        firstOrgId: value.firstOrgId,
        businessTypeId: businessTypeId || undefined,
        canOrder,
        key: keyword || undefined,
        levelLabel,
      });
      const list = (res?.data ?? []) as OrgTreeNodeData[];
      setFilterOrgList(list);
    } catch {
      setFilterOrgList([]);
    } finally {
      setFilterLoading(false);
    }
  }, [value, onChange, businessTypeId, agentType, canOrder, keyword, levelLabel]);

  // 筛选条件（领域/关键词/类别等）变化时，清空已加载的二级数据并重拉当前已展开节点
  const expandedRef = useRef<Set<string>>(new Set());
  expandedRef.current = expandedKeys;
  useEffect(() => {
    setChildrenMap({});
    loadedRef.current = new Set();
    expandedRef.current.forEach((key) => void loadChildren(key));
  }, [loadChildren]);

  const toggleExpand = useCallback(
    (nodeId: number | string) => {
      const key = String(nodeId);
      setExpandedKeys((prev) => {
        const next = new Set(prev);
        if (next.has(key)) {
          next.delete(key);
        } else {
          next.add(key);
          void loadChildren(nodeId);
        }
        return next;
      });
    },
    [loadChildren],
  );

  const handleNodeClick = useCallback(
    (node: OrgTreeNodeData, level: 1 | 2) => {
      if (node.id === "all") {
        onChange({ firstOrgId: undefined, secondOrgId: undefined });
      } else if (level === 1) {
        onChange({ firstOrgId: node.id as number, secondOrgId: undefined });
        toggleExpand(node.id);
      } else {
        onChange({ firstOrgId: undefined, secondOrgId: node.id as number });
      }
    },
    [onChange, toggleExpand],
  );

  const handleFilterNodeClick = useCallback(
    (id: number | string) => {
      onChange({ firstOrgId: undefined, secondOrgId: id as number });
    },
    [onChange],
  );

  const renderNode = (node: OrgTreeNodeData, level: 1 | 2) => {
    const key = String(node.id);
    const children = childrenMap[key];
    const hasChildren = level === 1 && node.id !== "all";
    const expanded = expandedKeys.has(key);
    const active = currentId === node.id;
    return (
      <div key={key} className={cn(
        "rounded-[6px] bg-[var(--staff-market-tree-node-bg)]",
        level === 1 ? "mb-[4px]" : ''
      )}>
        <button
          type="button"
          onClick={() => handleNodeClick(node, level)}
          className={cn(
            "flex h-[32px] w-full items-center gap-[6px] rounded-[6px] py-[6px] text-left text-[14px] leading-[22px] transition-colors",
            level === 2 ? "pr-[6px] pl-[32px]" : "px-[6px]",
            active
              ? "bg-[var(--staff-market-tree-active-bg)] text-[var(--staff-market-brand)]"
              : "text-[var(--staff-market-text-title)] hover:bg-[var(--staff-market-tree-node-hover-bg)]",
            !expanded && children?.some((item) => item?.id === currentId) ? "bg-[var(--staff-market-tree-node-hover-bg)]" : undefined
          )}
        >
          {hasChildren ? (
            <svg
              viewBox="0 0 16 16"
              aria-hidden
              onClick={(e) => {
                e.stopPropagation();
                toggleExpand(node.id);
              }}
              className={cn(
                "size-4 shrink-0 cursor-pointer text-[var(--staff-market-text-faint)] transition-transform",
                expanded && "rotate-90",
              )}
            >
              <path d="M5.5 3.5 12.5 8 5.5 12.5Z" fill="currentColor" />
            </svg>
          ) : null}
          <TruncatedText
            text={level === 2 ? `${node.orgName} (${node.count ?? 0})` : node.orgName}
          />
        </button>
        {hasChildren && expanded && (
          <div className="flex flex-col">
            {children ? (
              children.length > 0 ? (
                children.map((c) => renderNode(c, 2))
              ) : (
                <div className="px-2 py-1 text-[12px] leading-[18px] text-[var(--mw-gray-4)]">
                  暂无下级组织
                </div>
              )
            ) : (
              <div className="px-2 py-1 text-[12px] leading-[18px] text-[var(--mw-gray-4)]">
                加载中...
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="flex w-[210px] shrink-0 flex-col overflow-y-auto rounded-[8px] border border-[var(--staff-market-tree-border)] bg-[var(--staff-market-tree-bg)] p-2 dark:border-none [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      <header className="mb-4 flex h-[24px] shrink-0 items-center text-[16px] leading-[24px] font-bold text-[var(--staff-market-tree-title)]">
        中国移动集团
      </header>
      <SearchInput
        size="sm"
        height="32px"
        onSubmit={(v) => void handleOrgSearch(v)}
        submitOnBlur
        placeholder="请输入组织名称"
        className="mb-4"
      />
      {loading ? (
        <div className="px-2 py-1 text-[13px] leading-[20px] text-[var(--mw-gray-4)]">
          组织加载中...
        </div>
      ) : showingFilter ? (
        <div className="flex flex-col">
          {filterLoading ? (
            <div className="px-2 py-1 text-[13px] leading-[20px] text-[var(--mw-gray-4)]">
              加载中...
            </div>
          ) : filterOrgList.length > 0 ? (
            filterOrgList.map((item) => (
              <button
                key={String(item.id)}
                type="button"
                onClick={() => handleFilterNodeClick(item.id)}
                className={cn(
                  "flex h-[32px] w-full items-center rounded-[6px] px-[6px] py-[6px] text-left text-[14px] leading-[22px] transition-colors",
                  currentId === item.id
                    ? "bg-[var(--staff-market-tree-active-bg)] text-[var(--staff-market-brand)]"
                    : "bg-[var(--staff-market-tree-node-bg)] text-[var(--staff-market-text-title)] hover:bg-[var(--staff-market-tree-node-hover-bg)]",
                )}
              >
                <TruncatedText text={`${item.orgName} (${item.count ?? 0})`} />
              </button>
            ))
          ) : (
            <div className="px-2 py-1 text-[13px] leading-[20px] text-[var(--mw-gray-4)]">
              暂无数据
            </div>
          )}
        </div>
      ) : (
        <div className="flex flex-col">{roots.map((node) => renderNode(node, 1))}</div>
      )}
    </div>
  );
}
