/** @jsxImportSource react */
import { useState } from "react";
import {
  ChevronRight,
  LogOut,
  RefreshCw,
  Settings,
} from "lucide-react";

import { isElectronRuntime } from "@/app/utils";
import { t } from "../../../../i18n";
import {
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { toast } from "@/components/ui/sonner";
import { AccountAvatar } from "@/react-app/design-system/account-avatar";
import { AccountLogoutConfirmDialog } from "@/react-app/domains/settings/mobilework/components/account-logout-confirm";
import { useAccountAvatar } from "@/react-app/domains/settings/mobilework/account-avatar-store";
import { useSettingsUiStore } from "@/react-app/domains/settings/mobilework/settings-ui-store";
import {
  MwHelpNavIcon,
} from "@/react-app/domains/settings/mobilework/nav-icons";
import { AccountUsageBalanceMenuItem } from "@/react-app/domains/settings/mobilework/account-usage-balance-menu-item";
import { useAccountUsageBalance } from "@/react-app/domains/settings/mobilework/use-account-usage-balance";
import { runManualUpdateCheck } from "@/react-app/shell/auto-update-check";
import { useAuth } from "../../auth/auth-provider";
import { openAdminExternal } from "../../auth/mobilework-client";
import { COMPOSER_DROPDOWN_PANEL_CHROME } from "@/react-app/design-system/composer-dropdown-chrome";
import { cn } from "@/lib/utils";
import { visibleDigitalEmployeeDid } from "./trusted-digital-twin";
import { TrustedDigitalTwinBadge } from "./trusted-digital-twin-badge";

/** 菜单行：浅色 --mw-hover；深色对齐搜索任务列表 --mw-divider（勿用品牌浅蓝底）。 */
const accountMenuItemClass =
  "gap-2 rounded-lg px-4 py-1.5 text-[14px] font-normal leading-[22px] text-[var(--mw-gray-1)] [&_svg]:text-[var(--mw-gray-2)] hover:bg-[var(--mw-hover)] focus:bg-[var(--mw-hover)] data-highlighted:bg-[var(--mw-hover)] dark:hover:bg-[var(--mw-dropdown-row-hover)] dark:focus:bg-[var(--mw-dropdown-row-hover)] dark:data-highlighted:bg-[var(--mw-dropdown-row-hover)]";

/** 已登录头像字：优先 displayName 首字，否则 username；与设置页账户卡同源。 */
function accountAvatarGlyph(displayName: string, username: string): string {
  const fromDisplay = Array.from(displayName.trim())[0];
  if (fromDisplay) return fromDisplay;
  const fromUser = Array.from(username.trim())[0];
  if (fromUser) return fromUser;
  return "?";
}

/** Current MobileWork account row + switch/logout menu in the sidebar footer. */
export function AccountFooterItem() {
  const auth = useAuth();
  const openSettings = useSettingsUiStore((state) => state.openSettings);
  // 换过头像就取自定义头像，否则回退首字圆签（设置页账户卡同一份，MasterGo 940:40034 / 1220:48160）。
  const avatarSrc = useAccountAvatar(auth.account?.id);
  const [menuOpen, setMenuOpen] = useState(false);
  // 登出确认弹窗（与设置页账户卡同源）：菜单项只负责打开，确认后先中止会话再登出。
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);
  const { balance, total, loading, refetch } = useAccountUsageBalance(menuOpen);
  if (!auth.account) return null;
  const { displayName, username, role, digitalEmployeeDid } = auth.account;
  const avatarGlyph = accountAvatarGlyph(displayName, username);
  const trustedDid = visibleDigitalEmployeeDid(digitalEmployeeDid);
  return (
    <SidebarMenuItem className="flex items-center gap-1">
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger
          render={
            <SidebarMenuButton
              className={cn(
                "h-9 min-h-9 min-w-0 flex-1 gap-3 overflow-visible rounded-lg px-0 hover:!bg-transparent mac:hover:!bg-transparent data-open:hover:!bg-transparent active:!bg-transparent mac:active:!bg-transparent dark:hover:!bg-transparent dark:active:!bg-transparent dark:mac:hover:!bg-transparent dark:mac:active:!bg-transparent",
                menuOpen && "dark:!bg-[var(--mw-settings-nav-active)]",
              )}
            >
              {/* MasterGo 627:31810 底部账户：头像 32、字号 14/22。 */}
              <AccountAvatar src={avatarSrc} size={32} glyph={avatarGlyph} tone="brand" />
              <span
                className={cn(
                  "truncate text-[14px] leading-[22px] text-[var(--mw-gray-1)] dark:text-dls-text",
                  menuOpen && "dark:text-[var(--mw-brand)]",
                )}
              >
                {displayName}
              </span>
            </SidebarMenuButton>
          }
        />
        <DropdownMenuContent
          align="start"
          side="top"
          className={cn(
            // 边框见 COMPOSER_DROPDOWN_PANEL_CHROME；深色底 --mw-dropdown-surface（#444548）。
            "w-65 rounded-lg bg-white p-0 py-3 text-[var(--mw-gray-1)] ring-0 before:hidden",
            COMPOSER_DROPDOWN_PANEL_CHROME,
            "dark:bg-[var(--mw-dropdown-surface)] dark:text-dls-text",
            "**:data-[slot$=-item]:focus:bg-[var(--mw-hover)] **:data-[slot$=-item]:data-highlighted:bg-[var(--mw-hover)]",
            "**:data-[slot$=-item]:dark:focus:bg-[var(--mw-dropdown-row-hover)] **:data-[slot$=-item]:dark:data-highlighted:bg-[var(--mw-dropdown-row-hover)]",
            // 菜单项可点击：手型光标（覆盖 DropdownMenuItem 基类的 cursor-default）
            "**:data-[slot$=-item]:cursor-pointer",
            // 内部分隔线：浅 #F1F2F3 / 深 #444548（--mw-divider）
            "**:data-[slot$=-separator]:bg-[var(--mw-divider)]",
            // DID hover card (MasterGo 7:4206) overlays the menu below the pill.
            "overflow-visible",
          )}
        >
          <div className="relative z-20 flex items-center gap-2 px-4 py-2.5">
            <AccountAvatar src={avatarSrc} size={32} glyph={avatarGlyph} tone="brand" />
            <div className="flex min-w-0 flex-col gap-1">
              <span className="truncate text-[14px] leading-[22px] font-semibold text-[var(--mw-gray-1)]">
                {displayName}
              </span>
              {trustedDid ? <TrustedDigitalTwinBadge did={trustedDid} /> : null}
            </div>
          </div>
          <DropdownMenuSeparator className="mx-4 my-1 bg-[var(--mw-divider)]" />
          <AccountUsageBalanceMenuItem balance={balance} total={total} loading={loading} onRefresh={refetch} />
          {role === "admin" ? (
            <DropdownMenuItem
              className={accountMenuItemClass}
              onClick={() =>
                void openAdminExternal().catch(() => {
                  toast.error(t("mw_settings.common.open_link_failed"));
                })
              }
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                xmlnsXlink="http://www.w3.org/1999/xlink"
                fill="none"
                version="1.1"
                width="16"
                height="16"
                viewBox="0 0 16 16"
                className="size-4"
              >
                <defs>
                  <clipPath id="master_svg0_947_20713">
                    <rect x="0" y="0" width="16" height="16" rx="0" />
                  </clipPath>
                </defs>
                <g clipPath="url(#master_svg0_947_20713)">
                  <path
                    d="M2.488006591796875,10.94384385L5.576006891796875,10.94384385L5.576006891796875,11.69584365L2.488006591796875,11.69584365L2.488006591796875,10.94384385ZM6.416006591796875,6.43184395L9.504006391796874,6.43184395L9.504006391796874,7.18384365L6.416006591796875,7.18384365L6.416006591796875,6.43184395ZM10.448006591796876,9.39984325L13.536006591796875,9.39984325L13.536006591796875,10.15184305L10.448006591796876,10.15184305L10.448006591796876,9.39984325ZM3.704006691796875,2.83984375L4.456006491796875,2.83984375L4.456006491796875,10.367843650000001L3.704006691796875,10.367843650000001L3.704006691796875,2.83984375ZM11.600007091796876,2.83984375L12.352006891796876,2.83984375L12.352006891796876,8.79984375L11.600007091796876,8.79984375L11.600007091796876,2.83984375Z"
                    fill="currentColor"
                    fillOpacity="1"
                  />
                  <path
                    d="M7.632010009765625,7.095921975L8.384009809765626,7.095921975L8.384009809765626,13.151921875L7.632010009765625,13.151921875L7.632010009765625,7.095921975ZM3.704010009765625,11.599922175L4.456009869765625,11.599922175L4.456009869765625,13.143921875L3.704010009765625,13.143921875L3.704010009765625,11.599922175ZM7.632010009765625,2.919921875L8.384009809765626,2.919921875L8.384009809765626,5.919921875L7.632010009765625,5.919921875L7.632010009765625,2.919921875ZM11.640010309765625,10.015921575L12.392009709765626,10.015921575L12.392009709765626,13.111920875L11.640010309765625,13.111920875L11.640010309765625,10.015921575Z"
                    fill="currentColor"
                    fillOpacity="1"
                  />
                </g>
              </svg>
              {t("sidebar.admin_console")}
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem className={accountMenuItemClass} onClick={() => openSettings("account")}>
            <Settings className="size-4" />
            {t("status.settings")}
          </DropdownMenuItem>
          <DropdownMenuItem className={accountMenuItemClass} onClick={() => openSettings("help")}>
            <MwHelpNavIcon className="size-4 shrink-0" />
            {t("mw_settings.nav.help")}
          </DropdownMenuItem>
          {/* 检查更新入口（高保真顺序：帮助与反馈之后、登出之前）。
              仅桌面运行时可用（web 无更新链路）。 */}
          {isElectronRuntime() ? (
            <DropdownMenuItem className={accountMenuItemClass} onClick={() => void runManualUpdateCheck()}>
              <RefreshCw className="size-4 shrink-0" strokeWidth={1.75} />
              {t("mw_settings.software.check_updates")}
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuSeparator className="mx-4 my-1 bg-[var(--mw-divider)]" />
          <DropdownMenuItem
            className={cn(
              accountMenuItemClass,
              // MasterGo 登出：Color/error/normal → --mw-error。
              // 基类 not-data-[variant=destructive]:focus:**:text-accent-foreground
              // 编译为 `:focus * { color }`，会直接写到 Lucide <path> 上（currentColor
              // 取 path 自身 color，不再继承 svg）。只覆盖 [&_svg] 无效；必须用 **
              // 打到所有后代，并用 ! 压过基类多出来的 :not([data-variant]) 特异性。
              // DevTools 开着时窗口失焦、:focus 不生效，所以看起来像「一开调试就正常」。
              "text-[var(--mw-error)] [&_svg]:text-[var(--mw-error)] **:text-[var(--mw-error)]",
              "hover:bg-[var(--mw-error-surface)] focus:bg-[var(--mw-error-surface)] data-highlighted:bg-[var(--mw-error-surface)]",
              "focus:text-[var(--mw-error)] data-highlighted:text-[var(--mw-error)]",
              "focus:**:text-[var(--mw-error)]! data-highlighted:**:text-[var(--mw-error)]!",
            )}
            onClick={() => setLogoutConfirmOpen(true)}
          >
            <LogOut className="size-4" />
            {t("sidebar.account_logout")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AccountLogoutConfirmDialog
        open={logoutConfirmOpen}
        onOpenChange={setLogoutConfirmOpen}
      />
      <button
        type="button"
        aria-label={displayName}
        onClick={() => setMenuOpen(true)}
        className="flex size-8 shrink-0 items-center justify-center rounded-lg text-[var(--mw-gray-3)] transition-colors titlebar-no-drag hover:bg-[var(--mw-brand-bg)] hover:text-[var(--mw-gray-2)] dark:text-dls-secondary dark:hover:text-dls-text"
      >
        <ChevronRight className="size-4" />
      </button>
    </SidebarMenuItem>
  );
}
