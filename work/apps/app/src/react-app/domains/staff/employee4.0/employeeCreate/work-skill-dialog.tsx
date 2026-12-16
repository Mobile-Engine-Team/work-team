/** @jsxImportSource react */
import { useCallback, useEffect, useRef, useState } from "react";

import { createPortal } from "react-dom";

import { Check, Search, X } from "lucide-react";

import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { Dialog, DialogPortal } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

import emptyIcon from "../../assets/empty-icon.png";
import closeIcon from "../../assets/icon-close.png";
import peopleIcon from "../../assets/people-icon.png";

import { toast } from "@/components/ui/sonner";
import { querySkill } from "../../staff-api";

/** 技能列表项。 */
export interface SkillItem {
  /** 技能 id（后端返回，字符串类型）。 */
  id: string;
  name: string;
  // TODO(employee4.0): 技能类型与业务系统标签暂时隐藏，字段确认后恢复
  // /** 技能类型标签（如 GUI agent）。 */
  // skillType: string;
  /** 版本号（如 v1.2.3），保存时作为 versionNo。 */
  versionNo: string;
  /** 创建人。 */
  people: string;
  /** 关联业务系统列表。 */
  // businessSystemParamList: { businessSystemName: string }[];
  desc: string;
  /** 资产中心能否查到：1-存在，2-不存在（已下架）。 */
  isExist: number;
  /** 状态中文名（如“已下架”），isExist=2 时展示为状态标签。 */
  status: string;
  /** 错误信息；isExist=2 时作为下架原因文案。 */
  errorMsg: string;
}

/**
 * 技能 API 记录。
 * 所有字段均允许缺失：缺失时 `toSkillItem` 降级为空串 / 0，由调用方决定是否再校验。
 */
export interface SkillApiRecord {
  /** 资产 id。 */
  assetId?: number | string;
  /** 卡片名称。 */
  assetName?: string;
  /** 描述。 */
  description?: string;
  /** 版本号。 */
  versionNo?: string;
  /** 组织名称。 */
  orgName?: string;
  createUserName?: string;
  /** 资产中心能否查到：1-存在，2-不存在（已下架）。 */
  isExist?: number;
  /** 状态中文名（如“已下架”）。 */
  status?: string;
  /** 错误信息。 */
  errorMsg?: string;
}

/**
 * 将 API 技能记录统一映射为 SkillItem 展示结构。
 * assetId 缺失时抛错（视为后端数据异常，调用方应在边界处理）。
 */
export function toSkillItem(record: SkillApiRecord): SkillItem {
  if (record.assetId == null) {
    throw new Error("toSkillItem: record 必须包含 assetId");
  }
  return {
    id: String(record.assetId),
    name: record.assetName ?? "",
    desc: record.description ?? "",
    versionNo: record.versionNo ?? "",
    people: [record.orgName, record.createUserName].filter(Boolean).join("/"),
    isExist: record.isExist ?? 1,
    status: record.status ?? "",
    errorMsg: record.errorMsg ?? "",
  };
}

const FORM_INPUT_CLASS =
  "h-[36px] rounded-[4px] border border-[#E7EBF0] bg-[#FFFFFF] p-2 text-[14px] font-normal text-[#383C40] [&::placeholder]:text-[14px] [&::placeholder]:font-normal [&::placeholder]:text-[#AAAEB2] shadow-none focus-visible:ring-0 focus-visible:border-[#1890FF] dark:border-[#4B4C50] dark:bg-[#3a3b3f] dark:text-[#F9FAFC] dark:[&::placeholder]:text-[#7C8085] dark:focus-visible:border-[#1890FF]";

const FORM_SCROLL_CLASS =
  "overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden";

/** 技能列表分页大小（对齐 skillDialog.vue 的 pageSize）。 */
const SKILL_PAGE_SIZE = 20;

/**
 * 文本省略检测 + hover 时上方气泡显示完整内容。
 * 弹窗层级 z-60 高于全局 tooltip 的 z-50，且列表滚动容器会裁剪绝对定位气泡，
 * 故本地实现：portal 到 body、fixed 定位、z-80。
 * 气泡宽度为所在卡片（data-tooltip-card 标记的祖先元素）宽度的 80%，相对元素水平居中。
 *
 * @param overflowMode "width" 检测单行水平溢出（scrollWidth > clientWidth）；
 *                     "height" 检测多行溢出（scrollHeight > clientHeight，用于 line-clamp 等场景）。
 */
