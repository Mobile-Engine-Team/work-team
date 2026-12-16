/** @jsxImportSource react */
import * as React from "react";
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, CalendarDays } from "lucide-react";

import { cn } from "@/lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";

// Design spec (MasterGo layer 367:67178):
// Input: 32px tall, radius 6px, date-time display + calendar icon
// Calendar: 280px wide, 40px header with year+month nav (same layout as date-range-picker)
//   Left: << (prev year) < (prev month) | Right: > (next month) >> (next year)
// Date cells: 24×24 pill, 14px text, gap-1.5 rows
// Time panel: 156px wide, 3 columns (hours/minutes/seconds), 38px header
// Footer: 50px tall, top border, "此刻" / "取消" / "确定" buttons

const WEEKDAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
const MONTH_FORMAT = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "long" });

function buildCalendarGrid(year: number, month: number): (Date | null)[][] {
  const first = new Date(year, month, 1);
  const startDay = first.getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const prevMonthDays = new Date(year, month, 0).getDate();

  const cells: (Date | null)[][] = [];
  let dayCursor = prevMonthDays - startDay + 1;

  for (let row = 0; row < 6; row++) {
    const rowCells: (Date | null)[] = [];
    for (let col = 0; col < 7; col++) {
      if (row === 0 && col < startDay) {
        rowCells.push(new Date(year, month - 1, dayCursor++));
      } else {
        const dayNum = row * 7 + col - startDay + 1;
        if (dayNum <= daysInMonth) {
          rowCells.push(new Date(year, month, dayNum));
        } else {
          rowCells.push(new Date(year, month + 1, dayNum - daysInMonth));
        }
      }
    }
    cells.push(rowCells);
  }
  return cells;
}

