// 组件门控状态机（纯函数，无副作用，便于单测）。
//
// 需求（《客户端瘦身-libreoffice加载 v1.0》）只要四种呈现：
//   下载中（本地没有）/ 更新中（本地版本低）/ 失败可重试 / 已就绪（继续预览或允许解析）。
// 「本平台没配地址」「web 构建没有桌面桥」这两个边界不属于需求，但不能把用户卡住，
// 所以单独收成 unavailable（提示一次，不阻塞业务流程的其它部分）。

import type {
  ComponentProvisionMode,
  LibreofficeComponentStatus,
  LibreofficeProvisionProgress,
} from "./desktop-component-bridge";

/** 门控对外呈现的状态。 */
export type ComponentGateState =
  | "ready"
  | "missing"
  | "outdated"
  | "downloading"
  | "updating"
  | "failed"
  | "unavailable"
  | "unknown";

const IN_FLIGHT_PHASES = new Set(["downloading", "extracting", "installing"]);

export type ComponentGateInput = {
  /** 桌面桥是否可用；不可用时整套门控让开（web 构建）。 */
  available: boolean;
  status: LibreofficeComponentStatus | null;
  progress: LibreofficeProvisionProgress | null;
  /** 渲染层自己的失败记录（本次会话最后一次下发的终态）。 */
  failure: { reason: string; mode: ComponentProvisionMode } | null;
  /**
   * 渲染层已发起、主进程还没推第一帧进度。算在途态：
   * 否则用户点「下载」之后门控会停在 missing（提示条还在、按钮没反应），
   * 一直等到第一帧进度才换界面，弱网下就是"点了没反应"。
   */
  requesting?: boolean;
};

/**
 * 解析门控状态。判定顺序刻意写成「在途 → 可用 → 失败 → 就绪判断 → 版本 → 缺失 → 不可用」。
 *
 * 在途优先，避免下载中途被状态快照里的旧 installed 抢走。
 *
 * 「已安装且不落后」排在失败之前：这是门控最硬的一条不变式——组件真的能用，就不该再拦人。
 * 快照里的 `lastFailure` 是粘性字段（上一轮失败会一直挂着），一旦它排在使用判断之前，
 * 「这一轮其实已经装好了、只是快照还带着上一轮 404 的失败记录」就会在进度走到 100% 之后
 * 弹出失败卡，用户点重试又立刻恢复——实机出现过这个现象。
 */
export function resolveComponentGateState({
  available,
  status,
  progress,
  failure,
  requesting = false,
}: ComponentGateInput): ComponentGateState {
  if (!available) return "ready";
  if (progress && IN_FLIGHT_PHASES.has(progress.phase)) {
    return progress.mode === "update" ? "updating" : "downloading";
  }
  // 能用了就以能用为准，失败记录不再阻塞（见上面的不变式说明）。
  if (status?.installed && !status.needsUpdate) return "ready";
  if (failure) return "failed";
  if (requesting) {
    // 已发起但还没进度：按状态快照猜这一次是下载还是更新。
    return status?.needsUpdate ? "updating" : "downloading";
  }
  if (!status) return "unknown";
  if (status.lastFailure) return "failed";
  if (status.installed) return "outdated";
  if (!status.canProvision) return "unavailable";
  return "missing";
}

/** 该状态是否意味着「需要（或正在）下发组件」。 */
export function isProvisioningGateState(state: ComponentGateState): boolean {
  return state === "downloading" || state === "updating";
}

/** 该状态是否要拦住预览/解析（缺失、版本低、在途、失败）。 */
export function isBlockingGateState(state: ComponentGateState): boolean {
  return (
    state === "missing"
    || state === "outdated"
    || state === "downloading"
    || state === "updating"
    || state === "failed"
  );
}

/** 进度条要显示的百分比：优先当前进度，失败时保留最后一次百分比（红条要有长度）。 */
export function resolveDisplayPercent(
  progress: LibreofficeProvisionProgress | null,
  fallback: number | null = null,
): number | null {
  if (progress && typeof progress.percent === "number") return clampPercent(progress.percent);
  return fallback === null ? null : clampPercent(fallback);
}

/**
 * 进度条这一刻该画多长。
 *
 * 只有失败态允许拿上一轮的 `lastPercent` 兜底：下载一开头就失败时没有任何进度事件，
 * 红条需要一个长度，否则零长度看不出失败。
 *
 * 下载/更新态必须只认当前这一轮的进度事件。`lastPercent` 会留着上一轮装完时的 100，
 * 首帧借用它就会先画满、再被第一帧进度顶回 0（实机表现为「点开瞬间 100%→0」）。
 */
export function resolveBarPercent(
  state: ComponentGateState,
  percent: number | null,
  lastPercent: number | null,
): number | null {
  if (state === "failed") return percent ?? lastPercent ?? 100;
  return percent;
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

/** 知识点/预览需要的动作：缺失或版本低时要自动触发一次下发。 */
export function shouldAutoProvision(state: ComponentGateState): boolean {
  return state === "missing" || state === "outdated";
}
