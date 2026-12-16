/**
 * MobileWork settings hi-fi IA (中移信息设计规范「设置」hi-fi boards).
 * The unified settings dialog shares a left 设置菜单 nav.
 * Order mirrors MasterGo 1007:77536：账户管理 → 系统设置 → 记忆 → 模型 →
 * 个性化 → 软件配置 → 安全与审计 → 帮助与反馈.
 */
import type { ComponentType, SVGProps } from "react";

import { Palette } from "lucide-react";
import { t } from "@/i18n";

import {
  MwSettingsAccountIcon,
  MwSettingsChainIcon,
  MwSettingsHelpIcon,
  MwSettingsMemoryIcon,
  MwSettingsModelsIcon,
  MwSettingsSecurityIcon,
  MwSettingsSystemIcon,
} from "./nav-icons";

/**
 * 设置左栏导航（8 项）。移除的 账户升级/用量余额/智能体设置/系统授权/
 * 数据管理 见 PRD `mobilework-settings-redesign.md` §2 与评审 R1：其中
 * authorization/data/agent 的页面组件与 lib 暂留在树内，仅从导航裁掉。
 */
export type MwSettingsSectionKey =
  | "account"
  | "system"
  | "memory"
  | "models"
  | "personalization"
  | "security"
  | "software"
  | "help";

export type MwSettingsSection = {
  key: MwSettingsSectionKey;
  label: string;
  icon: ComponentType<SVGProps<SVGSVGElement>>;
};

const MW_SETTINGS_SECTION_DEFINITIONS = [
  { key: "account", labelKey: "mw_settings.nav.account", icon: MwSettingsAccountIcon },
  { key: "system", labelKey: "mw_settings.nav.system", icon: MwSettingsSystemIcon },
  { key: "memory", labelKey: "mw_settings.nav.memory", icon: MwSettingsMemoryIcon },
  { key: "models", labelKey: "mw_settings.nav.models", icon: MwSettingsModelsIcon },
  { key: "personalization", labelKey: "mw_settings.nav.personalization", icon: Palette },
  { key: "software", labelKey: "mw_settings.nav.software", icon: MwSettingsChainIcon },
  { key: "security", labelKey: "mw_settings.nav.security", icon: MwSettingsSecurityIcon },
  { key: "help", labelKey: "mw_settings.nav.help", icon: MwSettingsHelpIcon },
] satisfies Array<{ key: MwSettingsSectionKey; labelKey: string; icon: ComponentType<SVGProps<SVGSVGElement>> }>;

/** Controls whether Help & Feedback appears in the settings navigation. */
const SHOW_HELP_SECTION = true;

export function isMwSettingsSectionKey(value: string): value is MwSettingsSectionKey {
  return MW_SETTINGS_SECTION_DEFINITIONS.some((section) => section.key === value);
}

export function getMwSettingsSections(): MwSettingsSection[] {
  const visibleSections = MW_SETTINGS_SECTION_DEFINITIONS.filter(
    ({ key }) => key !== "help" || SHOW_HELP_SECTION,
  );

  return visibleSections.map(({ key, labelKey, icon }) => ({
    key,
    label: t(labelKey),
    icon,
  }));
}

/**
 * 旧 `/settings/*` 与 `/workspace/:id/settings/*` 深链 → 新弹窗分区。
 * 未列出的 tab 回退 account。
 */
export const LEGACY_SETTINGS_TAB_TO_MW: Record<string, MwSettingsSectionKey> = {
  general: "account",
  ai: "models",
  appearance: "system",
  preferences: "system",
  permissions: "system",
  shell: "system",
  updates: "software",
  environment: "software",
  advanced: "software",
  recovery: "software",
  debug: "software",
  extensions: "models",
  skills: "models",
  "cloud-account": "account",
  "cloud-marketplaces": "account",
  "cloud-workers": "account",
  "cloud-providers": "account",
  den: "account",
};

/** Map a legacy settings tab id (first path segment) to a hi-fi section. */
export function resolveMwSettingsSectionFromLegacyTab(tab: string): MwSettingsSectionKey {
  const key = tab.split("/")[0]?.trim() ?? "";
  if (isMwSettingsSectionKey(key)) return key;
  return LEGACY_SETTINGS_TAB_TO_MW[key] ?? "account";
}

/** Map any legacy settings URL to a hi-fi section (global or workspace-scoped). */
export function resolveMwSettingsSectionFromLegacyPath(pathname: string): MwSettingsSectionKey {
  const trimmed = pathname
    .replace(/^\/workspace\/[^/]+\/settings\/?/, "")
    .replace(/^\/settings\/mw\/?/, "")
    .replace(/^\/settings\/?/, "")
    .replace(/^\/+|\/+$/g, "");
  if (!trimmed) return "account";
  return resolveMwSettingsSectionFromLegacyTab(trimmed);
}
