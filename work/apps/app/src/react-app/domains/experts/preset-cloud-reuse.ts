/**
 * 内置 preset 状态 C 路由（docs/prd/builtin-preset-dynamic-update.md §6.3）。
 *
 * 判定链（纯本地，无网络——网络检查是 checkPresetUpdates 的职责）：
 *   pending 携带 assetId + manifest 版本且未标记 packageInstalled
 *   → 读本地版本记录（preset-versions.json）
 *   → record.version > manifest.version（此前云更新过、应用未整包追上）
 *   → expertsInspectAssetInstallation 读统一存储索引
 *   → 命中：pending 重写为 packageInstalled+agentId，跳过内置包安装与门禁
 *     （preset 安装是权威覆盖语义——若照常安装会把全局 agents 池覆盖回旧内置版）
 *   → 未命中/任何失败：fail-open 回落状态 A 内置包路径（下次检查自愈重装）。
 *
 * 调用时机：prepareDraftExpert 的 preset 安装分支之前（session-route.tsx）——
 * eager 预置在用户输入期间就跑，晚于此点路由池已被旧内置包覆盖。
 */

import type { PendingExpert } from "@/react-app/domains/experts/expert-handoff";
import { captureIdentityGuard } from "@/app/lib/execution-identity";
import { comparePresetVersions } from "@/react-app/domains/shared/preset-version";
import type { PresetVersionRecord } from "@/react-app/domains/shared/preset-update-check";

export type PresetCloudReuseDeps = {
  /** 读全部版本记录（IPC；结构见 PresetVersionRecord）。 */
  readRecords: () => Promise<Record<string, PresetVersionRecord>>;
  /** 读统一存储索引（expertsInspectAssetInstallation）。 */
  inspect: (input: { assetId: string; packageVersion: string }) => Promise<{
    ok: boolean;
    installed: boolean;
    primaryAgentId?: string;
  }>;
};

export type PresetCloudReuseResult =
  | { reused: false }
  | { reused: true; pending: PendingExpert; primaryAgentId: string };

/**
 * 尝试把内置 preset 召唤路由到已安装的云包（状态 C）。任何失败路径都返回
 * reused:false（fail-open，回落内置包安装）；不抛错。
 */
export async function reuseCloudInstalledPreset(
  pending: PendingExpert,
  deps: PresetCloudReuseDeps,
): Promise<PresetCloudReuseResult> {
  const assertCurrent = captureIdentityGuard();
  const assetId = pending.assetId?.trim() ?? "";
  const manifestVersion = pending.version?.trim() ?? "";
  if (!assetId || !manifestVersion || pending.packageInstalled) return { reused: false };

  let records: Record<string, PresetVersionRecord>;
  try {
    records = await deps.readRecords();
    assertCurrent();
  } catch {
    assertCurrent();
    return { reused: false };
  }
  const recordVersion = records[assetId]?.version?.trim() ?? "";
  // 状态 C 判定：严格大于——record ≤ manifest 时内置包已是最新（状态 A）。
  if (!recordVersion || comparePresetVersions(recordVersion, manifestVersion) <= 0) {
    return { reused: false };
  }

  const inspected = await deps.inspect({ assetId, packageVersion: recordVersion }).catch(() => null);
  assertCurrent();
  const primaryAgentId = inspected?.primaryAgentId?.trim() ?? "";
  // inspect 未命中（用户清过统一存储 / 记录漂移）→ 回落状态 A；下次版本检查
  // 重判「需更新」，下载缓存 + inspect 幂等补装。
  if (!inspected?.ok || !inspected.installed || !primaryAgentId) return { reused: false };

  // 重写后的 pending selectionKey 变化（packageInstalled 0→1）：旧 preparation
  // 不复用，发送路径按重写后的 pending 走纯选择。
  return {
    reused: true,
    pending: { ...pending, packageInstalled: true, agentId: primaryAgentId },
    primaryAgentId,
  };
}
