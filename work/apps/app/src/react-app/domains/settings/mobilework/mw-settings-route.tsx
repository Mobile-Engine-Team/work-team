/** @jsxImportSource react */
import { useEffect, useState } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { X } from "lucide-react";

import { cn } from "@/lib/utils";
import { currentLocale, LOCALE_CHANGE_EVENT, t } from "@/i18n";
import { Dialog, DialogOverlay, DialogPortal } from "@/components/ui/dialog";
import {
  getMwSettingsSections,
  resolveMwSettingsSectionFromLegacyPath,
  type MwSettingsSectionKey,
} from "./sections";
import { useSettingsUiStore } from "./settings-ui-store";
import { useConversationMemoryAutogen } from "./lib/use-conversation-memory-autogen";
import { onDesktopWindowCloseRequested, respondToDesktopWindowClose } from "@/app/lib/desktop";
import { MwConfirmDialog } from "./components/mw-confirm-dialog";
import { AccountPage } from "./pages/account";
import { SystemPage } from "./pages/system";
import { MemoryPage } from "./pages/memory";
import { ModelsPage } from "./pages/models";
import { PersonalizationPage } from "./pages/personalization";
import { SecurityPage } from "./pages/security";
import { SoftwarePage } from "./pages/software";
import { HelpPage } from "./pages/help";

// 改版后 7 个分区（PRD §2）。upgrade/usage/agent/authorization/data 已从导航
// 裁掉；其页面组件仍保留在树内（评审 R1），只是不再挂载到设置弹窗。
const PAGES: Record<MwSettingsSectionKey, () => React.JSX.Element> = {
  account: AccountPage,
  system: SystemPage,
  memory: MemoryPage,
  models: ModelsPage,
  personalization: PersonalizationPage,
  security: SecurityPage,
  software: SoftwarePage,
  help: HelpPage,
};

/**
 * State-driven 设置 popup. Mounted once globally in AppRoot; opening 设置 only
 * flips `useSettingsUiStore().open`, so it never navigates, pushes history, or
 * unmounts the page underneath — it behaves exactly like the 「添加工作区」dialog
 * (a Base-UI Dialog layered over the current page). The dialog content renders
 * only while `open` (Base-UI unmounts the portal when closed).
 */
export function MwSettingsModal() {
  return (
    <>
      {/* 「对话记忆」自动生成钩子:全局挂载一次(会话结束触发,开关开启时增量更新)。 */}
      <ConversationMemoryAutogenMount />
      <WindowCloseGuard />
      <MwSettingsDialog />
    </>
  );
}

function WindowCloseGuard() {
  const [open, setOpen] = useState(false);
  useEffect(() => onDesktopWindowCloseRequested(() => setOpen(true)), []);

  const respond = (confirmed: boolean) => {
    setOpen(false);
    respondToDesktopWindowClose(confirmed);
  };

  return (
    <MwConfirmDialog
      nested={false}
      open={open}
      onOpenChange={(next) => {
        if (!next) respond(false);
      }}
      title={t("mw_settings.system.quit_running_title")}
      description={t("mw_settings.system.quit_running_description")}
      confirmLabel={t("mw_settings.system.quit_anyway")}
      tone="danger"
      showClose
      onConfirm={() => respond(true)}
    />
  );
}

/** 无 UI 挂载点:运行对话记忆自动生成钩子。 */
function ConversationMemoryAutogenMount() {
  useConversationMemoryAutogen();
  return null;
}

