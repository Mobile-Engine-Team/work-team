/** @jsxImportSource react */
import { type ComponentType, type ReactNode } from "react";
import { Layers } from "lucide-react";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";

import zhongtaiSkillHubMark from "@/assets/shared/zhongtai-skill-hub.png";
import assetOnShelfMark from "@/assets/shared/asset-on-shelf-mark.png";
import assetReviewingMark from "@/assets/shared/asset-reviewing-mark.png";
import assetReviewRejectedMark from "@/assets/shared/asset-review-rejected-mark.png";
import { AssetDidBadge } from "../shared/asset-did-badge";
import { formatAssetContactLine, formatAssetPublisherLine, isZhongtaiSkillHubSource } from "./asset-market-fields";
import type { SkillConstructionType } from "./skill-construction-type";
import { ClampedText, ConstructionTypeChip, FeaturedTagChip } from "./workspace-ui";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/** 资产上架状态展示映射（列表/详情接口 assetStatus）；未知状态不展示。
 * 后端枚举：reviewing（审批中）/on_shelf（已上架）/off_shelf（已下架，产品决策不展示胶囊，
 * 落入"未知状态不展示"通道；菜单仍按 off_shelf→上架 提供重新上架动作）/
 * review_rejected（已驳回）/user_cancel（用户取消）。
 * hi-fi（状态胶囊）：审批中蓝底、上架绿底、驳回红底、取消灰底；色彩由
 * 映射携带，胶囊形状（圆角/内边距）由渲染点统一添加。文案经 t() 在渲染时解析。 */
const ASSET_STATUS_CLASS: Record<string, string> = {
  reviewing: "text-[var(--mw-brand)] bg-[var(--mw-brand-bg)]",
  on_shelf: "text-[var(--mw-success-normal)] bg-[var(--mw-success-normal-bg)]",
  review_rejected: "text-[var(--mw-error)] bg-[var(--mw-error-surface)]",
  user_cancel: "text-[var(--mw-gray-3)] bg-[var(--mw-gray-9)]",
};

const ASSET_STATUS_LABEL_KEY: Record<string, string> = {
  reviewing: "skills.asset_status_reviewing",
  on_shelf: "skills.asset_status_on_shelf",
  review_rejected: "skills.asset_status_rejected",
  user_cancel: "skills.asset_status_user_cancel",
};

/** 图标模式状态（如设计图）：用状态应用图标替代文字胶囊（未同步 = 图标右上角红点 +
 * Tooltip 精确文案）；不在表内的状态维持文字胶囊。 */
const ASSET_STATUS_MARK: Partial<Record<string, string>> = {
  reviewing: assetReviewingMark,
  on_shelf: assetOnShelfMark,
  review_rejected: assetReviewRejectedMark,
};

/** assetStatus → 展示文案/配色；未提供或未知状态返回 undefined（不展示）。
 * 未同步变体（本地内容与发布时指纹不一致）：审批中/已上架状态追加"（未同步）"，配色不变。
 * 文案经 t() 在渲染时解析。 */
export function assetStatusDisplay(
  assetStatus: string | undefined,
  unsynced = false,
): { label: string; className: string } | undefined {
  if (!assetStatus) return undefined;
  const className = ASSET_STATUS_CLASS[assetStatus];
  const labelKey = ASSET_STATUS_LABEL_KEY[assetStatus];
  if (!className || !labelKey) return undefined;
  const label = t(labelKey);
  if (unsynced && (assetStatus === "reviewing" || assetStatus === "on_shelf")) {
    return { label: label + t("skills.asset_status_unsynced_suffix"), className };
  }
  return { label, className };
}

/** 资产上架状态标签（已安装列表卡片/详情页共用）：未知/无状态不渲染。
 * 图标模式状态（ASSET_STATUS_MARK：审批中/已上架）如设计图渲染为状态应用图标：
 * 未同步时图标右上角叠 4px 红点，hover Tooltip 给出精确状态文案；
 * 其余状态为文字胶囊（未同步为文字后缀）。 */
export function AssetStatusBadge({
  status,
  unsynced,
  className = "",
}: {
  status: string | undefined;
  unsynced?: boolean;
  className?: string;
}) {
  const display = assetStatusDisplay(status, unsynced);
  const mark = status ? ASSET_STATUS_MARK[status] : undefined;
  if (!display) return null;
  if (mark) {
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <span className={["relative inline-flex shrink-0", className].filter(Boolean).join(" ")}>
              <img src={mark} alt={display.label} className="size-[18px] rounded-[3.5px]" />
              {unsynced ? (
                <span aria-hidden className="absolute -right-0.5 -top-0.5 size-1 rounded-full bg-[var(--mw-error)]" />
              ) : null}
            </span>
          }
        />
        <TooltipContent side="bottom" sideOffset={6} showArrow>
          {display.label}
        </TooltipContent>
      </Tooltip>
    );
  }
  return (
    <span
      className={
        ["shrink-0 rounded-[3px] px-1.5 text-[12px] leading-5", className, display.className]
          .filter(Boolean)
          .join(" ")
      }
    >
      {display.label}
    </span>
  );
}

