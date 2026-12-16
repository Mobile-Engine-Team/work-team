/** @jsxImportSource react */
import * as React from "react";
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, CalendarDays, X } from "lucide-react";

import { cn } from "@/lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";

// Design spec (MasterGo layer 367:67178) — restored from design mockup:
// Input: 32px tall, radius 6px, date range + clear(X) + calendar icon
// Calendar: dual-month, 280px each, 40px header with year+month nav
//   Left calendar: << (prev year) < (prev month) | Right: > (next month) >> (next year)
// Date cells: 24×24 pill, 14px text, fixed size
//   Today: brand text color (no bg) | Selected: brand bg + white | In-range: brand-bg bar, default text
//   Inactive (non-current-month) dates in range: NO bar bg, keep gray text
// No footer — selection is immediate (click start, click end → auto-confirm)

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

function isBetweenDay(day: Date, start: Date | null | undefined, end: Date | null | undefined) {
  if (!start || !end) return false;
  const d = new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
  const s = new Date(start.getFullYear(), start.getMonth(), start.getDate()).getTime();
  const e = new Date(end.getFullYear(), end.getMonth(), end.getDate()).getTime();
  return d > s && d < e;
}

interface CalendarGridProps {
  year: number;
  month: number;
  rangeStart: Date | null;
  rangeEnd: Date | null;
  hoverDate: Date | null;
  onPrevYear: () => void;
  onPrevMonth: () => void;
  onNextMonth: () => void;
  onNextYear: () => void;
  onSelectDay: (date: Date) => void;
  onHoverDay: (date: Date | null) => void;
  disabledBefore?: Date;
  showPrevNav: boolean;
  showNextNav: boolean;
}

