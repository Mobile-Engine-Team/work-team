/**
 * 自动化创建弹窗 →「召唤个人/其他专家」回跳交接。
 *
 * 离开弹窗去专家页时暂存表单草稿；专家页召唤成功时写入选中专家并回 /automation，
 * 由自动化页消费后重新打开弹窗。避免市场/我的专家召唤默认跳新建任务。
 */

import type { AutomationJob } from "../auth/mobilework-client";
import type { PendingExpert } from "../experts/expert-handoff";
import { pushAutomationRecentExpert } from "./automation-recent-experts";

const KEY = "mobilework.automationExpertPick";

export type AutomationExpertPickHandoff =
  | { phase: "picking"; draft: Partial<AutomationJob> }
  | { phase: "resume"; draft: Partial<AutomationJob> };

function isPartialJob(value: unknown): value is Partial<AutomationJob> {
  return Boolean(value) && typeof value === "object";
}

function parseHandoff(value: unknown): AutomationExpertPickHandoff | null {
  if (!value || typeof value !== "object") return null;
  const phase = Reflect.get(value, "phase");
  const draft = Reflect.get(value, "draft");
  if ((phase !== "picking" && phase !== "resume") || !isPartialJob(draft)) return null;
  return { phase, draft };
}

function read(): AutomationExpertPickHandoff | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = parseHandoff(JSON.parse(raw));
    if (parsed) return parsed;
  } catch {
    /* clear below */
  }
  clearAutomationExpertPickHandoff();
  return null;
}

function write(handoff: AutomationExpertPickHandoff): void {
  localStorage.setItem(KEY, JSON.stringify(handoff));
}

export function clearAutomationExpertPickHandoff(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}

/** 离开自动化弹窗去选专家前：暂存当前表单。 */
export function stageAutomationExpertPick(draft: Partial<AutomationJob>): void {
  write({ phase: "picking", draft });
}

export function peekAutomationExpertPickHandoff(): AutomationExpertPickHandoff | null {
  return read();
}

/** PendingExpert → 自动化 job.expertSummon（staff 保留为 staff，执行只注入人设不装包）。 */
export function expertSummonFromPending(preset: PendingExpert): NonNullable<AutomationJob["expertSummon"]> {
  const id = preset.agentId || preset.id;
  const kind =
    preset.kind === "team" ? "team" as const
    : preset.kind === "staff" ? "staff" as const
    : "asset" as const;
  return {
    id,
    label: preset.name,
    kind,
    ...(preset.prompt ? { prompt: preset.prompt } : {}),
    ...(preset.assetId ? { assetId: preset.assetId } : {}),
    ...(preset.version ? { packageVersion: preset.version } : {}),
  };
}

/**
 * 专家页召唤成功时调用：若正从自动化弹窗来选专家，写入 resume 草稿并返回 true
 * （调用方应 navigate("/automation")，不要 openNewTask）。
 */
export function completeAutomationExpertPick(preset: PendingExpert): boolean {
  const current = read();
  if (!current || current.phase !== "picking") return false;
  const expertSummon = expertSummonFromPending(preset);
  // 市场选中即进自动化最近召唤（此前只回填工具栏，列表看不到「文档生成专家」）。
  pushAutomationRecentExpert(preset);
  write({
    phase: "resume",
    draft: {
      ...current.draft,
      experts: [expertSummon.id],
      expertSummon,
    },
  });
  return true;
}

/** 自动化页挂载时取回「选完专家待恢复」的草稿；取到即清除。 */
export function consumeAutomationExpertPickResume(): Partial<AutomationJob> | null {
  const current = read();
  if (!current || current.phase !== "resume") return null;
  clearAutomationExpertPickHandoff();
  return current.draft;
}

/** 回到自动化列表但未完成选专家时丢弃 picking，避免脏草稿误开弹窗。 */
export function abandonAutomationExpertPickIfPicking(): void {
  const current = read();
  if (current?.phase === "picking") clearAutomationExpertPickHandoff();
}
