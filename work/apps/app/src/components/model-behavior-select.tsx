"use client";

import battery1Icon from "@composer-icons/battery-1.png";
import battery2Icon from "@composer-icons/battery-2.png";
import battery3Icon from "@composer-icons/battery-3.png";
import battery4Icon from "@composer-icons/battery-4.png";

import { t } from "@/i18n";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

type ModelBehaviorOption = {
  value: string | null;
  label: string;
};

type ModelBehaviorSelectProps = {
  value: string | null;
  label: string;
  options?: ModelBehaviorOption[];
  onChange: (value: string | null) => void;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  disabled?: boolean;
  triggerIconSrc?: string;
  triggerClassName?: string;
  /** 紧凑工具栏：隐藏文案，保留图标与下拉箭头。 */
  compact?: boolean;
};

/** 档位图标：按选项顺序（轻量 → 最大）对应 battery-1 → battery-4。 */
const BATTERY_ICONS = [battery1Icon, battery2Icon, battery3Icon, battery4Icon];

// Select 基础组件对子项的悬停背景带高优先级覆盖，蓝色高亮需用 `!` 提升；
// 图标用 mask + bg-current 实现，随文字一起变蓝。对勾指示器（唯一的 svg）隐藏。
const BEHAVIOR_ITEM_CLASS =
  "gap-2.5 rounded-[6px] px-3 py-2.5 pe-3 text-[14px] font-normal text-[#4E5969] " +
  "focus:bg-[#EDF5FF]! focus:text-[#1890FF]! " +
  "data-highlighted:bg-[#EDF5FF]! data-highlighted:text-[#1890FF]! " +
  "data-selected:bg-[#EDF5FF]! data-selected:text-[#1890FF]! " +
  "[&_svg]:hidden";

function BehaviorLevelIcon({ src, className = "size-4" }: { src: string; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`${className} shrink-0 self-center bg-current`}
      style={{
        maskImage: `url(${src})`,
        maskPosition: "center",
        maskRepeat: "no-repeat",
        maskSize: "contain",
        WebkitMaskImage: `url(${src})`,
        WebkitMaskPosition: "center",
        WebkitMaskRepeat: "no-repeat",
        WebkitMaskSize: "contain",
      }}
    />
  );
}

export function ModelBehaviorSelect({
  value,
  label,
  options,
  onChange,
  open,
  onOpenChange,
  disabled = false,
  triggerIconSrc,
  triggerClassName,
  compact = false,
}: ModelBehaviorSelectProps) {
  if (!options?.length) {
    return null;
  }

  const items = options.flatMap((option) =>
    option.value ? [{ value: option.value, label: option.label }] : [],
  );
  const rawValue = value ?? null;
  const selectValue = items.some((option) => option.value === rawValue)
    ? rawValue
    : items[0]?.value ?? null;
  // 输入框上的触发图标跟随当前档位切换（轻量 → 最大对应 battery-1 → battery-4）。
  const selectedIndex = items.findIndex((option) => option.value === selectValue);
  const triggerBatteryIcon = selectedIndex >= 0
    ? BATTERY_ICONS[Math.min(selectedIndex, BATTERY_ICONS.length - 1)]
    : undefined;

  return (
    <Select
      value={selectValue}
      items={items}
      open={open}
      onOpenChange={onOpenChange}
      onValueChange={(nextValue) => {
        const option = options.find((item) => item.value === nextValue);

        if (!option) {
          return;
        }

        onChange(option.value ?? null);
      }}
      disabled={disabled}
    >
      <SelectTrigger
        size="sm"
        disabled={disabled}
        showIndicator
        aria-label={compact ? `思考模式：${label || t("settings.default_label")}` : t("composer.behavior_label")}
        className={
          triggerClassName ??
          "h-10 border-0 bg-transparent px-2.5 py-1 text-sm rounded-md text-gray-10 shadow-none hover:bg-gray-3 hover:text-gray-12 data-[size=sm]:h-8"
        }
      >
        {triggerBatteryIcon ? (
          <BehaviorLevelIcon
            src={triggerBatteryIcon}
            className={compact ? "size-4" : "size-3.5"}
          />
        ) : triggerIconSrc ? (
          <img
            src={triggerIconSrc}
            alt=""
            decoding="async"
            draggable={false}
            className={`shrink-0 object-contain ${compact ? "size-4" : "size-3"}`}
          />
        ) : null}
        {compact ? null : <SelectValue placeholder={label || t("settings.default_label")} />}
      </SelectTrigger>
      <SelectContent
        side="top"
        sideOffset={8}
        align="start"
        className="min-w-[132px] rounded-[10px] border border-[#E7EBF0] bg-white p-1 shadow-[0_12px_32px_rgba(20,36,58,0.12)]"
      >
        {items.map((option, index) => (
          <SelectItem key={option.value} value={option.value} className={BEHAVIOR_ITEM_CLASS}>
            <BehaviorLevelIcon src={BATTERY_ICONS[Math.min(index, BATTERY_ICONS.length - 1)]} className="size-4" />
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
