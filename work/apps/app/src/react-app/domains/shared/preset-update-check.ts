/**
 * 内置 preset 动态更新——版本检查（docs/prd/builtin-preset-dynamic-update.md §2/§3.3/§3.5/§7）。
 *
 * checkPresetUpdates 在首发浮层显示之前执行：对本次引用的内置资源逐个取云端
 * `installPackage.packageVersion`，与「本地有效版本 = max(manifest.version, record.version)」
 * 比对，返回是否需要插入「下载最新资源」步骤。全部异常路径 fail-open——
 * 无引用、退避窗口内、检查失败、3s 超时，一律按「无更新」直通 5 步浮层。
 * 不设 24h TTL：无失败记录的资源每次发送都会重新比对（§2）。
 *
 * 版本记录（preset-versions.json，主进程持有）的字段语义：
 * - `version`：已安装的云包版本，仅在安装成功后推进（本模块不写）；
 * - `checkedAt`：最近一次检查完成时刻，成功与失败都推进；
 * - `failCount`：连续失败次数，检查成功清零；>0 时后续检查按退避窗口跳过。
 * 「需更新」结论不写记录——下次发送重新检查，为下载失败后的重试留通道
 * （下载缓存与目录 inspect 幂等，§3.3）。
 */

import { exponentialDelays, sleep } from "@/app/lib/backoff";
import { captureIdentityGuard } from "@/app/lib/execution-identity";

import { comparePresetVersions } from "./preset-version";

/** 整次检查的硬性上界；超时按无更新 fail-open（§2）。 */
export const PRESET_UPDATE_CHECK_TIMEOUT_MS = 3_000;
/** 连续失败后的退避窗口：baseMs * 2^(failCount-1)，封顶 maxMs。 */
export const PRESET_UPDATE_CHECK_BACKOFF_BASE_MS = 30_000;
export const PRESET_UPDATE_CHECK_BACKOFF_MAX_MS = 60 * 60 * 1000;

/** preset-versions.json 单条记录（键=assetId，PRD §3.3）。 */
export type PresetVersionRecord = {
  version: string;
  checkedAt: number;
  failCount: number;
};

/** 本次引用的内置资源：assetId 来自环境映射解析，manifestVersion 随条目透传。 */
export type PresetUpdateCheckAsset = {
  assetId: string;
  manifestVersion: string;
};

export type PresetUpdate = {
  assetId: string;
  /** 判定时的本地有效版本（max(manifest, record)）。 */
  localVersion: string;
  /** 云端 installPackage.packageVersion。 */
  latestVersion: string;
};

export type PresetUpdateCheckResult =
  | { status: "no-update" }
  | { status: "update-available"; updates: PresetUpdate[] };

export type PresetUpdateCheckDependencies = {
  /** 读全部版本记录（IPC：主进程持有 preset-versions.json）。 */
  readRecords: () => Promise<Record<string, PresetVersionRecord>>;
  /** 写单条记录（best-effort，失败不阻塞检查结论，§9）。 */
  writeRecord: (assetId: string, record: PresetVersionRecord) => Promise<void>;
  /** 取云端版本（resolveAssetInstallPackageVersion：失败返回 ""）。 */
  fetchRemoteVersion: (assetId: string) => Promise<string>;
  now?: () => number;
  /** 默认 backoff.ts sleep；测试注入以控制 3s 超时。 */
  sleepFn?: (ms: number, signal?: AbortSignal) => Promise<void>;
};

function backoffWindowMs(failCount: number): number {
  const delays = exponentialDelays({
    baseMs: PRESET_UPDATE_CHECK_BACKOFF_BASE_MS,
    maxMs: PRESET_UPDATE_CHECK_BACKOFF_MAX_MS,
    attempts: failCount,
  });
  return delays[failCount - 1] ?? PRESET_UPDATE_CHECK_BACKOFF_MAX_MS;
}

/** 退避门禁：连续失败后按退避窗口跳过；非失败状态每次发送都发起网络检查（无 TTL）。 */
function shouldCheckAsset(record: PresetVersionRecord | undefined, now: number): boolean {
  if (!record) return true;
  if (record.failCount > 0) return now - record.checkedAt >= backoffWindowMs(record.failCount);
  return true;
}

/** 本地有效版本 = max(manifest, record)（§3.3）。 */
function effectiveLocalVersion(
  manifestVersion: string,
  record: PresetVersionRecord | undefined,
): string {
  if (!record || comparePresetVersions(manifestVersion, record.version) >= 0) {
    return manifestVersion;
  }
  return record.version;
}

