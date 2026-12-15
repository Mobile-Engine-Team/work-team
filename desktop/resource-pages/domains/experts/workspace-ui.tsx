/** @jsxImportSource react */
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronUp, Plug, Search, Users, X, type LucideIcon } from "lucide-react";

import { MarbleAvatar } from "@/react-app/design-system/marble-avatar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { t } from "@/i18n";
import { useAssetImageSrc } from "../shared/use-asset-image";
import { glyphShiftToCenterInk } from "./glyph-ink-shift";

const glyphShiftCache = new Map<string, number>();

function measureGlyphInkShift(el: HTMLElement, text: string): number {
  const style = getComputedStyle(el);
  const key = `${style.fontStyle}\0${style.fontWeight}\0${style.fontSize}\0${style.fontFamily}\0${style.lineHeight}\0${text}`;
  const cached = glyphShiftCache.get(key);
  if (cached !== undefined) return cached;

  const probe = document.createElement("span");
  probe.style.position = "fixed";
  probe.style.left = "-9999px";
  probe.style.top = "0";
  probe.style.opacity = "0";
  probe.style.pointerEvents = "none";
  probe.style.whiteSpace = "nowrap";
  probe.style.fontStyle = style.fontStyle;
  probe.style.fontWeight = style.fontWeight;
  probe.style.fontSize = style.fontSize;
  probe.style.fontFamily = style.fontFamily;
  probe.style.lineHeight = style.lineHeight;
  const glyph = document.createElement("span");
  glyph.textContent = text;
  const marker = document.createElement("span");
  marker.style.display = "inline-block";
  marker.style.width = "0";
  marker.style.height = "0";
  marker.style.verticalAlign = "baseline";
  probe.append(glyph, marker);
  document.body.append(probe);
  const glyphRect = glyph.getBoundingClientRect();
  const markerRect = marker.getBoundingClientRect();
  probe.remove();

  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx || !(glyphRect.height > 0)) return 0;
  ctx.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  const metrics = ctx.measureText(text);
  const shift = glyphShiftToCenterInk(
    glyphRect.height,
    markerRect.top - glyphRect.top,
    metrics.actualBoundingBoxAscent,
    metrics.actualBoundingBoxDescent,
  );
  glyphShiftCache.set(key, shift);
  return shift;
}

function useGlyphInkShift(text: string | undefined): {
  ref: (node: HTMLSpanElement | null) => void;
  shift: number;
} {
  const [node, setNode] = useState<HTMLSpanElement | null>(null);
  const [shift, setShift] = useState(0);
  useLayoutEffect(() => {
    if (!node || !text) {
      setShift((prev) => (prev === 0 ? prev : 0));
      return;
    }
    const next = measureGlyphInkShift(node, text);
    setShift((prev) => (prev === next ? prev : next));
  }, [node, text]);
  return { ref: setNode, shift };
}
import {
  SKILL_CONSTRUCTION_TYPE_CLASS,
  SKILL_CONSTRUCTION_TYPE_I18N,
  type SkillConstructionType,
} from "./skill-construction-type";
import type { CatalogSortMode } from "./catalog-sort";

/**
 * Shared presentational atoms for the 专家工作区 (Expert Workspace) — faithful
 * to the 中移信息设计规范 hi-fi boards (file 195813966125490). Colors come from
 * the `--mw-*` token center (apps/app/src/app/index.css); only per-item brand
 * gradients (avatars / connector logos) live inline as content data.
 */

/** 稿：顶栏胶囊底到「技能市场 / 工具市场 / 精选专家」40px。配合专家工作区顶栏 pb-0。 */
export const WORKSPACE_SUBHEAD_OFFSET_CLASS = "pt-10";

/**
 * 技能 / 专家 / 工具 / 我的专家 / 我的工具目录卡 hover：品牌描边 + Shadow/Shadow-1。
 * 投影 token：`--mw-shadow-1`（apps/app/src/app/index.css）。
 */
export const WORKSPACE_CATALOG_CARD_HOVER_CLASS =
  "transition-[border-color,box-shadow] hover:border-[var(--mw-brand)] hover:shadow-[var(--mw-shadow-1)]";

export type WorkspaceTabKey = "staff" | "experts" | "skills" | "connectors";

const WS_ICON_BASE = `${(import.meta.env.BASE_URL || "/").replace(/\/?$/, "/")}expert-workspace-icons/`;

type TopTab = { key: WorkspaceTabKey; label: string; labelKey?: string; iconSrc: string; /** 选中态专用图标；设置后选中时不再走 brightness-0 invert 滤镜反白。 */ iconSrcActive?: string; fallbackIcon: LucideIcon };

