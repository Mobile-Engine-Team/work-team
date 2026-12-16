/** @jsxImportSource react */
import type * as React from "react";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";

/**
 * Shared visual primitives for the MobileWork settings hi-fi boards.
 * Everything pulls from the `--mw-*` token center (中移信息设计规范) — no raw hex.
 */

/** Section H1 — 20px Gray1, matches the page title text node in every board. */
export function MwPageTitle(props: { children: React.ReactNode; className?: string }) {
  return (
    <h1
      className={cn(
        "text-[20px] font-semibold leading-10 text-[var(--mw-gray-1)]",
        props.className,
      )}
    >
      {props.children}
    </h1>
  );
}

/** A labelled block: MasterGo 正文5 18px/Gray3 section label + optional description + actions. */
export function MwBlock(props: {
  title?: React.ReactNode;
  description?: React.ReactNode;
  action?: React.ReactNode;
  children?: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("flex flex-col gap-4", props.className)}>
      {(props.title || props.action) && (
        <div className="flex items-start justify-between gap-3">
          <div className="flex flex-col gap-1">
            {props.title ? (
              <h2 className="text-[18px] font-normal leading-[26px] text-[var(--mw-gray-3)]">
                {props.title}
              </h2>
            ) : null}
            {props.description ? (
              <p className="text-[13px] leading-5 text-[var(--mw-gray-3)]">{props.description}</p>
            ) : null}
          </div>
          {props.action ? <div className="shrink-0">{props.action}</div> : null}
        </div>
      )}
      {props.children}
    </section>
  );
}

/** Bordered info cell used for read-only key/value pairs (账户管理 grid). */
export function MwInfoCell(props: { label: React.ReactNode; value: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5 rounded-[8px] border border-[var(--mw-gray-6)] px-2.5 py-2">
      <span className="text-[14px] leading-[22px] text-[var(--mw-gray-3)]">{props.label}</span>
      <span className="text-[14px] leading-[22px] text-[var(--mw-gray-1)]">{props.value}</span>
    </div>
  );
}

/** A settings row: label/description on the left, control on the right. */
export function MwRow(props: {
  title: React.ReactNode;
  description?: React.ReactNode;
  control?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex items-center justify-between gap-4 rounded-[8px] border border-[var(--mw-gray-6)] px-4 py-3",
        props.className,
      )}
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-[14px] font-medium leading-[22px] text-[var(--mw-gray-1)]">
          {props.title}
        </span>
        {props.description ? (
          <span className="text-[13px] leading-5 text-[var(--mw-gray-3)]">{props.description}</span>
        ) : null}
      </div>
      {props.control ? <div className="shrink-0">{props.control}</div> : null}
    </div>
  );
}

/** Filled card row: title + description on the left, a control on the right.
 *  Matches the 中移信息设计规范 容器 used across 记忆 / 数据管理 / 软件配置. */
export function MwCardRow(props: {
  title: React.ReactNode;
  description?: React.ReactNode;
  control?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex items-center justify-between gap-4 rounded-[10px] bg-[var(--mw-settings-card-surface)] px-4 py-3.5",
        props.className,
      )}
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-[16px] font-normal leading-6 text-[var(--mw-gray-1)]">
          {props.title}
        </span>
        {props.description ? (
          <span className="text-[14px] font-normal leading-[22px] text-[var(--mw-gray-3)]">
            {props.description}
          </span>
        ) : null}
      </div>
      {props.control ? <div className="shrink-0">{props.control}</div> : null}
    </div>
  );
}

/** Action row: filled card with title + description and a trailing outline
 *  button (账户管理 手机号/查看日志, 个性化 切换/调整). */
export function MwActionRow(props: {
  title: React.ReactNode;
  description?: React.ReactNode;
  actionLabel: React.ReactNode;
  onAction?: () => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4 rounded-[10px] bg-[var(--mw-settings-card-surface)] px-4 py-4">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-[16px] font-normal leading-6 text-[var(--mw-gray-1)]">
          {props.title}
        </span>
        {props.description ? (
          <span className="text-[14px] font-normal leading-[22px] text-[var(--mw-gray-3)]">{props.description}</span>
        ) : null}
      </div>
      <MwButton
        variant="secondary"
        size="sm"
        className="border-[var(--mw-brand)] text-[var(--mw-brand)] hover:bg-[var(--mw-brand-bg)]"
        onClick={props.onAction}
      >
        {props.actionLabel}
      </MwButton>
    </div>
  );
}

