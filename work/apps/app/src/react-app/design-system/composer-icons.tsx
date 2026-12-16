/** @jsxImportSource react */

import limitIcon from "@composer-icons/limit.png";
import linkIcon from "@composer-icons/link.png";
import modeIcon from "@composer-icons/mode.png";
import modelIcon from "@composer-icons/model.png";
import sendIcon from "@composer-icons/send.png";
import skillIcon from "@composer-icons/skill.png";
import uploadIcon from "@composer-icons/upload.png";
import voiceIcon from "@composer-icons/voice.png";

export const COMPOSER_ICON_SIZE = "size-[14px]";

/** Icons inside dropdown pills — slightly smaller than action buttons. */
export const COMPOSER_TOOLBAR_ICON_SIZE = "size-3";

export const COMPOSER_ICONS = {
  mode: modeIcon,
  model: modelIcon,
  skill: skillIcon,
  link: linkIcon,
  limit: limitIcon,
  upload: uploadIcon,
  voice: voiceIcon,
  send: sendIcon,
} as const;

export type ComposerIconName = keyof typeof COMPOSER_ICONS;

/** Pill trigger shared by work-mode / model / skills / connectors / behavior. */
export const COMPOSER_TOOLBAR_PILL =
  "flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-gray-6 bg-[var(--mw-surface)] px-2.5 py-1 text-[13px] text-gray-12 transition-[color,background-color,border-color] hover:border-[color:var(--mw-brand)] hover:bg-[color:var(--mw-brand-surface)] hover:text-[color:var(--mw-brand)] disabled:pointer-events-none disabled:opacity-60 [&:hover_svg]:text-[color:var(--mw-brand)] [&:hover_svg]:opacity-100";

/** Open / selected work-mode pill — keep brand styling while the menu is open. */
export const COMPOSER_TOOLBAR_PILL_ACTIVE =
  "border-[color:var(--mw-brand)] bg-[color:var(--mw-brand-surface)] text-[color:var(--mw-brand)] [&_svg]:text-[color:var(--mw-brand)] [&_svg]:opacity-100";

/**
 * MasterGo 940:39834 / 961:33726 会话框工具栏功能项：16px 图标 + 14px 文案 + 下箭头。
 * 与 COMPOSER_TOOLBAR_PILL（圆角描边胶囊）区分——能力入口已从「+」面板拆到工具栏横排。
 * 常态无蓝底；hover / 面板打开才出现品牌描边 + 浅蓝底（不是「已选专家/模型」常驻选中）。
 */
export const COMPOSER_TOOLBAR_FEATURE =
  "flex h-[30px] shrink-0 items-center gap-1 rounded-[5px] border border-transparent px-1 py-1 text-[14px] leading-[22px] transition-[color,background-color,border-color] disabled:pointer-events-none disabled:opacity-60";

export const COMPOSER_TOOLBAR_FEATURE_IDLE =
  "text-[color:var(--mw-gray-2)] hover:border-[color:var(--mw-brand)] hover:bg-[color:var(--mw-brand-bg)] hover:text-[color:var(--mw-brand)]";

/** 面板打开：品牌描边 + 浅蓝底 + 蓝字（与 hover 同形）。 */
export const COMPOSER_TOOLBAR_FEATURE_HIGHLIGHT =
  "border-[color:var(--mw-brand)] bg-[color:var(--mw-brand-bg)] text-[color:var(--mw-brand)]";

/**
 * @deprecated 能力入口不再用常驻选中蓝底；保留别名以免外部引用断裂，语义等同 HIGHLIGHT。
 */
export const COMPOSER_TOOLBAR_FEATURE_SELECTED = COMPOSER_TOOLBAR_FEATURE_HIGHLIGHT;

import {
  COMPOSER_DROPDOWN_PANEL_CHROME,
  COMPOSER_DROPDOWN_PANEL_SHADOW,
} from "./composer-dropdown-chrome";

export { COMPOSER_DROPDOWN_PANEL_CHROME, COMPOSER_DROPDOWN_PANEL_SHADOW };

/** 锚定在工具栏按钮上方的浮层容器（模式 / 技能 / 专家 / 工具 / 知识库 / 模型共用）。
 * 深色底 --mw-dropdown-surface（#444548），非近黑 dls-surface。
 * 边框见 COMPOSER_DROPDOWN_PANEL_CHROME（深色描边 --mw-divider / #444548）。 */
export const COMPOSER_TOOLBAR_FLOATING_PANEL =
  `absolute bottom-full z-40 mb-1.5 overflow-hidden rounded-[8px] bg-[var(--mw-dropdown-surface)] p-1 ${COMPOSER_DROPDOWN_PANEL_CHROME}`;

/** 输入框浮层外框与左右对齐的唯一组合入口。 */
export function composerToolbarPanelClassName(align: "left" | "right" = "left") {
  return `${COMPOSER_TOOLBAR_FLOATING_PANEL} ${align === "right" ? "right-0 left-auto" : "left-0"}`;
}

/**
 * Model-select trigger — brand-blue (color/primary/normal = --mw-brand, #1890FF)
 * model name + chevron inside the standard bordered toolbar pill.
 * max-w-44 (176px) + shrink caps long model names; the label truncates.
 */
