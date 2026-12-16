/** @jsxImportSource react */
import * as React from "react";
import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip";

import { cn } from "@/lib/utils";
import { MAJOR_AGENT_SRC } from "@/react-app/shell/brand";
import { type SubagentItem, type SubagentStatus } from "./subagent-aggregate";
import { subagentAvatar } from "./subagent-avatar";

/**
 * 子会话胶囊条（输入框上方）。会话维度把全部 `task` 子会话展示成横向标签行：
 * 首位是「主任务」胶囊（sticky 左侧不被遮盖），其后是各子智能体胶囊；主/子统一 132×42，
 * 溢出横向滚动 + 拖拽滚动，hover 才出滚动条。点胶囊把中间对话流切到该子会话。
 * 同一条聚合管线，故本组件改动同时覆盖两者。
 *
 * 样式对齐 MasterGo「交互过程」(layer 133:12767)：132×42 全圆角胶囊（五字标题 60px
 * 文案区；四字稿为 120，取五字规格）、头像 28 + gap 6 + 双行文案、6×6 状态圆点三态
 * （会话中蓝 + 外圈呼吸 / 成功绿 / 失败红 / pending 灰）；滚动条 6px / Gray5，hover 显隐。
 * 描边用 inset box-shadow（对齐设计稿 strokeAlign:inside），避免 border-2 挤占文字宽。
 */

/** 子会话展示名：优先任务标题，回退类型 / 「子智能体 N」。 */
function subName(item: SubagentItem, index: number): string {
  if (item.task && item.task !== "子智能体任务") return item.task;
  if (item.subagentType && item.subagentType !== "general") return item.subagentType;
  return `子智能体 ${index + 1}`;
}

/** 角色标签：优先团队 manifest 的中文显示名（按 subagentType=id slug 映射），
 *  否则回退子智能体类型；general / 缺省时回退「子智能体」。 */
function subRole(item: SubagentItem, displayNames?: Record<string, string>): string {
  const mapped = displayNames?.[item.subagentType];
  if (mapped) return mapped;
  return item.subagentType && item.subagentType !== "general" ? item.subagentType : "子智能体";
}

/**
 * 横向拖拽滚动（简单版）：
 * - 在胶囊行任意处按下拖动即可滚动
 * - 若按下起点在某个 tag 上，拖拽结束后仍选中该 tag（拖也当点）
 * - `itemCount` 变化时重绑：胶囊从空到有时节点才挂载，仅依赖 ref 不会重跑 effect
 */
