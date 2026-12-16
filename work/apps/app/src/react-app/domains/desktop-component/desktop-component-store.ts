// LibreOffice 外置组件的全局状态。两处 UI（会话预览工作台 / 知识中心）共享同一份，
// 这样「知识中心正在下载 60% 时切到会话预览文件」能看到同一个进度（需求 4.2 最后一条）。
//
// 与主进程的关系：主进程是权威（component-service.mjs 里记着在途进度与上次失败），
// 这个 store 只是渲染层镜像 —— 页面挂载时 refresh 一次就能对上一次下发；
// 进度事件到达时就地更新，不需要轮询。

import { create } from "zustand";

import {
  fetchLibreofficeStatus,
  isComponentGateAvailable,
  provisionLibreoffice,
  subscribeLibreofficeProgress,
  type ComponentProvisionMode,
  type LibreofficeComponentStatus,
  type LibreofficeProvisionProgress,
  type LibreofficeProvisionResult,
} from "./desktop-component-bridge";
import { resolveComponentGateState, resolveDisplayPercent, shouldAutoProvision, type ComponentGateState } from "./desktop-component-view";

type ProvisionFailure = { reason: string; mode: ComponentProvisionMode };

type DesktopComponentState = {
  /** 主进程状态快照；null = 还没拿到（或桥不可用）。 */
  status: LibreofficeComponentStatus | null;
  /** 在途进度（渲染层镜像）。 */
  progress: LibreofficeProvisionProgress | null;
  /** 本次会话最后一次失败；点「重新下载」时清掉。 */
  failure: ProvisionFailure | null;
  /** 失败时红条要保留的长度。 */
  lastPercent: number | null;
  loading: boolean;
  requesting: boolean;
  /** 是否已完成首次状态同步（避免首帧把一切判成未知而闪一下门控）。 */
  synced: boolean;
};

export const useDesktopComponentStore = create<DesktopComponentState>(() => ({
  status: null,
  progress: null,
  failure: null,
  lastPercent: null,
  loading: false,
  requesting: false,
  synced: false,
}));

/** 读一次主进程状态并落进 store。 */
export async function refreshDesktopComponentStatus(): Promise<LibreofficeComponentStatus | null> {
  if (!isComponentGateAvailable()) {
    useDesktopComponentStore.setState({ synced: true, status: null });
    return null;
  }
  useDesktopComponentStore.setState({ loading: true });
  const status = await fetchLibreofficeStatus();
  useDesktopComponentStore.setState((state) => {
    // 组件能用（已安装且不落后）时，失败记录一律作废：门控最硬的规则是「能用就不拦人」，
    // 粘性的 lastFailure 留在快照里会把「刚装好」误判成「失败可重试」。
    const usable = Boolean(status?.installed) && !status?.needsUpdate;
    const failure = usable
      ? null
      : status?.lastFailure
        ? { reason: status.lastFailure.reason, mode: status.lastFailure.mode }
        : state.failure;
    const inFlight = status?.provisioning ? (status.progress ?? state.progress) : state.progress;
    return {
      status,
      progress: inFlight,
      failure,
      lastPercent: usable ? null : state.lastPercent,
      loading: false,
      synced: true,
    };
  });
  return status;
}

/** 触发一次下发（并发由主进程去重，这里只做 UI 侧的防抖与状态记账）。 */
export async function startDesktopComponentProvision(): Promise<LibreofficeProvisionResult | null> {
  if (!isComponentGateAvailable()) return null;
  const { requesting } = useDesktopComponentStore.getState();
  if (requesting) return null;
  // progress/lastPercent 必须一起清：上一轮装完会把 lastPercent 落成 100（失败红条要用），
  // 不清的话「点下载」到第一帧进度之间会先按 100 画满，再被第一帧 0% 顶回去，看着像 100→0 掉了一格。
  useDesktopComponentStore.setState({ requesting: true, failure: null, progress: null, lastPercent: null });
  try {
    const result = await provisionLibreoffice();
    if (result && result.status === "failed") {
      useDesktopComponentStore.setState({
        failure: { reason: result.reason ?? "下载失败", mode: result.mode ?? "install" },
      });
    }
    await refreshDesktopComponentStatus();
    return result;
  } finally {
    useDesktopComponentStore.setState({ requesting: false });
  }
}

/** 用户点「重新下载」：先清失败记录再发起（避免失败文案与进度并存）。 */
export async function retryDesktopComponentProvision(): Promise<LibreofficeProvisionResult | null> {
  useDesktopComponentStore.setState({ failure: null, lastPercent: null, progress: null });
  return startDesktopComponentProvision();
}

/** 进度事件入口（也用于测试注入）。 */
export function applyDesktopComponentProgress(progress: LibreofficeProvisionProgress): void {
  if (progress.phase === "done") {
    useDesktopComponentStore.setState((state) => ({
      progress: null,
      lastPercent: 100,
      failure: null,
      // 立即把镜像快照里的旧失败记录抹掉：状态刷新是异步的，这段时间里门控会读快照，
      // 不清就会出现「进度 100% 之后弹失败卡」（实机复现过）。
      status: state.status ? { ...state.status, installed: true, needsUpdate: false, lastFailure: null } : state.status,
    }));
    // 装好了要让状态快照跟上（installed/version），否则门控还停在"缺失"。
    void refreshDesktopComponentStatus();
    return;
  }
  if (progress.phase === "failed") {
    // 先落一条失败记录，避免状态刷新回来之前门控退回 missing 又自动重下一轮；
    // 真实原因以主进程 lastFailure 为权威（推送事件里不带 reason），随后刷新覆盖。
    useDesktopComponentStore.setState((state) => ({
      progress: null,
      failure: state.failure ?? { reason: "下载失败", mode: progress.mode },
    }));
    void refreshDesktopComponentStatus();
    return;
  }
  useDesktopComponentStore.setState((state) => ({
    progress,
    lastPercent: resolveDisplayPercent(progress, state.lastPercent),
  }));
}

let syncStarted = false;

/**
 * 挂载一次：拉一次状态 + 订阅进度。由 shell 的 DesktopComponentHost 调用，
 * 重复调用是幂等的（React 严格模式下 effect 会跑两次）。
 */
export function startDesktopComponentSync(): () => void {
  if (!isComponentGateAvailable()) return () => {};
  if (!syncStarted) {
    syncStarted = true;
    void refreshDesktopComponentStatus();
  }
  const unsubscribe = subscribeLibreofficeProgress((progress) => {
    applyDesktopComponentProgress(progress);
  });
  return () => {
    unsubscribe();
  };
}

/** 测试用：清回初始态。 */
export function resetDesktopComponentStore(): void {
  syncStarted = false;
  useDesktopComponentStore.setState({
    status: null,
    progress: null,
    failure: null,
    lastPercent: null,
    loading: false,
    requesting: false,
    synced: false,
  });
}

/** 从 store 派生门控状态（组件里直接调，保持 SSOT 在 desktop-component-view.ts）。 */
export function selectComponentGate(state: DesktopComponentState): ComponentGateState {
  return resolveComponentGateState({
    available: isComponentGateAvailable(),
    status: state.status,
    progress: state.progress,
    failure: state.failure,
    requesting: state.requesting,
  });
}

/**
 * 需要时自动下发一次（预览/打开知识库时调用）。
 * 幂等：在途或已就绪都不会重复触发。
 */
export function ensureDesktopComponentReady(): void {
  const state = useDesktopComponentStore.getState();
  const gate = selectComponentGate(state);
  if (!shouldAutoProvision(gate)) return;
  if (state.requesting) return;
  void startDesktopComponentProvision();
}
