import * as React from "react";

import { t } from "@/i18n";
import type { XlsxChart } from "./xlsx-model";
import { formatSpreadsheetNumber } from "./xlsx-number-format";

const CHART_WIDTH = 720;
const CHART_HEIGHT = 360;

/** 系列配色全部取自设计变量中心（`src/app/index.css`），不在此硬编码色值。 */
const SERIES_COLORS = [
  "var(--chart-2)",
  "var(--mw-warning)",
  "var(--mw-success-normal)",
  "var(--chart-3)",
  "var(--mw-danger)",
  "var(--chart-1)",
  "var(--mw-approval-caution)",
  "var(--chart-4)",
];

function seriesColor(index: number): string {
  return SERIES_COLORS[index % SERIES_COLORS.length] ?? "var(--chart-2)";
}

function categoryCount(chart: XlsxChart): number {
  return Math.max(chart.categories.length, ...chart.series.map((series) => series.values.length), 1);
}

function categoryLabel(chart: XlsxChart, index: number): string {
  return chart.categories[index] ?? String(index + 1);
}

function numericValues(chart: XlsxChart): number[] {
  return chart.series
    .flatMap((series) => series.values)
    .filter((value): value is number => typeof value === "number");
}

/** 饼图只有非正数时画不出扇区，按「无数据」处理。 */
function hasDrawableData(chart: XlsxChart): boolean {
  const numbers = numericValues(chart);
  if (numbers.length === 0) return false;
  return chart.kind === "pie" ? numbers.some((value) => value > 0) : true;
}

/** 4 段左右的整齐刻度；数据全相等时也要给出一条可用的轴。 */
function niceTicks(min: number, max: number): number[] {
  if (min === max) max = min + 1;
  const span = max - min;
  const rawStep = span / 4;
  const magnitude = 10 ** Math.floor(Math.log10(rawStep));
  const normalized = rawStep / magnitude;
  const step = (normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10) * magnitude;
  const start = Math.floor(min / step) * step;
  const end = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let value = start; value <= end + step / 2; value += step) {
    ticks.push(Math.round(value / step) * step);
  }
  return ticks;
}

interface Axis {
  min: number;
  max: number;
  ticks: number[];
}

function valueAxis(numbers: number[]): Axis {
  const ticks = niceTicks(Math.min(0, ...numbers), Math.max(0, ...numbers));
  return { min: ticks[0] ?? 0, max: ticks[ticks.length - 1] ?? 1, ticks };
}

function chartLabel(chart: XlsxChart): string {
  return chart.title || t("preview.xlsx_chart_default_title");
}

export function XlsxChartView({ charts }: { charts: XlsxChart[] }) {
  return (
    <div className="h-full min-h-0 overflow-auto">
      <div className="flex flex-col gap-4 pb-2">
        {charts.map((chart, index) => (
          <figure
            key={`${chart.sheetName}:${chart.anchorRow}:${chart.anchorCol}:${index}`}
            className="rounded-lg border border-[var(--mw-gray-7)] bg-white p-4 shadow-[0_1px_2px_rgba(16,24,40,0.04)] dark:border-dls-border dark:bg-[var(--mw-composer-shell)]"
          >
            <figcaption className="mb-3 flex flex-wrap items-baseline gap-2">
              <span className="text-sm font-semibold text-[var(--mw-gray-1)] dark:text-dls-text">
                {chartLabel(chart)}
              </span>
              {chart.axisTitle ? (
                <span className="text-xs text-[var(--mw-gray-3)] dark:text-dls-secondary">
                  {chart.axisTitle}
                </span>
              ) : null}
            </figcaption>
            {chart.kind === null ? (
              <p className="py-10 text-center text-xs text-[var(--mw-gray-3)] dark:text-dls-secondary">
                {chart.unsupportedLabel
                  ? t("preview.xlsx_chart_unsupported_known", { kind: chart.unsupportedLabel })
                  : t("preview.xlsx_chart_unsupported")}
              </p>
            ) : !hasDrawableData(chart) ? (
              <p className="py-10 text-center text-xs text-[var(--mw-gray-3)] dark:text-dls-secondary">
                {t("preview.xlsx_chart_empty")}
              </p>
            ) : (
              <>
                {chart.kind === "pie" ? <PieChart chart={chart} /> : null}
                {chart.kind === "line" ? <LineChart chart={chart} /> : null}
                {chart.kind === "bar" ? <BarChart chart={chart} /> : null}
                <ChartLegend chart={chart} />
              </>
            )}
          </figure>
        ))}
      </div>
    </div>
  );
}

