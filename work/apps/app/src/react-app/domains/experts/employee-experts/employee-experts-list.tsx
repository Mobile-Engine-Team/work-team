import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, forwardRef, useImperativeHandle } from "react";
import { useNavigate } from "react-router-dom";
import { ChevronLeft, MoreVertical, Search, X, CircleAlert } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
  DialogClose,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/sonner";
import { cn } from "@/lib/utils";
import { ClampedText } from "@/react-app/domains/experts/workspace-ui";
import { getAvatarUrlForAgent } from "@/react-app/domains/staff/utils";
import { queryDomainList, queryEmployee4 } from "@/react-app/domains/staff/staff-api";
import { MyExpandIcon } from "@/react-app/domains/staff/employeeMarket/my-icon";
import { getResolvedThemeMode, subscribeToTheme } from "@/app/theme";
import {
  digitalEmployeeDoSummonDev,
  digitalEmployeeDoRemoveDev,
  subscribeDigitalEmployeeSummonProgress
} from "@/react-app/domains/auth/mobilework-client";
import { EmployeeCreateDrawer } from "@/react-app/domains/staff/employee4.0/employeeCreate/employee-create-drawer";
import { useEmployeeDetailDialog } from "@/react-app/domains/staff/employeeDetail/employee-detail-dialog";
import { resolveActiveWorkspaceRoot } from "@/react-app/domains/shared/use-workspace-root";
import { isEngineReloadCancelledError } from "@/react-app/kernel/engine-reload-cancelled";
import { reloadAndVerifyAssetPrimaryAgentForActiveWorkspace } from "@/react-app/domains/experts/expert-summon-runtime-defaults";
import { useAccountId } from "@/react-app/domains/auth/auth-provider";
import { notifySkillRegistryChanged } from "@/react-app/domains/shared/skill-registry-events";
import {
  clearExpertSelectionEverywhere,
  selectExpertPreset,
} from "@/react-app/domains/experts/expert-handoff";
import { completeAutomationExpertPick } from "@/react-app/domains/automation/automation-expert-pick-handoff";
import {
  removeInstalledDigitalEmployee,
  upsertInstalledDigitalEmployee,
} from "@/react-app/domains/staff/staff-installed-store";

import emptyIcon from "@/react-app/domains/staff/assets/empty-icon.png";
import warningIcon from "@/react-app/domains/staff/assets/warning-icon.png";


interface DomainOption {
  businessTypeId: number | string;
  name: string;
}

interface Measured {
  widths: number[];
  gap: number;
  toggle: number;
}

/** 数智员工数据 */
interface EmployeeItem {
  agentId: number | string;
  agentSlug:string;
  agentName: string;
  versionId:number;
  version:string;
  createUserId: number;
  createUserName: string;
  orgId: number;
  createTime: string;
  updateTime: string; 
  status: number;
  businessTypeId: number;
  businessTypeName: string;
  agentDescription: string;
  useTimes: number;
  installTimes: number;
  avatarIcon?: string;
  agentType:number;
  tag:string;
   /** 使用示例，字符串数组。 */
  useExample: string[];
}

interface EmployeeCardProps {
  item: EmployeeItem;
  isDark?: boolean;
  summonDisabled?: boolean;
  summoning?: boolean;
  progress: number;
  onSummon?: (item: EmployeeItem) => void;
  onEdit?: (item: EmployeeItem) => void;
  onDelete?: (item: EmployeeItem) => void;
  onDetails?: (item: EmployeeItem) => void;
}

interface EmployeeExpertsListRef {
  search: (keyword: string) => void;
}

interface EmployeeExpertsListProps {
  searchKey?: string;
  onCreate?: () => void;
}

const LOADING_BLUE_RING_MASK = `url("data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="1.5 1.5 13 13"><path fill-rule="evenodd" fill="#000" d="M8,12.5C10.485281,12.5,12.5,10.485281,12.5,8C12.5,5.5147185,10.485281,3.5,8,3.5C5.5147185,3.5,3.5,5.5147185,3.5,8C3.5,10.485281,5.5147185,12.5,8,12.5Z M8,14.5C11.58985,14.5,14.5,11.58985,14.5,8C14.5,4.4101491,11.58985,1.5,8,1.5C4.4101491,1.5,1.5,4.4101491,1.5,8C1.5,11.58985,4.4101491,14.5,8,14.5Z"/></svg>`,
)}")`;

function metaForStatus(status: number): { label: string; bg: string; bgDark: string; fg: string; fgDark: string; } {
  switch (status) {
    case 1:
      return { 
        label: "草稿",
        bg: 'rgba(135, 160, 207, 0.1)',
        bgDark: 'rgba(135, 160, 207, 0.1)',
        fg: '#87A0CF',
        fgDark: '#87A0CF'
      };
    case 2:
      return { 
        label: "发布",
        bg: '#ECFCF4',
        bgDark: '#35584A',
        fg: '#22CE76',
        fgDark: '#22CE76'
      };
    // case 3:
    //   return { 
    //     label: "已下架",
    //     bg: 'rgba(135, 160, 207, 0.1)',
    //     bgDark: 'linear-gradient(0deg, rgba(135, 160, 207, 0.2), rgba(135, 160, 207, 0.2)), rgba(135, 160, 207, 0.1)',
    //     fg: '#87A0CF',
    //     fgDark: '#87A0CF'
    //   };
    default:
      return { 
        label: "未知",
        bg: 'rgba(135, 160, 207, 0.1)',
        bgDark: 'linear-gradient(0deg, rgba(135, 160, 207, 0.2), rgba(135, 160, 207, 0.2)), rgba(135, 160, 207, 0.1)',
        fg: '#87A0CF',
        fgDark: '#87A0CF'
      };
  }
}

