/** @jsxImportSource react */

import { cn } from "@/lib/utils";
import { Loader2 } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ClampedText } from "@/react-app/domains/experts/workspace-ui";
import { MyAddIcon, MyPathIcon, MySkillIcon, MyUserGroupIcon } from "./my-icon";
import type { MarketAgent } from "./employee-market";
import { getAvatarUrlForAgent } from "../utils";

/** agentCaseType → 右上角爆款角标。1-省专爆款 2-领域优秀应用 3-集团爆款。 */
const CASE_BADGE: Record<number, { label: string }> = {
  1: { label: "省专爆款" },
  2: { label: "领域优秀应用" },
  3: { label: "集团爆款" },
};

/** 智能体应用卡片（对齐原型：圆形头像 + 标题/副标题 + 描述 + 分隔线 + 统计/订购）。 */
export function AppCard({
  agent,
  ordering,
  refreshing,
  onOrder,
  onDetail,
}: {
  agent: MarketAgent;
  ordering: boolean;
  /** 单员工刷新中：订购量以加载动画占位。 */
  refreshing?: boolean;
  onOrder: (type: 1 | 2) => void;
  /** 点击卡片打开详情弹窗。 */
  onDetail?: (agent: MarketAgent) => void;
}) {
  const badge = CASE_BADGE[agent.agentCaseType];
  const company = [agent.orgName, agent.createUserName].filter(Boolean).join(" / ");
  const tag = agent.businessTypeName || agent.tagList?.[0] || "通用";
  const orderDisabled = ordering || agent.isOffline;

  return (
    <div
      onClick={() => onDetail?.(agent)}
      className={cn(
        "group/employee-card",
        "relative flex h-[156px] min-w-0 flex-col justify-between rounded-[8px] border border-[var(--staff-market-card-border)] bg-[var(--staff-market-card-bg)] p-[16px_16px_0px_16px] shadow-[var(--staff-market-card-shadow)] hover:shadow-[var(--staff-market-card-shadow-hover)] transition-[background-color,box-shadow] duration-200",
        "cursor-pointer hover:border-[var(--staff-market-brand)]"
      )}
    >
      {/* {badge ? (
        <span
          className="absolute right-0 top-0 z-10 rounded-[2px_8px_2px_8px] px-2 py-[3px] text-[12px] leading-[16px] font-medium text-white"
          style={{ background: "var(--staff-market-badge-bg)" }}
        >
          {badge.label}
        </span>
      ) : null} */}

      {/* 头部：头像 + 标题信息 */}
      <div className="flex items-center gap-[15px]">
        <img
          src={getAvatarUrlForAgent(agent.id)}
          alt=""
          className="size-[50px] shrink-0 rounded-full object-cover"
        />
        <div className="flex min-w-0 flex-1 flex-col">
          <ClampedText
            lines={1}
            className="min-w-0 text-left text-[16px] leading-[22px] font-bold text-[var(--staff-market-card-name)]"
            text={agent.agentName ?? ""}
          />
          <p
            className="mt-1 truncate text-[12px] leading-[20px] font-normal text-[var(--staff-market-card-company)]"
            title={company}
          >
            {company}
          </p>
        </div>
      </div>

      {/* 描述内容 */}
      <ClampedText
        lines={2}
        className="mt-[4px] h-[40px] shrink-0 wrap-anywhere text-[12px] leading-[20px] font-normal text-[var(--staff-market-card-intro)]"
        text={agent.featureIntroduction ?? ""}
      />

      {/* 底部：标签统计 + 订购按钮 */}
      <div className="mt-[6px] flex flex-1 min-h-0 items-center justify-between gap-4 border-t border-[var(--staff-market-divider)]">
        <div className="flex min-w-0 items-center gap-4 text-[12px] leading-[20px] text-[var(--staff-market-card-stat)]">
          <Tooltip>
            <TooltipTrigger
              render={
                <span className="inline-flex min-w-0 items-center gap-1">
                  <MyPathIcon className="size-3.5 shrink-0" />
                  <span className="truncate">{tag}</span>
                </span>
              }
            />
            <TooltipContent side="top" sideOffset={6} showArrow>所属领域</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger
              render={
                <span className="inline-flex shrink-0 items-center gap-1">
                  <MyUserGroupIcon className="size-3.5" />
                  {refreshing ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    agent.orderCount ?? 0
                  )}
                </span>
              }
            />
            <TooltipContent side="top" sideOffset={6} showArrow>订购量</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger
              render={
                <span className="inline-flex shrink-0 items-center gap-1">
                  <MySkillIcon className="size-3.5" />
                  <span>{agent.skillUseCount ?? 0}</span>
                </span>
              }
            />
            <TooltipContent side="top" sideOffset={6} showArrow>技能数</TooltipContent>
          </Tooltip>
        </div>

        {agent.canOrder ? (
          agent.isCreateUser ? (
            <button
              key="created"
              type="button"
              disabled
              className="flex h-[26px] shrink-0 cursor-not-allowed items-center gap-2 rounded-[4px] border border-[var(--staff-market-btn-border)] bg-[var(--staff-market-btn-bg)] px-2 py-[3px] text-[12px] leading-[18px] text-[var(--staff-market-btn-text)]"
            >
              {/* <MyAddIcon className="size-3.5" /> */}
              已订购
            </button>
          ) : agent.isOrder ? (
            <button
              key="cancel"
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOrder(2);
              }}
              disabled={ordering}
              className={cn(
                "flex h-[26px] shrink-0 items-center gap-2 rounded-[4px] border border-[var(--staff-market-btn-border)] bg-[var(--staff-market-btn-bg)] px-2 py-[3px] text-[12px] leading-[18px] text-[var(--staff-market-btn-text)] transition-colors hover:border-[var(--staff-market-btn-border-hover)]",
                ordering && "opacity-60",
              )}
            >
              {/* <MyAddIcon className="size-3.5" /> */}
              {ordering ? "处理中" : "取消订购"}
            </button>
          ) : (
            <button
              key="order"
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOrder(1);
              }}
              disabled={orderDisabled}
              className={cn(
                "invisible flex h-[26px] shrink-0 items-center gap-2 rounded-[4px] bg-[#1890FF] px-[18px] py-[6px] text-[12px] leading-[18px] text-[#fff] transition-colors group-hover/employee-card:visible",
                orderDisabled && "opacity-60",
                ordering && "visible",
                !ordering && "hover:bg-[#1890FF]/80"
              )}
            >
              {/* <MyAddIcon className="size-3.5" /> */}
              {ordering ? "处理中" : "订购"}
            </button>
          )
        ) : null}
      </div>
    </div>
  );
}