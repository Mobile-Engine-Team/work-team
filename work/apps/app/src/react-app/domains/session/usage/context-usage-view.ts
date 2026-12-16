import type { UIMessage } from "ai";
import type { ContextUsage } from "../../auth/mobilework-client";
import { opencodeMessageFacts } from "../sync/opencode-message-metadata";

/** 分类与总用量都以窗口容量为分母，按最大余数分配显示精度，合计保持一致。 */
export function contextUsageDisplay(usage: ContextUsage) {
  const percent = Number((usage.used / usage.capacity * 100).toFixed(1));
  const totalUnits = Math.round(percent * 10);
  const totalChars = usage.breakdown.reduce((sum, item) => sum + item.chars, 0);
  if (totalChars === 0) return { percent, breakdown: [] };
  const allocated = usage.breakdown.map((item) => {
    const units = item.chars / totalChars * totalUnits;
    return { item, units: Math.floor(units), remainder: units % 1 };
  });
  let remaining = totalUnits - allocated.reduce((sum, item) => sum + item.units, 0);
  for (const item of [...allocated].sort((a, b) => b.remainder - a.remainder)) {
    if (remaining-- > 0) item.units++;
  }
  return {
    percent,
    breakdown: allocated.map(({ item, units }) => ({
      ...item,
      percent: units / 10,
      width: totalUnits > 0 ? units / totalUnits * Math.min(100, percent) : 0,
    })),
  };
}

export function contextUsageRefreshKey(messages: UIMessage[]): string | null {
  const reversed = [...messages].reverse();
  const completed = reversed.find((message) => {
    const facts = opencodeMessageFacts(message);
    return message.role === "assistant" && facts?.completed && !facts.errorName && (facts.compacted || facts.tokens);
  });
  const summary = reversed.find((message) => opencodeMessageFacts(message)?.summary);
  const facts = completed && opencodeMessageFacts(completed);
  const base = completed ? completed.id + ":" + facts?.completed : null;
  // 摘要开始/失败也刷新，避免沿用压缩开始前的查询缓存；正文增量不触发请求。
  const summaryKey = summary && summary.id !== completed?.id
    ? ":summary:" + summary.id + ":" + (opencodeMessageFacts(summary)?.errorName ?? "") : "";
  return base === null ? null : base + summaryKey;
}

export function shouldReadContextUsage(messages: UIMessage[], compaction: { reason: "auto" | "manual"; startedAt: number } | null, compacting = false): boolean {
  if (!compaction) return !compacting;
  return messages.some((message) => {
    const facts = opencodeMessageFacts(message);
    return facts?.compacted && facts.completed !== undefined && facts.completed >= compaction.startedAt;
  });
}
export function contextUsageTone(percent: number): "normal" | "warning" | "danger" {
  return percent >= 80 ? "danger" : percent > 60 ? "warning" : "normal";
}
export function formatContextTokens(tokens: number): string {
  return (tokens / 1024).toFixed(1) + "K";
}
