/** @jsxImportSource react */
import { useEffect, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import {
  BarChart3,
  Bot,
  ChevronRight,
  CornerUpLeft,
  Download,
  Gauge,
  LayoutDashboard,
  LogOut,
  Settings,
  Users,
  type LucideIcon,
} from "lucide-react";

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
import { BRAND_DEMO_AVATAR_SRC, PRODUCT_NAME } from "../../shell/brand";
import { isMockUiEnabled } from "../../kernel/mock-flags";
import { useStartupRouteWithoutTaskIndex } from "../../shell/app-startup-controller";
import { useAuth } from "../auth/auth-provider";
import { useSettingsUiStore } from "../settings/mobilework/settings-ui-store";
import { MwHelpNavIcon } from "../settings/mobilework/nav-icons";
import { AccountUsageBalanceMenuItem } from "../settings/mobilework/account-usage-balance-menu-item";
import { useAccountUsageBalance } from "../settings/mobilework/use-account-usage-balance";
import { t } from "@/i18n";

export type ConsoleNavKey = "cc-overview" | "cc-usage" | "cc-staff" | "overview" | "agents" | "export";

type NavEntry = {
  key: ConsoleNavKey;
  label: string;
  icon: LucideIcon;
};

const NAV: NavEntry[] = [
  { key: "cc-overview", label: "总览", icon: Gauge },
  { key: "cc-usage", label: "用量", icon: BarChart3 },
  { key: "cc-staff", label: "员工", icon: Users },
  { key: "overview", label: "运营概览", icon: LayoutDashboard },
  { key: "agents", label: "智能体明细", icon: Bot },
  { key: "export", label: "趋势与导出", icon: Download },
];

function ConsoleNavButton({
  entry,
  active,
  onSelect,
}: {
  entry: NavEntry;
  active: boolean;
  onSelect: (key: ConsoleNavKey) => void;
}) {
  const Icon = entry.icon;
  return (
    <button
      type="button"
      onClick={() => onSelect(entry.key)}
      className={cn(
        "flex w-full items-center gap-2.5 rounded-lg px-3 py-3 text-[15px] transition-colors",
        active
          ? "bg-[#E5F3FF] text-[#1890FF]"
          : "text-[#4E5969] dark:text-dls-secondary hover:bg-[#F7F8FA] dark:hover:bg-dls-hover hover:text-[#121314] dark:hover:text-dls-text",
      )}
    >
      <Icon className="size-5 shrink-0" strokeWidth={active ? 2 : 1.8} />
      <span className="truncate font-medium">{entry.label}</span>
    </button>
  );
}

function ConsoleAccountFooter() {
  const auth = useAuth();
  const openSettings = useSettingsUiStore((state) => state.openSettings);
  const [menuOpen, setMenuOpen] = useState(false);
  const { balance, total, loading, refetch } = useAccountUsageBalance(menuOpen);
  if (!auth.account) return null;
  const { displayName, role } = auth.account;

  return (
    <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
      <DropdownMenuTrigger
        render={
          <button
            type="button"
            className="flex h-11 w-full items-center gap-2.5 rounded-lg px-3 text-left transition-colors hover:bg-[#F7F8FA] dark:hover:bg-dls-hover"
          >
            <img
              src={BRAND_DEMO_AVATAR_SRC}
              alt={displayName}
              className="size-7 shrink-0 rounded-full object-cover"
            />
            <span className="truncate text-[14px] text-[#121314] dark:text-dls-text">{displayName}</span>
            <ChevronRight className="ml-auto size-4 shrink-0 text-[#383C40]" />
          </button>
        }
      />
      <DropdownMenuContent align="start" side="top" className="w-64">
        <DropdownMenuItem disabled className="opacity-100">
          <span className="truncate font-medium">{displayName}</span>
          <span className="ml-auto text-[10px] text-dls-text-secondary">
            {role === "admin" ? "管理员" : "用户"}
          </span>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <AccountUsageBalanceMenuItem balance={balance} total={total} loading={loading} onRefresh={refetch} />
        <DropdownMenuItem onClick={() => openSettings("account")}>
          <Settings className="size-4" />
          设置
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => openSettings("help")}>
          <MwHelpNavIcon className="size-4 shrink-0" />
          {t("mw_settings.nav.help")}
        </DropdownMenuItem>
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
 * 管理者视图 shell — original full-width top bar + light workbench-style sidebar.
 */
export function ConsoleShell({
  active,
  onSelect,
  children,
}: {
  active: ConsoleNavKey;
  onSelect: (key: ConsoleNavKey) => void;
  children: ReactNode;
}) {
  const navigate = useNavigate();
  const auth = useAuth();
  useStartupRouteWithoutTaskIndex();
  const avatarChar = auth.account?.displayName?.[0] ?? "管";


  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-[#F0F2F5]">
      <header className="flex h-[60px] shrink-0 items-center justify-between border-b border-[#E5E6EB] dark:border-dls-border bg-white dark:bg-dls-surface px-5 shadow-[0_1px_4px_rgba(0,0,0,0.04)]">
        <div className="flex items-center gap-2.5">
          <div
            className="flex size-8 items-center justify-center rounded-lg text-sm font-bold text-white"
            style={{ background: "linear-gradient(135deg, #0052D9, #1890FF)" }}
          >
            M
          </div>
          <span className="text-[15px] font-semibold text-[#1D2129] dark:text-dls-text">{PRODUCT_NAME} 管理控制台</span>
        </div>
        <div className="flex items-center gap-3 text-[#86909C] dark:text-dls-secondary">
          {/* 通知/帮助为装饰性图标（无功能），仅 mock 开关开启时显示。 */}
          {isMockUiEnabled() ? (
            <>
              <span title="通知" className="cursor-pointer text-base">
                🔔
              </span>
              <span title="帮助" className="cursor-pointer text-base">
                ❓
              </span>
            </>
          ) : null}
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <button
                  type="button"
                  title="账号"
                  className="flex size-8 items-center justify-center rounded-full bg-[#36B37E] text-sm text-white"
                >
                  {avatarChar}
                </button>
              }
            />
            <DropdownMenuContent align="end" className="w-48">
              <DropdownMenuGroup>
                <DropdownMenuLabel>
                  {auth.account?.displayName ?? "管理员"}
                  <span className="ml-1 text-[10px] font-normal text-dls-text-secondary">
                    {auth.account?.role === "admin" ? "管理员" : "用户"}
                  </span>
                </DropdownMenuLabel>
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => navigate("/session")}>
                <CornerUpLeft className="size-4" />
                返回工作台
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => void auth.logout()}>
                <LogOut className="size-4" />
                退出登录
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        <aside className="mw-console-sidebar flex w-[260px] shrink-0 flex-col border-r border-[var(--mw-gray-7)]">
          <nav className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-3 py-4">
            {NAV.map((entry) => (
              <ConsoleNavButton
                key={entry.key}
                entry={entry}
                active={entry.key === active}
                onSelect={onSelect}
              />
            ))}
          </nav>

          <div className="shrink-0 px-3 pb-4">
            <div className="mx-0 my-3 h-px bg-[var(--mw-divider)]" />
            <button
              type="button"
              onClick={() => navigate("/session")}
              className="flex w-full items-center gap-2.5 rounded-lg px-3 py-3 text-[15px] font-medium text-[#4E5969] dark:text-dls-secondary transition-colors hover:bg-[#F7F8FA] dark:hover:bg-dls-hover hover:text-[#121314] dark:hover:text-dls-text"
            >
              <CornerUpLeft className="size-5 shrink-0" strokeWidth={1.8} />
              返回工作台
            </button>
            <ConsoleAccountFooter />
          </div>
        </aside>

        <main className="min-h-0 min-w-0 flex-1 overflow-auto">{children}</main>
      </div>
    </div>
  );
}
