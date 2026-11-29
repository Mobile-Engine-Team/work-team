import type { AgentTask } from "@multica/core/types";

const number = new Intl.NumberFormat("zh-CN");
const smallCost = new Intl.NumberFormat("zh-CN", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 6 });

/** Use only runs already scoped to the current viewer by the caller. */
export function TaskRunMetrics({ runs }: {
  runs: readonly Pick<AgentTask, "usage" | "started_at" | "completed_at">[];
}) {
  const slices = runs.flatMap(run => run.usage ?? []);
  let tokens = 0, ticks = 0, pricingKnown = 0, duration = 0, timed = 0;
  for (const slice of slices) {
    tokens += slice.input_tokens + slice.output_tokens + slice.cache_read_tokens + slice.cache_write_tokens;
    if (slice.cost_usd_ticks != null) {
      ticks += slice.cost_usd_ticks;
      pricingKnown++;
    }
  }
  for (const run of runs) {
    if (!run.started_at || !run.completed_at) continue;
    const elapsed = Date.parse(run.completed_at) - Date.parse(run.started_at);
    if (!Number.isFinite(elapsed) || elapsed < 0) continue;
    duration += elapsed;
    timed++;
  }
  const usd = ticks / 1e10;
  const cost = usd > 0 && usd < 0.000001 ? "< US$0.000001" : smallCost.format(usd);
  const seconds = Math.floor(duration / 1000);
  const hours = Math.floor(seconds / 3600), minutes = Math.floor(seconds % 3600 / 60);
  return <dl className="v3-run-metrics" aria-label="执行用量">
    <dt>已花费</dt><dd title={pricingKnown && pricingKnown < slices.length ? "仅计入供应商已报告的金额" : undefined}>
      {pricingKnown ? `${cost}${pricingKnown < slices.length ? "（部分）" : ""}` : "—"}
    </dd>
    <dt>Token</dt><dd>{slices.length ? number.format(tokens) : "—"}</dd>
    <dt>智能体工作</dt><dd>{timed ? `${hours ? `${hours} 小时 ` : ""}${minutes ? `${minutes} 分 ` : ""}${seconds % 60} 秒` : "—"}</dd>
  </dl>;
}