/**
 * 对本次引用的内置资源做版本判断。assets 为空时零网络调用直接短路（§3.5）。
 * 任何失败路径（含 3s 超时）都返回 no-update；可归因到单个资源的失败推进 failCount。
 */
export async function checkPresetUpdates(
  input: { assets: PresetUpdateCheckAsset[] },
  dependencies: PresetUpdateCheckDependencies,
): Promise<PresetUpdateCheckResult> {
  const assertCurrent = captureIdentityGuard();
  const now = dependencies.now ?? Date.now;
  const fetchRemoteVersion = dependencies.fetchRemoteVersion;
  const sleepFn = dependencies.sleepFn ?? sleep;

  // 按 assetId 去重（同一次发送可能重复引用同一资源）。
  const seen = new Set<string>();
  const assets = input.assets.filter((asset) => {
    const id = asset.assetId.trim();
    if (!id || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  if (assets.length === 0) return { status: "no-update" };

  // 3s 超时哨兵：checkTask 胜出时中止计时器，避免悬挂定时器拖延测试退出。
  const controller = new AbortController();
  // 超时时刻仍在途的 assetId——fetch 未返回，走不到正常失败路径，需补记 failCount。
  const inFlight = new Set<string>();

  const checkTask = (async (): Promise<PresetUpdate[]> => {
    let records: Record<string, PresetVersionRecord>;
    try {
      records = await dependencies.readRecords();
      assertCurrent();
    } catch {
      assertCurrent();
      // 记录读取失败（IPC 异常）：无法门禁也无法归因，直接 fail-open。
      return [];
    }
    const updates: PresetUpdate[] = [];
    await Promise.all(
      assets.map(async (asset) => {
        assertCurrent();
        const record = records[asset.assetId];
        if (!shouldCheckAsset(record, now())) return;
        inFlight.add(asset.assetId);
        let remoteVersion: string;
        try {
          remoteVersion = await fetchRemoteVersion(asset.assetId);
        } catch {
          remoteVersion = "";
        } finally {
          inFlight.delete(asset.assetId);
        }
        assertCurrent();
        // 云端版本缺失（详情失败/无 installPackage）→ 按检查失败退避，不误判需更新。
        if (!remoteVersion) {
          await dependencies
            .writeRecord(asset.assetId, {
              version: record?.version ?? "",
              checkedAt: now(),
              failCount: (record?.failCount ?? 0) + 1,
            })
            .catch(() => undefined);
          return;
        }
        const localVersion = effectiveLocalVersion(asset.manifestVersion, record);
        if (comparePresetVersions(localVersion, remoteVersion) < 0) {
          updates.push({ assetId: asset.assetId, localVersion, latestVersion: remoteVersion });
          return;
        }
        await dependencies
          .writeRecord(asset.assetId, {
            version: record?.version ?? "",
            checkedAt: now(),
            failCount: 0,
          })
          .catch(() => undefined);
      }),
    );
    return updates;
  })();

  // abort 只在 race 胜出后触发（finally），中止回声让它永不 settle，不参与判定。
  const timeoutTask = sleepFn(PRESET_UPDATE_CHECK_TIMEOUT_MS, controller.signal).then(
    () => "timeout" as const,
    () => new Promise<never>(() => {}),
  );

  let updates: PresetUpdate[];
  try {
    const outcome = await Promise.race([checkTask, timeoutTask]);
    assertCurrent();
    if (outcome === "timeout") {
      // 超时 fail-open：仍在途的资源补记失败；已判定的 updates 一并丢弃（本次按无更新直通）。
      await Promise.allSettled(
        assets
          .filter((asset) => inFlight.has(asset.assetId))
          .map(async (asset) => {
            assertCurrent();
            const record = await dependencies
              .readRecords()
              .then((all) => all[asset.assetId])
              .catch(() => undefined);
            assertCurrent();
            await dependencies
              .writeRecord(asset.assetId, {
                version: record?.version ?? "",
                checkedAt: now(),
                failCount: (record?.failCount ?? 0) + 1,
              })
              .catch(() => undefined);
          }),
      );
      assertCurrent();
      return { status: "no-update" };
    }
    updates = outcome;
  } finally {
    controller.abort();
  }
  assertCurrent();

  return updates.length > 0
    ? { status: "update-available", updates }
    : { status: "no-update" };
}
