/** @jsxImportSource react */
import { useMemo } from "react";

import type { CalendarEvent } from "../auth/mobilework-client";

const STATUS_COLORS: Record<string, string> = {
  planned: "#86909C",
  completed: "#00B42A",
  failed: "#F53F3F",
  running: "#0052D9",
  skipped: "#C9CDD4",
  missed: "#FF6B35",
};

const STATUS_LABELS: Record<string, string> = {
  planned: "计划",
  completed: "成功",
  failed: "失败",
  running: "执行中",
  skipped: "跳过",
  missed: "漏跑",
};

const WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"];

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** Month calendar grid showing planned + executed automation events. */
export function MonthCalendar({
  year,
  month,
  events,
  onSelectEvent,
}: {
  year: number;
  month: number; // 0-based
  events: CalendarEvent[];
  onSelectEvent: (event: CalendarEvent) => void;
}) {
  const today = new Date();
  const cells = useMemo(() => {
    const first = new Date(year, month, 1);
    const startDay = first.getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const out: { date: Date | null }[] = [];
    for (let i = 0; i < startDay; i++) out.push({ date: null });
    for (let d = 1; d <= daysInMonth; d++) out.push({ date: new Date(year, month, d) });
    while (out.length % 7 !== 0) out.push({ date: null });
    return out;
  }, [year, month]);

  const eventsByDay = useMemo(() => {
    const map = new Map<string, CalendarEvent[]>();
    for (const e of events) {
      const d = new Date(e.ts);
      const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
      const arr = map.get(key) ?? [];
      arr.push(e);
      map.set(key, arr);
    }
    return map;
  }, [events]);

  return (
    <div className="overflow-hidden rounded-xl border border-dls-border">
      <div className="grid grid-cols-7 bg-[#F7F8FA] text-center text-xs font-medium text-dls-text-secondary">
        {WEEKDAYS.map((w) => (
          <div key={w} className="py-2">
            周{w}
          </div>
        ))}
      </div>
      <div className="grid grid-cols-7">
        {cells.map((cell, i) => {
          if (!cell.date) return <div key={i} className="min-h-[96px] border-t border-dls-border bg-[#FAFBFC]" />;
          const key = `${cell.date.getFullYear()}-${cell.date.getMonth()}-${cell.date.getDate()}`;
          const dayEvents = eventsByDay.get(key) ?? [];
          const isToday = sameDay(cell.date, today);
          return (
            <div key={i} className="min-h-[96px] border-t border-l border-dls-border p-1.5 first:border-l-0 [&:nth-child(7n+1)]:border-l-0">
              <div className={`mb-1 text-xs ${isToday ? "font-bold text-[#0052D9]" : "text-dls-text-secondary"}`}>
                {cell.date.getDate()}
                {isToday ? " · 今天" : ""}
              </div>
              <div className="flex flex-col gap-0.5">
                {dayEvents.slice(0, 3).map((e, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => onSelectEvent(e)}
                    className="flex items-center gap-1 truncate rounded px-1 py-0.5 text-left text-[11px] hover:bg-dls-hover"
                    style={{ borderLeft: `3px solid ${STATUS_COLORS[e.status]}`, opacity: e.type === "planned" ? 0.75 : 1 }}
                    title={`${e.jobName} · ${STATUS_LABELS[e.status]}`}
                  >
                    <span className="truncate">
                      {new Date(e.ts).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })} {e.jobName}
                    </span>
                  </button>
                ))}
                {dayEvents.length > 3 ? (
                  <span className="px-1 text-[10px] text-dls-text-secondary">+{dayEvents.length - 3} 项</span>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function CalendarLegend() {
  return (
    <div className="flex flex-wrap items-center gap-3 text-xs text-dls-text-secondary">
      {Object.entries(STATUS_LABELS).map(([k, label]) => (
        <span key={k} className="flex items-center gap-1.5">
          <span className="inline-block h-2.5 w-3 rounded-sm" style={{ background: STATUS_COLORS[k] }} />
          {label}
        </span>
      ))}
    </div>
  );
}

export { STATUS_COLORS, STATUS_LABELS };
