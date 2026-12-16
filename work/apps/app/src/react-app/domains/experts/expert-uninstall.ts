/**
 * 专家卸载流程的纯逻辑（PRD §8.2，依赖注入便于 bun test 单测）：
 * 1. 点击卸载 → 逐工作区 busy 门禁（判据唯一来源 isWorkspaceBusy，生产接线注入）；
 *    任一工作区在跑 → 阻止并指明工作区。
 * 2. 全 idle → 确认对话框列出受影响工作区（会话绑定按 slug 过滤去重）。
 * 3. 确认 → IPC 卸载 → 成功刷新 catalog + 逐工作区 defer reload + 清掉该包
 *    在上报映射（expert-meta）里的行，否则同名 agentId 被别的包复用后会顶着
 *    已卸载资产的身份上报。
 *
 * personal 条目不走本流程（UI 不出卸载入口；「我的专家」页永久删除语义）。
 */

import type { UninstallExpertPackageResult } from "../auth/mobilework-client";
import {
  resolveMobileWorkExtensionError,
  type MobileWorkError,
} from "../shared/errors/mobilework-error";
import type { SessionExpertBinding } from "./expert-manager-session";
import { deferReloadAllWorkspaces } from "./expert-reload-fanout";

/** 卸载门禁所需的工作区最小视图（生产为 OpenworkWorkspaceInfo）。 */
export type ExpertUninstallWorkspace = {
  id: string;
  name: string;
  displayName?: string | null;
};

export type ExpertUninstallDeps = {
  listWorkspaces: () => ExpertUninstallWorkspace[];
  isWorkspaceBusy: (workspaceId: string) => boolean;
  listBindings: () => SessionExpertBinding[];
  uninstall: (catalogId: string) => Promise<UninstallExpertPackageResult>;
  /** 卸载成功后逐工作区 defer reload（busy 时入队 idle 后补做）。 */
  reloadDeferred: (workspaceId: string) => void;
  /** 卸载成功后清该包全部 agentId 的上报映射（尽力而为，失败不改判卸载结果）。 */
  clearReportExpertMeta: (agentIds: string[]) => Promise<void>;
};

/** 工作区展示名：displayName 优先，回退 name，再回退 id。 */
export function workspaceDisplayLabel(workspace: ExpertUninstallWorkspace): string {
  return workspace.displayName?.trim() || workspace.name.trim() || workspace.id;
}

/**
 * 受影响工作区：会话→专家绑定（localStorage）按 slug 过滤后去重的工作区。
 * 口径说明：绑定只记录「该会话最后召唤的包」，未绑定过的工作区即使引擎池里
 * 曾有该 agent 也不算受影响（uninstall 后全局池文件已删，defer reload 对它们
 * 也是幂等刷新）。
 */
export function affectedWorkspacesForExpert(
  slug: string,
  bindings: SessionExpertBinding[],
  workspaces: ExpertUninstallWorkspace[],
): ExpertUninstallWorkspace[] {
  const normalizedSlug = slug.trim();
  if (!normalizedSlug) return [];
  const affectedIds = new Set(
    bindings
      .filter((binding) => binding.slug === normalizedSlug)
      .map((binding) => binding.workspaceId),
  );
  return workspaces.filter((workspace) => affectedIds.has(workspace.id));
}

export type ExpertUninstallGate =
  | { ok: true; affectedWorkspaces: ExpertUninstallWorkspace[] }
  | { ok: false; reason: "busy"; busyWorkspace: ExpertUninstallWorkspace };

/** 卸载前置门禁：任一工作区 busy 即阻止（同步检查，先于确认对话框）。 */
export function checkExpertUninstallGate(
  slug: string,
  deps: Pick<ExpertUninstallDeps, "listWorkspaces" | "isWorkspaceBusy" | "listBindings">,
): ExpertUninstallGate {
  const workspaces = deps.listWorkspaces();
  const busyWorkspace = workspaces.find((workspace) => deps.isWorkspaceBusy(workspace.id));
  if (busyWorkspace) return { ok: false, reason: "busy", busyWorkspace };
  return {
    ok: true,
    affectedWorkspaces: affectedWorkspacesForExpert(slug, deps.listBindings(), workspaces),
  };
}

export type ExpertUninstallOutcome =
  | { ok: true; skipped: Array<{ fileName: string; reason: string }> }
  | { ok: false; error: MobileWorkError };

/** 确认后执行：IPC 卸载 → 成功则对每个工作区 defer reload（含未绑定的工作区，
 * 全局 agents 池变化对所有工作区生效；fan-out 与召唤/sync 共用同一 helper）。
 * 失败按 errorCode 映射展示错误。 */
export async function runExpertUninstall(
  catalogId: string,
  agentIds: string[],
  deps: Pick<
    ExpertUninstallDeps,
    "listWorkspaces" | "uninstall" | "reloadDeferred" | "clearReportExpertMeta"
  >,
): Promise<ExpertUninstallOutcome> {
  const result = await deps.uninstall(catalogId);
  if (!result.ok) {
    // invalid-catalog-id 语义是「索引里已没有该条目」，按 not-found 呈现；
    // io_error 走既有别名 → extensionIoFailed；use-my-experts-delete 等防御性
    // 分支落到 expertDeleteFailed（personal 条目不出现卸载入口，正常不可达）。
    const error = result.errorCode === "invalid-catalog-id"
      ? resolveMobileWorkExtensionError("not-found")
      : resolveMobileWorkExtensionError(result, "expertDeleteFailed");
    return { ok: false, error };
  }
  deferReloadAllWorkspaces(deps);
  // 上报映射按 agentId 索引，卸载后这些 id 不再指向任何已安装资产。清理是尽力
  // 而为：包已经删掉了，清不掉只影响上报展示（下次同 id 注册即覆盖），不能因此
  // 把成功的卸载报成失败。
  if (agentIds.length > 0) {
    await deps.clearReportExpertMeta(agentIds).catch(() => undefined);
  }
  return { ok: true, skipped: result.skipped ?? [] };
}
