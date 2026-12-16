/** @jsxImportSource react */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Download, LayoutDashboard } from "lucide-react";

import { ConsoleShell, type ConsoleNavKey } from "./console-shell";
import { useAccountId } from "../auth/auth-provider";
import {
  exportMetricsCsv,
  getAgentDetails,
  getOverview,
  type AgentDetail,
  type OverviewKpis,
  type TrendPoint,
} from "../auth/mobilework-client";
import { TrendChart } from "./trend-chart";
import { CcOverview, CcUsage, CcStaff } from "./cc/control-center-pages";
import {
  formatDuration,
  formatNumber,
  formatPercent,
  presetRange,
  type RangePreset,
} from "./range-utils";

type ConsoleTab = ConsoleNavKey;

const RANGE_OPTIONS: { key: Exclude<RangePreset, "custom">; label: string }[] = [
  { key: "today", label: "今日" },
  { key: "7d", label: "近 7 日" },
  { key: "30d", label: "近 30 日" },
];

const AGENT_TYPE_LABELS: Record<string, string> = {
  task: "手动任务",
  automation: "自动化",
  expert: "专家",
  team: "专家团",
};

export function ConsolePage() {
  const accountId = useAccountId();
  const [tab, setTab] = useState<ConsoleTab>("cc-overview");
  const [preset, setPreset] = useState<Exclude<RangePreset, "custom">>("7d");
  const [kpis, setKpis] = useState<OverviewKpis | null>(null);
  const [trend, setTrend] = useState<TrendPoint[]>([]);
  const [agents, setAgents] = useState<AgentDetail[]>([]);
  const [loading, setLoading] = useState(true);

  const range = useMemo(() => presetRange(preset), [preset]);

  const reload = useCallback(async () => {
    setLoading(true);
    const [overview, agentRows] = await Promise.all([
      getOverview(accountId, range.fromDay, range.toDay),
      getAgentDetails(accountId),
    ]);
    setKpis(overview.kpis);
    setTrend(overview.trend);
    setAgents(agentRows);
    setLoading(false);
  }, [accountId, range.fromDay, range.toDay]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const hasData = !!kpis && kpis.tokensTotal + kpis.tasksCreated + kpis.automationRuns > 0;

  const handleExport = async () => {
    const csv = await exportMetricsCsv(accountId, range.fromDay, range.toDay);
    const blob = new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `mobilework-metrics-${range.fromDay}_${range.toDay}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <ConsoleShell active={tab} onSelect={setTab}>
      <div className="flex min-h-full flex-col">
        <div className="flex shrink-0 items-center justify-between border-b border-[#E5E6EB] dark:border-dls-border bg-white dark:bg-dls-surface px-6 py-4">
          <div>
            <h1 className="text-lg font-semibold text-[#1D2129] dark:text-dls-text">
              {tab === "cc-overview"
                ? "总览"
                : tab === "cc-usage"
                  ? "用量"
                  : tab === "cc-staff"
                    ? "员工"
                    : tab === "overview"
                      ? "运营概览"
                      : tab === "agents"
                        ? "智能体明细"
                        : "趋势与导出"}
            </h1>
            <p className="mt-0.5 text-sm text-[#86909C] dark:text-dls-secondary">账号级智能体运营指标 · 用量复盘与排障</p>
          </div>
          <div className="flex items-center gap-1 rounded-lg border border-[#E5E6EB] dark:border-dls-border bg-white dark:bg-dls-surface p-0.5">
            {RANGE_OPTIONS.map((r) => (
              <button
                key={r.key}
                type="button"
                onClick={() => setPreset(r.key)}
                className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                  preset === r.key ? "bg-[#0052D9] text-white" : "text-[#86909C] dark:text-dls-secondary hover:bg-[#F7F8FA] dark:hover:bg-dls-hover"
                }`}
              >
                {r.label}
              </button>
            ))}
          </div>
        </div>

        <div className="min-h-0 flex-1 p-6">
          {loading ? (
            <div className="py-20 text-center text-sm text-[#86909C] dark:text-dls-secondary">加载中…</div>
          ) : !hasData ? (
            <div className="flex flex-col items-center justify-center gap-3 py-20 text-center">
              <LayoutDashboard className="size-10 text-[#0052D9]" />
              <h2 className="text-base font-medium text-[#1D2129] dark:text-dls-text">还没有运营数据</h2>
              <p className="max-w-md text-sm text-[#86909C] dark:text-dls-secondary">
                完成你的第一个任务后，这里会汇总 Token 消耗、任务量与成功率。
              </p>
            </div>
          ) : tab === "cc-overview" ? (
            <CcOverview kpis={kpis!} agents={agents} />
          ) : tab === "cc-usage" ? (
            <CcUsage kpis={kpis!} trend={trend} agents={agents} />
          ) : tab === "cc-staff" ? (
            <CcStaff agents={agents} />
          ) : tab === "overview" ? (
            <OverviewTab kpis={kpis!} trend={trend} />
          ) : tab === "agents" ? (
            <AgentsTab agents={agents} />
          ) : (
            <ExportTab onExport={handleExport} trend={trend} />
          )}
        </div>
      </div>
    </ConsoleShell>
  );
}