export type AssetStatusAction = "publish" | "withdraw" | "offShelf" | "viewRejectReason";

/** 状态 → 已安装卡片菜单动作映射（hi-fi）；未同步变体的动作与基础状态一致。
 * 审批中→撤回申请；已上架→下架；已驳回/已下架/已取消/无状态→（重新）上架，驳回另可查看原因。 */
export function assetStatusActions(assetStatus: string | undefined): AssetStatusAction[] {
  switch (assetStatus) {
    case "reviewing":
      return ["withdraw"];
    case "on_shelf":
      return ["offShelf"];
    case "review_rejected":
      return ["publish", "viewRejectReason"];
    case "off_shelf":
      return ["publish"];
    default:
      return ["publish"];
  }
}

/** 已安装列表卡片与详情页共用的状态动作解析（单一事实来源）：
 * 已发布（isRegister）技能按状态映射；未发布用户自建技能（有上架入口，
 * 由调用点按 userCreated 判定传入）固定只有"上架"；其余（市场安装/预置）无状态动作。 */
export function resolveInstalledAssetStatusActions(
  skill: { isRegister?: boolean; assetStatus?: string },
  hasPublishEntry: boolean,
): AssetStatusAction[] {
  return skill.isRegister === true ? assetStatusActions(skill.assetStatus) : hasPublishEntry ? ["publish"] : [];
}

export type MarketAssetCardInfo = {
  name: string;
  description: string;
  orgName?: string;
  didContent?: string;
  /** 资产上架状态（reviewing/on_shelf/off_shelf/review_rejected/user_cancel）；存在且可识别时在机构行旁展示。 */
  assetStatus?: string;
  /** 审批中技能本地内容与发布时指纹不一致时置真，状态显示"审批中（未同步）"。 */
  assetStatusUnsynced?: boolean;
  /** 技能/工具市场卡：`isFeatured` 时标签行最前展示「精选」。专家/专家团卡不传，精选走顶部轮播。 */
  isFeatured?: boolean;
  constructionType?: SkillConstructionType;
};

/** 技能 / 工具卡共用外框：MasterGo 806:40235 高 188，padding 16 16 10，中文 PingFang。专家卡不用此框。 */
export const MARKET_ASSET_CARD_FRAME_CLASS =
  "flex h-[188px] flex-col overflow-hidden rounded-lg border border-[var(--mw-gray-7)] px-4 pt-4 pb-2.5 [font-family:var(--mw-font-family-cn)]";

/**
 * 卡片内容区布局：与外框是否固定高解耦。
 * - `fixedFrame`：技能/工具 188 高卡——描述定高、标签行定高、底栏 shrink-0 无 mt
 * - `fluid`：专家/专家团弹性卡——描述 min-h、标签随内容、底栏 mt-3
 */
export type MarketAssetCardLayout = "fixedFrame" | "fluid";

/** 高保真 72:49276 basic/root-list：下载数 icon（圆角方框 + 两行列表）。 */
function DownloadCountIcon({ className }: { className?: string; strokeWidth?: number }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="currentColor" className={className} aria-hidden>
      <path
        fillRule="evenodd"
        d="M2 3c0-.552.448-1 1-1h10c.552 0 1 .448 1 1v10c0 .552-.448 1-1 1H3c-.552 0-1-.448-1-1V3Zm11 0H3v10h10V3ZM11.5 5h-7v1h7V5ZM4.5 7.5H9v1H4.5v-1Z"
      />
    </svg>
  );
}

/** 高保真 3265:020871 basic/discount：领域 icon（旋转 45° 标签 + 圆孔，填充挖空风格）。 */
function BusinessTypeIcon({ className }: { className?: string; strokeWidth?: number }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="currentColor" className={className} aria-hidden>
      <path
        fillRule="evenodd"
        d="M2 2 2 7.95C2 8.215 2.105 8.469 2.293 8.657L8.426 14.79C8.817 15.181 9.45 15.181 9.841 14.79L14.79 9.841C15.181 9.45 15.181 8.817 14.79 8.426L8.657 2.293C8.469 2.105 8.215 2 7.95 2L2 2ZM14.083 9.134 7.95 3 3 3 3 7.95 9.133 14.083 14.083 9.134ZM7.839 7.839C8.62 7.058 8.62 5.791 7.839 5.01 7.058 4.229 5.791 4.229 5.01 5.01 4.229 5.791 4.229 7.058 5.01 7.839 5.791 8.62 7.058 8.62 7.839 7.839ZM5.718 5.717C6.108 5.327 6.741 5.327 7.132 5.717 7.522 6.108 7.522 6.741 7.132 7.132 6.741 7.522 6.108 7.522 5.718 7.132 5.327 6.741 5.327 6.108 5.718 5.717Z"
      />
    </svg>
  );
}

