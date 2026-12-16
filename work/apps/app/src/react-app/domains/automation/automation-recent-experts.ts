/**
 * 自动化弹窗专用「最近召唤」MRU。
 * 与新建任务/首页的 `mobilework.recentExperts` 分离：互不写入、互不展示。
 */

import { isSameRecentExpert, type PendingExpert } from "../experts/expert-handoff";

const KEY = "mobilework.automationRecentExperts";
export const AUTOMATION_RECENT_EXPERTS_EVENT = "mobilework:automation-recent-experts";
/** 浮层最多展示 3 条；本地多留几条便于搜索命中。 */
const AUTOMATION_RECENT_EXPERTS_MAX = 8;

function stripAvatar(entry: PendingExpert): PendingExpert {
  if (!entry.avatarSrc) return entry;
  const { avatarSrc: _omit, ...rest } = entry;
  return rest;
}

export function getAutomationRecentExperts(): PendingExpert[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is PendingExpert =>
        Boolean(entry)
        && typeof entry === "object"
        && typeof Reflect.get(entry, "id") === "string"
        && typeof Reflect.get(entry, "name") === "string"
        && typeof Reflect.get(entry, "agentId") === "string",
    );
  } catch {
    return [];
  }
}

export function pushAutomationRecentExpert(preset: PendingExpert): void {
  try {
    const next = [preset, ...getAutomationRecentExperts().filter((entry) => !isSameRecentExpert(entry, preset))]
      .slice(0, AUTOMATION_RECENT_EXPERTS_MAX)
      .map(stripAvatar);
    localStorage.setItem(KEY, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent(AUTOMATION_RECENT_EXPERTS_EVENT, { detail: next }));
  } catch {
    /* ignore */
  }
}

export function clearAutomationRecentExperts(): void {
  try {
    localStorage.removeItem(KEY);
    window.dispatchEvent(new CustomEvent(AUTOMATION_RECENT_EXPERTS_EVENT, { detail: [] }));
  } catch {
    /* ignore */
  }
}