function isSameDay(a: Date | null | undefined, b: Date | null | undefined) {
  if (!a || !b) return false;
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

interface CalendarGridProps {
  year: number;
  month: number;
  selected: Date | null;
  onPrevYear: () => void;
  onPrevMonth: () => void;
  onNextMonth: () => void;
  onNextYear: () => void;
  onSelectDay: (date: Date) => void;
  disabledBefore?: Date;
}

function CalendarGrid({
  year,
  month,
  selected,
  onPrevYear,
  onPrevMonth,
  onNextMonth,
  onNextYear,
  onSelectDay,
  disabledBefore,
}: CalendarGridProps) {
  const grid = buildCalendarGrid(year, month);
  const today = new Date();

  return (
    <div className="flex w-[280px] flex-col">
      {/* Header: 40px, bottom border, nav + title + nav */}
      <div className="flex h-10 items-center justify-between border-b border-[var(--mw-gray-6)] px-2">
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={onPrevYear}
            className="flex h-5 w-5 items-center justify-center rounded text-[var(--mw-gray-3)] hover:bg-[var(--mw-gray-9)] hover:text-[var(--mw-gray-1)]"
          >
            <ChevronsLeft className="size-3.5" />
          </button>
          <button
            type="button"
            onClick={onPrevMonth}
            className="flex h-5 w-5 items-center justify-center rounded text-[var(--mw-gray-3)] hover:bg-[var(--mw-gray-9)] hover:text-[var(--mw-gray-1)]"
          >
            <ChevronLeft className="size-3" />
          </button>
        </div>
        <span className="text-sm font-medium leading-[22px] text-[var(--mw-gray-1)]">
          {MONTH_FORMAT.format(new Date(year, month, 1))}
        </span>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={onNextMonth}
            className="flex h-5 w-5 items-center justify-center rounded text-[var(--mw-gray-3)] hover:bg-[var(--mw-gray-9)] hover:text-[var(--mw-gray-1)]"
          >
            <ChevronRight className="size-3" />
          </button>
          <button
            type="button"
            onClick={onNextYear}
            className="flex h-5 w-5 items-center justify-center rounded text-[var(--mw-gray-3)] hover:bg-[var(--mw-gray-9)] hover:text-[var(--mw-gray-1)]"
          >
            <ChevronsRight className="size-3.5" />
          </button>
        </div>
      </div>

      {/* Calendar body: 8px vertical padding, 12px horizontal, 4px row gap */}
      <div className="flex flex-col gap-1 py-2 px-3">
        {/* Weekday row */}
        <div className="flex">
          {WEEKDAYS.map((w) => (
            <div key={w} className="flex h-7 flex-1 items-center justify-center text-sm leading-[22px] text-[var(--mw-gray-4)]">
              {w}
            </div>
          ))}
        </div>
        {/* Date rows */}
        {grid.map((row, rowIdx) => (
          <div key={rowIdx} className="flex">
            {row.map((day, colIdx) => {
              if (!day) return <div key={colIdx} className="h-6 flex-1" />;
              const inCurrentMonth = day.getMonth() === month;
              const isToday = isSameDay(day, today);
              const isSelected = isSameDay(day, selected);

              let disabled = false;
              if (disabledBefore) {
                const dTs = new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
                const minTs = new Date(disabledBefore.getFullYear(), disabledBefore.getMonth(), disabledBefore.getDate()).getTime();
                if (dTs < minTs) disabled = true;
              }

              let cls = "flex h-6 w-6 items-center justify-center rounded-full text-sm leading-[22px] transition-colors ";
              if (!inCurrentMonth || disabled) {
                cls += "text-[var(--mw-gray-5)] cursor-not-allowed ";
              } else if (isSelected) {
                cls += "bg-[var(--mw-brand)] text-[var(--mw-surface)] ";
              } else if (isToday) {
                cls += "text-[var(--mw-brand)] hover:bg-[var(--mw-gray-9)] ";
              } else {
                cls += "text-[var(--mw-gray-1)] hover:bg-[var(--mw-gray-9)] ";
              }

              return (
                <div key={colIdx} className="flex h-7 flex-1 items-center justify-center">
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => !disabled && onSelectDay(day)}
                    className={cls}
                  >
                    {day.getDate()}
                  </button>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

interface TimePanelProps {
  hour: number;
  minute: number;
  second: number;
  showSeconds: boolean;
  onHourChange: (h: number) => void;
  onMinuteChange: (m: number) => void;
  onSecondChange: (s: number) => void;
}

function TimePanel({ hour, minute, second, showSeconds, onHourChange, onMinuteChange, onSecondChange }: TimePanelProps) {
  const hours = Array.from({ length: 24 }, (_, i) => i);
  const minutes = Array.from({ length: 60 }, (_, i) => i);
  const seconds = Array.from({ length: 60 }, (_, i) => i);

  const ITEM_HEIGHT = 33;
  const VISIBLE_ROWS = 7;
  const COLUMN_HEIGHT = ITEM_HEIGHT * VISIBLE_ROWS; // 231px
  const CENTER_INDEX = 3; // 4th row (0-indexed)
  // Top/bottom padding inside each scroll column so first & last items can reach center
  const EDGE_PADDING = CENTER_INDEX * ITEM_HEIGHT; // 99px

  const hourRef = React.useRef<HTMLDivElement>(null);
  const minuteRef = React.useRef<HTMLDivElement>(null);
  const secondRef = React.useRef<HTMLDivElement>(null);

  // Track which value is currently centered in each column
  const [centeredHour, setCenteredHour] = React.useState(hour);
  const [centeredMinute, setCenteredMinute] = React.useState(minute);
  const [centeredSecond, setCenteredSecond] = React.useState(second);

  const scrollTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  // With top/bottom spacers of EDGE_PADDING, centering value v = scrollTop v * ITEM_HEIGHT
  const scrollToCenter = (ref: React.RefObject<HTMLDivElement | null>, val: number) => {
    const el = ref.current;
    if (!el) return;
    el.scrollTop = val * ITEM_HEIGHT;
  };

  React.useEffect(() => { scrollToCenter(hourRef, hour); setCenteredHour(hour); }, [hour]);
  React.useEffect(() => { scrollToCenter(minuteRef, minute); setCenteredMinute(minute); }, [minute]);
  React.useEffect(() => { scrollToCenter(secondRef, second); setCenteredSecond(second); }, [second]);

  // On scroll: update the centered value continuously
  const handleScroll = (
    e: React.UIEvent<HTMLDivElement>,
    allValues: number[],
    setCentered: (v: number) => void,
    onChange: (v: number) => void,
  ) => {
    const target = e.currentTarget;
    // With EDGE_PADDING spacer, the centered item index = round(scrollTop / ITEM_HEIGHT)
    const centeredIndex = Math.round(target.scrollTop / ITEM_HEIGHT);
    const clamped = Math.max(0, Math.min(allValues.length - 1, centeredIndex));
    const val = allValues[clamped];
    setCentered(val);

    // Debounced auto-commit: when scrolling stops, commit the value
    if (scrollTimer.current) clearTimeout(scrollTimer.current);
    scrollTimer.current = setTimeout(() => {
      onChange(val);
      // Snap to exact center
      target.scrollTo({ top: clamped * ITEM_HEIGHT, behavior: "smooth" });
    }, 150);
  };

  const colCls =
    "flex-1 overflow-y-auto px-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden";

  const itemCls = (isCentered: boolean) =>
    cn(
      "flex h-[33px] w-full flex-shrink-0 items-center justify-center rounded text-sm leading-[22px] transition-colors",
      isCentered
        ? "font-medium text-[var(--mw-gray-1)]"
        : "text-[#7C8085]",
    );

  // Helper: get column's scroll handler bound to its values
  const makeScrollHandler = (
    values: number[],
    setCentered: (v: number) => void,
    onChange: (v: number) => void,
  ) => (e: React.UIEvent<HTMLDivElement>) => handleScroll(e, values, setCentered, onChange);

  return (
    <div className={`flex h-full flex-col border-l border-[var(--mw-gray-6)] ${showSeconds ? "w-[156px]" : "w-[104px]"}`}>
      {/* Header spacer: 40px with bottom border */}
      <div className="flex h-10 items-center justify-center border-b border-[var(--mw-gray-6)]" />
      {/* Time columns: 7 rows visible, center row has selection lines */}
      <div className="relative flex flex-1 overflow-hidden">
        {/* Center row selection indicator: two horizontal lines spanning all 3 columns */}
        <div
          aria-hidden
          className="pointer-events-none absolute left-0 right-0 z-10 border-y border-[var(--mw-gray-6)]"
          style={{ top: CENTER_INDEX * ITEM_HEIGHT, height: ITEM_HEIGHT }}
        />
        <div
          ref={hourRef}
          onScroll={makeScrollHandler(hours, setCenteredHour, onHourChange)}
          className={colCls}
          style={{ height: COLUMN_HEIGHT, maxHeight: COLUMN_HEIGHT }}
        >
          <div style={{ height: EDGE_PADDING, flexShrink: 0 }} />
          {hours.map((h) => (
            <button
              key={h}
              data-val={h}
              type="button"
              onClick={() => { onHourChange(h); scrollToCenter(hourRef, h); setCenteredHour(h); }}
              className={itemCls(h === centeredHour)}
            >
              {String(h).padStart(2, "0")}
            </button>
          ))}
          <div style={{ height: EDGE_PADDING, flexShrink: 0 }} />
        </div>
        <div
          ref={minuteRef}
          onScroll={makeScrollHandler(minutes, setCenteredMinute, onMinuteChange)}
          className={`${colCls} border-[var(--mw-gray-6)]`}
          style={{ height: COLUMN_HEIGHT, maxHeight: COLUMN_HEIGHT }}
        >
          <div style={{ height: EDGE_PADDING, flexShrink: 0 }} />
          {minutes.map((m) => (
            <button
              key={m}
              data-val={m}
              type="button"
              onClick={() => { onMinuteChange(m); scrollToCenter(minuteRef, m); setCenteredMinute(m); }}
              className={itemCls(m === centeredMinute)}
            >
              {String(m).padStart(2, "0")}
            </button>
          ))}
          <div style={{ height: EDGE_PADDING, flexShrink: 0 }} />
        </div>
        {showSeconds && (
          <div
            ref={secondRef}
            onScroll={makeScrollHandler(seconds, setCenteredSecond, onSecondChange)}
            className={`${colCls} border-[var(--mw-gray-6)]`}
            style={{ height: COLUMN_HEIGHT, maxHeight: COLUMN_HEIGHT }}
          >
            <div style={{ height: EDGE_PADDING, flexShrink: 0 }} />
            {seconds.map((s) => (
              <button
                key={s}
                data-val={s}
                type="button"
                onClick={() => { onSecondChange(s); scrollToCenter(secondRef, s); setCenteredSecond(s); }}
                className={itemCls(s === centeredSecond)}
              >
                {String(s).padStart(2, "0")}
              </button>
            ))}
            <div style={{ height: EDGE_PADDING, flexShrink: 0 }} />
          </div>
        )}
      </div>
    </div>
  );
}

function formatDateTime(d: Date | null, showSeconds: boolean): string {
  if (!d) return "";
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const h = String(d.getHours()).padStart(2, "0");
  const min = String(d.getMinutes()).padStart(2, "0");
  if (!showSeconds) return `${y}/${m}/${day} ${h}:${min}`;
  const s = String(d.getSeconds()).padStart(2, "0");
  return `${y}/${m}/${day} ${h}:${min}:${s}`;
}

export interface DateTimePickerProps {
  value: string;
  onChange: (isoDate: string) => void;
  placeholder?: string;
  className?: string;
  minDate?: Date;
  showSeconds?: boolean;
  /** Popover 展开方向。默认 "bottom"（向下展开）；空间不足时调用方传 "top" 向上展开。 */
  side?: "top" | "bottom";
}

export function DateTimePicker({ value, onChange, placeholder, className, minDate, showSeconds = true, side = "bottom" }: DateTimePickerProps) {
  const [open, setOpen] = React.useState(false);

  const parsed = React.useMemo(() => {
    if (!value) return null;
    const ts = Date.parse(value);
    return Number.isNaN(ts) ? null : new Date(ts);
  }, [value]);

  const [tempDate, setTempDate] = React.useState<Date>(parsed ?? new Date());
  const [viewYear, setViewYear] = React.useState(tempDate.getFullYear());
  const [viewMonth, setViewMonth] = React.useState(tempDate.getMonth());

  React.useEffect(() => {
    if (parsed) {
      setTempDate(parsed);
      setViewYear(parsed.getFullYear());
      setViewMonth(parsed.getMonth());
    }
  }, [value]);

  const handlePrevYear = () => setViewYear((y) => y - 1);
  const handleNextYear = () => setViewYear((y) => y + 1);

  const handlePrevMonth = () => {
    setViewMonth((m) => {
      if (m === 0) {
        setViewYear((y) => y - 1);
        return 11;
      }
      return m - 1;
    });
  };

  const handleNextMonth = () => {
    setViewMonth((m) => {
      if (m === 11) {
        setViewYear((y) => y + 1);
        return 0;
      }
      return m + 1;
    });
  };

  const handleSelectDay = (date: Date) => {
    const next = new Date(tempDate);
    next.setFullYear(date.getFullYear(), date.getMonth(), date.getDate());
    setTempDate(next);
  };

  const handleConfirm = () => {
    if (minDate && tempDate <= minDate) return;
    onChange(tempDate.toISOString());
    setOpen(false);
  };

  const handleNow = () => {
    const now = new Date();
    setTempDate(now);
    setViewYear(now.getFullYear());
    setViewMonth(now.getMonth());
  };

  const displayValue = formatDateTime(parsed, showSeconds);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        className={cn(
          "flex h-8 w-full items-center gap-2 rounded-md border border-[var(--mw-gray-6)] bg-[var(--mw-surface)] pl-1 pr-2 py-1 text-sm leading-[22px] transition-colors hover:border-[var(--mw-brand)] focus-visible:border-[var(--mw-brand)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D9E1FF]",
          !displayValue && "text-[var(--mw-gray-4)]",
          className,
        )}
      >
        <span>{displayValue || placeholder || "选择日期时间"}</span>
        <span className="ml-auto text-[var(--mw-gray-4)]">
          <CalendarDays className="size-3.5" />
        </span>
      </PopoverTrigger>
      <PopoverContent align="start" side={side} className="w-auto gap-0 overflow-hidden rounded-md bg-[var(--mw-dropdown-surface)] p-0" sideOffset={4}>
        <div className="flex h-[276px] bg-[var(--mw-dropdown-surface)]">
          {/* Left: calendar */}
          <div className="flex flex-col">
            <CalendarGrid
              year={viewYear}
              month={viewMonth}
              selected={tempDate}
              onPrevYear={handlePrevYear}
              onPrevMonth={handlePrevMonth}
              onNextMonth={handleNextMonth}
              onNextYear={handleNextYear}
              onSelectDay={handleSelectDay}
              disabledBefore={minDate}
            />
          </div>
          {/* Right: time panel */}
          <TimePanel
            hour={tempDate.getHours()}
            minute={tempDate.getMinutes()}
            second={tempDate.getSeconds()}
            showSeconds={showSeconds}
            onHourChange={(h) => {
              const next = new Date(tempDate);
              next.setHours(h);
              setTempDate(next);
            }}
            onMinuteChange={(m) => {
              const next = new Date(tempDate);
              next.setMinutes(m);
              setTempDate(next);
            }}
            onSecondChange={(s) => {
              const next = new Date(tempDate);
              next.setSeconds(s);
              setTempDate(next);
            }}
          />
        </div>
        {/* Footer: 50px tall, top border, 12px padding, buttons 26px tall */}
        <div className="flex h-[50px] items-center justify-between border-t border-[var(--mw-gray-6)] bg-[var(--mw-dropdown-surface)] p-3">
          <button
            type="button"
            onClick={handleNow}
            className="h-[26px] rounded px-2 text-sm text-[var(--mw-brand)] hover:bg-[var(--mw-brand-bg)]"
          >
            此刻
          </button>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="h-[26px] rounded px-2 text-sm text-[var(--mw-gray-3)] hover:text-[var(--mw-gray-1)]"
            >
              取消
            </button>
            <button
              type="button"
              onClick={handleConfirm}
              disabled={minDate ? tempDate <= minDate : false}
              className="h-[26px] rounded px-2 text-sm text-white disabled:cursor-not-allowed disabled:opacity-50"
              style={{ backgroundColor: "var(--mw-brand)" }}
            >
              确定
            </button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
