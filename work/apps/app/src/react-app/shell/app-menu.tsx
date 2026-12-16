/** @jsxImportSource react */
import { useEffect, type ReactNode } from "react";

import { useUiStateStore } from "./ui-state-store";
import { useSettingsUiStore } from "../domains/settings/mobilework/settings-ui-store";

const NATIVE_MENU_OPEN_SETTINGS_EVENT = "openwork:native-menu:open-settings";
const NATIVE_MENU_TOGGLE_SIDEBAR_EVENT = "openwork:native-menu:toggle-sidebar";

export function AppMenuProvider({ children }: { children: ReactNode }) {
  const toggleSidebar = useUiStateStore((state) => state.toggleSidebar);
  const openSettings = useSettingsUiStore((state) => state.openSettings);

  useEffect(() => {
    // 设置 is a state-driven popup — flip the store so it layers over the
    // current page without navigating.
    const openSettingsPopup = () => openSettings("account");

    window.addEventListener(NATIVE_MENU_OPEN_SETTINGS_EVENT, openSettingsPopup);
    window.addEventListener(NATIVE_MENU_TOGGLE_SIDEBAR_EVENT, toggleSidebar);
    return () => {
      window.removeEventListener(NATIVE_MENU_OPEN_SETTINGS_EVENT, openSettingsPopup);
      window.removeEventListener(NATIVE_MENU_TOGGLE_SIDEBAR_EVENT, toggleSidebar);
    };
  }, [openSettings, toggleSidebar]);

  return <>{children}</>;
}
