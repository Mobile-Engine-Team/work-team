/** @jsxImportSource react */
import { useLocation, useNavigate } from "react-router-dom";
import {
  Bot,
  BookText,
  Boxes,
  CalendarClock,
  Cpu,
  LayoutDashboard,
  LogOut,
  Settings,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { BRAND_DEMO_AVATAR_SRC } from "./brand";
import { BrandMark } from "./brand-mark";
import { MODULE_ROUTES, type ModuleKey } from "./module-routes";
import { useAuth } from "../domains/auth/auth-provider";
import { useSettingsUiStore } from "../domains/settings/mobilework/settings-ui-store";
import { isKnowledgeCenterEnabled } from "../kernel/mock-flags";

type NavEntry = {
  key: ModuleKey;
  label: string;
  icon: LucideIcon;
  /** Path prefixes that should mark this entry active. */
  match: string[];
};

const NAV_ENTRIES: NavEntry[] = [
  { key: "tasks", label: "任务", icon: Bot, match: ["/session", "/workspace"] },
  // 技能 / 连接器 fold into 专家工作区 (/experts) — no standalone rail entries.
  { key: "experts", label: "专家", icon: Boxes, match: ["/experts"] },
  { key: "knowledge", label: "知识库", icon: BookText, match: ["/knowledge"] },
  { key: "automation", label: "定时任务", icon: CalendarClock, match: ["/automation"] },
  { key: "console", label: "管理者视图", icon: LayoutDashboard, match: ["/console"] },
];

// VITE_MOBILEWORK_KNOWLEDGE_ENABLED=0 时隐藏「知识库」入口（flag SSOT 见 mock-flags）。
const VISIBLE_NAV_ENTRIES: NavEntry[] = isKnowledgeCenterEnabled()
  ? NAV_ENTRIES
  : NAV_ENTRIES.filter((entry) => entry.key !== "knowledge");

const MODELS_ENTRY: NavEntry = {
  key: "models",
  label: "模型",
  icon: Cpu,
  match: ["/settings/ai"],
};

const SETTINGS_ENTRY: NavEntry = {
  key: "settings",
  label: "设置",
  icon: Settings,
  match: ["/settings"],
};

function isActive(pathname: string, entry: NavEntry): boolean {
  return entry.match.some((p) => pathname === p || pathname.startsWith(`${p}/`) || pathname.startsWith(p));
}

function NavButton({ entry }: { entry: NavEntry }) {
  const navigate = useNavigate();
  const location = useLocation();
  const openSettings = useSettingsUiStore((state) => state.openSettings);
  const active = isActive(location.pathname, entry);
  const Icon = entry.icon;
  const target = MODULE_ROUTES[entry.key];
  // 设置 / 模型 open the state-driven 设置 popup over the current page rather
  // than navigating: 设置 → 账户管理, 模型 → 模型 section.
  const settingsSection =
    entry.key === "settings" ? "account" : entry.key === "models" ? "models" : null;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={entry.label}
            aria-current={active ? "page" : undefined}
            onClick={() =>
              settingsSection ? openSettings(settingsSection) : navigate(target)
            }
            className={cn(
              "group flex w-full flex-col items-center gap-1 rounded-xl px-1 py-2 text-[10px] font-medium transition-colors titlebar-no-drag",
              active
                ? "bg-[#1890FF] text-white shadow-[0_4px_12px_rgba(24,144,255,0.3)]"
                : "text-dls-text-secondary hover:bg-dls-hover hover:text-dls-text-primary",
            )}
          >
            <Icon className="size-5" strokeWidth={active ? 2.4 : 2} />
            <span className="leading-tight">{entry.label}</span>
          </button>
        }
      />
      <TooltipContent side="right">{entry.label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * Account button at the bottom of the rail — visible on every module page.
 * Shows the current account and a logout action.
 */
function RailAccountButton() {
  const auth = useAuth();
  if (!auth.account) return null;
  const { displayName, role } = auth.account;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            type="button"
            aria-label="账号"
            title={`账号 · ${displayName}`}
            className="group flex w-full flex-col items-center gap-1 rounded-xl px-1 py-2 text-[10px] font-medium text-dls-text-secondary transition-colors titlebar-no-drag hover:bg-dls-hover hover:text-dls-text-primary"
          >
            <img
              src={BRAND_DEMO_AVATAR_SRC}
              alt={displayName}
              className="size-6 rounded-full object-cover"
            />
            <span className="leading-tight">账号</span>
          </button>
        }
      />
      <DropdownMenuContent side="right" align="end" className="w-48">
        <DropdownMenuGroup>
          <DropdownMenuLabel>
            {displayName}
            <span className="ml-1 text-[10px] font-normal text-dls-text-secondary">
              {role === "admin" ? "管理员" : "用户"}
            </span>
          </DropdownMenuLabel>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => void auth.logout()}>
          <LogOut className="size-4" />
          退出登录
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The MobileWork primary navigation rail — a thin vertical bar pinned to the
 * far left of every shell page, providing the six top-level modules plus
 * settings. Sits to the left of each module's own sidebar/content.
 */
export function PrimaryNav() {
  return (
    <nav className="flex h-full w-[68px] shrink-0 flex-col items-center gap-1 border-r border-dls-border bg-dls-sidebar px-2 py-3">
      <div className="mb-2 flex flex-col items-center gap-1.5 titlebar-no-drag">
        <BrandMark className="w-[52px] h-auto" />
      </div>
      <div className="flex w-full flex-1 flex-col gap-1">
        {VISIBLE_NAV_ENTRIES.map((entry) => (
          <NavButton key={entry.key} entry={entry} />
        ))}
      </div>
      <div className="flex w-full flex-col gap-1">
        <NavButton entry={MODELS_ENTRY} />
        <NavButton entry={SETTINGS_ENTRY} />
        <RailAccountButton />
      </div>
    </nav>
  );
}
