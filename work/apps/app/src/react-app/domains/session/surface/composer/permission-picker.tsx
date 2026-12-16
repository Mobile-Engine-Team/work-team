/** @jsxImportSource react */
import { useState, type ReactElement, type ReactNode } from "react";
import { ChevronDown, CircleHelp, Lock, UserRoundCheck } from "lucide-react";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import {
  COMPOSER_DROPDOWN_PANEL_CHROME,
  COMPOSER_FOOTER_TRIGGER,
  COMPOSER_PERMISSION_FULL_FOOTER_TRIGGER,
  COMPOSER_PERMISSION_FULL_TRIGGER,
  COMPOSER_PERMISSION_FULL_TRIGGER_OPEN,
  COMPOSER_TOOLBAR_FEATURE,
  COMPOSER_TOOLBAR_FEATURE_HIGHLIGHT,
  COMPOSER_TOOLBAR_FEATURE_IDLE,
} from "@/react-app/design-system/composer-icons";
import { FullAccessConfirmDialog, FullAccessNotesCard } from "@/react-app/domains/session/full-access-dialog";
import { useSandboxControls } from "@/react-app/domains/session/sandbox-provider";
import { ComposerHoverTip } from "./picker-hover-tip";
import type { PermissionMode } from "@/react-app/domains/session/permission-policy";

/**
 * 任务权限档位。`default` 为逐项确认；`full` 由客户端后台放行 L2/L3 权限请求
 * （产品 20261027 确认完全访问下不弹权限卡；沙箱黑名单仍按 4.2 人工处理）。
 * 枚举的唯一事实源在 `permission-policy`（值来自 `@openwork/types`）。
 */
export type { PermissionMode };

/**
 * 档位展示名走渲染期 t()：t() 非响应式快照，模块级常量不会随语言切换更新，
 * 因此在组件内通过本函数求值。
 */
export const permissionLabels = (): Record<PermissionMode, string> => ({
  default: t("composer.permission_default"),
  full: t("composer.permission_full"),
});

export type PermissionPickerProps = {
  value: PermissionMode;
  /** 切档；选择 `full` 时已经过确认弹窗。 */
  onChange: (next: PermissionMode) => void;
  disabled?: boolean;
  /** 紧凑工具栏：隐藏文案，保留图标与下拉箭头；图标跟随档位（完全访问为锁）。 */
  compact?: boolean;
  /** toolbar = 输入条 pill；footer = 稿面输入卡下方文字链。 */
  variant?: "toolbar" | "footer";
  /** 为 false 时切到完全访问直接生效，不弹确认框。首页会话框保持默认确认。 */
  confirmFullAccess?: boolean;
  /** 完全访问行问号的说明。不传时仍用会话框「使用须知」。 */
  fullAccessHintText?: string;
  /** 触发按钮图标跟随当前档位：完全访问用锁，默认权限用人物。 */
  triggerIconFollowsValue?: boolean;
};

/**
 * 任务输入框下方的「权限」选择器 —— 对齐 中移信息设计规范 hi-fi
 * （未激活 19:12415 / 激活 19:11765 / 下拉 19:11828 / tooltip 19:12013 /
 * 确认弹窗 19:11706）。
 *
 * 触发按钮与工具栏其它能力项（模式 / 技能 / 工具）同款 FEATURE：无描边、无选中蓝底；
 * 面板打开时品牌蓝字。菜单向上展开为一张白卡，两行单选；「完全访问权限」行尾的 ? 图标 hover 出「使用须知」白卡
 * tooltip。选择「完全访问权限」不直接生效，先弹危险确认弹窗，「同意并开启」后才
 * 提交——回退到「默认权限」则无需确认。
 */