/** Top pill tabs - 技能 / RPA流程助手 / 专家 / 工具. */
const TOP_TABS: TopTab[] = [
  { key: "skills", label: "技能", iconSrc: `${WS_ICON_BASE}skill.svg`, fallbackIcon: Users },
  // { key: "staff", label: "RPA流程助手", labelKey: "staff.tab_label", iconSrc: `${WS_ICON_BASE}staff.png`, fallbackIcon: Bot },
  { key: "experts", label: "专家", iconSrc: `${WS_ICON_BASE}expert.svg`, fallbackIcon: Users },
  { key: "connectors", label: "工具", iconSrc: `${WS_ICON_BASE}tool.svg`, fallbackIcon: Plug },
];

/** 首次进入专家工作区选中顶栏第一项（当前为技能）。 */
export const WORKSPACE_DEFAULT_TAB: WorkspaceTabKey = TOP_TABS[0].key;

/** 选中：浅色品牌蓝底；深色 #2C4056 + 品牌描边（534:24142）。未选：浅色白底 Gray7；深色 #2F3034 + #3A3B3F。 */
function topTabClassName(active: boolean) {
  return cn(
    "flex h-10 items-center gap-2 rounded-full px-[18px] text-[16px] leading-6 font-normal [font-family:var(--mw-font-family-cn)] transition-colors",
    active
      ? "border border-[var(--mw-workspace-tab-active-border)] bg-[var(--mw-workspace-tab-active-bg)] text-[var(--mw-workspace-tab-active-fg)]"
      : "border border-[var(--mw-workspace-tab-idle-border)] bg-[var(--mw-workspace-tab-idle-bg)] text-[var(--mw-gray-2)] hover:border-[var(--mw-brand)]",
  );
}

function TopTabIcon({
  src,
  srcActive,
  active,
  Fallback,
}: {
  src: string;
  srcActive?: string;
  active: boolean;
  Fallback: LucideIcon;
}) {
  return (
    <WorkspaceTabIcon
      src={active && srcActive ? srcActive : src}
      alt=""
      className={cn("size-5", active && !srcActive && "brightness-0 invert")}
      fallback={
        <Fallback
          // 选中态用 tab active 前景色（深浅均为近白）；勿用 --mw-gray-10，
          // 深色下 Gray10 是 #181F28，Tab 缺 PNG 回退 Lucide 时会显黑。
          className={cn(
            "size-5",
            active ? "text-[var(--mw-workspace-tab-active-fg)]" : "text-[var(--mw-brand)]",
          )}
          strokeWidth={2.2}
        />
      }
    />
  );
}

export function TopTabs({
  value,
  onChange,
}: {
  value: WorkspaceTabKey;
  onChange: (key: WorkspaceTabKey) => void;
}) {
  // 不换行：顶栏单行策略下，空间不足时由调用方折叠为「当前 Tab 胶囊 + 更多下拉」。
  return (
    <div className="flex items-center gap-3">
      {TOP_TABS.map((t) => {
        const active = value === t.key;
        return (
          <button
            key={t.key}
            type="button"
            onClick={() => onChange(t.key)}
            className={topTabClassName(active)}
          >
            <TopTabIcon src={t.iconSrc} srcActive={t.iconSrcActive} active={active} Fallback={t.fallbackIcon} />
            <span>{t.label}</span>
          </button>
        );
      })}
    </div>
  );
}

/** 顶栏 Tab 的折叠态：当前选中 Tab 保留为普通胶囊（样式与展开态一致），
 * 其余 Tab 收进「更多」下拉；下拉内选中后该 Tab 落回胶囊位，原选中项进入下拉。 */
