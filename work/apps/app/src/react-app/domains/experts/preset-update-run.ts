/**
 * 内置 preset 动态更新——updating-resources 阶段执行器（PRD §5/§6.2/§6.4/§9）。
 *
 * 在首发浮层 phase=updating-resources 内对 checkPresetUpdates 判定需更新的资源逐个
 * 完成下载安装（全部复用既有通道）：
 * - 专家/专家团：prepareAssetExpertSummon（inspect → 下载 → 统一存储安装 →
 *   prompt 门禁 reload → finalize，依赖注入同 tabs-experts 资产召唤）；成功后
 *   重写 pending（packageInstalled+agentId，selectionKey 随之变化）或在 eager
 *   已消费 pending 时刷新 draft lead 与选中 agent；最后写 preset-versions.json。
 * - 技能：下载 zip 后 overwrite:true 装入共享技能目录（引擎随会话初始化拾取），
 *   无 pending/门禁概念；成功后写 preset-versions.json。
 *
 * 降级语义（warn-and-proceed，§7/§9）：单个资源失败先按 backoff.ts 原语重试一次，
 * 仍失败则记入 failed 返回——不抛错、不中断首发（调用方 toast「已使用本地版本继续」），
 * 本次会话不再重试；下载缓存与 inspect 幂等保证下次发送自愈。用户在门禁弹窗点
 * 「取消」（EngineReloadCancelledError）视为显式中止，不重试，直接降级。
 */

import { t } from "@/i18n";
import { sleep } from "@/app/lib/backoff";
import { captureIdentityGuard } from "@/app/lib/execution-identity";

import { isEngineReloadCancelledError } from "@/react-app/kernel/engine-reload-cancelled";
import type { ActiveLeadAgent, PendingExpert } from "./expert-handoff";
import {
  prepareAssetExpertSummon,
  type AssetExpertSummonDependencies,
  type AssetExpertSummonInput,
} from "./asset-expert-summon";
import type { AssetPackageProgress } from "./install-from-asset-package";
import {
  installSkillFromAssetPackageWithProgress,
} from "./install-from-asset-package";
import type { PresetUpdate, PresetVersionRecord } from "../shared/preset-update-check";
import type { CollectedPresetAsset } from "./preset-update-collect";

/** 下载/安装失败后的步骤内重试间隔（backoff.ts sleep，禁止自造 setTimeout）。 */
export const PRESET_UPDATE_INSTALL_RETRY_DELAY_MS = 1_000;

export type PresetUpdateRunInput = {
  updates: PresetUpdate[];
  /** collectPresetUpdateAssets 的产出（技能条目带 skillId）。 */
  collected: CollectedPresetAsset[];
  pending: PendingExpert | null;
  draftLead: ActiveLeadAgent | null;
  workspaceRoot: string;
  /** 步骤 description 实时刷新（null = 回落默认文案）。 */
  onProgress?: (description: string | null) => void;
};

export type PresetUpdateRunDeps = {
  summon: typeof prepareAssetExpertSummon;
  summonDeps: AssetExpertSummonDependencies;
  installSkill: typeof installSkillFromAssetPackageWithProgress;
  writeRecord: (assetId: string, record: PresetVersionRecord) => Promise<unknown>;
  setPending: (preset: PendingExpert) => void;
  setDraftLead: (lead: Omit<ActiveLeadAgent, "scope">) => void;
  onAgentUpdated: (agentId: string) => void;
  /** 下载安装成功后 best-effort 注册上报身份（写入规则：按 agentId 覆盖，不按 assetId 去重）。 */
  registerMeta?: (meta: {
    agentId: string;
    assetId: string;
    assetName: string;
    kind: "expert" | "group";
    memberIds?: string[];
  }) => Promise<unknown>;
  now?: () => number;
  sleepFn?: (ms: number) => Promise<void>;
};

export type PresetUpdateRunOutcome = {
  updated: string[];
  failed: string[];
};

/** 下载字节的人类可读格式（B/KB/MB/GB，一位小数）。 */
function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value < 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  const text = unit === 0 || size >= 10 ? `${Math.round(size)}` : size.toFixed(1);
  return `${text} ${units[unit]}`;
}

/** 失败重试一次（backoff 原语）；门禁取消不重试直接上抛（按降级处理）。 */
async function retryOnce<T>(
  attempt: () => Promise<T>,
  sleepFn: (ms: number) => Promise<void>,
): Promise<T> {
  const assertCurrent = captureIdentityGuard();
  try {
    return await attempt();
  } catch (error) {
    assertCurrent();
    if (isEngineReloadCancelledError(error)) throw error;
    await sleepFn(PRESET_UPDATE_INSTALL_RETRY_DELAY_MS);
    assertCurrent();
    return await attempt();
  }
}

