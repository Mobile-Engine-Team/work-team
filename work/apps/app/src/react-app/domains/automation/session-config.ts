import type { ModelRef } from "@/app/types";
import type { PendingExpert } from "../experts/expert-handoff";
import { listAutomationJobs, type AutomationJob } from "../auth/mobilework-client";
import { modelRefFromJobModel } from "./session-model";

/** 自动化任务绑定到会话上的配置（用于会话页回显）。 */
export type AutomationSessionConfig = {
  model: ModelRef | null;
  connectors: string[];
  expert: PendingExpert | null;
  /** 任务里原始的专家召唤数据（会话页补「已召唤」状态时用）。 */
  summon: AutomationJob["expertSummon"] | null;
};

/**
 * 任务的专家召唤数据 → 会话页的 pending 专家（与用户在会话里选专家同一套状态）。
 * `expertSummon.kind` 只有 local/asset/team；local/asset 在会话页都按单专家处理。
 */
export function expertPresetFromJob(
  job: Pick<AutomationJob, "expertSummon" | "experts"> | null | undefined,
): PendingExpert | null {
  const summon = job?.expertSummon;
  const id = String(summon?.id ?? job?.experts?.[0] ?? "").trim();
  if (!id) return null;
  const label = String(summon?.label ?? "").trim();
  const prompt = String(summon?.prompt ?? "").trim();
  const assetId = String(summon?.assetId ?? "").trim();
  const version = String(summon?.packageVersion ?? "").trim();
  return {
    kind: summon?.kind === "team" ? "team" : "expert",
    id,
    name: label || id,
    agentId: id,
    ...(prompt ? { prompt } : {}),
    ...(assetId ? { assetId } : {}),
    ...(version ? { version } : {}),
  };
}

/**
 * 该会话所属自动化任务绑定的配置。
 *
 * 引擎会话记录不返回模型、技能/工具/专家也没有任务绑定信息，会话页显示会回落到
 * 工作区默认或空；这里按 job.sessionIds 反查任务的配置，供会话页回显。
 */
export async function resolveAutomationSessionConfig(
  accountId: string,
  sessionId: string,
): Promise<AutomationSessionConfig | null> {
  if (!accountId.trim() || !sessionId.trim()) return null;
  const jobs = await listAutomationJobs(accountId).catch(() => []);
  const job = jobs.find((candidate) =>
    (candidate.sessionIds ?? []).some((link) => link.sessionId === sessionId),
  );
  if (!job) return null;
  return {
    model: modelRefFromJobModel(job.model),
    connectors: (job.connectors ?? []).map((id) => id.trim()).filter(Boolean),
    expert: expertPresetFromJob(job),
    summon: job.expertSummon ?? null,
  };
}
