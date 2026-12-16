/** @jsxImportSource react */
import * as React from "react";
import { AlarmClock } from "lucide-react";

import { cn } from "@/lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";

interface TimePanelProps {
  hour: number;
  minute: number;
  maxHour: number;
  open: boolean;
  onHourChange: (h: number) => void;
  onMinuteChange: (m: number) => void;
}

function TimePanel({ hour, minute, maxHour, open, onHourChange, onMinuteChange }: TimePanelProps) {
  const hours = Array.from({ length: maxHour + 1 }, (_, i) => i);
  const minutes = hour >= 24 ? [0] : Array.from({ length: 60 }, (_, i) => i);

  const ITEM_HEIGHT = 33;
  const VISIBLE_ROWS = 7;
  const COLUMN_HEIGHT = ITEM_HEIGHT * VISIBLE_ROWS; // 231px
  const CENTER_INDEX = 3; // 4th row (0-indexed)
  const EDGE_PADDING = CENTER_INDEX * ITEM_HEIGHT; // 99px

  const hourRef = React.useRef<HTMLDivElement>(null);
  const minuteRef = React.useRef<HTMLDivElement>(null);

  const [visualHour, setVisualHour] = React.useState<number | null>(null);
  const [visualMinute, setVisualMinute] = React.useState<number | null>(null);

  const hourScrollTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const minuteScrollTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const alignColumn = (node: HTMLDivElement | null, value: number) => {
    if (!node) return;
    node.scrollTop = value * ITEM_HEIGHT;
  };

  // Popover 有 100ms 缩放入场，首帧 scrollTop 会被丢掉，所以布局后立刻对齐，动画结束再对齐一次。
  React.useLayoutEffect(() => {
    if (!open) return;
    setVisualHour(null);
    setVisualMinute(null);
    const apply = () => {
      alignColumn(hourRef.current, hour);
      alignColumn(minuteRef.current, minute);
    };
    apply();
    const timer = window.setTimeout(apply, 120);
    return () => window.clearTimeout(timer);
  }, [hour, minute, open]);

  const centeredHour = visualHour ?? hour;
  const centeredMinute = visualMinute ?? minute;

  const handleScroll = (
    e: React.UIEvent<HTMLDivElement>,
    allValues: number[],
    setVisual: (v: number | null) => void,
    onChange: (v: number) => void,
    timerRef: { current: ReturnType<typeof setTimeout> | null },
  ) => {
    const target = e.currentTarget;
    const centeredIndex = Math.round(target.scrollTop / ITEM_HEIGHT);
    const clamped = Math.max(0, Math.min(allValues.length - 1, centeredIndex));
    const val = allValues[clamped];
    setVisual(val);

    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      onChange(val);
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

  const makeScrollHandler = (
    values: number[],
    setVisual: (v: number | null) => void,
    onChange: (v: number) => void,
    timerRef: { current: ReturnType<typeof setTimeout> | null },
  ) => (e: React.UIEvent<HTMLDivElement>) => handleScroll(e, values, setVisual, onChange, timerRef);

  return (
    <div className="flex h-full flex-col w-[168px]">
      <div className="relative flex flex-1 overflow-hidden">
        <div
          aria-hidden
          className="pointer-events-none absolute left-0 right-0 z-10 border-y border-[var(--mw-gray-6)]"
          style={{ top: CENTER_INDEX * ITEM_HEIGHT, height: ITEM_HEIGHT }}
        />
        <div
          ref={hourRef}
          onScroll={makeScrollHandler(hours, setVisualHour, onHourChange, hourScrollTimer)}
          className={colCls}
          style={{ height: COLUMN_HEIGHT, maxHeight: COLUMN_HEIGHT }}
        >
          <div style={{ height: EDGE_PADDING, flexShrink: 0 }} />
          {hours.map((h) => (
            <button
              key={h}
              type="button"
              onClick={() => { onHourChange(h); alignColumn(hourRef.current, h); setVisualHour(h); }}
              className={itemCls(h === centeredHour)}
            >
              {String(h).padStart(2, "0")}
            </button>
          ))}
          <div style={{ height: EDGE_PADDING, flexShrink: 0 }} />
        </div>
        <div
          ref={minuteRef}
          onScroll={makeScrollHandler(minutes, setVisualMinute, onMinuteChange, minuteScrollTimer)}
          className={`${colCls} border-l border-[var(--mw-gray-6)]`}
          style={{ height: COLUMN_HEIGHT, maxHeight: COLUMN_HEIGHT }}
        >
          <div style={{ height: EDGE_PADDING, flexShrink: 0 }} />
          {minutes.map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => { onMinuteChange(m); alignColumn(minuteRef.current, m); setVisualMinute(m); }}
              className={itemCls(m === centeredMinute)}
            >
              {String(m).padStart(2, "0")}
            </button>
          ))}
          <div style={{ height: EDGE_PADDING, flexShrink: 0 }} />
        </div>
      </div>
    </div>
  );
}

