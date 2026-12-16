/** @jsxImportSource react */
import { useCallback, useEffect, useRef, useState } from "react";
import type { FocusEvent, KeyboardEvent } from "react";
import { Search, X } from "lucide-react";

import { cn } from "@/lib/utils";

/** 连续输入防抖窗口：停顿超过该时长才向父级同步一次 value，避免逐键重渲染导致的卡顿。 */
const DEFAULT_DEBOUNCE_MS = 300;
/** 防抖自动提交窗口：独立于 value 同步，停顿超过该时长才自动提交搜索。 */
const DEFAULT_SUBMIT_DEBOUNCE_MS = 1000;

/** 提交来源：回车 / 失焦 / 防抖停顿 / 清除。清除时 value 恒为 ""，调用方据此与「空值回车」区分。 */
export type SearchSubmitReason = "enter" | "blur" | "debounce" | "clear";

interface SearchInputProps {
  /** 提交回调：回车 / 失焦（submitOnBlur）/ 防抖停顿（submitOnDebounce）/ 清除时触发，
   *  携带最新输入值（清除时为 ""）。触发前已把最新值通过 onChange 同步给父级，
   *  value 参数始终是最新输入。 */
  onSubmit: (value: string, reason: SearchSubmitReason) => void;
  /** 输入值实时同步（已做防抖，默认 300ms）。配合 value 使用；不传则组件自持内部值。 */
  onChange?: (value: string) => void;
  /** 受控外部值（供外部重置/读取，如清除按钮）。不传则组件自持内部值。 */
  value?: string;
  /** 回车时是否触发 onSubmit，默认 true。 */
  submitOnEnter?: boolean;
  /** 失焦时是否触发 onSubmit，默认 false。 */
  submitOnBlur?: boolean;
  /** 停顿 submitDebounceMs（默认 1000ms，独立于 value 同步防抖）无新输入时是否自动触发
   *  onSubmit，默认 false。以停顿时的最终输入值提交（含清空后的空值，供父级重置筛选）；
   *  一个输入爆发期只提交一次。 */
  submitOnDebounce?: boolean;
  placeholder?: string;
  /** 输入 value 同步防抖毫秒数，默认 300。 */
  debounceMs?: number;
  /** 防抖自动提交毫秒数（submitOnDebounce 时生效），默认 1000。 */
  submitDebounceMs?: number;
  /** sm：紧凑尺寸（组织树内通栏）。md：员工市场工具栏 300px 宽。 */
  size?: "sm" | "md";
  /** 覆盖容器宽（数字按 px 处理）。配合 minWidth 时作为最大宽度。 */
  width?: number | string;
  /** 覆盖容器高（数字按 px 处理）。 */
  height?: number | string;
  /** 弹性伸缩下限（px）。提供后容器不再固定宽，而是在 [minWidth, width] 间伸缩：
   *  以 minWidth 为 flex-basis，多余空间被撑满到width，从而只在缩到 minWidth 仍放不下时才换行。 */
  minWidth?: number;
  /** 有值时是否显示清除按钮，默认显示。 */
  showClear?: boolean;
  className?: string;
}

const toCss = (v: number | string): string => (typeof v === "number" ? `${v}px` : v);

/**
 * 员工市场搜索框：Search 图标前缀 + 输入框 + 有值时默认显示清除按钮。
 *
 * 输入采用「内部值 + 防抖同步」：逐键只更新内部状态并重置定时器，停顿 debounceMs 后才
 * 向父级触发一次 onChange（仅受控用法），避免连续输入时父级（大列表）逐键重渲染。
 * 回车 / 失焦 / 防抖停顿 / 清除统一通过单个 onSubmit 回调上报，组件内部负责：Enter 判断、
 * 输入法组合键守卫、清除按钮、失焦同步等，调用方无需关心事件细节。三个提交触发点
 * （submitOnEnter / submitOnBlur / submitOnDebounce）均可独立开关，默认只启用回车。
 */