function CalendarGrid({
  year,
  month,
  rangeStart,
  rangeEnd,
  hoverDate,
  onPrevYear,
  onPrevMonth,
  onNextMonth,
  onNextYear,
  onSelectDay,
  onHoverDay,
  disabledBefore,
  showPrevNav,
  showNextNav,
}: CalendarGridProps) {
  const grid = buildCalendarGrid(year, month);
  const today = new Date();

  return (
    <div className="flex w-[280px] flex-col">
      {/* Header: 40px, bottom border, nav + title + nav */}
      <div className="flex h-10 items-center justify-between border-b border-[var(--mw-gray-6)] px-2">
        <div className="flex items-center gap-0.5">
          {showPrevNav ? (
            <>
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
            </>
          ) : null}
        </div>
        <span className="text-sm font-medium leading-[22px] text-[var(--mw-gray-1)]">
          {MONTH_FORMAT.format(new Date(year, month, 1))}
        </span>
        <div className="flex items-center gap-0.5">
          {showNextNav ? (
            <>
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
            </>
          ) : null}
        </div>
      </div>

      {/* Calendar body */}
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
              if (!day) return <div key={colIdx} className="h-7 flex-1" />;
              const inCurrentMonth = day.getMonth() === month;
              const isToday = isSameDay(day, today);
              const isStart = isSameDay(day, rangeStart);
              const isEnd = isSameDay(day, rangeEnd);
              const isSelected = isStart || isEnd;
              const isInRange = rangeStart && rangeEnd && isBetweenDay(day, rangeStart, rangeEnd);
              const isPreview = rangeStart && !rangeEnd && hoverDate && isBetweenDay(day, rangeStart, hoverDate);

              let disabled = false;
              if (disabledBefore) {
                const dTs = new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
                const minTs = new Date(disabledBefore.getFullYear(), disabledBefore.getMonth(), disabledBefore.getDate()).getTime();
                if (dTs < minTs) disabled = true;
              }

              // Range bar: only show for dates IN the current month (not inactive/adjacent-month dates).
              // - Start day: right half has bar bg (left half is the solid circle)
              // - End day: left half has bar bg (right half is the solid circle)
              // - In-range day: full width bar bg
              const activeInRange = inCurrentMonth && !disabled && (isInRange || isPreview);
              const showBarLeft = !isStart && ((isEnd && inCurrentMonth && !disabled) || activeInRange);
              const showBarRight = !isEnd && ((isStart && inCurrentMonth && !disabled) || activeInRange);

              // Cell (pill) styling — 24×24 fixed, no extra text color for range
              let cls = "flex h-6 w-6 items-center justify-center rounded-full text-sm leading-[22px] transition-colors ";
              if (!inCurrentMonth || disabled) {
                cls += "text-[var(--mw-gray-5)] cursor-not-allowed ";
              } else if (isSelected) {
                cls += "bg-[var(--mw-brand)] text-[var(--mw-surface)] ";
              } else if (isInRange || isPreview) {
                cls += "text-[var(--mw-gray-1)] ";
              } else if (isToday) {
                cls += "text-[var(--mw-brand)] hover:bg-[var(--mw-gray-9)] ";
              } else {
                cls += "text-[var(--mw-gray-1)] hover:bg-[var(--mw-gray-9)] ";
              }

              return (
                <div
                  key={colIdx}
                  className="relative flex h-7 flex-1 items-center justify-center"
                >
                  {/* Range bar background (left half) — only for active dates */}
                  {showBarLeft ? (
                    <div className="absolute inset-y-0 left-0 right-1/2 bg-[var(--mw-range-bg)]" />
                  ) : null}
                  {/* Range bar background (right half) — only for active dates */}
                  {showBarRight ? (
                    <div className="absolute inset-y-0 left-1/2 right-0 bg-[var(--mw-range-bg)]" />
                  ) : null}
                  {/* Date pill */}
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => !disabled && onSelectDay(day)}
                    onMouseEnter={() => !disabled && onHoverDay(day)}
                    onMouseLeave={() => onHoverDay(null)}
                    className={cn("relative z-10", cls)}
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

function formatDate(d: Date | null): string {
  if (!d) return "";
  return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}`;
}

export interface DateRangePickerProps {
  startValue: string;
  endValue: string;
  onStartChange: (iso: string) => void;
  onEndChange: (iso: string) => void;
  placeholder?: string;
  className?: string;
  minDate?: Date;
  /** Popover 展开方向。默认 "bottom"（向下展开）；空间不足时调用方传 "top" 向上展开。 */
  side?: "top" | "bottom";
}

export function DateRangePicker({
  startValue,
  endValue,
  onStartChange,
  onEndChange,
  className,
  minDate,
  side = "bottom",
}: DateRangePickerProps) {
  const [open, setOpen] = React.useState(false);

  const parsedStart = React.useMemo(() => {
    if (!startValue) return null;
    const ts = Date.parse(startValue);
    return Number.isNaN(ts) ? null : new Date(ts);
  }, [startValue]);

  const parsedEnd = React.useMemo(() => {
    if (!endValue) return null;
    const ts = Date.parse(endValue);
    return Number.isNaN(ts) ? null : new Date(ts);
  }, [endValue]);

  const [rangeStart, setRangeStart] = React.useState<Date | null>(parsedStart);
  const [rangeEnd, setRangeEnd] = React.useState<Date | null>(parsedEnd);
  const [hoverDate, setHoverDate] = React.useState<Date | null>(null);

  const anchorDate = parsedStart ?? new Date();
  const [viewYear, setViewYear] = React.useState(anchorDate.getFullYear());
  const [viewMonth, setViewMonth] = React.useState(anchorDate.getMonth());

  React.useEffect(() => {
    if (parsedStart) {
      setRangeStart(parsedStart);
    } else {
      setRangeStart(null);
    }
    if (parsedEnd) {
      setRangeEnd(parsedEnd);
    } else {
      setRangeEnd(null);
    }
    if (parsedStart) {
      setViewYear(parsedStart.getFullYear());
      setViewMonth(parsedStart.getMonth());
    }
  }, [startValue, endValue]);

  const rightDate = new Date(viewYear, viewMonth + 1, 1);
  const rightYear = rightDate.getFullYear();
  const rightMonth = rightDate.getMonth();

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
    if (!rangeStart) {
      // First date in range
      setRangeStart(date);
    } else if (!rangeEnd) {
      // Second date — confirm immediately
      let start = rangeStart;
      let end = date;
      if (end < start) {
        [start, end] = [end, start];
      }
      setRangeStart(start);
      setRangeEnd(end);
      const s = new Date(start);
      s.setHours(0, 0, 0, 0);
      const e = new Date(end);
      e.setHours(23, 59, 0, 0);
      onStartChange(s.toISOString());
      onEndChange(e.toISOString());
      setOpen(false);
    } else {
      // Already have a range — start new selection
      setRangeStart(date);
      setRangeEnd(null);
    }
  };

  const handleClear = (e: React.MouseEvent) => {
    e.stopPropagation();
    setRangeStart(null);
    setRangeEnd(null);
    onStartChange("");
    onEndChange("");
  };

  const startDisplay = formatDate(parsedStart);
  const endDisplay = formatDate(parsedEnd);

  const hasValue = !!(startValue || endValue);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        className={cn(
          "flex h-8 w-full items-center gap-2 rounded-md border border-[var(--mw-gray-6)] bg-[var(--mw-surface)] pl-1 pr-2 py-1 text-sm leading-[22px] transition-colors hover:border-[var(--mw-brand)] focus-visible:border-[var(--mw-brand)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D9E1FF]",
          className,
        )}
      >
        {hasValue ? (
          <>
            <span className="text-[var(--mw-gray-1)]">{startDisplay || "—"}</span>
            <span className="text-[var(--mw-gray-4)]">-</span>
            <span className="text-[var(--mw-gray-1)]">{endDisplay || "—"}</span>
            <button
              type="button"
              onClick={handleClear}
              className="ml-auto flex h-4 w-4 items-center justify-center rounded text-[var(--mw-gray-4)] hover:text-[var(--mw-gray-1)]"
              aria-label="清除日期"
            >
              <X className="size-3" />
            </button>
          </>
        ) : (
          <>
            <span className="text-[var(--mw-gray-4)]">选择日期范围</span>
            <span className="ml-auto text-[var(--mw-gray-4)]">
              <CalendarDays className="size-3.5" />
            </span>
          </>
        )}
      </PopoverTrigger>
      <PopoverContent align="start" side={side} className="w-auto overflow-hidden rounded-md border border-[var(--mw-gray-6)] bg-[var(--mw-dropdown-surface)] p-0 shadow-[var(--mw-component-shadow-2)]" sideOffset={4}>
        <div className="flex bg-[var(--mw-dropdown-surface)]">
          {/* Left calendar: prev year + prev month nav */}
          <CalendarGrid
            year={viewYear}
            month={viewMonth}
            rangeStart={rangeStart}
            rangeEnd={rangeEnd}
            hoverDate={hoverDate}
            onPrevYear={handlePrevYear}
            onPrevMonth={handlePrevMonth}
            onNextMonth={() => {}}
            onNextYear={() => {}}
            onSelectDay={handleSelectDay}
            onHoverDay={setHoverDate}
            disabledBefore={minDate}
            showPrevNav
            showNextNav={false}
          />
          {/* Divider between two calendars */}
          <div className="w-px bg-[var(--mw-gray-6)]" />
          {/* Right calendar: next month + next year nav */}
          <CalendarGrid
            year={rightYear}
            month={rightMonth}
            rangeStart={rangeStart}
            rangeEnd={rangeEnd}
            hoverDate={hoverDate}
            onPrevYear={() => {}}
            onPrevMonth={() => {}}
            onNextMonth={handleNextMonth}
            onNextYear={handleNextYear}
            onSelectDay={handleSelectDay}
            onHoverDay={setHoverDate}
            disabledBefore={minDate}
            showPrevNav={false}
            showNextNav
          />
        </div>
      </PopoverContent>
    </Popover>
  );
}