export function TopTabsMenu({
  value,
  onChange,
}: {
  value: WorkspaceTabKey;
  onChange: (key: WorkspaceTabKey) => void;
}) {
  const activeTab = TOP_TABS.find((tab) => tab.key === value);
  if (!activeTab) return null;
  const overflowTabs = TOP_TABS.filter((tab) => tab.key !== value);
  return (
    <div className="flex items-center gap-3">
      <button
        type="button"
        onClick={() => onChange(activeTab.key)}
        className={topTabClassName(true)}
      >
        <TopTabIcon src={activeTab.iconSrc} srcActive={activeTab.iconSrcActive} active Fallback={activeTab.fallbackIcon} />
        <span>{activeTab.label}</span>
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger
          className="flex h-10 items-center gap-1.5 rounded-full border border-[var(--mw-workspace-tab-idle-border)] bg-[var(--mw-workspace-tab-idle-bg)] px-[18px] text-[16px] leading-6 [font-family:var(--mw-font-family-cn)] text-[var(--mw-gray-2)] transition-colors hover:border-[var(--mw-brand)] hover:text-[var(--mw-brand)]"
        >
          更多
          <ChevronDown className="size-4 text-[var(--mw-gray-3)]" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" sideOffset={8} className="rounded-[12px]">
          {overflowTabs.map((tab) => {
            const Fallback = tab.fallbackIcon;
            return (
              <DropdownMenuItem key={tab.key} onClick={() => onChange(tab.key)} className="gap-2">
                <WorkspaceTabIcon
                  src={tab.iconSrc}
                  alt=""
                  fallback={<Fallback className="size-[18px] text-[var(--mw-brand)]" strokeWidth={2.2} />}
                />
                <span className="text-[var(--mw-gray-1)]">{tab.label}</span>
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

export type SubTab<T extends string> = {
  key: T;
  label: string;
  icon?: LucideIcon;
  iconSrc?: string;
  /** Unselected-state icon; when set, inactive tabs skip opacity dimming. */
  iconSrcInactive?: string;
};

function WorkspaceTabIcon({
  src,
  alt,
  fallback,
  className,
}: {
  src: string;
  alt: string;
  fallback: ReactNode;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);
  if (failed) return fallback;
  return (
    <img
      src={src}
      alt={alt}
      className={cn("size-5 shrink-0 object-contain", className)}
      onError={() => setFailed(true)}
    />
  );
}

/** Sub-tab bar (容器 118749) — e.g. 专家 / 专家团. 默认底部分隔线，选中蓝线与灰线重合。 */
export function SubTabs<T extends string>({
  tabs,
  value,
  onChange,
  underline = true,
  trailing,
}: {
  tabs: SubTab<T>[];
  value: T;
  onChange: (key: T) => void;
  underline?: boolean;
  trailing?: ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex gap-4",
        underline ? "items-end border-b border-[var(--mw-gray-7)]" : "items-center",
      )}
    >
      <div className={cn("flex min-w-0 flex-1 gap-10", underline ? "items-end" : "items-center")}>
        {tabs.map((t) => {
          const active = value === t.key;
          const Icon = t.icon;
          const iconSrc = active ? t.iconSrc : (t.iconSrcInactive ?? t.iconSrc);
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => onChange(t.key)}
              className={cn(
                // 稿 1055:46729 / 943:41501：PingFang SC 18px、行高 26；选中 600，未选 400
                "flex items-center gap-2 text-[18px] leading-[26px] [font-family:var(--mw-font-family-cn)] transition-colors",
                underline && "-mb-px border-b-2 pb-2",
                active
                  ? "font-semibold text-[var(--mw-gray-1)]"
                  : "font-normal text-[var(--mw-gray-3)]",
                underline && (active ? "border-[var(--mw-brand)]" : "border-transparent"),
              )}
            >
              {iconSrc ? (
                <WorkspaceTabIcon
                  key={iconSrc}
                  src={iconSrc}
                  alt=""
                  className={cn(!active && !t.iconSrcInactive && "opacity-60")}
                  fallback={
                    Icon ? (
                      <Icon
                        className="size-4"
                        strokeWidth={2}
                        style={{ color: active ? "var(--mw-brand)" : "var(--mw-queue-drag-handle)" }}
                      />
                    ) : null
                  }
                />
              ) : Icon ? (
                <Icon
                  className="size-4"
                  strokeWidth={2}
                  style={{ color: active ? "var(--mw-brand)" : "var(--mw-queue-drag-handle)" }}
                />
              ) : null}
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>
      {trailing ? (
        <div className={cn("shrink-0", underline && "pb-2")}>{trailing}</div>
      ) : null}
    </div>
  );
}

/** 排序分段：综合 / 最热（MasterGo 14:05261）。 */
export function CatalogSortToggle({
  value,
  onChange,
}: {
  value: CatalogSortMode;
  onChange: (mode: CatalogSortMode) => void;
}) {
  const options: Array<{ key: CatalogSortMode; label: string }> = [
    { key: "comprehensive", label: t("assets.sort_comprehensive") },
    { key: "hot", label: t("assets.sort_hot") },
  ];
  return (
    <div
      role="tablist"
      aria-label={t("assets.sort_aria")}
      className="flex h-9 w-[162px] shrink-0 rounded-[6px] bg-[var(--mw-gray-8)] p-1"
    >
      {options.map((option) => {
        const active = value === option.key;
        return (
          <button
            key={option.key}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(option.key)}
            className={cn(
              "flex h-7 flex-1 items-center justify-center rounded-[6px] text-[14px] leading-[22px] transition-colors",
              active
                ? "bg-[var(--mw-surface)] text-[var(--mw-gray-2)]"
                : "text-[var(--mw-gray-3)] hover:text-[var(--mw-gray-2)]",
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/** Search box (input 输入框) — fixed-width with leading magnifier. */
export function WorkspaceSearch({
  value,
  onChange,
  placeholder = "请输入关键词查询",
  className,
  leadingSlot,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  className?: string;
  leadingSlot?: ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex h-9 w-[280px] items-center gap-2 rounded-[3px] border border-[var(--mw-gray-7)] bg-[var(--mw-surface)] px-2 dark:border-[color:var(--mw-divider)] dark:bg-[var(--mw-composer-shell)]",
        leadingSlot && "pl-1",
        className,
      )}
    >
      {leadingSlot ? (
        <>
          <div className="shrink-0">{leadingSlot}</div>
          <span className="h-5 w-px shrink-0 bg-[var(--mw-gray-7)]" />
        </>
      ) : null}
      <Search className="size-4 text-[var(--mw-gray-4)]" strokeWidth={2} />
      <input
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="min-w-0 flex-1 bg-transparent text-[14px] leading-[22px] text-[var(--mw-gray-2)] outline-none placeholder:text-[var(--mw-gray-4)]"
      />
      {value ? (
        <button
          type="button"
          aria-label="清除"
          onClick={() => onChange("")}
          className="flex size-4 shrink-0 items-center justify-center rounded-full bg-[var(--mw-gray-6)] text-white transition-colors hover:bg-[var(--mw-gray-4)]"
        >
          <X className="size-3" strokeWidth={2.5} />
        </button>
      ) : null}
    </div>
  );
}

/** Rounded filter pills (容器 118733) — e.g. 全部岗位 / 产品经理. */
export function FilterPills<T extends string>({
  options,
  value,
  onChange,
  collapsible = false,
}: {
  options: { key: T; label: string }[];
  value: T;
  onChange: (key: T) => void;
  collapsible?: boolean;
}) {
  const pillsRef = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [canExpand, setCanExpand] = useState(false);

  useLayoutEffect(() => {
    if (!collapsible) return;
    const el = pillsRef.current;
    if (!el) return;
    const measure = () => {
      if (!pillsRef.current) return;
      setCanExpand(pillsRef.current.scrollHeight > 33);
    };
    measure();
    const ro = new ResizeObserver(() => requestAnimationFrame(measure));
    ro.observe(el);
    return () => ro.disconnect();
  }, [collapsible, options]);

  return (
    <div className="flex items-start gap-3">
      <div
        ref={pillsRef}
        className={cn(
          "flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-2",
          collapsible && (expanded ? "max-h-28 overflow-y-auto pr-1" : "max-h-8 overflow-hidden"),
        )}
      >
        {options.map((o) => {
          const active = value === o.key;
          return (
            <button
              key={o.key}
              type="button"
              onClick={() => onChange(o.key)}
              className={cn(
                "flex h-8 shrink-0 items-center rounded-full border bg-[var(--mw-workspace-card)] px-4 text-[14px] leading-[22px] transition-colors",
                active
                  ? "border-[var(--mw-brand)] text-[var(--mw-brand)]"
                  : "border-[var(--mw-gray-7)] text-[var(--mw-gray-2)] hover:border-[var(--mw-brand)]",
              )}
            >
              {o.label}
            </button>
          );
        })}
      </div>
      {collapsible && canExpand ? (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((current) => !current)}
          className="flex h-8 shrink-0 items-center gap-1 px-1 text-[14px] leading-[22px] text-[var(--mw-brand)] transition-colors hover:text-[var(--mw-brand-dark)]"
        >
          {expanded ? "收起" : "展开"}
          {expanded ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}
        </button>
      ) : null}
    </div>
  );
}

/** Section heading with a brand accent bar (我的插件 / 内部连接 …). */
export function SectionHeading({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <span className="h-[18px] w-[5px] rounded-full" style={{ background: "var(--mw-gradient)" }} />
        <span className="text-[20px] leading-[26px] font-semibold text-[var(--mw-gray-1)]">{title}</span>
      </div>
      {hint ? <span className="text-[14px] leading-[22px] text-[var(--mw-gray-3)]">{hint}</span> : null}
    </div>
  );
}

/** Square avatar tile (容器 118741). Preset experts/teams use image avatars;
 * older capability cards may still render a centered glyph/letter.
 * 资产平台 iconDownloadUrl 需 Authorization，经 useAssetImageSrc 鉴权拉图后转 blob。 */
export function AvatarTile({
  label,
  gradient,
  src: imageUrl,
  alt = "",
  size = 50,
  fallback = "label",
  fallbackSeed,
  imageFit = "cover",
  imagePadding = 0,
  bareImage = false,
  shape = "square",
  labelClassName,
  muteImage = false,
}: {
  label?: ReactNode;
  gradient?: string;
  src?: string;
  alt?: string;
  size?: number;
  fallback?: "label" | "default";
  fallbackSeed?: string;
  imageFit?: "cover" | "contain";
  imagePadding?: number;
  shape?: "square" | "circle";
  /** 无图回退字色。缺省沿用容器的白色。 */
  labelClassName?: string;
  /** 有图时叠半透明灰罩。无图回退不叠罩，由调用方换灰底灰字。 */
  muteImage?: boolean;
  /**
   * Skill-market icons already ship their own rounded background; with a
   * gradient tile behind them the corner-radius mismatch leaks the tile's blue
   * around the icon. When true, the gradient is dropped while an image shows
   * (the fallback letter/avatar still keeps the gradient).
   */
  bareImage?: boolean;
}) {
  const { src, broken, markBroken } = useAssetImageSrc(imageUrl);
  const [imageFailed, setImageFailed] = useState(false);
  const [imageReady, setImageReady] = useState(false);
  const [trackedSrc, setTrackedSrc] = useState(src);
  if (trackedSrc !== src) {
    setTrackedSrc(src);
    setImageFailed(false);
    setImageReady(false);
  }
  const canTryImage = Boolean(src && !broken && !imageFailed);
  const showImage = canTryImage && imageReady;

  const glyphText = fallback === "label" && typeof label === "string" ? label : undefined;
  const glyph = useGlyphInkShift(showImage ? undefined : glyphText);
  const fallbackNode = fallback === "default" ? (
    <MarbleAvatar seed={fallbackSeed || alt || "mobilework-avatar"} square className="absolute inset-0 size-full" />
  ) : glyphText ? (
    <span
      ref={glyph.ref}
      className="leading-none"
      style={glyph.shift === 0 ? undefined : { transform: `translateY(${glyph.shift}px)` }}
    >
      {glyphText}
    </span>
  ) : (
    label
  );

  return (
    <div
      className={cn(
        "relative flex shrink-0 items-center justify-center overflow-hidden text-[20px] font-semibold leading-none text-white",
        shape === "circle" ? "rounded-full" : "rounded-lg",
      )}
      style={{
        width: size,
        height: size,
        background: showImage && bareImage ? "transparent" : gradient || "var(--mw-gradient)",
      }}
    >
      {showImage ? null : (
        <span className={cn("flex size-full items-center justify-center leading-none", labelClassName)}>
          {fallbackNode}
        </span>
      )}
      {canTryImage && src ? (
        <img
          src={src}
          alt={imageReady ? alt : ""}
          className={cn(
            "absolute inset-0 size-full box-border object-center",
            imageFit === "contain" ? "object-contain" : "object-cover",
            !imageReady && "invisible",
          )}
          style={{ padding: imagePadding }}
          ref={(node) => {
            if (!node?.complete) return;
            if (node.naturalWidth > 0) {
              setImageReady(true);
              return;
            }
            setImageFailed(true);
            markBroken();
          }}
          onLoad={() => setImageReady(true)}
          onError={() => {
            setImageFailed(true);
            markBroken();
          }}
        />
      ) : null}
      {showImage && muteImage ? (
        <span aria-hidden className="pointer-events-none absolute inset-0 rounded-full bg-[var(--mw-gray-10)]/70" />
      ) : null}
    </div>
  );
}

/** 技能/工具卡片缺省头像：MasterGo 902:30882，圆形浅底。字由调用方按原逻辑传入。 */
export const MARKET_CARD_ICON_FALLBACK_BG = "rgba(131, 199, 252, 0.16)";
export const MARKET_CARD_ICON_FALLBACK_TEXT = "text-[#1C91FB]";
/** 已安装且关闭时的缺省头像：MasterGo 718:24752，Gray6 底 + Gray4 字。 */
export const MARKET_CARD_ICON_CLOSED_BG = "var(--mw-gray-6)";
export const MARKET_CARD_ICON_CLOSED_TEXT = "text-[var(--mw-gray-4)]";

export function MarketAssetAvatar({
  src,
  alt,
  label,
  size = 48,
  muted = false,
}: {
  src?: string;
  alt: string;
  label: ReactNode;
  size?: number;
  /** 已安装且关闭：缺省头像改灰底灰字；有图时只叠灰罩。 */
  muted?: boolean;
}) {
  return (
    <AvatarTile
      src={src}
      alt={alt}
      label={label}
      gradient={muted ? MARKET_CARD_ICON_CLOSED_BG : MARKET_CARD_ICON_FALLBACK_BG}
      labelClassName={muted ? MARKET_CARD_ICON_CLOSED_TEXT : MARKET_CARD_ICON_FALLBACK_TEXT}
      muteImage={muted}
      size={size}
      shape="circle"
      imageFit="contain"
      imagePadding={0}
      bareImage
    />
  );
}

/** Brand featured tag — 精选 (技能市场卡片，warning chip；关闭态 muted 对齐 Gray4)。 */
export function FeaturedTagChip({ children, muted = false }: { children: ReactNode; muted?: boolean }) {
  return (
    <span
      className={cn(
        "inline-flex h-6 shrink-0 items-center rounded px-2 text-[12px] leading-5",
        muted
          ? "bg-[var(--mw-gray-9)] text-[var(--mw-gray-4)]"
          : "bg-[var(--mw-notice-chip-bg)] text-[var(--mw-notice)]",
      )}
    >
      {children}
    </span>
  );
}

/** constructionType chip — 总部统建 / 省专公司 / 外部生态. */
export function ConstructionTypeChip({
  type,
  muted = false,
}: {
  type: SkillConstructionType;
  muted?: boolean;
}) {
  return (
    <span
      className={cn(
        "inline-flex h-6 shrink-0 items-center rounded px-2 text-[12px] leading-5",
        muted ? "bg-[var(--mw-gray-9)] text-[var(--mw-gray-4)]" : SKILL_CONSTRUCTION_TYPE_CLASS[type],
      )}
    >
      {t(SKILL_CONSTRUCTION_TYPE_I18N[type])}
    </span>
  );
}

/** Gray capability tag chip (容器 118750 等) — bg Gray9, text Gray3. */
export function TagChip({
  children,
  variant = "pill",
  className,
}: {
  children: ReactNode;
  variant?: "pill" | "soft";
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center bg-[var(--mw-gray-9)] text-[var(--mw-gray-3)]",
        variant === "soft"
          ? "rounded-[6px] px-3 py-1 text-[13px] leading-5"
          : "rounded-full px-2.5 py-1 text-[12px] leading-5",
        className,
      )}
    >
      {children}
    </span>
  );
}

export type StatusTone = "running" | "installed" | "error" | "reconnect";

const STATUS_STYLES: Record<StatusTone, { bg: string; fg: string; radius: string }> = {
  running: { bg: "#E6F2FF", fg: "var(--mw-brand)", radius: "rounded-full" },
  installed: { bg: "var(--mw-installed-badge-bg)", fg: "var(--mw-installed-badge-fg)", radius: "rounded-[5px]" },
  error: { bg: "var(--mw-error-surface)", fg: "var(--mw-error)", radius: "rounded-full" },
  reconnect: { bg: "rgba(246,144,61,0.1)", fg: "var(--mw-skill-accent-orange)", radius: "rounded-full" },
};

export function StatusBadge({ tone, children }: { tone: StatusTone; children: ReactNode }) {
  const s = STATUS_STYLES[tone];
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center whitespace-nowrap px-2.5 py-[3px] text-[12px] leading-[18px]",
        s.radius,
      )}
      style={{ background: s.bg, color: s.fg }}
    >
      {children}
    </span>
  );
}

/** Toggle switch — hi-fi uses success green when on (技能/插件 cards). */
export function WSToggle({
  checked,
  onChange,
  disabled,
  ariaLabel,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  ariaLabel?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative inline-flex h-5 w-8 shrink-0 items-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--mw-brand)] disabled:opacity-50",
        // 关闭态轨道对齐 MasterGo Gray5 #CAD0D6。
        checked ? "bg-[var(--mw-success-normal)]" : "bg-[var(--mw-gray-5)] dark:bg-[var(--mw-divider)]",
      )}
    >
      <span
        className={cn(
          "inline-block size-[15px] rounded-full bg-white shadow transition-transform",
          checked ? "translate-x-[14.5px]" : "translate-x-[2.5px]",
        )}
      />
    </button>
  );
}

export function CardGrid({
  children,
  columns = 3,
  className,
}: {
  children: ReactNode;
  columns?: 2 | 3 | 4;
  className?: string;
}) {
  const cols =
    columns === 4
      ? "grid-cols-2 md:grid-cols-3 xl:grid-cols-4"
      : columns === 2
        ? "grid-cols-1 lg:grid-cols-2"
        : "grid-cols-2 lg:grid-cols-3";
  return <div className={cn("grid gap-4", cols, className)} data-resource-card-grid>{children}</div>;
}



/** Small outline action button used on cards (显示 / 关闭 / 编辑 / 安装). */
export function CardButton({
  children,
  onClick,
  tone = "brand",
  disabled,
  compact,
  className,
  title,
}: {
  children: ReactNode;
  onClick?: () => void;
  tone?: "brand" | "muted" | "danger";
  disabled?: boolean;
  compact?: boolean;
  className?: string;
  title?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={cn(
        "flex items-center rounded-[4px] border bg-[var(--mw-surface)] transition-colors disabled:cursor-not-allowed disabled:opacity-50",
        compact
          ? "h-7 px-2.5 text-[12px] leading-5"
          : "h-8 px-4 text-[14px] leading-[22px]",
        tone === "brand" && "border-[var(--mw-brand)] text-[var(--mw-brand)] hover:bg-[var(--mw-brand-50)] disabled:hover:bg-[var(--mw-surface)]",
        tone === "muted" && "border-[var(--mw-gray-6)] text-[var(--mw-gray-2)] hover:bg-[var(--mw-hover)]",
        tone === "danger" && "border-red-6 bg-red-3/40 text-red-11 hover:bg-red-3 dark:bg-red-3/40 dark:hover:bg-red-3",
        className,
      )}
    >
      {children}
    </button>
  );
}

/** Solid brand button (召唤 / 新建专家). */
export function SolidButton({
  children,
  onClick,
  className,
}: {
  children: ReactNode;
  onClick?: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex h-[34px] items-center justify-center gap-2 rounded-[4px] bg-[var(--mw-brand)] px-[18px] text-[14px] leading-[22px] text-white transition-colors hover:bg-[var(--mw-brand-dark)]",
        className,
      )}
    >
      {children}
    </button>
  );
}

