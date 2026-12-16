/** @jsxImportSource react */
import { useMemo } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Cpu,
  ListChecks,
  PauseCircle,
  Users,
} from "lucide-react";

import type { AgentDetail, OverviewKpis, TrendPoint } from "../../auth/mobilework-client";
import { TrendChart } from "../trend-chart";
import { formatNumber, formatPercent } from "../range-utils";
import { isMockUiEnabled } from "@/react-app/kernel/mock-flags";

/**
 * 总控中心三页（总览/用量/员工），参照 manage-overview.png / manage-usage.png，
 * 用 Tailwind 重写 lingxixiaoban 的总控中心。数据接 openwork 现有指标
 * (OverviewKpis / AgentDetail)；openwork 暂无的字段（token 额度、健康分细项、
 * 排班/在处理内容、审批待办数）以「—」或近似值占位。
 */

const PLACEHOLDER = "—";

const AGENT_TYPE_LABELS: Record<string, string> = {
  task: "手动任务",
  automation: "自动化",
  expert: "专家",
  team: "专家团",
};

function taskSuccessRate(k: OverviewKpis): number {
  const done = k.tasksCompleted;
  const total = k.tasksCompleted + k.tasksFailed;
  return total > 0 ? done / total : 0;
}

/** Health score derived from task + automation success (openwork has no real
 * health-score backend; this is an approximation, not a fabricated figure). */
function healthScore(k: OverviewKpis): number {
  const t = taskSuccessRate(k);
  const a = k.automationSuccessRate || 0;
  const samples = (k.tasksCompleted + k.tasksFailed > 0 ? 1 : 0) + (k.automationRuns > 0 ? 1 : 0);
  if (samples === 0) return 100;
  const score = ((k.tasksCompleted + k.tasksFailed > 0 ? t : 0) + (k.automationRuns > 0 ? a : 0)) / samples;
  return Math.round(score * 100);
}

function HealthRing({ score }: { score: number }) {
  const r = 46;
  const c = 2 * Math.PI * r;
  const dash = (Math.max(0, Math.min(100, score)) / 100) * c;
  const color = score >= 80 ? "#00B42A" : score >= 60 ? "#FF7E2E" : "#F53F3F";
  return (
    <div className="relative flex size-[120px] items-center justify-center">
      <svg width={120} height={120} className="-rotate-90">
        <circle cx={60} cy={60} r={r} fill="none" stroke="#EBEDF0" strokeWidth={10} />
        <circle
          cx={60}
          cy={60}
          r={r}
          fill="none"
          stroke={color}
          strokeWidth={10}
          strokeLinecap="round"
          strokeDasharray={`${dash} ${c}`}
        />
      </svg>
      <div className="absolute flex flex-col items-center">
        <span className="text-2xl font-semibold text-[#1D2129] dark:text-dls-text">{score}</span>
        <span className="text-[11px] text-[#86909C] dark:text-dls-secondary">分</span>
      </div>
    </div>
  );
}