function ChartLegend({ chart }: { chart: XlsxChart }) {
  const items =
    chart.kind === "pie"
      ? (chart.series[0]?.values ?? []).map((_, index) => ({
          label: categoryLabel(chart, index),
          color: seriesColor(index),
        }))
      : chart.series.map((series, index) => ({ label: series.name, color: seriesColor(index) }));

  return (
    <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-[var(--mw-gray-3)] dark:text-dls-secondary">
      {items.map((item, index) => (
        <span key={`${item.label}:${index}`} className="inline-flex items-center gap-1.5">
          <span
            className="inline-block h-2.5 w-2.5 rounded-sm"
            style={{ backgroundColor: item.color }}
          />
          {item.label}
        </span>
      ))}
    </div>
  );
}

function ChartFrame({
  chart,
  children,
}: {
  chart: XlsxChart;
  children: React.ReactNode;
}) {
  return (
    <svg
      viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
      className="w-full text-[var(--mw-gray-1)] dark:text-dls-text"
      role="img"
      aria-label={chartLabel(chart)}
    >
      {children}
    </svg>
  );
}

function YAxis({
  axis,
  chart,
  left,
  top,
  height,
  width,
}: {
  axis: Axis;
  chart: XlsxChart;
  left: number;
  top: number;
  height: number;
  width: number;
}) {
  const y = (value: number) => top + height - ((value - axis.min) / (axis.max - axis.min)) * height;
  return (
    <g>
      {axis.ticks.map((tick) => (
        <g key={tick}>
          <line
            x1={left}
            x2={left + width}
            y1={y(tick)}
            y2={y(tick)}
            stroke="currentColor"
            strokeOpacity={tick === axis.min ? 0.35 : 0.12}
          />
          <text
            x={left - 8}
            y={y(tick) + 4}
            textAnchor="end"
            fontSize={11}
            fill="currentColor"
            fillOpacity={0.65}
          >
            {formatSpreadsheetNumber(tick, chart.numberFormat)}
          </text>
        </g>
      ))}
    </g>
  );
}

function BarChart({ chart }: { chart: XlsxChart }) {
  if (chart.direction === "bar") return <HorizontalBarChart chart={chart} />;

  const count = categoryCount(chart);
  const axis = valueAxis(numericValues(chart));
  const seriesCount = Math.max(chart.series.length, 1);
  const left = 72;
  const top = 20;
  const right = 24;
  const bottom = 76;
  const plotWidth = CHART_WIDTH - left - right;
  const plotHeight = CHART_HEIGHT - top - bottom;
  const groupWidth = plotWidth / count;
  const barWidth = Math.min((groupWidth * 0.72) / seriesCount, 48);
  const baseline = top + plotHeight - ((0 - axis.min) / (axis.max - axis.min)) * plotHeight;
  const rotated = count > 4;

  return (
    <ChartFrame chart={chart}>
      <YAxis axis={axis} chart={chart} left={left} top={top} height={plotHeight} width={plotWidth} />
      {chart.series.map((series, seriesIndex) =>
        series.values.map((value, index) => {
          if (typeof value !== "number") return null;
          const ratioHeight =
            (Math.abs(value) / (axis.max - axis.min)) * plotHeight;
          const x =
            left + groupWidth * index + (groupWidth - barWidth * seriesCount) / 2 + barWidth * seriesIndex;
          const y = value >= 0 ? baseline - ratioHeight : baseline;
          return (
            <rect
              key={`${seriesIndex}:${index}`}
              x={x}
              y={y}
              width={barWidth}
              height={Math.max(ratioHeight, 0.5)}
              rx={2}
              style={{ fill: seriesColor(seriesIndex) }}
            >
              <title>{`${categoryLabel(chart, index)} · ${series.name}：${formatSpreadsheetNumber(value, chart.numberFormat)}`}</title>
            </rect>
          );
        }),
      )}
      {Array.from({ length: count }, (_, index) => {
        const x = left + groupWidth * (index + 0.5);
        const y = top + plotHeight + 14;
        return (
          <text
            key={index}
            x={x}
            y={y}
            textAnchor={rotated ? "end" : "middle"}
            transform={rotated ? `rotate(-30 ${x} ${y})` : undefined}
            fontSize={11}
            fill="currentColor"
            fillOpacity={0.65}
          >
            {categoryLabel(chart, index)}
          </text>
        );
      })}
    </ChartFrame>
  );
}