/** Outline brand button used in the page header (创建专家团). */
export function WorkspaceBackLink({
  onClick,
  children,
  className,
}: {
  onClick: () => void;
  children: ReactNode;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex h-9 w-fit items-center gap-1.5 text-[15px] leading-6 font-medium text-[var(--mw-gray-2)] transition hover:text-[var(--mw-brand)]",
        className,
      )}
    >
      <img src={`${WS_ICON_BASE}arrow.png`} alt="" className="size-4 object-contain" aria-hidden />
      {children}
    </button>
  );
}

/** 区块标题下横线（精选专家/专家团）。 */
export function CardSectionDivider({ children }: { children: ReactNode }) {
  return (
    <div className="mb-6 border-b border-[var(--mw-gray-7)] pb-2">
      {children}
    </div>
  );
}

export const OUTLINE_ACTION_BUTTON_CLASS =
  "flex h-10 items-center justify-center gap-2 rounded-[4px] border border-[var(--mw-brand)] bg-[var(--mw-surface)] px-3 text-[16px] leading-6 text-[var(--mw-brand)] transition-colors hover:bg-[var(--mw-brand-50)]";

export function OutlineButton({
  children,
  onClick,
}: {
  children: ReactNode;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={OUTLINE_ACTION_BUTTON_CLASS}
    >
      {children}
    </button>
  );
}