export function EllipsisTooltip({
  children,
  className,
  overflowMode = "width",
}: {
  children: string;
  className?: string;
  overflowMode?: "width" | "height";
}) {
  const elRef = useRef<HTMLSpanElement>(null);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const [cardRect, setCardRect] = useState<DOMRect | null>(null);

  const handleMouseEnter = () => {
    const el = elRef.current;
    if (!el) return;
    // 文本未溢出时不显示悬浮框
    const isOverflowing =
      overflowMode === "width"
        ? el.scrollWidth > el.clientWidth
        : el.scrollHeight > el.clientHeight;
    if (!isOverflowing) {
      setRect(null);
      return;
    }
    const cardEl = el.closest<HTMLElement>("[data-tooltip-card]");
    setCardRect(cardEl?.getBoundingClientRect() ?? null);
    setRect(el.getBoundingClientRect());
  };

  // 气泡宽度：卡片宽度的 80%
  const bubbleWidth = cardRect ? cardRect.width * 0.8 : 0;

  return (
    <span
      ref={elRef}
      className={className}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={() => setRect(null)}
    >
      {children}
      {rect && cardRect && bubbleWidth > 0 &&
        createPortal(
          <span
            className="pointer-events-none fixed z-[80] whitespace-normal break-all rounded-[4px] bg-[#FFFFFF] px-3 py-1.5 text-left text-[12px] font-normal text-[#383C40] shadow-[0_0_12px_rgba(0,0,0,0.12)] dark:bg-[#444548] dark:text-[#FFFFFF]"
            style={{
              // 相对卡片水平居中
              left: cardRect.left + cardRect.width / 2 - bubbleWidth / 2,
              top: rect.top - 8,
              transform: "translateY(-100%)",
              width: bubbleWidth,
            }}
          >
            {children}
            {/* 向下小箭头：旋转方块，上移一半嵌入气泡底边，相对气泡水平居中 */}
            <span
              className="absolute top-full left-1/2 h-[8px] w-[8px] -translate-x-1/2 -translate-y-1/2 rotate-45 rounded-[1px] bg-[#FFFFFF] dark:bg-[#444548]"
            />
          </span>,
          document.body,
        )}
    </span>
  );
}

/** 名称单行省略 + hover 时上方气泡显示完整名称。 */
export function SkillNameWithTooltip({ name }: { name: string }) {
  return (
    <EllipsisTooltip className="min-w-0 truncate" overflowMode="width">
      {name}
    </EllipsisTooltip>
  );
}

