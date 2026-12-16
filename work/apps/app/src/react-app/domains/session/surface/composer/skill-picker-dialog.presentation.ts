const ASSET_BASE = (import.meta.env.BASE_URL || "/").replace(/\/?$/, "/");

import { COMPOSER_DROPDOWN_PANEL_CHROME } from "@/react-app/design-system/composer-dropdown-chrome";

/** 壳层无水平 padding；列表区 px-3 + 行 px-2 → 内容距边 20px（对齐模型/模式/工具 940:42137）。
 * 边框见 COMPOSER_DROPDOWN_PANEL_CHROME（深色描边 #444548）。 */
export const skillPickerDialogContentClassName =
  `flex h-[386px] w-[283px] min-h-0 flex-col gap-0 overflow-hidden rounded-[8px] bg-[var(--mw-dropdown-surface)] p-0 ${COMPOSER_DROPDOWN_PANEL_CHROME} !ring-0`;
/** 选中/hover 对齐模式行：圆角 + 左右内边距，不高亮贴边（MasterGo 模式图二）。 */
export const skillPickerRowClassName =
  "flex h-11 w-full shrink-0 items-center gap-2 rounded-[3px] px-2 text-left transition-colors hover:bg-[color:var(--mw-divider)] dark:hover:bg-[var(--mw-dropdown-row-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--mw-brand)]";
export const skillPickerRowSelectedClassName =
  "bg-[color:var(--mw-brand-bg)] hover:bg-[color:var(--mw-brand-bg)] dark:bg-[var(--mw-dropdown-row-selected)] dark:hover:bg-[var(--mw-dropdown-row-selected)]";
export const skillPickerDescriptionClassName = "truncate text-[12px] leading-5 text-[var(--mw-gray-3)]";
export const skillPickerIconTileClassName =
  "flex size-6 shrink-0 items-center justify-center overflow-hidden rounded-[2.4px] bg-[var(--mw-skill-accent-azure)] text-[12px] font-normal leading-5 text-[var(--mw-skill-icon-text)]";
export const skillPickerIconImageClassName = "size-full object-contain";
export const skillPickerSlashIconTileClassName =
  "flex size-4 shrink-0 items-center justify-center overflow-hidden rounded-[4px] bg-[var(--mw-skill-accent-azure)] text-[9px] font-semibold leading-none text-[var(--mw-skill-icon-text)]";

export function getSkillPickerIconToneClassName(index: number) {
  switch (index % 5) {
    case 0:
      return "bg-[var(--mw-skill-accent-orange)]";
    case 1:
      return "bg-[var(--mw-skill-accent-purple)]";
    case 2:
      return "bg-[var(--mw-skill-accent-blue)]";
    case 3:
      return "bg-[var(--mw-skill-accent-azure)]";
    default:
      return "bg-[var(--mw-skill-accent-cyan)]";
  }
}

export function getSkillPickerDisplayName(name: string, displayName?: string) {
  return displayName?.trim() || name;
}

export function getSkillPickerFallbackIconLabel(name: string, displayName?: string) {
  return getSkillPickerDisplayName(name, displayName).trim().slice(0, 1).toUpperCase();
}

/** public/skill-icons/<file>；无文件名时返回 undefined。 */
export function getSkillPickerIconSrc(displayIcon?: string) {
  const icon = displayIcon?.trim();
  return icon ? `${ASSET_BASE}skill-icons/${icon}` : undefined;
}

/**
 * 与专家工作区技能一致：优先资产平台 iconDownloadUrl，其次本地 skill-icons。
 */
export function resolveSkillPickerIconUrl(options: {
  displayIcon?: string;
  iconDownloadUrl?: string;
}): string | undefined {
  const remote = options.iconDownloadUrl?.trim();
  if (remote) return remote;
  return getSkillPickerIconSrc(options.displayIcon);
}

/** 输入框技能胶囊图标：与选择面板同一套色砖 + 图片地址。 */
export type SkillChipIconVisual = {
  src?: string;
  toneClassName: string;
};

export function getSkillPickerChipIconVisual(
  skill: { displayIcon?: string; iconDownloadUrl?: string },
  index: number,
): SkillChipIconVisual {
  return {
    src: resolveSkillPickerIconUrl({
      displayIcon: skill.displayIcon,
      iconDownloadUrl: skill.iconDownloadUrl,
    }),
    toneClassName: getSkillPickerIconToneClassName(index),
  };
}

export function getSkillPickerHoverTip(skill: {
  name: string;
  displayName?: string;
  description?: string;
}) {
  const description = skill.description?.trim();
  return {
    title: getSkillPickerDisplayName(skill.name, skill.displayName),
    description: description || undefined,
  };
}