const CLAMP_CLASSES = {
  1: "line-clamp-1",
  2: "line-clamp-2",
  3: "line-clamp-3",
} as const;

type ClampLines = keyof typeof CLAMP_CLASSES;

const CLAMPED_TEXT_TOOLTIP_CLASS =
  "wrap-anywhere max-w-[340px] rounded-[6px] border-0 bg-[#303133] px-3 py-2 text-[14px] leading-[22px] font-normal text-white shadow-[0_4px_12px_rgba(0,0,0,0.12)] [&_.rotate-45]:bg-[#303133] [&_.rotate-45]:fill-[#303133]";

function measureClamped(el: HTMLElement, lines: ClampLines): boolean {
  const clampClass = CLAMP_CLASSES[lines];
  el.classList.remove(...Object.values(CLAMP_CLASSES));
  const fullHeight = el.scrollHeight;
  const fullWidth = el.scrollWidth;
  el.classList.add(clampClass);
  return fullHeight > el.clientHeight + 1 || fullWidth > el.clientWidth + 1;
}

/** Multi-line (or single-line) text that shows a tooltip when clamped/truncated. */
export function ClampedText({
  text,
  className,
  lines = 2,
  /** Use inside <button> — native title instead of floating tooltip. */
  nativeOnly = false,
}: {
  text: string;
  className?: string;
  lines?: ClampLines;
  nativeOnly?: boolean;
}) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [overflow, setOverflow] = useState(false);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      if (!ref.current) return;
      setOverflow(measureClamped(ref.current, lines));
    };
    measure();
    const ro = new ResizeObserver(() => requestAnimationFrame(measure));
    ro.observe(el);
    return () => ro.disconnect();
  }, [text, lines]);

  const clampClass = CLAMP_CLASSES[lines];
  const showHint = overflow && text.trim().length > 0;

  if (nativeOnly) {
    return (
      <p ref={ref} className={cn(clampClass, className)} title={showHint ? text : undefined}>
        {text}
      </p>
    );
  }

  return (
    <Tooltip disabled={!showHint}>
      <TooltipTrigger
        render={
          <p
            ref={ref}
            className={cn(clampClass, className, showHint && "cursor-default")}
          />
        }
      >
        {text}
      </TooltipTrigger>
      {showHint ? (
        <TooltipContent
          side="top"
          sideOffset={8}
          align="center"
          className={cn(
            "block w-max whitespace-normal text-left text-pretty",
            CLAMPED_TEXT_TOOLTIP_CLASS,
          )}
        >
          {text}
        </TooltipContent>
      ) : null}
    </Tooltip>
  );
}

