// LibreOffice 外置组件的渲染层桥（desktop preload 契约，见 apps/desktop/electron/preload.mjs）。
//
// 形状校验照 domains/remote-control/remote-control-bridge.ts 的写法：桌面桥是可选能力，
// web 构建里 window.__MOBILEWORK__.components 不存在，调用方必须能优雅降级，
// 所以这里一律返回 null 而不是抛错。

/** 下发阶段（与主进程 component-download.mjs 的 COMPONENT_PROVISION_PHASES 对齐）。 */
export type ComponentProvisionPhase = "downloading" | "extracting" | "installing" | "done" | "failed";

/** 下发模式：首次下载 / 版本过低更新。 */
export type ComponentProvisionMode = "install" | "update";

/** 进度事件（主进程推送，整数百分比；percent 为 null 表示总长度未知）。 */
export type LibreofficeProvisionProgress = {
  phase: ComponentProvisionPhase;
  percent: number | null;
  mode: ComponentProvisionMode;
};

/** 状态快照（主进程 component-service.mjs#getLibreofficeStatus 的返回）。 */
export type LibreofficeComponentStatus = {
  installed: boolean;
  entry: string | null;
  componentsRoot: string | null;
  localVersion: string | null;
  cloudVersion: string;
  needsUpdate: boolean;
  addressConfigured: boolean;
  canProvision: boolean;
  provisioning: boolean;
  progress: (LibreofficeProvisionProgress & { at?: number }) | null;
  lastFailure: { reason: string; mode: ComponentProvisionMode; at: number } | null;
  resolveError: string | null;
};

/** 下发终态（主进程 component-download.mjs#provisionComponent 的返回）。 */
export type LibreofficeProvisionResult = {
  status: "installed" | "present" | "skipped" | "failed";
  mode: ComponentProvisionMode;
  reason?: string;
  url?: string;
  bytes?: number;
  version?: string | null;
  localVersion?: string | null;
};

type ComponentsBridge = {
  getLibreofficeStatus?: () => Promise<LibreofficeComponentStatus>;
  provisionLibreoffice?: () => Promise<LibreofficeProvisionResult>;
  onProvisionProgress?: (callback: (progress: LibreofficeProvisionProgress) => void) => () => void;
};

type MobileWorkWindow = { __MOBILEWORK__?: { components?: ComponentsBridge } };

/** 取桌面桥；web 构建或 preload 未暴露时返回 null。 */
export function componentsBridge(): ComponentsBridge | null {
  if (typeof window === "undefined") return null;
  const bridge = (window as unknown as MobileWorkWindow).__MOBILEWORK__?.components;
  if (!bridge || typeof bridge.getLibreofficeStatus !== "function") return null;
  return bridge;
}

/** 桌面桥是否可用（决定是否启用组件门控；web 构建里整套门控都要让开）。 */
export function isComponentGateAvailable(): boolean {
  return componentsBridge() !== null;
}

/** 读状态快照；桥不可用或调用失败返回 null。 */
export async function fetchLibreofficeStatus(): Promise<LibreofficeComponentStatus | null> {
  const bridge = componentsBridge();
  if (!bridge?.getLibreofficeStatus) return null;
  try {
    return await bridge.getLibreofficeStatus();
  } catch {
    return null;
  }
}

/** 触发下发；桥不可用返回 null（调用方据此提示"当前环境不支持"）。 */
export async function provisionLibreoffice(): Promise<LibreofficeProvisionResult | null> {
  const bridge = componentsBridge();
  if (!bridge?.provisionLibreoffice) return null;
  try {
    return await bridge.provisionLibreoffice();
  } catch (error) {
    return {
      status: "failed",
      mode: "install",
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

/** 订阅进度推送；返回取消订阅函数（桥不可用时是空函数）。 */
export function subscribeLibreofficeProgress(
  callback: (progress: LibreofficeProvisionProgress) => void,
): () => void {
  const bridge = componentsBridge();
  if (!bridge?.onProvisionProgress) return () => {};
  return bridge.onProvisionProgress(callback);
}