function StatusBadge({ status, isDark }: { status: number; isDark?: boolean}) {
  const s = metaForStatus(status);

  return (
    <span
      className="inline-flex shrink-0 min-w-[40px] h-[24px] items-center rounded-[4px] py-[3px] px-[8px] text-[12px] leading-[18px] whitespace-nowrap"
      style={{ background: isDark ? s.bgDark : s.bg, color: isDark ? s.fgDark : s.fg } as React.CSSProperties}
    >
      {s.label}
    </span>
  );
}

/** 根据每项宽度、容器可用宽度与水平间距，计算能完整放下的分类数量（不出现半个 item）。 */
function computeVisibleCount(
  widths: number[],
  availableWidth: number,
  gap: number,
): number {
  let used = 0;
  let count = 0;
  for (const width of widths) {
    const next = used === 0 ? width : used + gap + width;
    if (next > availableWidth) break;
    used = next;
    count++;
  }
  return count;
}

function DomainCategoryTabs({
  areas,
  activeId,
  loading,
  onSelect,
}: {
  areas: DomainOption[];
  activeId: number | string;
  loading?: boolean;
  onSelect: (id: number | string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  const [measure, setMeasure] = useState<Measured | null>(null);
  const FALLBACK_GAP = 16;

  const renderTab = useCallback(
    (area: DomainOption) => (
      <button
        key={area.businessTypeId}
        type="button"
        onClick={() => onSelect(area.businessTypeId)}
        className={cn(
          "flex min-w-[68px] h-8.5 shrink-0 justify-center items-center rounded-full border px-3 text-[13px] whitespace-nowrap transition-colors",
          activeId === area.businessTypeId
            ? "border-[#1890FF] bg-[#FFF] dark:bg-[#2C4056] text-[#1890FF]"
            : "border-[#E7EBF0] dark:border-[#444548] bg-[#FFF] dark:bg-[#3A3B3F] text-[#383C40] dark:text-[#CAD0D6] hover:!border-[#1890FF] hover:!text-[#1890FF]",
        )}
      >
        {area.name}
      </button>
    ),
    [activeId, onSelect],
  );

  // 测量逻辑：使用 state 版本号避免 useLayoutEffect 重复触发导致闪动
  const measureVersionRef = useRef(0);

  useLayoutEffect(() => {
    const measureEl = measureRef.current;
    const containerEl = containerRef.current;
    if (!measureEl || !containerEl) return;
    const children = measureEl.children;
    const pillCount = areas.length;
    if (pillCount === 0) return;

    const widths: number[] = [];
    for (let i = 0; i < pillCount; i++) {
      widths.push((children[i] as HTMLElement).getBoundingClientRect().width);
    }
    const toggle = (children[pillCount] as HTMLElement).getBoundingClientRect().width;
    const gap = parseFloat(getComputedStyle(measureEl).columnGap);
    const containerWidth = containerEl.clientWidth;

    // 版本号去重：避免重复设置相同值导致重渲染
    measureVersionRef.current += 1;
    setMeasure({ widths, toggle, gap: Number.isFinite(gap) ? gap : FALLBACK_GAP });
    setContainerWidth(containerWidth);
  }, [areas]);

  // 挂载后延迟测量，确保 DOM 已完全布局
  useEffect(() => {
    const timer = requestAnimationFrame(() => {
      const measureEl = measureRef.current;
      const containerEl = containerRef.current;
      if (!measureEl || !containerEl) return;
      const children = measureEl.children;
      const pillCount = areas.length;
      if (pillCount === 0) return;
      const widths: number[] = [];
      for (let i = 0; i < pillCount; i++) {
        widths.push((children[i] as HTMLElement).getBoundingClientRect().width);
      }
      const toggle = (children[pillCount] as HTMLElement).getBoundingClientRect().width;
      const gap = parseFloat(getComputedStyle(measureEl).columnGap);
      setMeasure({ widths, toggle, gap: Number.isFinite(gap) ? gap : FALLBACK_GAP });
      setContainerWidth(containerEl.clientWidth);
    });
    return () => cancelAnimationFrame(timer);
  }, [areas]);

  // 容器宽度变化时重新测量
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      const w = el.clientWidth;
      if (w > 0) setContainerWidth(w);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const { hasMore, visibleCount } = useMemo(() => {
    // 未测量完成或容器宽度为 0 时，显示全部项
    if (!measure || containerWidth === 0) return { hasMore: false, visibleCount: areas.length };
    const { widths, gap, toggle } = measure;
    const allFit = computeVisibleCount(widths, containerWidth, gap) >= areas.length;
    if (allFit) return { hasMore: false, visibleCount: areas.length };
    const available = containerWidth - gap - toggle;
    const count = available > 0 ? computeVisibleCount(widths, available, gap) : 0;
    return { hasMore: true, visibleCount: count };
  }, [areas, containerWidth, measure]);

  const list = hasMore && !expanded ? areas.slice(0, visibleCount) : areas;

  if (loading && areas.length === 0) {
    return <div className="shrink-0 pb-4 text-[13px] leading-[20px] text-[var(--mw-gray-4)]">领域加载中...</div>;
  }

  return (
    <div ref={containerRef} className="relative shrink-0 pb-4">
      <div className={cn("flex min-w-0 items-center gap-4", expanded ? "flex-wrap" : "overflow-hidden")}>
        {list.map(renderTab)}
        {hasMore && (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="inline-flex h-8.5 w-8.5 shrink-0 items-center justify-center rounded-full border border-[#E7EBF0] bg-[#FFF] text-[var(--staff-card-task-text-1)] transition-colors hover:border-[var(--mw-brand)]! hover:text-[var(--mw-brand)]! dark:bg-[var(--staff-card-bg)]"
          >
            {expanded ? <MyExpandIcon className="size-3.5 rotate-180" /> : <MyExpandIcon className="size-3.5" />}
          </button>
        )}
      </div>
      {/* 隐藏的测量行：始终渲染全部 pill + 「更多」按钮，用于测量真实宽度与间距 */}
      <div
        ref={measureRef}
        aria-hidden="true"
        className="pointer-events-none invisible absolute left-0 top-0 flex items-center gap-4 whitespace-nowrap"
      >
        {areas.map(renderTab)}
        <span className="inline-block h-9 w-9 shrink-0" />
      </div>
    </div>
  );
}

function EmptyContent({ keyword = "", onCreate }: { keyword: string; onCreate: () => void }) {
  return (
    <div className="flex h-full w-full flex-col items-center justify-center rounded-[10px] px-6 pb-6 pt-6">
      <img className="w-[180px] h-[154px]" src={emptyIcon} alt="" />
      {keyword ? (
        <p className="text-[16px] text-[#7C8085] font-medium leading-[24px] mt-[16px] dark:text-[#F9FAFC]">暂无专家</p>
      ) : (
        <>
          <p className="text-[16px] text-[#383C40] font-medium leading-[24px] mt-[16px] dark:text-[#F9FAFC]">还没有创建专家</p>
          <p className="text-[14px] text-[#7C8085] leading-[22px] mt-[8px] dark:text-[#CAD0D6]">创建你的专家，沉淀专属专业知识</p>
          <button onClick={onCreate} className="w-[112px] h-[40px] bg-[#1890FF] text-[16px] leading-[22px] text-white rounded-[4px] mt-[16px]">创建专家</button>
        </>
      )}
    </div>
  )
}

/** 数智员工卡片 */
function EmployeeCard({ item, isDark, summonDisabled, summoning, progress, onSummon, onEdit, onDelete, onDetails }: EmployeeCardProps) {
  return (
    <div
      key={item.agentId}
      onClick={() => onDetails?.(item)}
      className="group h-auto cursor-pointer rounded-lg transition-shadow duration-200"
    >
      <div
        className="h-full rounded-lg border border-[#E7EBF0] pt-[16px] pb-[8px] px-[16px] text-center dark:border-[#3A3B3F] bg-white dark:[background-image:none] dark:bg-[#2F3034] hover:dark:bg-[#3A3B3F] hover:border-[#1890FF] hover:shadow-[0px_5px_12px_0px_rgba(0,0,0,0.1)]"
      >
        {/* 上区：头像 + 名称/状态 + 更多 */}
        <div className="border-b border-[#EFF3F8] dark:border-[#444548] pb-[8px]">
          <div className="flex">
            <div className="mr-2.5 flex w-[50px] h-[50px] shrink-0 items-center justify-center overflow-hidden rounded-lg bg-[transparent]">
              <img className="w-full h-full" src={item?.avatarIcon ?? getAvatarUrlForAgent(item.agentId)} alt="" />
            </div>
            <div className="flex min-w-0 flex-1 items-start justify-between">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1 text-left">
                  <ClampedText
                    lines={1}
                    className="mr-1 min-w-0 text-left text-[16px] font-bold leading-6 text-[#121314] dark:text-[#FFFFFF]"
                    text={item.agentName ?? ""}
                  />
                </div>
                <div className="flex mt-1">
                  {item.status && <StatusBadge status={item.status} isDark={isDark} />}
                </div>
              </div>

              <div className="relative ml-1 shrink-0">
                <DropdownMenu>
                  <DropdownMenuTrigger
                    openOnHover
                    render={
                      <button
                        type="button"
                        onClick={(e) => e.stopPropagation()}
                        className="flex size-4 items-center justify-center rounded text-[var(--mw-gray-3)] transition-colors hover:text-[var(--mw-gray-2)]"
                        aria-label="更多"
                      >
                        <MoreVertical className="size-4" />
                      </button>
                    }
                  />
                  <DropdownMenuContent
                    align="end"
                    sideOffset={4}
                    className="min-w-[140px] rounded-[4px] border-0"
                    style={{background: isDark ? "#4B4C50" : "#FFF"}}
                  >
                    {/* hover 变蓝必须用 `hover:**:text-…!` 直接打到后代 svg/span：Base UI 悬停即把焦点移到菜单项，
                        DropdownMenuItem 基类的 focus 后代着色（accent-foreground 与默认色同值）会盖掉从根节点继承的颜色。 */}
                    <DropdownMenuItem
                      className="rounded-[4px] flex justify-start cursor-pointer hover:!bg-[var(--item-bg-hover)] hover:!text-[var(--item-text-hover)] hover:**:text-(--item-text-hover)!"
                      style={{ "--item-bg-hover": isDark ? "#444548" : "#E5F3FF", "--item-text-hover": "#1890FF" }}
                      onClick={(e) => {
                        e.stopPropagation();
                        onDetails?.(item);
                      }}
                    >
                      <svg className="size-4 shrink-0" fill="currentColor" viewBox="0 0 16 16">
                        <path d="M8.0048828,12.4998779296875C5.1015625,12.4998779296875,2.4614257999999998,10.8698730296875,1.11694336,8.2298584296875L1,7.9998779296875L1.11694336,7.7698974296875C2.4614257999999998,5.1398925296875,5.1015625,3.4998779296875,8.0048828,3.4998779296875C10.8984375,3.4998779296875,13.538574,5.1398925296875,14.883057,7.7698974296875L15,7.9998779296875L14.883057,8.2298584296875C13.538574,10.8698730296875,10.8984375,12.4998779296875,8.0048828,12.4998779296875ZM2.1105957,7.9998779296875C3.3186035,10.1698608296875,5.5498047,11.4998779296875,8.0048828,11.4998779296875C10.4501953,11.4998779296875,12.690918,10.1698608296875,13.89917,7.9998779296875C12.681396,5.8298950296875,10.4501953,4.4998779296875,8.0048828,4.4998779296875C5.5498047,4.4998779296875,3.3186035,5.8298950296875,2.1105957,7.9998779296875ZM7.9997559,10.8797607296875C9.590332,10.8797607296875,10.8796387,9.590393029687501,10.8796387,7.9998779296875C10.8796387,6.4094238296874995,9.590332,5.1200561296875,7.9997559,5.1200561296875C6.4091797,5.1200561296875,5.119873,6.4094238296874995,5.119873,7.9998779296875C5.119873,9.590393029687501,6.4091797,10.8797607296875,7.9997559,10.8797607296875ZM7.9997559,6.1200561296875C9.0378418,6.1200561296875,9.8796387,6.9616699296875,9.8796387,7.9998779296875C9.8796387,9.038085929687501,9.0378418,9.8797607296875,7.9997559,9.8797607296875C6.9614258,9.8797607296875,6.119873,9.038085929687501,6.119873,7.9998779296875C6.119873,6.9616699296875,6.9614258,6.1200561296875,7.9997559,6.1200561296875Z" fillRule="evenodd" fill="currentColor" fillOpacity="1" />
                      </svg>
                      <span>查看专家</span>
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      className="rounded-[4px] flex justify-start cursor-pointer hover:!bg-[var(--item-bg-hover)] hover:!text-[var(--item-text-hover)] hover:**:text-(--item-text-hover)!"
                      style={{ "--item-bg-hover": isDark ? "#444548" : "#E5F3FF", "--item-text-hover": "#1890FF" }}
                      onClick={(e) => {
                        e.stopPropagation();
                        onEdit?.(item);
                      }}
                    >
                      <svg className="size-4 shrink-0" fill="currentColor" viewBox="0 0 16 16">
                        <g style={{opacity: 0.9000000357627869}}>
                          <path d="M14.132145,4.9504852L10.8887663,1.7071068299999999L11.5958738,1L14.839252,4.2433786L14.132145,4.9504852ZM2.35900185,13.833391L5.9719634,13.110799L13.269566,5.8131971L10.0261869,2.5698181L2.72858489,9.8674202L2.0059926677,13.480382C1.964009009,13.690299,2.14908578,13.875374,2.35900185,13.833391ZM10.0261869,3.9840314L11.8553524,5.8131971L5.4789512,12.189597L3.1924949,12.646889L3.6497862000000003,10.3604326L10.0261869,3.9840314ZM14.999999,11L11,11L11,12L14.999999,12L14.999999,11ZM14.999999,13L8.5,13L8.5,14L14.999999,14L14.999999,13Z" fillRule="evenodd" fill="currentColor" fillOpacity="1"/>
                        </g>
                      </svg>
                      <span>编辑</span>
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      className="rounded-[4px] flex justify-start cursor-pointer hover:!bg-[var(--item-bg-hover)] !text-[#E5616E]"
                      style={{ "--item-bg-hover": isDark ? "#444548" : "#FAEDEE" }}
                      onClick={(e) => {
                        e.stopPropagation();
                        onDelete?.(item);
                      }}
                    >
                      <svg className="size-4 shrink-0" fill="currentColor" viewBox="0 0 16 16">
                        <path d="M14,3L10.5,3L10.5,1.80000013C10.5,1.3581721500000001,10.1418276,1,9.6999998,1L6.3000002,1C5.8581722,1,5.499999799999999,1.35817304,5.499999799999999,1.80000073L5.5,3L2,3L2,4L3,4L3,14C3,14.552284,3.447715,15,4,15L12,15C12.552284,15,13,14.552285,13,14L13,4L14,4L14,3ZM9.5,3L6.5,3L6.5,2.0000007L9.499999500000001,2.0000004000000002L9.5,3ZM4,14L4,4L12,4L12,14L4,14ZM6,6L6,12L7,12L7,6L6,6ZM9,12L9,6L10,6L10,12L9,12Z" fillRule="evenodd" fill="#E5616E" fillOpacity="1" />
                      </svg>
                      <span style={{ color: "#E5616E" }}>卸载</span>
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>
          </div>
          <ClampedText
            lines={2}
            className="mt-[6px] h-[44px] text-left text-[12px] leading-[22px] text-[#383C40] dark:text-[#CAD0D6]"
            text={item.agentDescription ?? ""}
          />
          <p className="mt-[6px] line-clamp-1 text-left text-[12px] leading-[18px] text-[#AAAEB2] dark:text-[#CAD0D6]" title={item.updateTime}>
            更新时间: {item.updateTime}
          </p>
        </div>

        {/* 下区：操作按钮 */}
        <div className="flex items-center justify-between pt-[6px]">
          <div className="flex min-w-0 items-center gap-4 text-[12px] leading-[20px] text-[#AAAEB2]">
            <Tooltip>
              <TooltipTrigger
                render={
                  <span className="inline-flex min-w-0 items-center gap-1">
                    <svg className="size-4 shrink-0 mt-0.75" viewBox="0 0 16 16" fill="currentColor">
                      <path d="M2.000018274835,2L2,7.9498482C2,8.2150655,2.10535589,8.4694204,2.29289317,8.6569581L8.426352,14.790417C8.8168764,15.180942,9.4500408,15.180941,9.8405652,14.790417L14.790313,9.8406696C15.180837,9.4501448,15.180837,8.8169799,14.790312,8.4264555L8.6568456,2.29298913C8.4693131,2.10545689,8.2149658,2.00010022285,7.9497547,2.000095839583L2.000018274835,2ZM14.083205,9.133562099999999L7.949739,3.0000958L3.0000150999999997,3.0000162L2.99999994,7.949851L9.1334586,14.08331L14.083205,9.133562099999999ZM7.83885,7.8387742C8.6198988,7.0577254,8.6198988,5.7913954,7.83885,5.0103469C7.0578012,4.229298399999999,5.7914717,4.2292986,5.0104234000000005,5.0103469C4.2293746,5.7913957,4.2293746,7.0577254,5.0104232,7.8387742C5.7914717,8.6198225,7.0578017,8.6198225,7.83885,7.8387742ZM5.71753,5.7174537C6.1080542,5.3269296,6.741219,5.3269293,7.1317434,5.7174537C7.5222678,6.1079779,7.5222678,6.7411432,7.1317434,7.1316671C6.741219,7.5221915,6.1080542,7.5221915,5.71753,7.1316671C5.3270056,6.7411427,5.3270056,6.1079779,5.71753,5.7174537Z" fillRule="evenodd" fill="#AAAEB2" fillOpacity="1"/>
                    </svg>
                    <span className="truncate text-[12px]">{item.businessTypeName}</span>
                  </span>
                }
              />
              <TooltipContent side="top" sideOffset={6} showArrow>所属领域</TooltipContent>
            </Tooltip>
            {item.useTimes && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <span className="inline-flex shrink-0 items-center gap-1">
                      <svg className="size-3.5 shrink-0 mt-0.5" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" focusable="false">
                        <path
                          fillRule="evenodd"
                          d="M6.0000305,1C6.5257511,1,7.0223169,1.12482497,7.4617076,1.34645373L6.8314362,2.1585969C6.5742359,2.0562626,6.2937036,2,6.0000305,2C4.7573862,2,3.750026,3.0073607,3.750026,4.250000200000001C3.750026,5.477169,4.73246,6.4748816,5.9537301,6.4995337L5.9537301,7.4996772C4.1801467,7.4749112,2.750026,6.0294666,2.750026,4.250000200000001C2.750026,2.4550747,4.2051024,1,6.0000305,1ZM9.9999208,8.3135376C8.2049932,8.3135376,6.749917,6.8584633,6.749917,5.0635376C6.749917,3.2686121,8.2049932,1.8135376,9.9999208,1.8135376C11.794848,1.8135376,13.249926,3.2686121,13.249926,5.0635376C13.249926,6.8584633,11.794848,8.3135376,9.9999208,8.3135376ZM9.9999208,7.3135376C11.242565,7.3135376,12.249926,6.3061771,12.249926,5.0635376C12.249926,3.8208981,11.242565,2.8135376,9.9999208,2.8135376C8.7572765,2.8135376,7.749917,3.8208981,7.749917,5.0635376C7.749917,6.3061771,8.7572765,7.3135376,9.9999208,7.3135376ZM0.54092926,9.4359303C2.1891737,8.6641879,4.0192237,8.2277937,5.9537301,8.2209401L5.9537301,9.2209463C4.1842055,9.2277365,2.5107114,9.6237946,1,10.3252392L1,11.999971L2.8570879,11.999971L2.8570879,12.999971L0.49999952,12.999971C0.22385716,12.999971,0,12.776114,0,12.499971L0,10.3086405C0,9.9372005,0.20453686,9.5934362,0.54092926,9.4359303ZM15.999978,11.517831C15.999978,11.146391,15.795441,10.8026257,15.459048,10.6451197C13.797667,9.8672266,11.95157,9.430048,9.9999704,9.430048C8.0483713,9.430048,6.2022734,9.8672266,4.5408916,10.6451197C4.2044988,10.8026257,3.9999621,11.14639,3.9999621,11.51783L3.9999621,13.999994C3.9999621,14.276136,4.2238193,14.499994,4.4999614,14.499994L15.499978,14.499994C15.77612,14.499994,15.999978,14.276136,15.999978,13.999994L15.999978,11.517831ZM14.999978,11.53443L14.999978,13.499994L4.9999623,13.499994L4.9999623,11.53443C6.5238371,10.8268719,8.2133446,10.430048,9.9999704,10.430048C11.786596,10.430048,13.476103,10.8268719,14.999978,11.53443Z"
                        />
                      </svg>
                      <span>{item.useTimes}</span>
                    </span>
                  }
                />
                <TooltipContent side="top" sideOffset={6} showArrow>使用量</TooltipContent>
              </Tooltip>
            )}
            {item.installTimes && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <span className="inline-flex shrink-0 items-center gap-1">
                      <svg className="size-3.5 shrink-0 mt-0.75" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" focusable="false">
                        <defs><clipPath id="master_svg0_1505_027113"><rect x="0" y="0" width="16" height="16" rx="0"/></clipPath></defs>
                        <g clip-path="url(#master_svg0_1505_027113)"><path d="M7.8104491265625,7.9714847L1.3374804265625,5.006016300000001C1.1596581865625,4.9245052000000005,1.0456902927125,4.7467928,1.0457911533025,4.5511785C1.0458920139025,4.3555641000000005,1.1600428565625,4.177969,1.3379492165625,4.096641099999999L7.8107614265625,1.138985157C7.9427385265625,1.078671932,8.0944090265625,1.078671932,8.2263865265625,1.138985157L14.6995112265625,4.096641099999999C14.8774802265625,4.177891300000001,14.9915432265625,4.3555474,14.9916992265625,4.5511725C14.9918552265625,4.7467973,14.8777922265625,4.9246099,14.6999802265625,5.006016300000001L8.2270117265625,7.9714847C8.1609177265625,8.0017972,8.0898242265625,8.0169535,8.018730126562499,8.0169535C7.9476366265625,8.0169535,7.8765430265625,8.0017972,7.8104491265625,7.9714847ZM13.2898232265625,4.5519536L8.018730126562499,2.1435161000000003L2.7474804265625,4.5519536L8.018730126562499,6.9669538L13.2898232265625,4.5519536ZM7.8104458265625,11.498354L1.3374773865625,8.5328856C1.0863836515625,8.4178858,0.9760711565625,8.1210108,1.0910711515625,7.8699169C1.2060711565625,7.6189795,1.5027899165625,7.508667,1.7538836565625,7.6236668L8.0187273265625,10.4938231L14.2834152265625,7.6238232C14.5345082265625,7.5088234,14.8312272265625,7.6189795,14.9462282265625,7.8700733C15.0612282265625,8.1211672,14.9510722265625,8.4178858,14.6999782265625,8.5328856L8.227008326562501,11.498354C8.1609149265625,11.528667,8.0898208265625,11.543823,8.0187273265625,11.543823C7.9476337265625,11.543823,7.8765397265625,11.528667,7.8104458265625,11.498354ZM8.018730126562499,13.958047L14.2834172265625,11.088047C14.5343552265625,10.9730473,14.8312302265625,11.0833597,14.9460732265625,11.334296C15.0610742265625,11.58539,14.9509172265625,11.882109,14.6998242265625,11.997109L8.2268553265625,14.962578C8.1607613265625,14.99289,8.0896678265625,15.008046,8.0185742265625,15.008046C7.9474802265625,15.008046,7.8763866265625,14.99289,7.8102927265625,14.962578L1.3373242065625,11.997109C1.0863867025625,11.882109,0.9760742035625,11.58539,1.0910742025625,11.334296C1.2060741965625,11.0833597,1.5027929565625,10.9730473,1.7538866965625,11.088047L8.018730126562499,13.958047Z" fill-rule="evenodd" /></g>
                      </svg>
                      <span>{item.installTimes ?? 0}</span>
                    </span>
                  }
                />
                <TooltipContent side="top" sideOffset={6} showArrow>安装量</TooltipContent>
              </Tooltip>
            )}
          </div>
          <div className="flex justify-end">
            {
              // item.status === 2 && 
              (
                <button
                  type="button"
                  disabled={summonDisabled}
                  onClick={(e) => { 
                    e.stopPropagation(); 
                    if (summonDisabled) return;
                    onSummon?.(item);
                  }}
                  className={cn(
                    "h-[26px] w-[60px] rounded-[4px] bg-[#1890FF] px-2 text-[14px] leading-[22px] text-white font-normal opacity-0 transition-opacity duration-200 group-hover:opacity-100",
                    summoning && "flex items-center justify-end border-0 bg-transparent px-0 opacity-100",
                  )}
                >
                  {summoning ? (
                    <span
                      className="flex items-center justify-center"
                      role="progressbar"
                      aria-label="召唤进度"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={progress}
                    >
                      <span
                        aria-hidden="true"
                        className="size-[19px] shrink-0"
                        style={{
                          background: `conic-gradient(from -90deg, var(--mw-brand) 0deg, var(--mw-summon-progress-end) ${progress * 3.6}deg, var(--mw-gray-7) ${progress * 3.6}deg 360deg)`,
                          maskImage: LOADING_BLUE_RING_MASK,
                          WebkitMaskImage: LOADING_BLUE_RING_MASK,
                          maskSize: "100% 100%",
                          WebkitMaskSize: "100% 100%",
                          maskRepeat: "no-repeat",
                          WebkitMaskRepeat: "no-repeat",
                        }}
                      />
                    </span>
                  ) : (
                    <span className="flex justify-center items-center">
                      召唤
                    </span>
                  )}
                </button>
              )
            }
          </div>
        </div>
      </div>
    </div>
  );
}