/** White rounded panel that wraps a section's cards (容器 118734/118735). */
export function Panel({ children }: { children: ReactNode }) {
  return <div className="rounded-[10px] bg-[var(--mw-workspace-card)] p-6">{children}</div>;
}

/**
 * MasterGo `basic/loading-blue`：双圆环 path + conic 渐变，旋转呈现弧形 loading。
 * Path 取自组件 11:4731 / 矢量「爱丽丝蓝」；渐变方向对齐 paint_11:4737（from 90deg）。
 * 内容区用 32px（稿面 large 为 56，按观感略缩小）。
 */
const LOADING_BLUE_RING_MASK = `url("data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="1.5 1.5 13 13"><path fill-rule="evenodd" fill="#000" d="M8,12.5C10.485281,12.5,12.5,10.485281,12.5,8C12.5,5.5147185,10.485281,3.5,8,3.5C5.5147185,3.5,3.5,5.5147185,3.5,8C3.5,10.485281,5.5147185,12.5,8,12.5Z M8,14.5C11.58985,14.5,14.5,11.58985,14.5,8C14.5,4.4101491,11.58985,1.5,8,1.5C4.4101491,1.5,1.5,4.4101491,1.5,8C1.5,11.58985,4.4101491,14.5,8,14.5Z"/></svg>`,
)}")`;