/** Pill status badge (e.g. 专业试用版 / 已连接). */
export function MwBadge(props: {
  children: React.ReactNode;
  tone?: "success" | "brand" | "neutral";
  className?: string;
}) {
  const tone = props.tone ?? "neutral";
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-[4px] px-2.5 py-1 text-[13px] font-medium leading-5",
        tone === "success" && "bg-[var(--mw-success-badge)] text-white",
        tone === "brand" && "bg-[var(--mw-brand-bg)] text-[var(--mw-brand)]",
        tone === "neutral" && "bg-[var(--mw-gray-9)] text-[var(--mw-gray-2)]",
        props.className,
      )}
    >
      {props.children}
    </span>
  );
}

/** Controlled toggle. On-state is success green across settings; pass tone="brand" to keep blue. */
export function MwSwitch(props: {
  checked: boolean;
  onCheckedChange: (next: boolean) => void;
  disabled?: boolean;
  tone?: "brand" | "success" | "dark";
  "aria-label"?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={props.checked}
      aria-label={props["aria-label"]}
      disabled={props.disabled}
      onClick={() => props.onCheckedChange(!props.checked)}
      className={cn(
        "relative inline-flex h-[22px] w-[40px] shrink-0 items-center rounded-full transition-colors",
        props.checked
          ? props.tone === "brand"
            ? "bg-[var(--mw-brand)]"
            : props.tone === "dark"
              ? "bg-[var(--mw-gray-1)]"
              : "bg-[var(--mw-success-normal)]"
          : "bg-[var(--mw-gray-6)]",
        props.disabled && "cursor-not-allowed opacity-50",
      )}
    >
      <span
        className={cn(
          "inline-block size-[18px] rounded-full bg-white shadow-sm transition-transform",
          props.checked ? "translate-x-[20px]" : "translate-x-[2px]",
        )}
      />
    </button>
  );
}

/** Primary / secondary pill button matching the hi-fi 按钮. */
export function MwButton(props: {
  children: React.ReactNode;
  onClick?: () => void;
  variant?: "primary" | "secondary" | "ghost" | "danger" | "danger-outline";
  size?: "sm" | "md";
  disabled?: boolean;
  className?: string;
  type?: "button" | "submit";
}) {
  const variant = props.variant ?? "primary";
  const size = props.size ?? "md";
  return (
    <button
      type={props.type ?? "button"}
      onClick={props.onClick}
      disabled={props.disabled}
      className={cn(
        "inline-flex items-center justify-center gap-1.5 rounded-[4px] font-normal transition-colors disabled:cursor-not-allowed disabled:opacity-50",
        size === "sm" ? "h-8 px-4 text-[14px]" : "h-10 px-4 text-[16px]",
        variant === "primary" &&
          "bg-[var(--mw-brand)] text-[var(--primary-foreground)] hover:bg-[var(--mw-brand-dark)]",
        variant === "secondary" &&
          "border border-[var(--mw-gray-6)] bg-[var(--mw-surface)] text-[var(--mw-gray-2)] hover:bg-[var(--mw-hover)] dark:border-[var(--mw-settings-nav-active)] dark:bg-[var(--mw-settings-nav-surface)] dark:text-[var(--mw-welcome-subtitle)] dark:hover:bg-[var(--mw-settings-nav-active)]",
        variant === "ghost" && "text-[var(--mw-brand)] hover:bg-[var(--mw-brand-bg)]",
        variant === "danger" && "bg-[var(--mw-danger)] text-[var(--primary-foreground)] hover:opacity-90",
        // 次要危险描边（应用管理「撤销授权」，MasterGo 172:09557：1px #E5616E 描边、hover #FFF8F8）。
        variant === "danger-outline" &&
          "border border-[var(--mw-error)] bg-transparent text-[var(--mw-error)] hover:bg-[var(--mw-error-surface)]",
        props.className,
      )}
    >
      {props.children}
    </button>
  );
}