export function PermissionPicker({
  value,
  onChange,
  disabled,
  compact,
  variant = "toolbar",
  confirmFullAccess = true,
  fullAccessHintText,
  triggerIconFollowsValue = false,
}: PermissionPickerProps) {
  const [open, setOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  // 沙箱生效时，使用须知多一条“不豁免黑名单”；未生效保持原三条。
  const sandboxActive = useSandboxControls()?.protectionActive ?? false;

  const labels = permissionLabels();
  const footer = variant === "footer";
  // 完全访问是危险档位：图标与文案用错误红，展开 / hover 也不回品牌蓝。
  const triggerClass = footer
    ? value === "full"
      ? COMPOSER_PERMISSION_FULL_FOOTER_TRIGGER
      : COMPOSER_FOOTER_TRIGGER
    : value === "full"
      ? open
        ? COMPOSER_PERMISSION_FULL_TRIGGER_OPEN
        : COMPOSER_PERMISSION_FULL_TRIGGER
      : `${COMPOSER_TOOLBAR_FEATURE} ${open ? COMPOSER_TOOLBAR_FEATURE_HIGHLIGHT : COMPOSER_TOOLBAR_FEATURE_IDLE}`;

  const select = (next: PermissionMode) => {
    setOpen(false);
    // 放宽权限是危险动作 —— 先确认；收紧回默认档直接生效。
    if (confirmFullAccess && next === "full" && value !== "full") {
      setConfirmOpen(true);
      return;
    }
    onChange(next);
  };

  const trigger = (
    <PopoverTrigger
      disabled={disabled}
      aria-label={t("composer.permission_aria")}
      className={triggerClass}
    >
      {(triggerIconFollowsValue || compact) && value === "full" ? (
        <Lock className="size-4 shrink-0" />
      ) : (
        <UserRoundCheck className="size-4 shrink-0" />
      )}
      {compact && !footer ? null : <span>{labels[value]}</span>}
      <ChevronDown
        size={16}
        className={`shrink-0 ${footer ? "opacity-60" : open ? "" : "text-[color:var(--mw-gray-3)]"}`}
      />
    </PopoverTrigger>
  );

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        {footer ? trigger : value === "full" ? (
          // 4.4 图 7：悬浮「完全访问权限」按钮本身也展示五条使用须知（与下拉里的 ? 同一份）。
          <FullAccessTooltip sandboxActive={sandboxActive}>{trigger}</FullAccessTooltip>
        ) : (
          <ComposerHoverTip label={labels[value]}>{trigger}</ComposerHoverTip>
        )}

        <PopoverContent
          side="top"
          align="start"
          sideOffset={8}
          className={`w-[164px] gap-3 rounded-[4px] bg-[var(--mw-dropdown-surface)] px-3 py-2 ring-0 ${COMPOSER_DROPDOWN_PANEL_CHROME}`}
        >
          <PermissionRow
            icon={<UserRoundCheck className="size-4 shrink-0" />}
            label={labels.default}
            selected={value === "default"}
            onSelect={() => select("default")}
          />
          <PermissionRow
            icon={<Lock className="size-4 shrink-0" />}
            label={labels.full}
            selected={value === "full"}
            tone="danger"
            onSelect={() => select("full")}
            hint={<FullAccessHint text={fullAccessHintText} sandboxActive={sandboxActive} />}
          />
        </PopoverContent>
      </Popover>

      <FullAccessConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        sandboxActive={sandboxActive}
        onConfirm={() => {
          setConfirmOpen(false);
          onChange("full");
        }}
      />
    </>
  );
}

/* ──────────────────────────────────────────────────────────── */

function PermissionRow({
  icon,
  label,
  selected,
  onSelect,
  hint,
  tone = "normal",
}: {
  icon: ReactNode;
  label: string;
  selected: boolean;
  onSelect: () => void;
  hint?: ReactNode;
  /** 完全访问是危险档位：文字与图标用错误红，选中态也用浅红底。 */
  tone?: "normal" | "danger";
}) {
  const toneClass =
    tone === "danger"
      ? selected
        ? "bg-[color:var(--mw-error-surface)] text-[color:var(--mw-error)]"
        : "text-[color:var(--mw-error)] hover:bg-[color:var(--mw-error-surface)]"
      : selected
        ? "bg-[color:var(--mw-brand-bg)] text-[color:var(--mw-brand)] dark:bg-[var(--mw-dropdown-row-selected)]"
        : "text-[color:var(--mw-gray-1)] hover:bg-[color:var(--mw-divider)] dark:text-dls-primary dark:hover:bg-[var(--mw-dropdown-row-hover)]";
  return (
    <div
      className={cn(
        "flex h-[26px] items-center gap-2 rounded-[3px] px-2 transition-colors",
        toneClass,
      )}
    >
      <button
        type="button"
        onClick={onSelect}
        aria-pressed={selected}
        className="flex min-w-0 flex-1 items-center gap-2 text-left text-[14px]"
      >
        {icon}
        <span className="min-w-0 flex-1 truncate">{label}</span>
      </button>
      {hint}
    </div>
  );
}

/** hover 弹出的「使用须知」白卡（hi-fi 19:12013 / 4.4 图 7 —— 无箭头、左对齐正文）。 */
function FullAccessTooltip(props: { children: ReactElement; text?: string; sandboxActive: boolean }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="inline-flex" />}>
        {props.children}
      </TooltipTrigger>
      <TooltipContent
        side="top"
        align="end"
        sideOffset={8}
        className="block w-[252px] rounded-lg bg-[var(--mw-dropdown-surface)] p-3 text-left shadow-[0_4px_10px_rgba(0,0,0,0.1)] dark:border dark:border-[color:var(--mw-divider)] dark:bg-[var(--mw-tooltip-surface)] dark:shadow-[0_0_10px_rgba(0,0,0,0.1)]"
      >
        {props.text ? (
          <p className="text-[12px] leading-[20px] text-[color:var(--mw-gray-2)]">{props.text}</p>
        ) : (
          <FullAccessNotesCard sandboxActive={props.sandboxActive} />
        )}
      </TooltipContent>
    </Tooltip>
  );
}

function FullAccessHint({ text, sandboxActive }: { text?: string; sandboxActive: boolean }) {
  return (
    <FullAccessTooltip sandboxActive={sandboxActive} text={text}>
      <span
        aria-label={t("composer.permission_full_hint_aria")}
        className="flex size-4 shrink-0 items-center justify-center text-[color:var(--mw-gray-4)]"
      >
        <CircleHelp className="size-4" />
      </span>
    </FullAccessTooltip>
  );
}
