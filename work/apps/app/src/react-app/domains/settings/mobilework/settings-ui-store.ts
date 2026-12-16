import { create } from "zustand";

import { isMwSettingsSectionKey, type MwSettingsSectionKey } from "./sections";

/**
 * State-driven 设置 popup. 设置 is a dialog layered over the current page, NOT a
 * route — opening it only flips `open`, so the page underneath never unmounts,
 * navigates, or pushes history.
 */
type SettingsUiStore = {
  open: boolean;
  section: MwSettingsSectionKey;
  openSettings: (section?: MwSettingsSectionKey | string) => void;
  closeSettings: () => void;
  setSection: (section: MwSettingsSectionKey) => void;
};

export const useSettingsUiStore = create<SettingsUiStore>((set) => ({
  open: false,
  section: "account",
  openSettings: (section) =>
    set((state) => ({
      open: true,
      section:
        section !== undefined && isMwSettingsSectionKey(section)
          ? section
          : state.section,
    })),
  closeSettings: () => set({ open: false }),
  setSection: (section) => set({ section }),
}));