function KpiCard({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-xl border border-dls-border bg-white dark:bg-dls-surface p-4 shadow-[0_2px_8px_rgba(0,82,217,0.06)]">
      <div className="text-xs text-dls-text-secondary">{label}</div>
      <div className="mt-1.5 text-2xl font-semibold text-dls-text-primary">{value}</div>
      {sub ? <div className="mt-1 text-xs text-dls-text-secondary">{sub}</div> : null}
    </div>
  );
}

function OverviewTab({ kpis, trend }: { kpis: OverviewKpis; trend: TrendPoint[] }) {
  return (
    <div className="flex flex-col gap-5">
      <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-4">
        <KpiCard
          label="Token 消耗（合计）"
          value={formatNumber(kpis.tokensTotal)}
          sub={`输入 ${formatNumber(kpis.tokensInput)} · 输出 ${formatNumber(kpis.tokensOutput)}`}
        />
        <KpiCard label="新增任务数" value={formatNumber(kpis.tasksCreated)} />
        <KpiCard
          label="任务完成 / 失败"
          value={`${formatNumber(kpis.tasksCompleted)} / ${formatNumber(kpis.tasksFailed)}`}
        />
        <KpiCard
          label="自动化执行 · 成功率"
          value={formatNumber(kpis.automationRuns)}
          sub={`成功率 ${formatPercent(kpis.automationSuccessRate)}`}
        />
        <KpiCard label="平均任务耗时" value={formatDuration(kpis.avgDurationMs)} />
      </div>
      <div>
        <div className="mb-2 text-sm font-medium text-dls-text-primary">Token 与任务量趋势</div>
        <TrendChart trend={trend} />
      </div>
    </div>
  );
}

function AgentsTab({ agents }: { agents: AgentDetail[] }) {
  const [sortKey, setSortKey] = useState<keyof AgentDetail>("lastActive");
  const sorted = useMemo(() => {
    return [...agents].sort((a, b) => {
      const av = a[sortKey];
      const bv = b[sortKey];
      if (typeof av === "number" && typeof bv === "number") return bv - av;
      return String(bv).localeCompare(String(av));
    });
  }, [agents, sortKey]);

  if (agents.length === 0) {
    return <div className="py-12 text-center text-sm text-dls-text-secondary">暂无智能体执行记录</div>;
  }

  const headers: { key: keyof AgentDetail; label: string }[] = [
    { key: "name", label: "名称" },
    { key: "type", label: "类型" },
    { key: "runs", label: "执行次数" },
    { key: "tokensTotal", label: "Token 合计" },
    { key: "successRate", label: "成功率" },
    { key: "lastActive", label: "最近活跃" },
  ];

  return (
    <div className="overflow-hidden rounded-xl border border-dls-border">
      <table className="w-full text-sm">
        <thead>
          <tr className="bg-[#F7F8FA] dark:bg-dls-canvas text-left text-xs text-dls-text-secondary">
            {headers.map((h) => (
              <th
                key={h.key}
                className="cursor-pointer px-4 py-2.5 font-semibold"
                onClick={() => setSortKey(h.key)}
              >
                {h.label}
                {sortKey === h.key ? " ↓" : ""}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.map((a) => (
            <tr key={a.instanceId} className="border-t border-dls-border hover:bg-[#FAFBFC] dark:hover:bg-dls-hover">
              <td className="px-4 py-2.5 text-dls-text-primary">{a.name}</td>
              <td className="px-4 py-2.5 text-dls-text-secondary">{AGENT_TYPE_LABELS[a.type] ?? a.type}</td>
              <td className="px-4 py-2.5">{formatNumber(a.runs)}</td>
              <td className="px-4 py-2.5">{formatNumber(a.tokensTotal)}</td>
              <td className="px-4 py-2.5">{formatPercent(a.successRate)}</td>
              <td className="px-4 py-2.5 text-dls-text-secondary">
                {a.lastActive ? new Date(a.lastActive).toLocaleString("zh-CN") : "—"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ExportTab({ onExport, trend }: { onExport: () => void; trend: TrendPoint[] }) {
  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-center justify-between rounded-xl border border-dls-border bg-white dark:bg-dls-surface p-4">
        <div>
          <div className="text-sm font-medium text-dls-text-primary">导出当前筛选区间</div>
          <div className="mt-0.5 text-xs text-dls-text-secondary">
            按日聚合，导出为 CSV（日期、Token、任务、自动化指标列）。
          </div>
        </div>
        <button
          type="button"
          onClick={onExport}
          className="flex items-center gap-1.5 rounded-lg bg-[#0052D9] px-4 py-2 text-sm font-medium text-white hover:bg-[#003BA3]"
        >
          <Download className="size-4" />
          导出 CSV
        </button>
      </div>
      <TrendChart trend={trend} />
    </div>
  );
}