function useHorizontalDragScroll(
  ref: React.RefObject<HTMLElement | null>,
  itemCount: number,
) {
  React.useLayoutEffect(() => {
    if (itemCount <= 0) return;
    const el = ref.current;
    if (!el) return;

    const DRAG_THRESHOLD_PX = 5;
    let startX = 0;
    let startScroll = 0;
    let moved = false;
    let startButton: HTMLElement | null = null;
    /** 吞掉 mouseup 后浏览器补发的 click，避免与补选中重复。 */
    let suppressNativeClick = false;

    const onMouseMove = (event: MouseEvent) => {
      const dx = event.clientX - startX;
      if (!moved && Math.abs(dx) < DRAG_THRESHOLD_PX) return;
      moved = true;
      el.scrollLeft = startScroll - dx;
      el.dataset.dragging = "true";
      document.body.style.cursor = "grabbing";
      document.body.style.userSelect = "none";
      event.preventDefault();
    };

    const onMouseUp = () => {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      delete el.dataset.dragging;

      const buttonToSelect = moved ? startButton : null;
      if (buttonToSelect) {
        suppressNativeClick = true;
        requestAnimationFrame(() => {
          suppressNativeClick = false;
          buttonToSelect.click();
        });
      }

      moved = false;
      startButton = null;
    };

    const onMouseDown = (event: MouseEvent) => {
      if (event.button !== 0) return;
      // 内容未溢出时无需拖拽
      if (el.scrollWidth <= el.clientWidth + 1) return;
      const target = event.target;
      startButton = target instanceof Element ? target.closest("button") : null;
      startX = event.clientX;
      startScroll = el.scrollLeft;
      moved = false;
      suppressNativeClick = false;
      window.addEventListener("mousemove", onMouseMove);
      window.addEventListener("mouseup", onMouseUp);
    };

    const onNativeDragStart = (event: DragEvent) => {
      event.preventDefault();
    };

    const onClickCapture = (event: MouseEvent) => {
      if (!suppressNativeClick) return;
      event.preventDefault();
      event.stopPropagation();
    };

    el.addEventListener("mousedown", onMouseDown);
    el.addEventListener("dragstart", onNativeDragStart);
    el.addEventListener("click", onClickCapture, true);
    return () => {
      el.removeEventListener("mousedown", onMouseDown);
      el.removeEventListener("dragstart", onNativeDragStart);
      el.removeEventListener("click", onClickCapture, true);
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
  }, [ref, itemCount]);
}

/** 统一胶囊外形：对齐 MasterGo 133:12767 — [头像28 + 双行文案] + 右侧状态点。 */
function Pill({
  active,
  onClick,
  leading,
  name,
  role,
  tooltip,
  trailing,
  fixed = false,
  className,
}: {
  active: boolean;
  onClick: () => void;
  leading: React.ReactNode;
  name: string;
  role: string;
  tooltip: React.ReactNode;
  /** 右侧附加内容（如状态圆点）。 */
  trailing?: React.ReactNode;
  /** 固定宽度 132px（主/子任务胶囊统一）；否则按内容自适应。 */
  fixed?: boolean;
  className?: string;
}) {
  return (
    <TooltipPrimitive.Root>
      <TooltipPrimitive.Trigger
        render={
          <button
            type="button"
            onClick={onClick}
            className={cn(
              // MasterGo：无填充；padding 3×7；组间距 8；描边 inside（inset shadow）
              "box-border inline-flex h-[42px] items-center gap-2 rounded-full border-0 bg-[var(--mw-workspace-bg)] dark:bg-dls-surface px-[7px] py-[3px] text-left transition-[box-shadow]",
              fixed ? "w-[132px] shrink-0" : "shrink-0",
              active
                ? "shadow-[inset_0_0_0_2px_#0E5CF9]"
                : "shadow-[inset_0_0_0_1px_var(--mw-gray-7)] hover:shadow-[inset_0_0_0_1px_rgba(14,92,249,0.5)]",
              className,
            )}
          />
        }
      >
        {/* 左侧内容组：头像 28 + gap6 + 双行（设计稿容器 118702）；文案区最多 60px=五字 */}
        <span className="flex min-w-0 flex-1 items-center gap-1.5">
          {leading}
          <span className="flex min-w-0 max-w-[60px] flex-1 flex-col justify-center">
            <span className="truncate text-xs font-medium leading-5 text-[var(--mw-gray-2)]">{name}</span>
            {/* 设计稿 flex gap:-4px */}
            <span className="-mt-1 truncate text-xs font-normal leading-5 text-[var(--mw-gray-3)]">{role}</span>
          </span>
        </span>
        {trailing ? <span className="flex size-4 shrink-0 items-center justify-center">{trailing}</span> : null}
      </TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Positioner side="top" sideOffset={8} className="isolate z-50">
          <TooltipPrimitive.Popup
            className={cn(
              "w-fit max-w-72 overflow-hidden rounded-xl border border-dls-border bg-dls-surface text-dls-text shadow-lg",
              // 深色对齐账户菜单 --mw-dropdown-surface（#444548），勿吃近黑 dls-surface。
              "dark:border-[color:var(--mw-divider)] dark:bg-[var(--mw-dropdown-surface)] dark:shadow-[0_0_10px_rgba(0,0,0,0.1)]",
            )}
          >
            {tooltip}
          </TooltipPrimitive.Popup>
        </TooltipPrimitive.Positioner>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
}

/** 子会话头像（28×28）。状态点已抽离为 StatusDot，置于胶囊右侧。 */
const SubAvatar = React.memo(function SubAvatar({ index }: { index: number }) {
  return <img src={subagentAvatar(index)} alt="" draggable={false} className="size-7 shrink-0 rounded-full object-cover" />;
});

/**
 * 状态圆点（6×6 @ 16×16）。
 * 会话中：品牌蓝 + 外圈 #CFE8FF（设计稿 stroke 3 outside）；
 * 成功：设计稿 success #22CE76；失败 / pending 用语义色。
 */
const StatusDot = React.memo(function StatusDot({ status }: { status: SubagentStatus }) {
  return (
    <span
      className={cn(
        "size-1.5 rounded-full",
        status === "pending" && "bg-[var(--mw-gray-4)]",
        status === "running" && "bg-[var(--mw-brand)] shadow-[0_0_0_3px_#CFE8FF]",
        status === "completed" && "bg-[#22CE76]",
        status === "error" && "bg-[var(--mw-error)]",
      )}
    />
  );
});

/**
 * 单个子会话胶囊（memo）。主文本=角色（中文显示名），副文本=任务标题，对齐设计稿。
 * props 只剩 `item`（父级稳定引用）+ index + active + 稳定回调 —— 事件突发期间只有
 * 「状态变化或新建」的胶囊会重渲染，其余命中 memo 直接跳过。
 */
const SubPill = React.memo(function SubPill({
  item,
  index,
  active,
  onSelect,
  displayNames,
  className,
}: {
  item: SubagentItem;
  index: number;
  active: boolean;
  onSelect: (item: SubagentItem) => void;
  displayNames?: Record<string, string>;
  className?: string;
}) {
  return (
    <Pill
      active={active}
      fixed
      onClick={() => onSelect(item)}
      leading={<SubAvatar index={index} />}
      name={subRole(item, displayNames)}
      role={subName(item, index)}
      trailing={<StatusDot status={item.status} />}
      className={className}
      tooltip={
        <>
          <div className="flex items-center gap-2 border-b border-dls-border p-2.5 dark:border-[color:var(--mw-divider)]">
            <SubAvatar index={index} />
            <StatusDot status={item.status} />
            <div className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium text-dls-text">{subRole(item, displayNames)}</span>
              <span className="block truncate text-xs text-dls-secondary">{subName(item, index)}</span>
            </div>
          </div>
          <div className="custom-scrollbar max-h-40 overflow-y-auto p-2.5 text-xs leading-relaxed whitespace-pre-wrap text-dls-secondary [scrollbar-width:thin] [scrollbar-color:var(--mw-gray-6)_transparent] [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-[var(--mw-gray-6)] hover:[&::-webkit-scrollbar-thumb]:bg-[var(--mw-gray-4)]">
            {item.prompt || "暂无分配任务"}
          </div>
        </>
      }
    />
  );
});

export interface SubsessionPillsProps {
  /** 会话维度聚合的全部 `task` 子会话。 */
  items: SubagentItem[];
  /** 当前中间流正在查看的子会话 id；null = 主会话。 */
  activeSubSessionId: string | null;
  /** 点击主任务胶囊：切回主会话。 */
  onSelectMain: () => void;
  /** 点击子会话胶囊：把中间流切到该子会话。 */
  onSelectSub: (item: SubagentItem) => void;
  /** id-slug → 中文显示名（来自当前活动团队 manifest），可选。 */
  displayNames?: Record<string, string>;
  /**
   * 告知父组件当前胶囊行的内容自然宽度（scrollWidth）。
   * 父组件用此宽度与容器总宽度做比较，决定步骤条放在同行还是上方。
   *
   * 将测量职责分离：
   * - SubsessionPills 只负责上报内容自然宽度（scrollWidth 是固有属性，永远稳定）
   * - 父组件负责用稳定的容器宽度做比较（容器宽度不受步骤条位置影响）
   * 这样彻底消除反馈循环。
   */
  onScrollWidthChange?: (scrollWidth: number) => void;
  /**
   * 胶囊行右侧附加内容（如「第 N 步 / 共 M 步」）。
   * 与主/子任务胶囊同一行，不参与横向滚动。
   */
  trailing?: React.ReactNode;
}

export const SubsessionPills = React.memo(function SubsessionPills({
  items,
  activeSubSessionId,
  onSelectMain,
  onSelectSub,
  displayNames,
  onScrollWidthChange,
  trailing,
}: SubsessionPillsProps) {
  const scrollRef = React.useRef<HTMLDivElement>(null);
  useHorizontalDragScroll(scrollRef, items.length);

  // 只上报 scrollWidth（内容自然宽度，固有属性，不随布局变化）。
  // 容器宽度的测量由父组件负责，避免因步骤条位置变化导致的反馈循环。
  React.useEffect(() => {
    if (!onScrollWidthChange) return;
    const scroll = scrollRef.current;
    if (!scroll) return;
    const emit = () => onScrollWidthChange(scroll.scrollWidth);
    emit();
    const observer = new ResizeObserver(emit);
    observer.observe(scroll);
    return () => observer.disconnect();
  }, [onScrollWidthChange, items.length]);

  if (items.length === 0) return null;

  return (
    <div className="border-b border-dls-border pt-2 pb-[6px]">
      <TooltipPrimitive.Provider delay={120}>
        <div className="flex items-center gap-2 px-1">
          <div
            ref={scrollRef}
            className="scrollbar-pills flex min-w-0 flex-1 cursor-grab items-center gap-2 overflow-x-auto overscroll-x-contain pb-[6px] select-none [touch-action:none] data-[dragging=true]:cursor-grabbing"
          >
            {/* sticky 遮罩：滚动时首标签固定左侧且不被后续胶囊透出（设计稿矩形 12911）。
                必须用不透明底；f9725c7a4 改成 transparent 后横滑会与「主任务」重叠。 */}
            <div className="sticky left-0 z-10 flex shrink-0 pe-2">
              <Pill
                active={activeSubSessionId === null}
                fixed
                onClick={onSelectMain}
                leading={<img src={MAJOR_AGENT_SRC} alt="" draggable={false} className="h-6 w-auto shrink-0 object-contain" />}
                name="主任务"
                role="主会话"
                tooltip={
                  <div className="p-2.5 text-xs leading-relaxed text-dls-secondary">返回主会话，查看完整对话流。</div>
                }
              />
            </div>
            {items.map((item, index) => (
              <SubPill
                key={item.id}
                item={item}
                index={index}
                active={activeSubSessionId !== null && item.childSessionId === activeSubSessionId}
                onSelect={onSelectSub}
                displayNames={displayNames}
              />
            ))}
          </div>
          {trailing ? <div className="shrink-0">{trailing}</div> : null}
        </div>
      </TooltipPrimitive.Provider>
    </div>
  );
});
