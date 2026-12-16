/** @jsxImportSource react */
import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import type { ComponentType } from "react";

import { cn } from "@/lib/utils";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useSidebar } from "@/components/ui/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { currentLocale, LOCALE_CHANGE_EVENT, t, type Language } from "@/i18n";
import { MODULE_ROUTES } from "./module-routes";
import { shouldCloseSidebarOverlayOnPathChange } from "./sidebar-controller";
import { isKnowledgeCenterEnabled } from "../kernel/mock-flags";
import {
  AutomationGlyph,
  ExpertTeamGlyph,
  KnowledgeCenterGlyph,
} from "../design-system/mw-glyphs";
import { QrCard, type WelcomeQr } from "../domains/session/surface/welcome-qr";

type NavIcon = ComponentType<{ className?: string }>;
type SidebarFunctionId =
  | "expert-workspace"
  | "automation"
  | "knowledge-center"
  | "deep-insight"
  | "finance-expert"
  | "photo-understanding";

type SidebarFunction = {
  id: SidebarFunctionId;
  labelKey: string;
  hintKey: string;
  icon: NavIcon;
  /** "route" (default) navigates to `route`; "qr" opens the QR dialog instead. */
  kind?: "route" | "qr";
  /** Target route for kind="route". */
  route?: string;
  /** Active-match prefix for kind="route". */
  match?: string;
  /** QR card content for kind="qr". */
  qr?: WelcomeQr;
};

/**
 * Persistent function-entry nav shown in AppSidebar — switches the top-level
 * MobileWork modules. Shared by the workbench and all feature-module routes
 * under the unified app shell.
 */
export const SIDEBAR_PRIMARY_FUNCTIONS: SidebarFunction[] = [
  {
    id: "expert-workspace",
    labelKey: "sidebar.nav.expert_workspace",
    hintKey: "sidebar.nav.expert_workspace_hint",
    icon: ExpertTeamGlyph,
    route: MODULE_ROUTES.experts,
    match: "/experts",
  },
  {
    id: "automation",
    labelKey: "sidebar.nav.automation",
    hintKey: "sidebar.nav.automation_hint",
    icon: AutomationGlyph,
    route: MODULE_ROUTES.automation,
    match: "/automation",
  },
  {
    id: "knowledge-center",
    labelKey: "sidebar.nav.knowledge_center",
    hintKey: "sidebar.nav.knowledge_center_hint",
    icon: KnowledgeCenterGlyph,
    route: MODULE_ROUTES.knowledge,
    match: "/knowledge",
  },
];

export const SIDEBAR_MORE_FUNCTIONS: SidebarFunction[] = [
  // 内嵌应用入口（前 2 个走 /embedded 内嵌页，拍照即懂弹二维码）。
  // 移除深洞察、金融专家、照片理解
//   {
//     id: "deep-insight",
//     labelKey: "sidebar.nav.deep_insight",
//     hintKey: "sidebar.nav.deep_insight_hint",
//     icon: Telescope,
//     route: embeddedRoute("deep-insight"),
//     match: embeddedRoute("deep-insight"),
//   },
//   {
//     id: "finance-expert",
//     labelKey: "sidebar.nav.finance_expert",
//     hintKey: "sidebar.nav.finance_expert_hint",
//     icon: Landmark,
//     route: embeddedRoute("finance-expert"),
//     match: embeddedRoute("finance-expert"),
//   },
//   {
//     id: "photo-understanding",
//     labelKey: "sidebar.nav.photo_understanding",
//     hintKey: "sidebar.nav.photo_understanding_hint",
//     icon: ScanLine,
//     kind: "qr",
//     qr: DEEPLENS_QR,
//   },
];

/** Back-compat export: the full ordered list (primary + more). */
export const SIDEBAR_FUNCTIONS: SidebarFunction[] = [
  ...SIDEBAR_PRIMARY_FUNCTIONS,
  ...SIDEBAR_MORE_FUNCTIONS,
];

// VITE_MOBILEWORK_KNOWLEDGE_ENABLED=0 时隐藏「知识中心」功能入口。
const HIDDEN_SIDEBAR_FUNCTION_IDS = isKnowledgeCenterEnabled() ? [] : ["knowledge-center"];
const RENDERED_SIDEBAR_FUNCTIONS: SidebarFunction[] = HIDDEN_SIDEBAR_FUNCTION_IDS.length
  ? SIDEBAR_FUNCTIONS.filter((entry) => !HIDDEN_SIDEBAR_FUNCTION_IDS.includes(entry.id))
  : SIDEBAR_FUNCTIONS;

function isFunctionActive(pathname: string, entry: SidebarFunction): boolean {
  if (!entry.match) return false;
  return pathname === entry.match || pathname.startsWith(`${entry.match}/`);
}