function formatTime(h: number, m: number): string {
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

function parseTime(value: string, allowDayEnd: boolean): { hour: number; minute: number } {
  const [h, m] = value.split(":").map((n) => parseInt(n, 10));
  if (allowDayEnd && h === 24 && m === 0) return { hour: 24, minute: 0 };
  return {
    hour: Number.isFinite(h) && h >= 0 && h < 24 ? h : 9,
    minute: Number.isFinite(m) && m >= 0 && m < 60 ? m : 0,
  };
}

export interface TimePickerProps {
  value: string;
  onChange: (timeHHMM: string) => void;
  placeholder?: string;
  className?: string;
  // 弹出位置：默认 bottom（向下），可选 top（向上），用于靠近视口底部的场景
  placement?: "top" | "bottom";
  /** 截止时间可选 24:00，选中后分钟固定为 00。 */
  allowDayEnd?: boolean;
}

export function TimePicker({ value, onChange, placeholder, className, placement = "bottom", allowDayEnd = false }: TimePickerProps) {
  const [open, setOpen] = React.useState(false);
  const parsed = React.useMemo(() => parseTime(value, allowDayEnd), [value, allowDayEnd]);
  const [tempHour, setTempHour] = React.useState(parsed.hour);
  const [tempMinute, setTempMinute] = React.useState(parsed.minute);

  React.useEffect(() => {
    setTempHour(parsed.hour);
    setTempMinute(parsed.minute);
  }, [parsed.hour, parsed.minute]);

  // 每次打开面板时，将临时值重置为传入的 value，避免保留之前未提交的修改
  React.useEffect(() => {
    if (open) {
      setTempHour(parsed.hour);
      setTempMinute(parsed.minute);
    }
  }, [open, parsed.hour, parsed.minute]);

  const handleConfirm = () => {
    onChange(formatTime(tempHour, tempHour >= 24 ? 0 : tempMinute));
    setOpen(false);
  };

  const displayValue = formatTime(parsed.hour, parsed.minute);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        className={cn(
          "flex h-8 w-full items-center gap-2 rounded-md border border-[var(--mw-gray-6)] bg-[var(--mw-surface)] pl-2 pr-2 py-1 text-sm leading-[22px] transition-colors hover:border-[var(--mw-brand)] focus-visible:border-[var(--mw-brand)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D9E1FF]",
          !value && "text-[var(--mw-gray-4)]",
          className,
        )}
      >
        <span className="flex-1 text-left">{value ? displayValue : placeholder || "选择时间"}</span>
        <AlarmClock className="size-4 shrink-0 text-[var(--mw-gray-4)]" />
      </PopoverTrigger>
      <PopoverContent align="start" side={placement} className="w-[168px] gap-0 overflow-hidden rounded-md bg-[var(--mw-dropdown-surface)] p-0" sideOffset={4}>
        <div className="flex h-[231px] w-[168px] bg-[var(--mw-dropdown-surface)]">
          <TimePanel
            hour={tempHour}
            minute={tempHour >= 24 ? 0 : tempMinute}
            maxHour={allowDayEnd ? 24 : 23}
            open={open}
            onHourChange={(hour) => {
              setTempHour(hour);
              if (hour >= 24) setTempMinute(0);
            }}
            onMinuteChange={setTempMinute}
          />
        </div>
        {/* Footer: 50px tall, top border, confirm button only */}
        <div className="flex h-[50px] items-center justify-end border-t border-[var(--mw-gray-6)] bg-[var(--mw-dropdown-surface)] p-3">
          <button
            type="button"
            onClick={handleConfirm}
            className="h-[26px] rounded px-2 text-sm text-white"
            style={{ backgroundColor: "var(--mw-brand)" }}
          >
            确定
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