export async function runPresetUpdates(
  input: PresetUpdateRunInput,
  deps: PresetUpdateRunDeps,
): Promise<PresetUpdateRunOutcome> {
  const assertCurrent = captureIdentityGuard();
  const now = deps.now ?? Date.now;
  const sleepFn = deps.sleepFn ?? sleep;
  const updated: string[] = [];
  const failed: string[] = [];

  // 进度回调携带当前资源类型文案：非下载阶段回落类型文案（而非通用默认），
  // 下载阶段显示实时字节进度。typeDetail 由每次 update 的类型（技能/专家/专家团）派生。
  const progressSink = (typeDetail: string) => (progress: AssetPackageProgress): void => {
    assertCurrent();
    if (progress.phase === "downloading" && typeof progress.loaded === "number") {
      const total = typeof progress.total === "number" && progress.total > 0
        ? ` / ${formatBytes(progress.total)}`
        : "";
      input.onProgress?.(
        t("progress.send.updating_resources_progress", {
          progress: `${formatBytes(progress.loaded)}${total}`,
        }),
      );
      return;
    }
    input.onProgress?.(typeDetail);
  };

  // 顺序执行：安装内的 prompt 门禁 reload 不可并发，且逐个降级互不影响。
  for (const update of input.updates) {
    assertCurrent();
    const assetId = update.assetId;
    const pending = input.pending?.assetId === assetId ? input.pending : null;
    const lead = input.draftLead?.assetId === assetId ? input.draftLead : null;
    const skillId = input.collected.find((asset) => asset.assetId === assetId)?.skillId;
    // 当前资源类型的细分文案：技能 → 技能；专家/团按 kind 区分。
    const typeDetail = skillId
      ? t("progress.send.updating_resources_detail_skill")
      : (pending?.kind ?? lead?.kind) === "team"
        ? t("progress.send.updating_resources_detail_team")
        : t("progress.send.updating_resources_detail_expert");
    input.onProgress?.(typeDetail);
    try {
      if (pending || lead) {
        const summonInput: AssetExpertSummonInput = {
          assetId,
          packageVersion: update.latestVersion,
          workspaceRoot: input.workspaceRoot,
          ...(pending?.name?.trim() ? { assetName: pending.name } : {}),
          onProgress: progressSink(typeDetail),
        };
        const { primaryAgentId } = await retryOnce(
          () => deps.summon(summonInput, deps.summonDeps),
          sleepFn,
        );
        assertCurrent();
        // 下载安装完成即注册上报身份（按 agentId 覆盖写入，规则不变；失败不阻塞更新）。
        deps.registerMeta?.({
          agentId: primaryAgentId,
          assetId,
          assetName: (pending ?? lead)?.name ?? "",
          kind: (pending?.kind ?? lead?.kind) === "team" ? "group" : "expert",
          memberIds: pending?.memberIds?.length ? pending.memberIds : undefined,
        }).catch(() => undefined);
        // 状态 B 身份重写（§6.2 步骤 4）：pending 在 → 重写为 packageInstalled
        // 纯选择；已被 eager 消费 → 刷新 draft lead + 选中 agent，发送路径直接消费。
        if (pending) {
          deps.setPending({ ...pending, packageInstalled: true, assetId, agentId: primaryAgentId });
        }
        if (lead) {
          deps.setDraftLead({ ...lead, agentId: primaryAgentId, primaryAgentId: primaryAgentId });
          deps.onAgentUpdated(primaryAgentId);
        }
      } else if (skillId) {
        await retryOnce(
          () => deps.installSkill(
            assetId,
            input.workspaceRoot,
            { id: skillId },
            progressSink(typeDetail),
            { version: update.latestVersion, overwrite: true },
          ),
          sleepFn,
        );
        assertCurrent();
      } else {
        // 无身份可路由（收集信息与判定不一致的防御分支）：按降级处理，不安装。
        failed.push(assetId);
        continue;
      }
      await deps.writeRecord(assetId, {
        version: update.latestVersion,
        checkedAt: now(),
        failCount: 0,
      }).catch(() => undefined);
      assertCurrent();
      updated.push(assetId);
    } catch {
      assertCurrent();
      failed.push(assetId);
    }
  }

  return { updated, failed };
}