function WorkspaceLoadingSpinner({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn("size-8 shrink-0 animate-spin", className)}
      style={{
        background:
          "conic-gradient(from 90deg at 50% 50%, rgba(24, 144, 255, 0) 0deg, var(--mw-brand) 360deg)",
        maskImage: LOADING_BLUE_RING_MASK,
        WebkitMaskImage: LOADING_BLUE_RING_MASK,
        maskSize: "100% 100%",
        WebkitMaskSize: "100% 100%",
        maskRepeat: "no-repeat",
        WebkitMaskRepeat: "no-repeat",
      }}
    />
  );
}

/**
 * 卡片底栏下载中的 24px 圆环进度条（MasterGo 1055:47514 组 119800）：
 * 灰轨 #EFF3F8 + 蓝渐变弧（236deg #1890FF→#18BAFF）。`progress` 为 0–1；
 * 未知总量时传 null，显示不确定弧（慢旋）——不是 loading-blue 整环转圈。
 */
export function WorkspaceDownloadProgressRing({
  progress,
  className,
}: {
  progress: number | null;
  className?: string;
}) {
  const gradId = useId().replace(/:/g, "");
  const size = 24;
  const stroke = 3;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const known = progress == null ? null : Math.min(1, Math.max(0, progress));
  const dashOffset = known == null ? circumference * 0.75 : circumference * (1 - known);
  return (
    <svg
      aria-hidden
      viewBox={`0 0 ${size} ${size}`}
      className={cn("size-6 shrink-0", known == null && "animate-spin", className)}
    >
      <defs>
        <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="18%" stopColor="#1890FF" />
          <stop offset="82%" stopColor="#18BAFF" />
        </linearGradient>
      </defs>
      <circle
        cx={size / 2}
        cy={size / 2}
        r={radius}
        fill="none"
        stroke="#EFF3F8"
        strokeWidth={stroke}
      />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={radius}
        fill="none"
        stroke={`url(#${gradId})`}
        strokeWidth={stroke}
        strokeLinecap="round"
        strokeDasharray={circumference}
        strokeDashoffset={dashOffset}
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
      />
    </svg>
  );
}