export function SearchInput({
  value: externalValue,
  onChange,
  onSubmit,
  submitOnEnter = true,
  submitOnBlur = false,
  submitOnDebounce = false,
  placeholder,
  debounceMs = DEFAULT_DEBOUNCE_MS,
  submitDebounceMs = DEFAULT_SUBMIT_DEBOUNCE_MS,
  size = "md",
  width,
  height,
  minWidth,
  showClear = true,
  className,
}: SearchInputProps) {
  const [internalValue, setInternalValue] = useState(externalValue ?? "");
  // 受控用法：外部传入 value 时，外部值变化（如父级清除）需同步回内部状态
  const controlled = externalValue !== undefined;

  // 始终指向最新回调，避免防抖定时器/事件回调捕获过期引用
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onSubmitRef = useRef(onSubmit);
  onSubmitRef.current = onSubmit;
  // 定时器回调内使用，避免闭包捕获过期开关值
  const submitOnDebounceRef = useRef(submitOnDebounce);
  submitOnDebounceRef.current = submitOnDebounce;

  // 最近一次输入值（未防抖），提交动作以它为准
  const latestValueRef = useRef(externalValue ?? "");
  // 待触发的 value 同步防抖定时器
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 待触发的防抖自动提交定时器（独立窗口，默认 1000ms）
  const submitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 输入框是否聚焦：聚焦期间内部值优先，外部 value 变化不覆盖进行中的输入
  const focusedRef = useRef(false);
  // 清除按钮引用：失焦目标是它时不触发 blur 提交（由清除按钮自身的 onSubmit("", "clear") 负责）
  const clearBtnRef = useRef<HTMLButtonElement | null>(null);

  // 受控模式：外部 value 变化时同步内部状态；输入聚焦期间以内部状态为准
  useEffect(() => {
    if (!controlled || focusedRef.current || externalValue === latestValueRef.current) return;
    latestValueRef.current = externalValue;
    setInternalValue(externalValue);
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (submitTimerRef.current) {
      clearTimeout(submitTimerRef.current);
      submitTimerRef.current = null;
    }
  }, [controlled, externalValue]);

  // 卸载时清理待触发的定时器
  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      if (submitTimerRef.current) clearTimeout(submitTimerRef.current);
    },
    [],
  );

  // 显式提交前同步 value 并取消待触发的防抖提交：回车等提交路径调用，
  // 防止随后与防抖自动提交重复触发（仅在有待触发定时器时执行，避免重复触发）
  const flush = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
      onChangeRef.current?.(latestValueRef.current);
    }
    if (submitTimerRef.current) {
      clearTimeout(submitTimerRef.current);
      submitTimerRef.current = null;
    }
  }, []);

  // 仅同步 value、不取消防抖提交定时器：失焦但未开启 submitOnBlur 时调用，
  // 让停顿满 submitDebounceMs 的防抖自动提交照常触发，不被失焦吞掉
  const flushValue = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
      onChangeRef.current?.(latestValueRef.current);
    }
  }, []);

  const handleChange = (next: string) => {
    latestValueRef.current = next;
    setInternalValue(next);
    // 无 value 同步且未开启防抖提交时，无需调度定时器（如非受控用法）
    if (!onChangeRef.current && !submitOnDebounceRef.current) return;
    // value 同步防抖：停顿 debounceMs 后向父级同步一次值
    if (onChangeRef.current) {
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        onChangeRef.current?.(next);
      }, debounceMs);
    }
    // 防抖自动提交：独立窗口 submitDebounceMs，以停顿时的最终值提交（含清空后的空值）
    if (submitOnDebounceRef.current) {
      if (submitTimerRef.current) clearTimeout(submitTimerRef.current);
      submitTimerRef.current = setTimeout(() => {
        submitTimerRef.current = null;
        onSubmitRef.current(next, "debounce");
      }, submitDebounceMs);
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    // 中文输入法组合中按回车是确认候选词，不应触发搜索
    if (e.nativeEvent.isComposing) return;
    if (e.key !== "Enter") return;
    if (!submitOnEnter) return;
    flush();
    onSubmitRef.current(latestValueRef.current, "enter");
  };

  const handleBlur = (e: FocusEvent<HTMLInputElement>) => {
    focusedRef.current = false;
    // 同步最新值（失焦也保证父级 query 及时）；不取消防抖提交定时器，
    // 无 submitOnBlur 时停顿满 submitDebounceMs 的自动提交仍应触发
    flushValue();
    // 失焦目标是清除按钮时跳过 blur 提交：blur 先于 click 触发，随后按钮的
    // onSubmit("", "clear") 会提交一次，避免与这里的 blur 提交重复
    if (clearBtnRef.current && e.relatedTarget === clearBtnRef.current) {
      return;
    }
    if (submitOnBlur) {
      // 即将显式提交，取消待触发的防抖提交，避免双触发
      if (submitTimerRef.current) {
        clearTimeout(submitTimerRef.current);
        submitTimerRef.current = null;
      }
      onSubmitRef.current(latestValueRef.current, "blur");
    }
  };

  const handleClear = () => {
    latestValueRef.current = "";
    setInternalValue("");
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (submitTimerRef.current) {
      clearTimeout(submitTimerRef.current);
      submitTimerRef.current = null;
    }
    onChangeRef.current?.("");
    onSubmitRef.current("", "clear");
  };

  const compact = size === "sm";
  const fluid = minWidth !== undefined;
  return (
    <div
      style={{
        ...(fluid
          ? {
              flex: `1 1 ${minWidth}px`,
              maxWidth: width !== undefined ? toCss(width) : "initial",
              minWidth: `${minWidth}px`,
            }
          : { width: width !== undefined ? toCss(width) : compact ? "100%" : "300px" }),
        height: height !== undefined ? toCss(height) : compact ? "30px" : "32px",
      }}
      className={cn(
        "flex items-center rounded-[4px] border border-[var(--mw-divider)] bg-[var(--staff-market-field-bg)] transition-colors focus-within:border-[var(--mw-brand)]",
        compact ? "gap-1 px-2" : "gap-[8px] px-[8px]",
        fluid ? "min-w-0" : "shrink-0",
        className,
      )}
    >
      <Search
        className={cn("shrink-0 text-[var(--staff-market-icon-muted)]", compact ? "size-3.5" : "size-4")}
      />
      <input
        type="text"
        value={internalValue}
        onChange={(e) => handleChange(e.currentTarget.value)}
        onKeyDown={handleKeyDown}
        onFocus={() => {
          focusedRef.current = true;
        }}
        onBlur={handleBlur}
        placeholder={placeholder}
        className={cn(
          "min-w-0 flex-1 bg-transparent text-[var(--staff-market-text-title)] outline-none placeholder:text-[var(--staff-market-icon-muted)]",
          compact ? "text-[13px] leading-[20px]" : "text-[14px] leading-[22px]",
          // 仅在 placeholder 场景（值为空）让超长占位文字显示「...」；一旦输入即恢复横向滚动
          internalValue ? "" : "overflow-hidden text-ellipsis",
        )}
      />
      {showClear && internalValue ? (
        <button
          ref={clearBtnRef}
          type="button"
          aria-label="清除"
          onClick={handleClear}
          className="flex size-4 shrink-0 items-center justify-center rounded-full bg-[var(--mw-gray-6)] text-white transition-colors hover:bg-[var(--mw-gray-4)]"
        >
          <X className="size-3" strokeWidth={2.5} />
        </button>
      ) : null}
    </div>
  );
}