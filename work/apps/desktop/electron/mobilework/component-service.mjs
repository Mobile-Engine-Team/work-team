// 外置组件（LibreOffice）向渲染层暴露的唯一状态面与下发入口。
//
// 三件事收在这里，main.mjs 只做装配：
// 1. getStatus()：本地版本、云端版本、是否落后、能不能下（地址配没配）、在途进度、上次失败。
//    需求 4.1/4.2 的「本地校验规则」全部落在这一个返回值上，渲染层不自己再判断一遍。
// 2. provision()：并发去重（重复点按钮复用同一次下发，失败可重试）+ 进度广播 +
//    成功后刷新 server 的 officeConverterBin（不重启 server）。
// 3. 进度与失败留在进程内：渲染层切页、重载后仍能拿到同一次下发的状态，
//    不会出现「知识中心显示 60%，切到会话又显示 0%」。
//
// 依赖全部注入（地址解析、下载实现、刷新回调、日志、进度广播），
// 单测因此可以完全不碰网络与磁盘。

import { join } from "node:path";

import { componentEntryPath, isComponentInstalled, provisionComponent, resolveComponentAddress } from "./component-download.mjs";
import { isVersionOutdated, readInstalledVersion } from "./component-version.mjs";

/** 组件已装、且不落后于云端时，preview/解析都可以直接用。 */
export function isComponentUsable(status) {
  return Boolean(status?.installed) && !status?.needsUpdate;
}

/**
 * 组件服务。
 * @param {{
 *   getComponentsRoot?: () => string | null | undefined,
 *   readEnv?: (key: string) => string | undefined | null,
 *   log?: (line: string) => void,
 *   onProgress?: (event: { phase: string, percent: number | null, mode: string }) => void,
 *   refreshOfficeConverter?: () => Promise<{ updated: boolean, bin?: string | null, source?: string, reason?: string }>,
 *   provision?: (input: object) => Promise<{ status: string, mode: string, reason?: string }>,
 *   resolveAddress?: (target: object, deps: { readEnv?: (key: string) => string | undefined | null }) => Promise<{ objectKey?: string, source?: string, fileName?: string, sha256?: string, version?: string, objectKeyKey?: string | null }>,
 *   platform?: NodeJS.Platform,
 *   now?: () => number,
 * }} [deps]
 */
export function createLibreofficeComponentService({
  getComponentsRoot = () => process.env.MOBILEWORK_COMPONENTS_ROOT,
  readEnv,
  log = () => {},
  onProgress = () => {},
  refreshOfficeConverter = async () => ({ updated: false, reason: "not-wired" }),
  provision = provisionComponent,
  resolveAddress = resolveComponentAddress,
  platform = process.platform,
  now = () => Date.now(),
} = {}) {
  /** @type {Promise<object> | null} */
  let inFlight = null;
  /** @type {{ phase: string, percent: number | null, mode: string, at: number } | null} */
  let progress = null;
  /** @type {{ reason: string, mode: string, at: number } | null} */
  let lastFailure = null;

  function componentsRoot() {
    const value = getComponentsRoot?.();
    return typeof value === "string" && value.trim() ? value.trim() : null;
  }

  async function readAddress() {
    try {
      const resolved = await resolveAddress({}, { readEnv });
      return {
        resolved,
        error: null,
      };
    } catch (error) {
      return { resolved: null, error: error?.message ?? String(error) };
    }
  }

  /**
   * 当前状态快照。字段含义见 component-cases.mjs 的注释，渲染层只消费这一份。
   * @returns {Promise<{
   *   installed: boolean, entry: string | null, componentsRoot: string | null,
   *   localVersion: string | null, cloudVersion: string, needsUpdate: boolean,
   *   addressConfigured: boolean, canProvision: boolean, provisioning: boolean,
   *   progress: object | null, lastFailure: object | null, resolveError: string | null,
   * }>}
   */
  async function getLibreofficeStatus() {
    const root = componentsRoot();
    const installed = root ? isComponentInstalled(root, platform) : false;
    const localVersion = installed && root ? await readInstalledVersion(join(root, "libreoffice")) : null;
    const { resolved, error } = await readAddress();
    const cloudVersion = resolved?.version ?? "";
    const addressConfigured = Boolean(resolved?.objectKey);
    return {
      installed,
      entry: root ? componentEntryPath(root, platform) : null,
      componentsRoot: root,
      localVersion,
      cloudVersion,
      needsUpdate: installed && isVersionOutdated(localVersion, cloudVersion),
      addressConfigured,
      canProvision: addressConfigured,
      provisioning: Boolean(inFlight),
      progress,
      lastFailure,
      resolveError: error,
    };
  }

  async function runProvision() {
    const root = componentsRoot();
    if (!root) {
      const reason = "组件目录未知";
      log(reason);
      return { status: "skipped", mode: "install", reason };
    }
    const { resolved, error } = await readAddress();
    if (!resolved) {
      const reason = `解析组件配置失败：${error}`;
      log(reason);
      return { status: "failed", mode: "install", reason };
    }
    const { objectKey, source, fileName, sha256, version, objectKeyKey } = resolved;
    if (!objectKey) {
      const reason = `未配置组件对象路径（${objectKeyKey ?? "本平台无对应键"}）`;
      log(reason);
      return { status: "skipped", mode: "install", reason };
    }

    let result;
    try {
      result = await provision({
        componentsRoot: root,
        objectKey,
        source,
        fileName,
        sha256,
        version,
        log,
        onProgress: (event) => {
          progress = { ...event, at: now() };
          onProgress(event);
        },
      });
    } catch (thrown) {
      const reason = `下发异常：${thrown?.message ?? thrown}`;
      log(reason);
      return { status: "failed", mode: "install", reason, objectKey };
    }

    if (result.status === "failed") {
      lastFailure = { reason: result.reason ?? "下载失败", mode: result.mode ?? "install", at: now() };
      return result;
    }
    lastFailure = null;
    if (result.status !== "installed") return result;

    const refreshed = await refreshOfficeConverter();
    log(refreshed?.updated
      ? `已刷新 soffice 入口（source=${refreshed.source ?? "unknown"}），无需重启`
      : `已安装但未能就地刷新（reason=${refreshed?.reason ?? "unknown"}），下次启动生效`);
    return result;
  }

  /**
   * 触发下发。并发去重：在途时重复调用返回同一个 Promise（需求 4.2「切换页面同步显示进度」）。
   * @returns {Promise<object>}
   */
  async function provisionLibreoffice() {
    if (inFlight) return inFlight;
    progress = null;
    inFlight = runProvision().finally(() => {
      inFlight = null;
      // 终态后不再对外报"在途进度"：polling 的 getStatus 看到 provisioning=false 即收尾，
      // 成功侧由 installed=true 表达，失败侧由 lastFailure 表达。
      progress = null;
    });
    return inFlight;
  }

  return {
    getLibreofficeStatus,
    provisionLibreoffice,
  };
}