/** 深色下与系统设置「更改」一致：底 #2C4056，保留品牌描边与文字。 */
export const MW_DARK_BRAND_BUTTON =
  "dark:border-[var(--mw-brand)] dark:bg-[var(--mw-workspace-tab-active-bg)] dark:text-[var(--mw-brand)] dark:hover:bg-[var(--mw-workspace-tab-active-bg)]";

/** MobileWork styling adapter for the app-wide Select component.
 * 语言下拉对齐稿 1007:79157/79150：触发器 36h·Gray6 描边·Gray2 文；面板白底·Gray9 边·0 4 10/10% 阴影；项 14/22 Gray2。
 * 深色对齐系统设置 534:26074：底 #3A3B3F，描边与选中 #444548。 */
export function MwSelect(props: {
  value: string;
  onChange: (next: string) => void;
  options: Array<{ value: string; label: string }>;
  disabled?: boolean;
  className?: string;
  contentClassName?: string;
  itemClassName?: string;
  "aria-label"?: string;
}) {
  return (
    <Select
      value={props.value}
      items={props.options}
      onValueChange={(value) => {
        if (value) props.onChange(value);
      }}
    >
      <SelectTrigger
        aria-label={props["aria-label"]}
        disabled={props.disabled}
        className={cn(
          "h-9 gap-5 rounded-[4px] border-[var(--mw-gray-6)] bg-[var(--mw-surface)] px-3 py-0 text-[14px] font-normal leading-[22px] text-[var(--mw-gray-2)] hover:border-[var(--mw-brand)] focus-visible:border-[var(--mw-brand)] focus-visible:ring-0 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:border-[var(--mw-gray-6)] dark:rounded-[3px] dark:!border-[var(--mw-settings-nav-active)] dark:!bg-[var(--mw-settings-nav-surface)] dark:!text-white dark:hover:!border-[var(--mw-brand)]",
          props.className,
        )}
      >
        <SelectValue className="truncate" />
      </SelectTrigger>
      <SelectContent
        side="bottom"
        sideOffset={0}
        align="start"
        className={cn(
          "w-(--anchor-width) min-w-(--anchor-width) rounded-[4px] border border-[var(--mw-gray-9)] bg-[var(--mw-surface)] py-0 text-[var(--mw-gray-2)] shadow-[var(--mw-select-popup-shadow)] ring-0 before:hidden dark:!border-[var(--mw-settings-nav-active)] dark:!bg-[var(--mw-settings-nav-surface)] dark:!text-white",
          props.contentClassName,
        )}
      >
        {props.options.map((option) => (
          <SelectItem
            key={option.value}
            value={option.value}
            className={cn(
              "h-9 gap-2 rounded-none px-3 py-0 text-[14px] font-normal leading-[22px] text-[var(--mw-gray-2)] focus:bg-[var(--mw-gray-9)] data-highlighted:bg-[var(--mw-gray-9)] data-selected:bg-[var(--mw-gray-9)] dark:text-white dark:focus:bg-[var(--mw-settings-nav-active)] dark:data-highlighted:bg-[var(--mw-settings-nav-active)] dark:data-selected:bg-[var(--mw-settings-nav-active)]",
              props.itemClassName,
            )}
          >
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** Plain text input matching the hi-fi field. */
export function MwInput(props: {
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  type?: string;
  className?: string;
  "aria-label"?: string;
}) {
  return (
    <input
      aria-label={props["aria-label"]}
      type={props.type ?? "text"}
      value={props.value}
      placeholder={props.placeholder}
      onChange={(event) => props.onChange(event.target.value)}
      className={cn(
        "h-9 w-full rounded-[3px] border border-[var(--mw-gray-6)] bg-[var(--mw-surface)] px-3 text-[14px] text-[var(--mw-gray-1)] outline-none placeholder:text-[var(--mw-gray-4)] focus:border-[var(--mw-brand)] dark:border-[var(--mw-settings-nav-active)] dark:bg-[var(--mw-settings-nav-surface)] dark:placeholder:text-[var(--mw-gray-4)]",
        props.className,
      )}
    />
  );
}
