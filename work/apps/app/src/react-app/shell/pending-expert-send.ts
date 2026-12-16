import type { PendingExpert } from "@/react-app/domains/experts/expert-handoff";

export type PendingExpertInstallResult = {
  ok: boolean;
  primaryAgentId?: string;
  error?: string;
};

type PendingExpertPackageSource = PendingExpert["packageSource"];

/**
 * 发送前的专家准备已退化为「纯选择」（PRD §6.3/§12，验收 12）：
 * - packageInstalled：包已在全局 agents 池（召唤时 install + prompt 门禁 reload
 *   已完成），这里只确认身份，不再 reload、不再读回校验。
 * - teamSlug/expertSlug：只保留 install（preset 首次登记副本 + publish 全局池）；
 *   install 后的引擎拾取由调用方（prepareDraftExpert）走与召唤一致的 prompt
 *   门禁，发送前的罕见遗漏由 ensurePromptAgentRegistered 一次性兜底。
 */
export type PendingExpertSendPreparation = {
  pending: PendingExpert;
  workspaceRoot: string;
  installTeam: (
    projectDir: string,
    slug: string,
    source?: PendingExpertPackageSource,
  ) => Promise<PendingExpertInstallResult | null>;
  installExpert: (
    projectDir: string,
    slug: string,
    source?: PendingExpertPackageSource,
  ) => Promise<PendingExpertInstallResult | null>;
};

function pendingExpertLabel(pending: PendingExpert): string {
  const kindLabel = pending.kind === "team"
    ? "专家团"
    : pending.kind === "staff"
      ? "数智员工"
      : "专家";
  return `${kindLabel}「${pending.name}」`;
}

function resolvedAgentId(pending: PendingExpert): string {
  const agentId = pending.agentId.trim();
  if (!agentId) {
    throw new Error(`${pendingExpertLabel(pending)}缺少主智能体 ID。`);
  }
  return agentId;
}

function installError(label: string, result: { error?: string } | null): Error {
  const detail = result?.error?.trim() || "未知错误";
  return new Error(`${label}安装失败：${detail}`);
}

function finishPresetInstall(
  pending: PendingExpert,
  result: PendingExpertInstallResult | null,
): string {
  if (!result?.ok) {
    throw installError(pendingExpertLabel(pending), result);
  }
  return result.primaryAgentId?.trim() || resolvedAgentId(pending);
}

export async function preparePendingExpertForSend(input: PendingExpertSendPreparation): Promise<string> {
  const workspaceRoot = input.workspaceRoot.trim();
  const label = pendingExpertLabel(input.pending);
  if (!workspaceRoot) {
    throw new Error(`${label}无法安装：当前工作空间没有本地路径。`);
  }

  // 资产/目录召唤的包已在召唤前完成 install + prompt 门禁 reload：纯选择。
  if (input.pending.packageInstalled) {
    return resolvedAgentId(input.pending);
  }
  if (input.pending.teamSlug) {
    const result = await input.installTeam(workspaceRoot, input.pending.teamSlug, input.pending.packageSource);
    return finishPresetInstall(input.pending, result);
  }
  if (input.pending.expertSlug) {
    const result = await input.installExpert(workspaceRoot, input.pending.expertSlug, input.pending.packageSource);
    return finishPresetInstall(input.pending, result);
  }
  throw new Error(`${label}缺少可安装的 agent 定义。`);
}