function HorizontalBarChart({ chart }: { chart: XlsxChart }) {
  const count = categoryCount(chart);
  const axis = valueAxis(numericValues(chart));
  const seriesCount = Math.max(chart.series.length, 1);
  const left = 108;
  const top = 20;
  const right = 24;
  const bottom = 32;
  const plotWidth = CHART_WIDTH - left - right;
  const plotHeight = CHART_HEIGHT - top - bottom;
  const groupHeight = plotHeight / count;
  const barHeight = Math.min((groupHeight * 0.7) / seriesCount, 32);
  const x = (value: number) =>
    left + ((value - axis.min) / (axis.max - axis.min)) * plotWidth;

  return (
    <ChartFrame chart={chart}>
      {axis.ticks.map((tick) => (
        <g key={tick}>
          <line
            x1={x(tick)}
            x2={x(tick)}
            y1={top}
            y2={top + plotHeight}
            stroke="currentColor"
            strokeOpacity={tick === axis.min ? 0.35 : 0.12}
          />
          <text
            x={x(tick)}
            y={top + plotHeight + 16}
            textAnchor="middle"
            fontSize={11}
            fill="currentColor"
            fillOpacity={0.65}
          >
            {formatSpreadsheetNumber(tick, chart.numberFormat)}
          </text>
        </g>
      ))}
      {chart.series.map((series, seriesIndex) =>
        series.values.map((value, index) => {
          if (typeof value !== "number") return null;
          const y =
            top + groupHeight * index + (groupHeight - barHeight * seriesCount) / 2 + barHeight * seriesIndex;
          const x0 = x(0);
          const x1 = x(value);
          return (
            <rect
              key={`${seriesIndex}:${index}`}
              x={Math.min(x0, x1)}
              y={y}
              width={Math.max(Math.abs(x1 - x0), 0.5)}
              height={barHeight}
              rx={2}
              style={{ fill: seriesColor(seriesIndex) }}
            >
              <title>{`${categoryLabel(chart, index)} · ${series.name}：${formatSpreadsheetNumber(value, chart.numberFormat)}`}</title>
            </rect>
          );
        }),
      )}
      {Array.from({ length: count }, (_, index) => (
        <text
          key={index}
          x={left - 8}
          y={top + groupHeight * (index + 0.5) + 4}
          textAnchor="end"
          fontSize={11}
          fill="currentColor"
          fillOpacity={0.65}
        >
          {categoryLabel(chart, index)}
        </text>
      ))}
    </ChartFrame>
  );
}