export const EmployeeExpertsList = forwardRef<EmployeeExpertsListRef, EmployeeExpertsListProps>(function EmployeeExpertsList({ searchKey, onCreate }, ref) {
  const navigate = useNavigate();
  const accountId = useAccountId();
  const [keyword, setKeyword] = useState(searchKey ?? "");
  const pageNumRef = useRef(1);
  const pageSize = 15;
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [dataList, setDataList] = useState<EmployeeItem[]>([]);
  const [activeDomainId, setActiveDomainId] = useState<number | string>("");
  const [domainList, setDomainList] = useState<DomainOption[]>([]);
  const [drawerOpen, setDrawerOpen] = useState(false);
  /** 编辑模式：当前编辑的 agentId（null 表示新建）。 */
  const [editAgentId, setEditAgentId] = useState<number | string | null>(null);
  const [summoningId, setSummoningId] = useState<number | string | null>(null); // 正在召唤id
  const [summonProgress, setSummonProgress] = useState<number>(0); // 正在召唤进度
  const requestIdRef = useRef(""); // 同步单飞标识，同时关联召唤进度。
  const didInitializeRef = useRef(false); // 首次加载只执行一次初始化请求
  const scrollRef = useRef<HTMLDivElement>(null);
  const [isDark, setIsDark] = useState(getResolvedThemeMode() === "dark");
  // 卸载确认弹窗状态
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<EmployeeItem | null>(null);

  useEffect(() => {
    return subscribeToTheme(() => setIsDark(getResolvedThemeMode() === "dark"));
  }, []);

  // 获取领域数据
  const getDomainList = useCallback(async (key: string = "") => {
    try {
      const params = {
        key,
      };
      const res = await queryDomainList(params);
      if (res.code === 200) {
        const raw = (res?.data ?? []) as Array<{
          businessTypeId: number;
          businessTypeName: string;
          count: number;
        }>;
        const countSum = raw.reduce((total, item) => total + item.count, 0);
        const list: DomainOption[] = raw.map((item) => ({
          businessTypeId: item.businessTypeId,
          name: `${item.businessTypeName}`,
        }));
        if (list.length > 0) {
          list.unshift({ businessTypeId: "", name: `全部` });
        }
        setDomainList(list);
      }
    } catch (error: any) {
      toast.error(error?.message || "获取领域列表失败");
      setDomainList([]);
    }
  }, []);

  const getEmployeeList = useCallback(async (key: string = "", businessTypeId: number | string = "", append = false) => {
    if (append) {
      setLoadingMore(true);
    } else {
      setLoading(true);
    }
    try {
      const params = {
        agentType: 1, // 1-数字员工, 2-专家
        pageNum: pageNumRef.current,
        pageSize: pageSize,
        keyword: key,
        businessTypeId: businessTypeId || null,
      };
      const res = await queryEmployee4(params);
      if (res.code === 200) {
        if (!key && pageNumRef.current === 1) {
          setTotal(res.total);
        }
        const list = (res?.data.map((item: EmployeeItem) => ({
          avatarIcon: getAvatarUrlForAgent(item.agentId),
          ...item,
        })) ?? []) as EmployeeItem[];
        if (append) {
          setDataList((prev) => [...prev, ...list]);
        } else {
          setDataList(list);
        }
        setHasMore(list.length >= pageSize);
      }
    } catch (error: any) {
      toast.error(error?.message || "获取数智员工列表失败");
      if (!append) setDataList([]);
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }, []);

  const onSearch = useCallback((val: string) => {
    pageNumRef.current = 1;
    setActiveDomainId("");
    getDomainList(val);
    getEmployeeList(val, "");
  }, [activeDomainId, getEmployeeList]);

  /** 打开编辑弹窗：设置当前编辑的 agentId 并打开抽屉，详情由抽屉内自行拉取。 */
  const handleEdit = (item: EmployeeItem) => {
    setEditAgentId(item.agentId);
    setDrawerOpen(true);
  };

  /** 打开卸载确认弹窗 */
  const handleDelete = (item: EmployeeItem) => {
    setDeleteTarget(item);
    setDeleteDialogOpen(true);
  };

  /** 确认卸载 */
  const confirmDelete = async () => {
    if (!deleteTarget) return;

    // todo 要调用ipc digitalEmployee:doRemoveDev方法
    try {
      // const res = await deleteEmployee4({ agentId: deleteTarget.agentId });
      const res = await digitalEmployeeDoRemoveDev({ agentId: String(deleteTarget.agentId) });
      console.log("digitalEmployeeDoRemoveDev res=========", res);
      if (res.ok) {
        setDeleteDialogOpen(false);
        setDeleteTarget(null);
        toast.success("卸载成功");
        // 卸载后从「已组装」登记表移除，并清掉它可能残留的会话/草稿 lead 选中态。
        removeInstalledDigitalEmployee(String(deleteTarget.agentId));
        clearExpertSelectionEverywhere({
          slug: deleteTarget.agentSlug,
          catalogId: `digital-employee:${deleteTarget.agentId}`,
          primaryAgentId: deleteTarget.agentSlug,
          packageSource: "digital-employee",
        });
        getDomainList();
        onSearch(keyword);
      } else {
        toast.error(res?.error || "卸载失败");
      }
      // if (res.code === 200) {
      //   setDeleteDialogOpen(false);
      //   setDeleteTarget(null);
      //   toast.success(res.msg || "卸载成功");
      //   getDomainList();
      //   onSearch(keyword);
      // }
    } catch {
      // 原始异常文本只对开发有意义，不直接展示给用户（用户可见错误守卫会拦）。
      toast.error("卸载失败，请稍后重试");
    }
  };

  /** 取消卸载 */
  const cancelDelete = () => {
    setDeleteDialogOpen(false);
    setDeleteTarget(null);
  };

  /** 召唤 */
  const handleSummon = async (item: EmployeeItem, example?: string) => {
    if (requestIdRef.current) return;
    try {
      requestIdRef.current = crypto.randomUUID();
      setSummoningId(item.agentId);
      setSummonProgress(0);
      // 列表已提供引擎主 ID；不修改 IPC 契约。
      const primaryAgentId = item.agentSlug.trim();
      if (!primaryAgentId) {
        toast.error("列表数据缺少智能体标识，请刷新后重试");
        return;
      }
      const root = await resolveActiveWorkspaceRoot();
      if (!root) {
        toast.error("当前工作空间没有本地路径，无法召唤数智员工");
        return;
      }
      const params = {
        agentId: String(item.agentId),
        requestId: requestIdRef.current,
      };
      const res = await digitalEmployeeDoSummonDev(params);
      if (res.ok !== true) {
        toast.error(res.error?.trim() || "数智员工安装失败");
        return;
      }
      await reloadAndVerifyAssetPrimaryAgentForActiveWorkspace(root, primaryAgentId);
      await notifySkillRegistryChanged({ accountId });
      const agentId = String(item.agentId);
      const prompt = example?.trim() || item.useExample[0]?.trim() || "";
      const avatar = item?.avatarIcon ?? getAvatarUrlForAgent(item.agentId);
      // console.log("[staff-4.0]跳转到对话传递的id和常用语:", agentId, prompt,avatar, primaryAgentId);
      // 组装完成：登记为已组装员工，并像专家/专家团一样把主 agent 召唤进本地会话。
      upsertInstalledDigitalEmployee({
        agentId,
        agentSlug: primaryAgentId,
        name: item.agentName,
        ...(avatar ? { avatarSrc: avatar } : {}),
        ...(prompt ? { prompt } : {}),
        ...(item.agentDescription ? { description: item.agentDescription } : {}),
      });
      const pending = {
        kind: "staff" as const,
        id: `digital-employee:${agentId}`,
        name: item.agentName,
        ...(avatar ? { avatarSrc: avatar } : {}),
        ...(prompt ? { prompt } : {}),
        ...(item.agentDescription ? { description: item.agentDescription } : {}),
        agentId: primaryAgentId,
        assetId: agentId,
        packageSource: "digital-employee" as const,
        packageInstalled: true,
      };
      // 自动化弹窗来选专家时回 /automation，不进新建任务。
      if (completeAutomationExpertPick(pending)) {
        navigate("/automation");
        return;
      }
      selectExpertPreset(pending);
      navigate("/session");
    } catch (error) {
      if (isEngineReloadCancelledError(error)) {
        toast.info("已取消本次召唤");
        return;
      }
      const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
      toast.error(message.trim() || "数智员工召唤失败");
    } finally {
      requestIdRef.current = "";
      setSummoningId(null);
      setSummonProgress(0);
    }
  };

  /** 页面自持员工详情弹窗（4.0 渲染 AgentDetailV4Body）；卡片点击打开。 */
  const detailDialog = useEmployeeDetailDialog({
    // 详情内「立即召唤」/点击使用示例：弹窗已自关，回到卡片列表触发对应卡片的召唤（示例内容随召唤透传）
    onSummon: (target, example) => {
      const item = dataList.find((it) => String(it.agentId) === String(target.id));
      if (item) handleSummon(item, example);
    },
  });

  /** 加载更多 */
  const loadMore = useCallback(() => {
    if (loadingMore || !hasMore) return;
    pageNumRef.current += 1;
    getEmployeeList(keyword, activeDomainId, true);
  }, [loadingMore, hasMore, keyword, activeDomainId]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const handleScroll = () => {
      const isAtBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 100;
      if (isAtBottom && !loading && !loadingMore && hasMore) {
        loadMore();
      }
    };
    el.addEventListener("scroll", handleScroll);
    return () => el.removeEventListener("scroll", handleScroll);
  }, [loadMore, loading, loadingMore, hasMore]);

  useEffect(() => {
    if (didInitializeRef.current) return;
    didInitializeRef.current = true;
    const key = searchKey ?? "";
    getDomainList(key);
    getEmployeeList(key, activeDomainId);
  }, [searchKey, activeDomainId, getDomainList, getEmployeeList]);

  useEffect(() => {
    const unsubscribe = subscribeDigitalEmployeeSummonProgress((res) => {
      // console.log('召唤进度:', res.progress);
      if (res.requestId === requestIdRef.current) {
        setSummonProgress(res.progress);
      }
    });
    return unsubscribe;
  }, []);

  /** 暴露搜索方法给父组件 */
  useImperativeHandle(ref, () => ({
    search: (val: string) => {
      setKeyword(val);
      onSearch(val);
    },
  }), [onSearch]);

  return (
    <>
      <style>{`
        [data-sonner-toast][data-x-position="center"] {
          left: 50%;
          translate: -50% 0;
        }
      `}</style>
      <div className="flex h-full w-full flex-col">
        {/* 内容区 */}
        <div className="min-h-0 flex-1 overflow-hidden">
          <div className="flex h-full w-full flex-col items-center justify-center rounded-[10px]">
            {domainList.length > 0 && (
              <div className="w-full">
                <DomainCategoryTabs
                  areas={domainList}
                  activeId={activeDomainId}
                  onSelect={(id) => {
                    setActiveDomainId(id);
                    pageNumRef.current = 1;
                    getEmployeeList(keyword, id);
                  }}
                />
              </div>
            )}

            <div
              ref={scrollRef}
              className="relative w-full flex flex-1 flex-col overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            >
              {/* 首次加载遮罩：pageNumRef === 1 且 loading 时显示 */}
              {pageNumRef.current === 1 && loading && (
                <div className="absolute w-full inset-0 z-10 flex items-center justify-center rounded-[10px]">
                  <div className="flex items-center gap-2 text-sm font-medium text-[#1890FF]">
                    <span className="size-5 animate-spin rounded-full border-2 border-[#1890FF/60] border-t-[#1890FF]" />
                    加载中…
                  </div>
                </div>
              )}
              {dataList.length > 0 ? (
                <div className="mw-card-grid grid-cols-3 gap-4 [&>*]:max-w-none">
                  {dataList.map((item) => (
                    <EmployeeCard
                      key={item.agentId}
                      item={item}
                      isDark={isDark}
                      summonDisabled={summoningId !== null}
                      summoning={summoningId === item.agentId}
                      progress={summonProgress}
                      onSummon={(item) => {
                        handleSummon(item);
                      }}
                      onEdit={(item) => {
                        handleEdit(item);
                      }}
                      onDelete={(item) => {
                        handleDelete(item);
                      }}
                      onDetails={(item) => detailDialog.open({ id: item.agentId, name: item.agentName, renderType: 4 })}
                    />
                  ))}
                </div>
              ) : !loading ? (
                <EmptyContent keyword={keyword} onCreate={() => onCreate?.()} />
              ) : null}

              {/* 滚动加载状态 */}
              {dataList.length > 0 && (
                <div className="flex justify-center py-4">
                  {loadingMore ? (
                    <span className="text-[12px] text-[#AAAEB2] dark:text-[#7C8085]">加载中...</span>
                  ) : hasMore ? (
                    <span className="text-[12px] text-[#AAAEB2] dark:text-[#7C8085]">下滑加载更多</span>
                  ) : (
                    <span className="text-[12px] text-[#AAAEB2] dark:text-[#7C8085]">没有更多了</span>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* 创建数智员工抽屉 */}
        <EmployeeCreateDrawer
          open={drawerOpen}
          onOpenChange={(open) => {
            setDrawerOpen(open);
            // 关闭时清空编辑态，避免下次「创建」仍处于编辑模式
            if (!open) setEditAgentId(null);
          }}
          editAgentId={editAgentId}
          onCreated={() => {
            // 创建/编辑成功后刷新列表与领域分类统计
            setEditAgentId(null);
            pageNumRef.current = 1;
            getEmployeeList(keyword, activeDomainId);
            getDomainList();
          }}
        />

        {/* 卸载确认弹窗 */}
        <Dialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
          <DialogContent className="w-[300px] rounded-[8px] dark:bg-[#2F3034]" showCloseButton={false}>
            {/* 自定义关闭按钮：透明背景 */}
            <button
              type="button"
              onClick={cancelDelete}
              className="absolute top-[12px] right-[10px] flex size-6 items-center justify-center rounded-full bg-transparent text-[#7C8085] transition"
            >
              <X className="size-4" />
            </button>
            <DialogHeader>
              <DialogTitle className="flex justify-center items-center text-center text-[18px] font-semibold break-all">
                <img className="w-[20px] h-[20px] mr-2" src={warningIcon} />
                卸载「{deleteTarget?.agentName}」
              </DialogTitle>
            </DialogHeader>
            <DialogDescription className="text-center text-[14px] text-[#383C40] dark:text-[#FFF]">
              卸载后将无法恢复，是否确认卸载?
            </DialogDescription>
            <DialogFooter className="!flex !flex-row !justify-center !gap-4 !border-t-0 !bg-transparent sm:!flex-row">
              <Button
                onClick={confirmDelete}
                className="w-[88px] h-[36px] rounded-[4px] bg-[#E5616E] text-white hover:bg-[#E5616E]/80"
              >
                卸载
              </Button>
              <Button
                variant="outline"
                onClick={cancelDelete}
                className="w-[88px] h-[36px] rounded-[4px] border border-[#DCE1E6] text-[#383C40] dark:text-[#F9FAFC]"
              >
                取消
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* 员工详情弹窗（4.0） */}
        {detailDialog.host}
      </div>
    </>
  );
});