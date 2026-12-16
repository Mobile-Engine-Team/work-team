import * as React from "react";

import { t } from "@/i18n";
import {
  ContextMenuContent,
  ContextMenuItem,
} from "@/components/ui/context-menu";
import { cn } from "@/lib/utils";
import { deriveArtifactMenuState } from "./artifact-actions";
import type { OpenTarget } from "./open-target";

export type ArtifactMenuState = ReturnType<typeof deriveArtifactMenuState>;

/**
 * 工作台产物项（文件下拉项 / 已打开文件标签）右键菜单的桥：由
 * WorkbenchSessionPanel 构建一次，两处宿主消费，避免逐项重复绑定。
 */
export type ArtifactMenuBridge = {
  stateFor: (target: OpenTarget) => ArtifactMenuState;
  onOpen: (target: OpenTarget) => void;
  onReveal: (target: OpenTarget) => void;
  onSaveAs: (target: OpenTarget) => void;
  onQuote: (target: OpenTarget) => void;
};

// 与工作台「文件」下拉菜单（FilesPickerDropdown）同款 MasterGo 菜单样式。
// 输入框右键菜单（composer/composer-context-menu）复用同一份类常量。
export const menuContentClass =
  "min-w-44 rounded-[4px] border border-[var(--mw-gray-6)] bg-[var(--mw-surface)] p-1 shadow-[0px_2px_8px_0px_rgba(0,0,0,0.15)] dark:border-[color:var(--mw-divider)] dark:bg-[var(--mw-dropdown-surface)] dark:shadow-[0_0_10px_rgba(0,0,0,0.1)]";
export const menuItemClass =
  "cursor-pointer rounded-[3px] px-2 py-1.5 text-[13px] text-[var(--mw-gray-1)] focus:bg-[var(--mw-gray-9)] data-highlighted:bg-[var(--mw-gray-9)]";

/**
 * 产物右键菜单的四个菜单项（消息列表交付卡行 / 工作台产物项共用）。
 *
 * 固定顺序：打开 → 打开所在文件夹 → 另存为 → 添加到对话框（无图标）。
 * 置灰口径由 {@link deriveArtifactMenuState} 统一派生；「打开」回调由宿主注入
 * （消息列表走 onOpenTarget / 工作台走 openFile），其余动作由 artifact-actions
 * 提供。宿主用 `<ContextMenu><ContextMenuTrigger render={宿主行}/>` 组合触发器
 * （Base UI render 透传，避免包一层 display:contents 破坏浮层定位）。
 */
export function ArtifactContextMenuContent({
  state,
  onOpen,
  onReveal,
  onSaveAs,
  onQuote,
  className,
}: {
  state: ArtifactMenuState;
  onOpen: () => void;
  onReveal: () => void;
  onSaveAs: () => void;
  onQuote: () => void;
  className?: string;
}) {
  return (
    <ContextMenuContent className={cn(menuContentClass, className)}>
      <ContextMenuItem disabled={!state.open} onClick={onOpen} className={menuItemClass}>
        {t("artifact.context_open")}
      </ContextMenuItem>
      <ContextMenuItem disabled={!state.reveal} onClick={onReveal} className={menuItemClass}>
        {t("artifact.context_reveal_in_folder")}
      </ContextMenuItem>
      <ContextMenuItem disabled={!state.saveAs} onClick={onSaveAs} className={menuItemClass}>
        {t("artifact.context_save_as")}
      </ContextMenuItem>
      <ContextMenuItem disabled={!state.quote} onClick={onQuote} className={menuItemClass}>
        {t("artifact.context_add_to_chat")}
      </ContextMenuItem>
    </ContextMenuContent>
  );
}