export const COMPOSER_MODEL_PILL =
  "flex shrink min-w-0 max-w-44 items-center gap-1.5 rounded-full border border-gray-6 bg-[var(--mw-surface)] px-2.5 py-1 text-sm text-[color:var(--mw-brand)] transition-[color,background-color,border-color] hover:border-[color:var(--mw-brand)] hover:bg-[color:var(--mw-brand-surface)] disabled:pointer-events-none disabled:opacity-60";

/**
 * Icon-only circular trigger for compact toolbar — matches COMPOSER_ACTION_BTN
 * sizing so left dropdowns align with right-side actions on narrow panes.
 */
export const COMPOSER_TOOLBAR_ICON_BTN =
  "inline-flex !h-8 !w-8 shrink-0 items-center justify-center !justify-center !gap-0 !rounded-full !border-0 !bg-transparent !p-0 text-[color:var(--mw-gray-2)] shadow-none transition-colors hover:bg-[color:var(--mw-divider)] disabled:pointer-events-none disabled:opacity-60";

/**
 * 右侧操作按钮（上传 / 星标 / 麦克风）— MasterGo 435:30621：
 * 32×32、无描边、图标色 Gray2(#383C40)、间距由父级 gap-4(16px) 控制。
 */
export const COMPOSER_ACTION_BTN =
  "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-0 bg-transparent text-[color:var(--mw-gray-2)] transition-colors hover:bg-[color:var(--mw-divider)] disabled:pointer-events-none disabled:opacity-40";

/** 发送按钮 — 浅色品牌蓝圆；深色可发 Gray10(#F9FAFC)、不可发 Gray3(#7C8085)。 */
export const COMPOSER_SEND_BTN =
  "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-0 bg-[color:var(--mw-composer-send-bg)] text-white transition-colors hover:bg-[color:var(--mw-composer-send-hover)] disabled:cursor-not-allowed disabled:bg-[color:var(--mw-composer-send-disabled-bg)] disabled:opacity-100";

/** 发送图标：浅色白标叠蓝底；深色压成黑标叠 Gray10。 */
export const COMPOSER_SEND_ICON =
  `${COMPOSER_ICON_SIZE} pointer-events-none object-contain dark:brightness-0`;

/** 工作空间 / 权限页脚触发：浅色 hover 品牌蓝，深色 hover Gray10，不变蓝。 */
export const COMPOSER_FOOTER_TRIGGER =
  "flex min-w-0 items-center gap-1.5 text-[12px] leading-5 text-[color:var(--mw-gray-2)] transition-colors hover:text-[color:var(--mw-composer-footer-hover)] disabled:opacity-60";

/**
 * 完全访问档位触发按钮：属于危险档位，锁图标与文案统一用错误红；
 * hover / 展开都保持红色，不再回到品牌蓝。
 */
export const COMPOSER_PERMISSION_FULL_TRIGGER =
  "flex h-[30px] shrink-0 items-center gap-1 rounded-[5px] border border-transparent px-1 py-1 text-[14px] leading-[22px] text-[color:var(--mw-error)] transition-[color,background-color,border-color] hover:border-[color:var(--mw-error)] hover:bg-[color:var(--mw-error-surface)] hover:text-[color:var(--mw-error)] [&_svg]:text-[color:var(--mw-error)] disabled:pointer-events-none disabled:opacity-60";

/** 完全访问档位展开态：错误红描边 + 浅红底，图标与文字保持红色。 */
export const COMPOSER_PERMISSION_FULL_TRIGGER_OPEN =
  "flex h-[30px] shrink-0 items-center gap-1 rounded-[5px] border border-[color:var(--mw-error)] bg-[color:var(--mw-error-surface)] px-1 py-1 text-[14px] leading-[22px] text-[color:var(--mw-error)] transition-[color,background-color,border-color] [&_svg]:text-[color:var(--mw-error)] disabled:pointer-events-none disabled:opacity-60";

/** 页脚形态的完全访问档位触发按钮：同样用错误红。 */
export const COMPOSER_PERMISSION_FULL_FOOTER_TRIGGER =
  "flex min-w-0 items-center gap-1.5 text-[12px] leading-5 text-[color:var(--mw-error)] transition-colors hover:text-[color:var(--mw-error)] [&_svg]:text-[color:var(--mw-error)] disabled:opacity-60";

export function ComposerIconImg(props: { name: ComposerIconName; className?: string }) {
  return (
    <img
      src={COMPOSER_ICONS[props.name]}
      alt=""
      decoding="async"
      draggable={false}
      className={`shrink-0 object-contain ${props.className ?? COMPOSER_ICON_SIZE}`}
    />
  );
}

/** Colorable variant for monochrome toolbar assets. */
export function ComposerIconMask(props: { name: ComposerIconName; className?: string }) {
  const icon = COMPOSER_ICONS[props.name];

  return (
    <span
      aria-hidden="true"
      className={`shrink-0 bg-current ${props.className ?? COMPOSER_ICON_SIZE}`}
      style={{
        maskImage: `url(${icon})`,
        maskPosition: "center",
        maskRepeat: "no-repeat",
        maskSize: "contain",
        WebkitMaskImage: `url(${icon})`,
        WebkitMaskPosition: "center",
        WebkitMaskRepeat: "no-repeat",
        WebkitMaskSize: "contain",
      }}
    />
  );
}