function MwSettingsDialog() {
  const [, setActiveLocale] = useState(currentLocale);
  const open = useSettingsUiStore((state) => state.open);
  const closeSettings = useSettingsUiStore((state) => state.closeSettings);
  const section = useSettingsUiStore((state) => state.section);
  const setSection = useSettingsUiStore((state) => state.setSection);
  const Page = PAGES[section];

  useEffect(() => {
    const syncLocale = () => setActiveLocale(currentLocale());
    window.addEventListener(LOCALE_CHANGE_EVENT, syncLocale);
    return () => window.removeEventListener(LOCALE_CHANGE_EVENT, syncLocale);
  }, []);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // Base-UI reports Esc / outside-click as open → false. Mirror it into
        // the store so every entry point stays in sync.
        if (!next) closeSettings();
      }}
    >
      <DialogPortal>
        {/* 毛玻璃遮罩 (中移信息设计规范). */}
        <DialogOverlay className="bg-[var(--mw-settings-overlay)] backdrop-blur-md backdrop-saturate-150" />
        {/* MasterGo 627:27150：窗口 830×680（本页按需求改为 850）；左底到 172、菜单左右各 16；右内容 630@x=196；中间空隙 24。内容超出时右栏出滚动条。 */}
        <DialogPrimitive.Popup
          aria-label={t("mw_settings.title")}
          className="fixed start-1/2 top-1/2 z-50 h-[680px] max-h-[calc(100%-2rem)] w-[calc(100%-2rem)] max-w-[850px] -translate-x-1/2 -translate-y-1/2 rtl:translate-x-1/2 overflow-hidden rounded-[8px] border border-[var(--mw-gray-6)] bg-[var(--mw-dialog-surface)] shadow-[var(--mw-account-dialog-shadow)] outline-none"
        >
          {/* 左底仅铺到分割线（172），172→196 露出 dialog-surface，形成左右 24px 间隔。 */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 left-0 w-[172px] bg-[var(--mw-settings-nav-surface)]"
          />

          {/* Global header spans the full dialog; the split layout starts below it. */}
          <header className="absolute inset-x-6 top-6 z-10 flex h-7 items-center justify-between">
            <h2 className="text-[20px] font-medium leading-7 text-[var(--mw-gray-1)]">
              {t("mw_settings.title")}
            </h2>
            <DialogPrimitive.Close
              aria-label={t("mw_settings.close")}
              className="flex size-6 items-center justify-center rounded-[4px] text-[var(--mw-gray-3)] transition-colors hover:bg-[var(--mw-hover)] hover:text-[var(--mw-gray-1)]"
            >
              <X size={17} strokeWidth={1.5} />
            </DialogPrimitive.Close>
          </header>

          {/* Left nav: 栏左右各 16 不贴分割线；条目内边距 MasterGo padding:6px 12px（左右同为 12）、gap 8。 */}
          <nav className="absolute bottom-0 left-0 top-[76px] z-[1] flex w-[172px] flex-col items-stretch gap-3 px-4">
            {getMwSettingsSections().map((entry) => {
              const Icon = entry.icon;
              const isActive = entry.key === section;
              return (
                <button
                  key={entry.key}
                  type="button"
                  onClick={() => setSection(entry.key)}
                  className={cn(
                    // MasterGo 534:25882 / 627:27157：选中底 + 品牌蓝字；条目 padding 6×12、icon-text gap 8。
                    "flex h-9 w-full items-center gap-2 rounded-[4px] px-3 py-1.5 text-left text-[14px] leading-6 transition-colors",
                    isActive
                      ? "bg-[var(--mw-settings-nav-active)] font-medium text-[var(--mw-brand)]"
                      : "text-[var(--mw-gray-2)]",
                  )}
                >
                  <Icon className="size-4 shrink-0" strokeWidth={1.75} />
                  <span className="truncate">{entry.label}</span>
                </button>
              );
            })}
          </nav>

          {/* 浅色 Gray7 虚线 x=172；其后 24px（dialog-surface）再进右栏；深色靠色块分层，不画虚线。 */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-[76px] bottom-0 left-[172px] w-0 border-l border-dashed border-[var(--mw-gray-7)] dark:hidden"
          />

          {/* Right pane：容器 120333 x=196 / 宽 630；右内边距 24 → 贴窗右缘。 */}
          <main className="absolute bottom-0 left-[196px] right-0 top-[62px] overflow-hidden">
            {/* .mw-settings-pane-scroll：内嵌弹窗打开时由 data-nested-dialog-open 冻结滚动（见 index.css）。 */}
            <div className="mw-settings-pane-scroll h-full overflow-x-hidden overflow-y-auto pb-6 pr-6">
              <Page />
            </div>
          </main>
        </DialogPrimitive.Popup>
      </DialogPortal>
    </Dialog>
  );
}

/**
 * Deep-link shim for `/settings/*`, `/settings/mw/*`, and
 * `/workspace/:id/settings/*`. 设置 is a popup, not a page route — this opens
 * the modal at the mapped hi-fi section and returns to /session underneath.
 */
export function MwSettingsDeepLink() {
  const location = useLocation();
  const openSettings = useSettingsUiStore((state) => state.openSettings);
  useEffect(() => {
    openSettings(resolveMwSettingsSectionFromLegacyPath(location.pathname));
  }, [location.pathname, openSettings]);
  return <Navigate to="/session" replace />;
}
