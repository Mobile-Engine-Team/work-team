import type { UIMessage } from "ai";
import { isAutoModelRef } from "@openwork/mobilework-paths/constants";
import { t } from "@/i18n";
import { opencodeMessageFacts } from "../sync/opencode-message-metadata";

/** 只取本轮助手的完成事实，创建时间不冒充完成时间，内部压缩不计入。 */
export function readCompletionDetails(messages: readonly UIMessage[]) {
  let completed: number | null = null;
  let model = "--";
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    const facts = opencodeMessageFacts(message);
    if (!facts || facts.summary) continue;
    if (typeof facts.completed === "number" && Number.isFinite(facts.completed) && facts.completed > 0) {
      completed = Math.max(completed ?? 0, facts.completed);
    }
    if (!facts.modelID || !facts.providerID) continue;
    const automatic = isAutoModelRef({ modelID: facts.modelID, providerID: facts.providerID });
    const name = facts.responseModel?.trim() || (automatic ? "--" : facts.modelID);
    model = automatic ? t("session.completion_auto_model", { model: name }) : name;
  }
  return { completed, model };
}

/** 4.1.2：按本地日历日判断昨天，不能用固定 24 小时差值（跨夏令时会误判）。 */
export function formatCompletionTime(timestamp: number | null, now = Date.now()): string {
  if (timestamp === null || !Number.isFinite(timestamp) || timestamp <= 0) return "--";
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return "--";
  const today = new Date(now);
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  const sameDay = (other: Date) => date.getFullYear() === other.getFullYear() && date.getMonth() === other.getMonth() && date.getDate() === other.getDate();
  const two = (value: number) => String(value).padStart(2, "0");
  const time = two(date.getHours()) + ":" + two(date.getMinutes());
  if (sameDay(today)) return time;
  if (sameDay(yesterday)) return t("session.completion_yesterday", { time });
  const values = { year: date.getFullYear(), month: two(date.getMonth() + 1), day: two(date.getDate()), time };
  return t(date.getFullYear() === today.getFullYear() ? "session.completion_this_year" : "session.completion_past_year", values);
}