function StatTile({
  icon,
  label,
  value,
  tone = "default",
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  tone?: "default" | "success" | "warn" | "danger";
}) {
  const toneClass =
    tone === "success"
      ? "text-[#00B42A]"
      : tone === "warn"
        ? "text-[#FF7E2E]"
        : tone === "danger"
          ? "text-[#F53F3F]"
          : "text-[#1D2129] dark:text-dls-text";
  return (
    <div className="flex items-center gap-3 rounded-xl border border-[#EBEDF0] dark:border-dls-border bg-white dark:bg-dls-surface p-4">
      <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-[#F2F6FF] text-[#0052D9]">{icon}</div>
      <div className="min-w-0">
        <div className={`text-xl font-semibold ${toneClass}`}>{value}</div>
        <div className="truncate text-xs text-[#86909C] dark:text-dls-secondary">{label}</div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ 总览 */

export function CcOverview({ kpis, agents }: { kpis: OverviewKpis; agents: AgentDetail[] }) {
  const score = healthScore(kpis);
  const activeEmployees = useMemo(
    () => [...agents].sort((a, b) => b.lastActive - a.lastActive).slice(0, 12),
    [agents],
  );

  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_300px]">
      <div className="flex flex-col gap-4">
        {/* 链路状态 + 健康评分：链路状态为写死「正常」、健康分为近似值（无真实后端），
            仅 mock 开关开启时显示。 */}
        {isMockUiEnabled() ? (
          <div className="rounded-2xl border border-[#EBEDF0] dark:border-dls-border bg-white dark:bg-dls-surface p-5">
            <div className="mb-4 flex items-center justify-between">
              <span className="text-sm font-medium text-[#1D2129] dark:text-dls-text">链路状态</span>
              <span className="rounded-full bg-[#E8F8EE] px-2.5 py-0.5 text-xs text-[#00B42A]">正常</span>
            </div>
            <div className="flex items-center gap-6">
              <HealthRing score={score} />
              <div className="text-sm text-[#4E5969] dark:text-dls-secondary">
                <div className="font-medium text-[#1D2129] dark:text-dls-text">链路健康</div>
                <div className="mt-1 text-xs text-[#86909C] dark:text-dls-secondary">基于任务与自动化成功率综合评估。</div>
              </div>
            </div>
          </div>
        ) : null}

        {/* 运行快照 */}
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <StatTile icon={<Clock className="size-4" />} label="运行中任务" value={formatNumber(kpis.tasksRunning)} />
          <StatTile icon={<AlertTriangle className="size-4" />} label="失败任务" value={formatNumber(kpis.tasksFailed)} tone={kpis.tasksFailed > 0 ? "danger" : "default"} />
          <StatTile icon={<CheckCircle2 className="size-4" />} label="完成任务" value={formatNumber(kpis.tasksCompleted)} tone="success" />
          {/* 用量风险：无对应后端（占位「—」），仅 mock 开关开启时显示。 */}
          {isMockUiEnabled() ? <StatTile icon={<Cpu className="size-4" />} label="用量风险" value={PLACEHOLDER} /> : null}
        </div>

        {/* 今日重点 */}
        <div className="rounded-2xl border border-[#EBEDF0] dark:border-dls-border bg-white dark:bg-dls-surface p-5">
          <div className="mb-3 text-sm font-medium text-[#1D2129] dark:text-dls-text">今日重点</div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="rounded-xl bg-[#F7F8FA] dark:bg-dls-canvas p-4">
              <div className="text-xs text-[#86909C] dark:text-dls-secondary">定时/自动化任务</div>
              <div className="mt-1 text-lg font-semibold text-[#1D2129] dark:text-dls-text">{formatNumber(kpis.automationRuns)} 个</div>
            </div>
            <div className="rounded-xl bg-[#F7F8FA] dark:bg-dls-canvas p-4">
              <div className="text-xs text-[#86909C] dark:text-dls-secondary">当前运行任务</div>
              <div className="mt-1 text-lg font-semibold text-[#1D2129] dark:text-dls-text">{formatNumber(kpis.tasksRunning)} 个</div>
            </div>
          </div>
        </div>

        {/* 用量与周期 */}
        <div className="rounded-2xl border border-[#EBEDF0] dark:border-dls-border bg-white dark:bg-dls-surface p-5">
          <div className="mb-3 text-sm font-medium text-[#1D2129] dark:text-dls-text">用量与周期</div>
          <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
            <div>
              <div className="text-xs text-[#86909C] dark:text-dls-secondary">区间 Token 用量</div>
              <div className="mt-1 text-base font-semibold text-[#1D2129] dark:text-dls-text">{formatNumber(kpis.tokensTotal)}</div>
            </div>
            {/* Token 额度：无配额后端（占位「—」），仅 mock 开关开启时显示。 */}
            {isMockUiEnabled() ? (
              <div>
                <div className="text-xs text-[#86909C] dark:text-dls-secondary">Token 额度</div>
                <div className="mt-1 text-base font-semibold text-[#86909C] dark:text-dls-secondary">{PLACEHOLDER}</div>
              </div>
            ) : null}
            <div>
              <div className="text-xs text-[#86909C] dark:text-dls-secondary">输入 / 输出</div>
              <div className="mt-1 text-base font-semibold text-[#1D2129] dark:text-dls-text">
                {formatNumber(kpis.tokensInput)} / {formatNumber(kpis.tokensOutput)}
              </div>
            </div>
            <div>
              <div className="text-xs text-[#86909C] dark:text-dls-secondary">自动化成功率</div>
              <div className="mt-1 text-base font-semibold text-[#1D2129] dark:text-dls-text">{formatPercent(kpis.automationSuccessRate)}</div>
            </div>
          </div>
        </div>
      </div>

      {/* 右侧活跃员工 */}
      <div className="rounded-2xl border border-[#EBEDF0] dark:border-dls-border bg-white dark:bg-dls-surface p-5">
        <div className="mb-3 text-sm font-medium text-[#1D2129] dark:text-dls-text">活跃员工</div>
        {activeEmployees.length === 0 ? (
          <div className="py-8 text-center text-xs text-[#86909C] dark:text-dls-secondary">暂无活跃员工</div>
        ) : (
          <div className="flex flex-col gap-2.5">
            {activeEmployees.map((a) => (
              <div key={a.instanceId} className="flex items-center gap-2.5">
                <div className="flex size-7 shrink-0 items-center justify-center rounded-full bg-[#0052D9] text-[11px] font-medium text-white">
                  {a.name.slice(0, 1)}
                </div>
                <span className="min-w-0 flex-1 truncate text-sm text-[#1D2129] dark:text-dls-text">{a.name}</span>
                <span className="shrink-0 text-xs text-[#86909C] dark:text-dls-secondary">{AGENT_TYPE_LABELS[a.type] ?? a.type}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ 用量 */

export function CcUsage({ kpis, trend, agents }: { kpis: OverviewKpis; trend: TrendPoint[]; agents: AgentDetail[] }) {
  const employees = useMemo(() => [...agents].sort((a, b) => b.tokensTotal - a.tokensTotal), [agents]);

  return (
    <div className="flex flex-col gap-4">
      {/* 用量与预算 */}
      <div className="rounded-2xl border border-[#EBEDF0] dark:border-dls-border bg-white dark:bg-dls-surface p-5">
        <div className="mb-4 text-sm font-medium text-[#1D2129] dark:text-dls-text">用量与预算</div>
        <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
          <div>
            <div className="text-xs text-[#86909C] dark:text-dls-secondary">区间 Token 用量</div>
            <div className="mt-1 text-2xl font-semibold text-[#1D2129] dark:text-dls-text">{formatNumber(kpis.tokensTotal)}</div>
          </div>
          {/* Token 额度：无配额后端（占位「—」），仅 mock 开关开启时显示。 */}
          {isMockUiEnabled() ? (
            <div>
              <div className="text-xs text-[#86909C] dark:text-dls-secondary">Token 额度</div>
              <div className="mt-1 text-2xl font-semibold text-[#86909C] dark:text-dls-secondary">{PLACEHOLDER}</div>
            </div>
          ) : null}
          <div>
            <div className="text-xs text-[#86909C] dark:text-dls-secondary">输入 Token</div>
            <div className="mt-1 text-2xl font-semibold text-[#1D2129] dark:text-dls-text">{formatNumber(kpis.tokensInput)}</div>
          </div>
          <div>
            <div className="text-xs text-[#86909C] dark:text-dls-secondary">输出 Token</div>
            <div className="mt-1 text-2xl font-semibold text-[#1D2129] dark:text-dls-text">{formatNumber(kpis.tokensOutput)}</div>
          </div>
        </div>
      </div>

      {/* stats */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <StatTile icon={<Cpu className="size-4" />} label="总 Token 消耗" value={formatNumber(kpis.tokensTotal)} />
        <StatTile icon={<Users className="size-4" />} label="员工数" value={formatNumber(agents.length)} />
        <StatTile icon={<ListChecks className="size-4" />} label="任务数" value={formatNumber(kpis.tasksCreated)} />
        <StatTile icon={<CheckCircle2 className="size-4" />} label="成功任务数" value={formatNumber(kpis.tasksCompleted)} tone="success" />
        <StatTile icon={<PauseCircle className="size-4" />} label="失败任务数" value={formatNumber(kpis.tasksFailed)} tone={kpis.tasksFailed > 0 ? "danger" : "default"} />
        <StatTile icon={<Clock className="size-4" />} label="运行中任务" value={formatNumber(kpis.tasksRunning)} />
      </div>

      {/* Token 消耗趋势 */}
      <div className="rounded-2xl border border-[#EBEDF0] dark:border-dls-border bg-white dark:bg-dls-surface p-5">
        <div className="mb-2 text-sm font-medium text-[#1D2129] dark:text-dls-text">Token 消耗趋势</div>
        <TrendChart trend={trend} />
      </div>

      {/* 员工 Token 消耗 */}
      <div className="overflow-hidden rounded-2xl border border-[#EBEDF0] dark:border-dls-border bg-white dark:bg-dls-surface">
        <div className="border-b border-[#EBEDF0] dark:border-dls-border px-5 py-3 text-sm font-medium text-[#1D2129] dark:text-dls-text">员工 Token 消耗</div>
        {employees.length === 0 ? (
          <div className="py-10 text-center text-sm text-[#86909C] dark:text-dls-secondary">共 0 条</div>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-[#F7F8FA] dark:bg-dls-canvas text-left text-xs text-[#86909C] dark:text-dls-secondary">
                <th className="px-5 py-2.5 font-semibold">员工</th>
                <th className="px-5 py-2.5 font-semibold">Token 消耗</th>
                <th className="px-5 py-2.5 font-semibold">任务数</th>
                <th className="px-5 py-2.5 font-semibold">完成率</th>
              </tr>
            </thead>
            <tbody>
              {employees.map((a) => (
                <tr key={a.instanceId} className="border-t border-[#EBEDF0] dark:border-dls-border hover:bg-[#FAFBFC] dark:hover:bg-dls-hover">
                  <td className="px-5 py-2.5 text-[#1D2129] dark:text-dls-text">{a.name}</td>
                  <td className="px-5 py-2.5">{formatNumber(a.tokensTotal)}</td>
                  <td className="px-5 py-2.5">{formatNumber(a.runs)}</td>
                  <td className="px-5 py-2.5">{formatPercent(a.successRate)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ 员工 */

export function CcStaff({ agents }: { agents: AgentDetail[] }) {
  if (agents.length === 0) {
    return <div className="py-16 text-center text-sm text-[#86909C] dark:text-dls-secondary">暂无员工执行记录</div>;
  }
  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2 2xl:grid-cols-3">
      {agents.map((a) => (
        <div key={a.instanceId} className="rounded-2xl border border-[#EBEDF0] dark:border-dls-border bg-white dark:bg-dls-surface p-4">
          <div className="flex items-start gap-3">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-[#0052D9] text-sm font-semibold text-white">
              {a.name.slice(0, 1)}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="truncate font-medium text-[#1D2129] dark:text-dls-text">{a.name}</span>
                <span className="shrink-0 rounded bg-[#F2F3F5] px-2 py-0.5 text-[11px] text-[#86909C] dark:text-dls-secondary">
                  {AGENT_TYPE_LABELS[a.type] ?? a.type}
                </span>
              </div>
              <div className="mt-0.5 text-xs text-[#86909C] dark:text-dls-secondary">
                最近活跃：{a.lastActive ? new Date(a.lastActive).toLocaleString("zh-CN") : PLACEHOLDER}
              </div>
            </div>
          </div>
          <div className="mt-3 grid grid-cols-3 gap-2 text-center">
            <div className="rounded-lg bg-[#F7F8FA] dark:bg-dls-canvas py-2">
              <div className="text-sm font-semibold text-[#1D2129] dark:text-dls-text">{formatNumber(a.runs)}</div>
              <div className="text-[11px] text-[#86909C] dark:text-dls-secondary">执行次数</div>
            </div>
            <div className="rounded-lg bg-[#F7F8FA] dark:bg-dls-canvas py-2">
              <div className="text-sm font-semibold text-[#1D2129] dark:text-dls-text">{formatNumber(a.tokensTotal)}</div>
              <div className="text-[11px] text-[#86909C] dark:text-dls-secondary">Token</div>
            </div>
            <div className="rounded-lg bg-[#F7F8FA] dark:bg-dls-canvas py-2">
              <div className="text-sm font-semibold text-[#1D2129] dark:text-dls-text">{formatPercent(a.successRate)}</div>
              <div className="text-[11px] text-[#86909C] dark:text-dls-secondary">成功率</div>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}