/** 选择工作技能弹窗：搜索 + 技能列表 + 底部操作。 */
export function WorkSkillDialog({
  open,
  onOpenChange,
  onConfirm,
  selectedSkills,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 确认添加：回传所有已勾选技能（checkedItemsRef 已包含未加载页的已选技能）。 */
  onConfirm: (skills: SkillItem[]) => void;
  /** 编辑模式：当前已选技能列表，打开弹窗时预勾选。 */
  selectedSkills?: SkillItem[];
}) {
  const [keyword, setKeyword] = useState("");
  // 已勾选技能的 id 集合
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());
  // 已勾选技能的完整数据 map（id → SkillItem），用于跨页/搜索后保留勾选数据
  const checkedItemsRef = useRef<Map<string, SkillItem>>(new Map());
  // checkedIds 的 ref，供 loadSkills 闭包读取最新值（避免 useCallback 闭包陈旧）
  const checkedIdsRef = useRef<Set<string>>(checkedIds);
  checkedIdsRef.current = checkedIds;
  // 技能列表、分页与加载状态（对齐 skillDialog.vue 的分页加载逻辑）
  const [list, setList] = useState<SkillItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [noMore, setNoMore] = useState(false);
  const [pageNum, setPageNum] = useState(1);
  const listRef = useRef<HTMLDivElement>(null);
  // 防止滚动连续触发并发请求
  const loadingRef = useRef(false);

  /** 拉取一页技能；reset 为 true 时以该页覆盖列表，否则追加。 */
  const loadSkills = useCallback(
    async (page: number, keywordValue: string, reset: boolean) => {
      if (loadingRef.current) return;
      loadingRef.current = true;
      setLoading(true);
      if (reset) setList([]); // 同步清空列表，防止弹窗重开时闪现旧数据
      try {
        const res = await querySkill({
          pageNum: page,
          pageSize: SKILL_PAGE_SIZE,
          keyword: keywordValue,
          assetType: "skill",
          terminalType: "Mobilework",
        });
        const items = ((res?.data ?? []) as SkillApiRecord[]).map(toSkillItem);
        setList((prev) => (reset ? items : [...prev, ...items]));
        // 同步更新 checkedItemsRef：当前列表中被勾选的写入/更新，未勾选的清除
        for (const item of items) {
          if (checkedIdsRef.current.has(item.id)) {
            checkedItemsRef.current.set(item.id, item);
          } else {
            checkedItemsRef.current.delete(item.id);
          }
        }
        setPageNum(page);
        setNoMore(items.length < SKILL_PAGE_SIZE);
      } catch (error: unknown) {
        toast.error(error instanceof Error ? error.message : "技能列表加载失败");
      } finally {
        loadingRef.current = false;
        setLoading(false);
      }
    },
    [],
  );

  // 每次打开弹窗：重置搜索、勾选（编辑模式预选已选技能）、分页并拉取第一页
  useEffect(() => {
    if (!open) return;
    setKeyword("");
    const initialIds = new Set(selectedSkills?.map((s) => s.id) ?? []);
    setCheckedIds(initialIds);
    // 用 selectedSkills 初始化 checkedItemsRef，确保编辑模式预勾选数据不丢失
    checkedItemsRef.current = new Map(
      (selectedSkills?.map((s) => [s.id, s] as const) ?? []),
    );
    setPageNum(1);
    setNoMore(false);
    void loadSkills(1, "", true);
  }, [open, loadSkills, selectedSkills]);

  /** 搜索：重置到第一页、保留已有勾选状态、重置滚动位置并重新拉取。 */
  const handleSearch = () => {
    setPageNum(1);
    setNoMore(false);
    if (listRef.current) listRef.current.scrollTop = 0;
    void loadSkills(1, keyword.trim(), true);
  };

  /** 滚动到底部加载下一页。 */
  const handleScroll = () => {
    const el = listRef.current;
    if (!el || loading || noMore) return;
    if (el.scrollTop + el.clientHeight + 50 >= el.scrollHeight) {
      void loadSkills(pageNum + 1, keyword.trim(), false);
    }
  };

  const toggleChecked = (id: string) => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
        checkedItemsRef.current.delete(id);
      } else {
        next.add(id);
        const item = list.find((s) => s.id === id);
        if (item) checkedItemsRef.current.set(id, item);
      }
      return next;
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPortal>
        <div
          aria-hidden="true"
          className="fixed inset-0 z-[60] bg-black/30"
          onClick={() => onOpenChange(false)}
        />
        <DialogPrimitive.Popup
          data-slot="skill-select-dialog"
          className={cn(
            "fixed top-1/2 start-1/2 z-[60] flex h-[520px] w-[600px] max-w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-[8px] bg-[#FFFFFF] shadow-xl outline-none duration-100 dark:bg-[#2f3034]",
            "data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          )}
        >
        {/* 标题 + 关闭 */}
        <div className="flex shrink-0 items-center justify-between px-6 pt-5 pb-0">
          <DialogPrimitive.Title className="text-[18px] font-semibold text-[#121314] dark:text-[#F9FAFC]">
            选择工作技能
          </DialogPrimitive.Title>
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            className="flex size-8 items-center justify-center rounded-[6px] text-[var(--mw-gray-3)]"
            aria-label="关闭"
          >
            <img src={closeIcon} alt="" className="size-3" />
          </button>
        </div>

        {/* 搜索 */}
        <div className="px-6 py-4">
          <div className="relative w-[350px]">
            <Search className="pointer-events-none absolute inset-y-0 left-3 z-10 my-auto size-4 text-[#AAAEB2]" />
            <Input
              className={cn(FORM_INPUT_CLASS, "pl-8", keyword && "pr-8")}
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") handleSearch();
              }}
              placeholder="支持根据技能名称/发布人搜索"
            />
            {keyword && (
              <button
                type="button"
                aria-label="清空搜索"
                onClick={() => setKeyword("")}
                className="absolute inset-y-0 right-2 my-auto flex size-6 items-center justify-center rounded-[4px] text-[#AAAEB2]"
              >
                <X className="size-4" />
              </button>
            )}
          </div>
        </div>

        {/* 技能列表 */}
        <div
          ref={listRef}
          onScroll={handleScroll}
          className={cn("min-h-0 flex-1 px-6", FORM_SCROLL_CLASS)}
        >
          {loading && list.length === 0 ? (
            /* 首次加载中 */
            <div className="flex h-full items-center justify-center">
              <span className="text-[14px] font-normal text-[#AAAEB2]">加载中...</span>
            </div>
          ) : list.length === 0 ? (
            /* 列表为空（含搜索无结果）时的占位提示 */
            <div className="flex h-full flex-col items-center justify-center">
              <img src={emptyIcon} alt="" className="mb-3 h-[120px] w-[150px]" />
              <p className="text-[14px] font-normal text-[#7C8085] dark:text-[#CAD0D6]">暂无数据</p>
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {list.map((skill) => (
                <button
                  key={skill.id}
                  type="button"
                  data-tooltip-card
                  aria-pressed={checkedIds.has(skill.id)}
                  onClick={() => toggleChecked(skill.id)}
                  className={cn(
                    "flex min-h-[106px] shrink-0 flex-col items-start justify-center rounded-[6px] border p-4 text-start transition-colors",
                    checkedIds.has(skill.id)
                      ? "border-[#1890FF] bg-[#EFF6FD] dark:border-[#4B4C50] dark:bg-[#3a3b3f]"
                      : "border-[#E7EBF0] hover:bg-[var(--mw-hover)] dark:border-[#4B4C50] dark:bg-[#2f3034]",
                  )}
                >
                  <span className="mb-2 flex w-full min-w-0 items-center gap-2 text-[16px] font-semibold text-[#383C40] dark:text-[#F9FAFC]">
                    <span
                      aria-hidden="true"
                      className={cn(
                        "flex size-4 shrink-0 items-center justify-center rounded-[4px] border transition-colors",
                        checkedIds.has(skill.id)
                          ? "border-[#1890FF] bg-[#1890FF]"
                          : "border-[#E7EBF0] bg-transparent",
                      )}
                    >
                      {checkedIds.has(skill.id) && (
                        <Check className="size-3 text-[#FFFFFF]" strokeWidth={3} />
                      )}
                    </span>
                    {/* 名称被省略时 hover 显示完整名称（见 SkillNameWithTooltip 注释） */}
                    <SkillNameWithTooltip name={skill.name} />
                    <span className="ml-2 shrink-0 rounded-[4px] bg-[#EEF4FF] px-[4px] py-[1px] text-[12px] font-normal text-[#5B8FF9] dark:bg-[#2C4056] dark:text-[#52B9F9]">
                      {skill.versionNo}
                    </span>
                  </span>
                  <EllipsisTooltip
                    className="line-clamp-2 pl-6 text-[14px] font-normal text-[#7C8085] dark:text-[#CAD0D6]"
                    overflowMode="height"
                  >
                    {skill.desc}
                  </EllipsisTooltip>
                  <span className="mt-2 flex w-full min-w-0 items-center pl-6 text-[12px] font-normal text-[#AAAEB2]">
                    <img src={peopleIcon} alt="" className="mr-2 size-3.5 shrink-0" />
                    <EllipsisTooltip className="min-w-0 truncate" overflowMode="width">
                      {skill.people}
                    </EllipsisTooltip>
                  </span>
                </button>
              ))}
              {loading && (
                <div className="flex justify-center py-1 text-[12px] font-normal text-[#AAAEB2]">
                  加载中...
                </div>
              )}
            </div>
          )}
        </div>

        {/* 底部按钮 */}
        <div className="flex shrink-0 items-center justify-center px-6 py-4">
          {/* TODO(employee4.0): 创建新技能入口暂时隐藏，功能确认后恢复 */}
          {/* <button
            type="button"
            className="flex items-center gap-2 text-[16px] font-normal text-[#1890FF] transition-colors hover:text-[var(--mw-brand-dark)]"
            onClick={() => {
              // TODO(employee4.0): 创建新技能
            }}
          >
            <img src={addIcon} alt="" className="size-4" />
            创建新技能
          </button> */}
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              className="flex h-10 w-24 items-center justify-center rounded-[4px] border border-[#DCE1E6] bg-[#FFFFFF] text-[16px] font-normal text-[#383C40] transition-colors hover:bg-[var(--mw-hover)] dark:border-[#4B4C50] dark:bg-[#444548] dark:text-[#F9FAFC] dark:hover:bg-[#56575B]"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => {
                // checkedItemsRef 已包含所有已勾选技能（含未加载页的已选技能），直接回传
                onConfirm(Array.from(checkedItemsRef.current.values()));
                onOpenChange(false);
              }}
              className="flex h-10 min-w-24 items-center justify-center rounded-[4px] bg-[#1890FF] px-4 text-[16px] font-normal text-[#FFFFFF] transition-colors hover:bg-[var(--mw-brand-dark)]"
            >
              确认添加{checkedIds.size > 0 && `(${checkedIds.size})`}
            </button>
          </div>
        </div>
      </DialogPrimitive.Popup>
      </DialogPortal>
    </Dialog>
  );
}