/** 详情页联系信息：人名/完整机构路径，卡片上的二级机构不走这里。 */
export function AssetContactLine({
  createUserName,
  orgName,
  align = "start",
  className = "",
}: {
  createUserName?: string;
  orgName?: string;
  align?: "start" | "center";
  className?: string;
}) {
  const text = formatAssetContactLine(createUserName, orgName);
  if (!text) return null;
  return (
    <p
      className={cn(
        // 详情联系信息：14/22 Gray3（高保真 161:12557），不是卡片上的品牌色二级机构。
        "break-words text-[14px] leading-[22px] text-[var(--mw-gray-3)]",
        align === "center" ? "text-center" : "text-left",
        className,
      )}
    >
      {text}
    </p>
  );
}

export function MarketAssetCardHeader({
  info,
  avatar,
  actions,
  titleAddon,
  statusTag,
  layout = "fixedFrame",
  muted = false,
}: {
  info: MarketAssetCardInfo;
  avatar: ReactNode;
  actions?: ReactNode;
  titleAddon?: ReactNode;
  /** 标题行下方第二行的状态标签插槽（设计稿 2113:90541：22px 高胶囊，与标题行距 8px）。
   * 专家卡传入；技能卡不传，维持行内胶囊形态不变。 */
  statusTag?: ReactNode;
  /** 默认固定高技能/工具卡；专家卡传 `fluid`。 */
  layout?: MarketAssetCardLayout;
  /** 关停态：标题/描述/机构/标签统一 Gray4（MasterGo 我的技能关闭）。 */
  muted?: boolean;
}) {
  const publisherLine = formatAssetPublisherLine(info.orgName);
  const headerAlign = publisherLine ? " items-start" : " items-center";
  const showTags = Boolean(info.isFeatured || info.constructionType);
  const fixed = layout === "fixedFrame";
  const titleColor = muted ? "text-[var(--mw-gray-4)]" : "text-[var(--mw-gray-1)]";
  const metaColor = muted ? "text-[var(--mw-gray-4)]" : "text-[var(--mw-gray-3)]";
  const descColor = muted ? "text-[var(--mw-gray-4)]" : "text-[var(--mw-gray-2)]";
  return (
    // MasterGo 806:40235：头像区→描述→标签 行间距 6；头像与文案横向 gap 16。
    <div className={fixed ? "flex flex-1 flex-col gap-1.5" : "flex flex-1 flex-col gap-2"}>
      <div className={fixed ? "flex flex-col gap-1.5" : "flex flex-col gap-4"}>
        <div className={"flex gap-4" + headerAlign}>
          {avatar}
          <div className={"flex min-w-0 flex-1 gap-2" + headerAlign}>
            <div className={fixed ? "flex min-w-0 flex-1 flex-col gap-1" : "flex min-w-0 flex-1 flex-col gap-1"}>
              <div className="flex min-w-0 items-center gap-1">
                <div className="min-w-0 overflow-hidden">
                  <ClampedText
                    lines={1}
                    className={cn("w-max max-w-full text-[16px] leading-6 font-semibold", titleColor)}
                    text={info.name}
                  />
                </div>
                {muted ? null : <AssetDidBadge did={info.didContent} />}
                {muted ? null : (
                  <AssetStatusBadge status={info.assetStatus} unsynced={info.assetStatusUnsynced} />
                )}
                {titleAddon}
              </div>
              {statusTag ? <div className="mt-1 flex min-w-0 items-center">{statusTag}</div> : null}
              {publisherLine ? (
                <div className="flex items-center gap-3">
                  <ClampedText
                    lines={1}
                    className={cn("min-w-0 text-[12px] leading-5", metaColor)}
                    text={publisherLine}
                  />
                </div>
              ) : null}
            </div>
            {actions}
          </div>
        </div>
        <ClampedText
          lines={2}
          className={cn((fixed ? "h-10" : "min-h-[36px]") + " text-[12px] leading-5", descColor)}
          text={info.description}
        />
      </div>
      {showTags ? (
        <div
          className={
            fixed
              ? "mb-1.5 flex h-6 shrink-0 flex-wrap items-center gap-3"
              : "flex flex-wrap items-center gap-3"
          }
        >
          {info.isFeatured ? (
            <FeaturedTagChip muted={muted}>{t("skills.featured_tag")}</FeaturedTagChip>
          ) : null}
          {info.constructionType ? (
            <ConstructionTypeChip type={info.constructionType} muted={muted} />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
export function MarketAssetFooterStat({
  icon: Icon,
  children,
  label,
  hint,
  shrink = true,
}: {
  icon: ComponentType<{ className?: string; strokeWidth?: number }>;
  children: ReactNode;
  label: string;
  hint?: string;
  shrink?: boolean;
}) {
  const stat = (
    <span
      className={
        "inline-flex items-center gap-1 text-[12px] leading-5 text-[var(--mw-gray-4)]" +
        (shrink ? " min-w-0" : " shrink-0")
      }
      aria-label={label}
    >
      <Icon className="size-4 shrink-0" strokeWidth={1.75} />
      <span className={shrink ? "truncate" : undefined}>{children}</span>
    </span>
  );
  if (!hint) return stat;
  return (
    <Tooltip>
      <TooltipTrigger render={stat} />
      <TooltipContent side="bottom" sideOffset={6} showArrow>
        {hint}
      </TooltipContent>
    </Tooltip>
  );
}

/** 市场卡片底栏。使用量/下载量按卡片状态决定；`sourceChannel=zhongtai_skill_hub` 时展示中台标。有 `trailing` 时中台跟在左侧统计后，操作区靠右。 */
export function MarketAssetStatsFooter({
  businessTypeName,
  usageCount = 0,
  downloadCount = 0,
  showCounts = true,
  sourceChannel,
  trailing,
  layout = "fixedFrame",
  hideDividerWithoutDomain = false,
}: {
  businessTypeName?: string;
  usageCount?: number;
  downloadCount?: number;
  showCounts?: boolean;
  sourceChannel?: string;
  trailing?: ReactNode;
  /** 默认固定高技能/工具卡；专家卡传 `fluid`。 */
  layout?: MarketAssetCardLayout;
  /** opt-in：无领域（含中台标）时不渲染分割线，仅「我的专家」卡传。
   * 默认 false 恒有线——「我的技能」卡同为 showCounts=false 但不传，
   * 不能被「无领域无线」误伤（历史缺陷：曾按 showCounts 推断，波及技能列表）。 */
  hideDividerWithoutDomain?: boolean;
}) {
  const showZhongtaiMark = isZhongtaiSkillHubSource(sourceChannel);
  if (!showCounts && !businessTypeName && !showZhongtaiMark && !trailing) return null;
  // 分割线默认恒有；仅显式 opt-in 的卡（「我的专家」）在无领域时不渲染（需求：没有领域不显示分割线）。
  const showDivider =
    showCounts || Boolean(businessTypeName) || showZhongtaiMark || !hideDividerWithoutDomain;
  const usage = usageCount ?? 0;
  const downloads = downloadCount ?? 0;
  const usageLabel = t("skills.market_usage_label");
  const downloadLabel = t("skills.market_download_label");
  return (
    <div
      className={
        // MasterGo：color/Gray7 — border-top: 0.5px solid #E7EBF0。
        (layout === "fixedFrame"
          ? "flex shrink-0 items-center gap-4 pt-2.5"
          : "mt-3 flex items-center gap-4 pt-3") +
        (showDivider ? " border-t-[0.5px] border-[var(--mw-gray-7)]" : "")
      }
    >
      {businessTypeName ? (
        <MarketAssetFooterStat
          icon={BusinessTypeIcon}
          label={t("skills.market_business_type", undefined, { name: businessTypeName })}
        >
          {businessTypeName}
        </MarketAssetFooterStat>
      ) : null}
      {showCounts ? (
        <>
          <MarketAssetFooterStat
            icon={Layers}
            label={usageLabel}
            hint={usageLabel}
            shrink={false}
          >
            {usage}
          </MarketAssetFooterStat>
          <MarketAssetFooterStat
            icon={DownloadCountIcon}
            label={downloadLabel}
            hint={downloadLabel}
            shrink={false}
          >
            {downloads}
          </MarketAssetFooterStat>
        </>
      ) : null}
      <div className="flex items-center gap-5 ml-auto">
      {showZhongtaiMark ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <img
                src={zhongtaiSkillHubMark}
                alt={t("assets.zhongtai_skill_hub")}
                className={"h-[18px] w-4 shrink-0 object-contain" + (trailing ? "" : " ml-auto")}
              />
            }
          />
          <TooltipContent side="top" sideOffset={6} showArrow>
            {t("assets.zhongtai_skill_hub_tooltip")}
          </TooltipContent>
        </Tooltip>
      ) : null}
      {trailing ? (
        <div
          className="ml-auto flex shrink-0 items-center gap-4"
          onClick={(event) => event.stopPropagation()}
        >
          {trailing}
        </div>
      ) : null}
      </div>
    </div>
  );
}