function LineChart({ chart }: { chart: XlsxChart }) {
  const count = categoryCount(chart);
  const axis = valueAxis(numericValues(chart));
  const left = 72;
  const top = 20;
  const right = 24;
  const bottom = 76;
  const plotWidth = CHART_WIDTH - left - right;
  const plotHeight = CHART_HEIGHT - top - bottom;
  const groupWidth = plotWidth / count;
  const rotated = count > 4;
  const pointX = (index: number) => left + groupWidth * (index + 0.5);
  const pointY = (value: number) =>
    top + plotHeight - ((value - axis.min) / (axis.max - axis.min)) * plotHeight;

  return (
    <ChartFrame chart={chart}>
      <YAxis axis={axis} chart={chart} left={left} top={top} height={plotHeight} width={plotWidth} />
      {chart.series.map((series, seriesIndex) => {
        const runs: { x: number; y: number }[][] = [];
        let current: { x: number; y: number }[] = [];
        series.values.forEach((value, index) => {
          if (typeof value === "number") {
            current.push({ x: pointX(index), y: pointY(value) });
            return;
          }
          if (current.length > 0) runs.push(current);
          current = [];
        });
        if (current.length > 0) runs.push(current);
        const color = seriesColor(seriesIndex);
        return (
          <g key={seriesIndex}>
            {runs.map((run, runIndex) => (
              <polyline
                key={runIndex}
                points={run.map((point) => `${point.x},${point.y}`).join(" ")}
                fill="none"
                style={{ stroke: color }}
                strokeWidth={2.5}
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            ))}
            {series.values.map((value, index) =>
              typeof value === "number" ? (
                <circle
                  key={index}
                  cx={pointX(index)}
                  cy={pointY(value)}
                  r={3}
                  style={{ fill: color }}
                />
              ) : null,
            )}
          </g>
        );
      })}
      {Array.from({ length: count }, (_, index) => {
        const x = pointX(index);
        const y = top + plotHeight + 14;
        return (
          <text
            key={index}
            x={x}
            y={y}
            textAnchor={rotated ? "end" : "middle"}
            transform={rotated ? `rotate(-30 ${x} ${y})` : undefined}
            fontSize={11}
            fill="currentColor"
            fillOpacity={0.65}
          >
            {categoryLabel(chart, index)}
          </text>
        );
      })}
    </ChartFrame>
  );
}

function PieChart({ chart }: { chart: XlsxChart }) {
  const values = chart.series[0]?.values ?? [];
  const positives = values.map((value) => (typeof value === "number" && value > 0 ? value : 0));
  const total = positives.reduce((sum, value) => sum + value, 0);
  const centerX = 300;
  const centerY = CHART_HEIGHT / 2;
  const radius = 132;

  let angle = -Math.PI / 2;
  const slices = positives.map((value, index) => {
    const sweep = total === 0 ? 0 : (value / total) * Math.PI * 2;
    const start = angle;
    const end = angle + sweep;
    angle = end;
    return { index, value, start, end };
  });

  return (
    <ChartFrame chart={chart}>
      {slices.map((slice) => {
        if (slice.end - slice.start === 0) return null;
        const x1 = centerX + radius * Math.cos(slice.start);
        const y1 = centerY + radius * Math.sin(slice.start);
        const x2 = centerX + radius * Math.cos(slice.end);
        const y2 = centerY + radius * Math.sin(slice.end);
        const largeArc = slice.end - slice.start > Math.PI ? 1 : 0;
        return (
          <path
            key={slice.index}
            d={`M ${centerX} ${centerY} L ${x1} ${y1} A ${radius} ${radius} 0 ${largeArc} 1 ${x2} ${y2} Z`}
            style={{ fill: seriesColor(slice.index) }}
          >
            <title>{`${categoryLabel(chart, slice.index)}：${formatSpreadsheetNumber(slice.value, chart.numberFormat)}`}</title>
          </path>
        );
      })}
      {slices.map((slice) => {
        if (slice.end - slice.start < Math.PI / 12) return null;
        const mid = (slice.start + slice.end) / 2;
        const labelRadius = radius * 0.62;
        return (
          <text
            key={`label:${slice.index}`}
            x={centerX + labelRadius * Math.cos(mid)}
            y={centerY + labelRadius * Math.sin(mid) + 4}
            textAnchor="middle"
            fontSize={11}
            style={{ fill: "var(--mw-chart-label)" }}
          >
            {`${Math.round((slice.value / total) * 100)}%`}
          </text>
        );
      })}
    </ChartFrame>
  );
}