function FunctionNavButton({
  entry,
  active,
  locale,
  onOpenQr,
}: {
  entry: SidebarFunction;
  active: boolean;
  locale: Language;
  onOpenQr: (qr: WelcomeQr) => void;
}) {
  const navigate = useNavigate();
  const { overlayMode, setOverlayOpen } = useSidebar();
  const Icon = entry.icon;
  const label = t(entry.labelKey, locale);
  const hint = t(entry.hintKey, locale);
  const tip = `${label} - ${hint}`;

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            data-sidebar-function-id={entry.id}
            data-active={active || undefined}
            aria-current={active ? "page" : undefined}
            aria-label={`${label}: ${hint}`}
            onClick={() => {
              if (entry.kind === "qr" && entry.qr) {
                onOpenQr(entry.qr);
                return;
              }
              if (entry.route) {
                navigate(entry.route);
                if (overlayMode) setOverlayOpen(false);
              }
            }}
            className={cn(
              // 选中底比「新建任务」左右各宽 8（-mx-2 + calc 对称外扩）；icon/标题左缘、
              // 描述右缘仍落在新建任务左右框上（外层 px-4 列 + 内边距 8）。
              // 必须用 calc(100%+16px)，单用 w-full+-mx-2 右边会短一截。
              "flex h-[38px] w-[calc(100%+16px)] flex-none items-center justify-between gap-2 overflow-hidden rounded-[6px] -mx-2 px-2 text-[14px] leading-[22px] transition-colors",
              active
                ? "bg-[var(--mw-row-active-bg)] text-[var(--mw-brand)] dark:text-[var(--mw-sidebar-nav-title)]"
                : "text-[var(--mw-sidebar-nav-title)] hover:bg-[var(--mw-hover)] dark:hover:bg-transparent",
            )}
          >
            <span className="flex min-w-0 flex-1 items-center gap-2">
              <Icon className="size-4 shrink-0" />
              <span className="truncate font-normal">{label}</span>
            </span>
            <span className="ms-2 max-w-[45%] shrink-0 truncate text-right text-[12px] leading-5 text-[var(--mw-sidebar-nav-hint)] [font-family:var(--mw-font-family-cn)]">
              {hint}
            </span>
          </button>
        }
      />
      {/* MasterGo hover tip — same chrome tip as sidebar brand bar. */}
      <TooltipContent side="bottom" sideOffset={6} showArrow>
        {tip}
      </TooltipContent>
    </Tooltip>
  );
}

export function ModuleFunctionNav() {
  const location = useLocation();
  const { overlayMode, setOverlayOpen } = useSidebar();
  const previousPathname = useRef(location.pathname);
  const [activeLocale, setActiveLocale] = useState<Language>(currentLocale);
  // 嵌入应用页与普通页面共用同一份功能模块（不再按 isEmbeddedAppPath 精简，
  // 2026-10-16 产品口径：嵌入页也展示全部模块入口）。
  const renderedFunctions = RENDERED_SIDEBAR_FUNCTIONS;
  const activeFunctionId = RENDERED_SIDEBAR_FUNCTIONS.find((entry) =>
    isFunctionActive(location.pathname, entry)
  )?.id ?? null;
  const [qr, setQr] = useState<WelcomeQr | null>(null);

  useEffect(() => {
    const syncLocale = () => setActiveLocale(currentLocale());
    window.addEventListener(LOCALE_CHANGE_EVENT, syncLocale);
    return () => window.removeEventListener(LOCALE_CHANGE_EVENT, syncLocale);
  }, []);

  useEffect(() => {
    const pathname = location.pathname;
    const shouldClose = shouldCloseSidebarOverlayOnPathChange(
      previousPathname.current,
      pathname,
      overlayMode,
    );
    previousPathname.current = pathname;
    if (shouldClose) setOverlayOpen(false);
  }, [location.pathname, overlayMode, setOverlayOpen]);

  return (
    <div
      data-testid="module-function-nav"
      className="flex-none overflow-hidden px-4 pb-2"
    >
      {/* 第二步只圈「专家工作区」；第三步只圈「定时任务」。 */}
      {renderedFunctions.map((entry) => {
        const guideAttr =
          entry.id === "expert-workspace"
            ? "capability"
            : entry.id === "automation"
              ? "schedule"
              : undefined;
        const button = (
          <FunctionNavButton
            entry={entry}
            active={entry.id === activeFunctionId}
            locale={activeLocale}
            onOpenQr={setQr}
          />
        );
        if (guideAttr) {
          return (
            <div key={entry.id} data-home-guide={guideAttr}>
              {button}
            </div>
          );
        }
        return <div key={entry.id}>{button}</div>;
      })}

      <Dialog
        open={qr !== null}
        onOpenChange={(open, eventDetails) => {
          // 外部焦点抢占（如跨域 iframe 抢焦点）会触发 focus-out 关闭，导致弹窗
          // 一闪而过；忽略它，仅响应 Esc / 遮罩点击 / 关闭按钮。
          if (!open && eventDetails.reason === "focus-out") return;
          if (!open) setQr(null);
        }}
      >
        <DialogContent className="w-fit max-w-none border-none bg-transparent p-0 shadow-none">
          <DialogTitle className="sr-only">{qr?.title ?? t("sidebar.nav.qr_code", activeLocale)}</DialogTitle>
          {qr ? <QrCard qr={qr} /> : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