/** 专家工作区加载态：品牌蓝圆环 +「加载中...」文案（MasterGo 加载态）。 */
export function WorkspaceLoadingStatus({
  label = "加载中...",
  className,
}: {
  label?: string;
  className?: string;
}) {
  return (
    <div
      className={cn("flex items-center gap-4", className)}
      role="status"
      aria-live="polite"
      aria-label={label}
    >
      <WorkspaceLoadingSpinner />
      <span className="text-[16px] leading-6 text-[var(--mw-brand)]">{label}</span>
    </div>
  );
}

/**
 * Content-area loading for 专家 / 技能 / 工具 (MasterGo「专家-加载」19:9815).
 * Light: frosted overlay + spinner. Dark: spinner on the pane, no gray frost.
 */
export function WorkspacePanelLoading({ className }: { className?: string }) {
  return (
    <div
      className={cn(
        "relative flex min-h-[320px] flex-1 items-center justify-center overflow-hidden rounded-[10px]",
        className,
      )}
      role="status"
      aria-live="polite"
      aria-label="加载中..."
    >
      <div
        className="absolute inset-0 bg-[rgba(255,255,255,0.7)] backdrop-blur-[20px] dark:bg-transparent dark:backdrop-blur-none"
        aria-hidden
      />
      <div className="relative z-10">
        <WorkspaceLoadingStatus />
      </div>
    </div>
  );
}
