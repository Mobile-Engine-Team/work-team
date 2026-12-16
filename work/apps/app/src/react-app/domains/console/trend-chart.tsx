/** @jsxImportSource react */
import { useMemo } from "react";

import type { TrendPoint } from "../auth/mobilework-client";

type Series = { key: keyof TrendPoint | string; label: string; color: string };

/**
 * Lightweight dual-series trend chart (no external chart lib): Token total as
 * bars + daily task count as a line on a secondary axis. Pure SVG.
 */
export function TrendChart({ trend }: { trend: TrendPoint[] }) {
  const width = 720;
  const height = 220;
  const padL = 8;
  const padR = 8;
  const padT = 16;
  const padB = 28;

  const bars: Series = { key: "tokensTotal", label: "Token 合计", color: "#0052D9" };
  const line: Series = { key: "tasksCreated", label: "新增任务", color: "#FF6B35" };

  const { barEls, linePath, points, maxBar, maxLine } = useMemo(() => {
    const n = Math.max(trend.length, 1);
    const innerW = width - padL - padR;
    const innerH = height - padT - padB;
    const slot = innerW / n;
    const barW = Math.max(4, Math.min(28, slot * 0.5));

    const barVals = trend.map((d) => Number(d[bars.key as keyof TrendPoint] ?? 0));
    const lineVals = trend.map((d) => Number(d[line.key as keyof TrendPoint] ?? 0));
    const maxBar = Math.max(1, ...barVals);
    const maxLine = Math.max(1, ...lineVals);

    const barEls = trend.map((_d, i) => {
      const v = barVals[i];
      const h = (v / maxBar) * innerH;
      const x = padL + slot * i + (slot - barW) / 2;
      const y = padT + innerH - h;
      return { x, y, w: barW, h };
    });

    const points = trend.map((_d, i) => {
      const v = lineVals[i];
      const x = padL + slot * i + slot / 2;
      const y = padT + innerH - (v / maxLine) * innerH;
      return { x, y };
    });
    const linePath = points.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");

    return { barEls, linePath, points, maxBar, maxLine };
  }, [trend]);

  if (trend.length === 0) {
    return (
      <div className="flex h-[220px] items-center justify-center rounded-xl border border-dls-border text-sm text-dls-text-secondary">
        暂无趋势数据
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-dls-border p-3">
      <div className="mb-2 flex items-center gap-4 px-1 text-xs text-dls-text-secondary">
        <span className="flex items-center gap-1.5">
          <span className="inline-block size-2.5 rounded-sm" style={{ background: bars.color }} />
          {bars.label}
        </span>
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-0.5 w-3.5" style={{ background: line.color }} />
          {line.label}
        </span>
        <span className="ml-auto">峰值 Token {maxBar} · 峰值任务 {maxLine}</span>
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full" role="img" aria-label="趋势图">
        {barEls.map((b, i) => (
          <rect key={i} x={b.x} y={b.y} width={b.w} height={b.h} rx={2} fill={bars.color} opacity={0.85} />
        ))}
        <path d={linePath} fill="none" stroke={line.color} strokeWidth={2} />
        {points.map((p, i) => (
          <circle key={i} cx={p.x} cy={p.y} r={2.5} fill={line.color} />
        ))}
        {trend.map((d, i) => {
          if (trend.length > 12 && i % Math.ceil(trend.length / 12) !== 0) return null;
          const x = padL + ((width - padL - padR) / trend.length) * i + (width - padL - padR) / trend.length / 2;
          return (
            <text key={i} x={x} y={height - 8} fontSize={10} fill="#86909C" textAnchor="middle">
              {d.day.slice(5)}
            </text>
          );
        })}
      </svg>
    </div>
  );
}
