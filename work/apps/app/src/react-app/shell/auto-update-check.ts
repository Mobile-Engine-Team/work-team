import { create } from "zustand";

import { toast } from "@/components/ui/sonner";
import type { UpdateLifecycleState } from "@/app/lib/desktop";
import { t } from "@/i18n";

// 「检查更新」手动入口的共享控制器（「我的」下拉框 / 失败卡片「重新下载」共用）。
//
// 职责：
//   1. 前置分流——进行中时重显进度卡片，不重复发起检查（避免打断在途下载）；
//      已 downloaded 时清除 24h 免打扰后照常再查一次接口：主进程判定本地安装包
//      已存在（版本/MD5 一致）则跳过下载、直接上报成功并重开完成提示。
//   2. 发起检查并消费终态 reason 弹全局 toast（无更新/拥堵/检查失败三类；
//      有更新的后续反馈由 UpdatePromptLayer 按推送状态渲染卡片与弹窗）。
// toast 文案映射抽成纯函数 mapCheckResultToToast，便于单测。

type AutoUpdateBridge = NonNullable<Window["__MOBILEWORK_ELECTRON__"]>["autoUpdate"];

function autoUpdateBridge(): AutoUpdateBridge | null {
  if (typeof window === "undefined") return null;
  return window.__MOBILEWORK_ELECTRON__?.autoUpdate ?? null;
}

/** 手动检查终态 → 全局 toast（null = 不弹，交给状态驱动的卡片/弹窗）。 */
export type CheckResultToast = {
  kind: "success" | "warning" | "error";
  messageKey: string;
} | null;

/**
 * check() 终态 reason → toast 映射（纯函数）。
 * 特例：network-unreachable（下载前网络探测不通）虽属 shouldUpdate=true 的终态
 * （失败卡片/强更失败态照常由视图驱动），但「请尝试切换其他网络」的引导必须
 * 同时以 toast 告知——手动触发时用户正等反馈，不能只留一张卡片。
 * 其余 shouldUpdate=true 的返回（downloaded/already-downloaded/download-failed/
 * verify-failed/already-in-progress 等）不在此弹：对应 UI 由主进程推送的视图状态驱动。
 * check-failed 均为传输层错误（网关不可达/超时/非 JSON），按网络类提示，口径与
 * desktop.ts#isUpdateNetworkError 对 request-failed 的分类一致。
 * download-host-not-allowed / invalid-download-url 是下载地址主机不在允许集合内的
 * 安全拒绝（见主进程 update/download-hosts.mjs），不是网络问题：按通用「更新失败」
 * 提示，不引导用户换网络。
 * force-update-available 不弹：强更发现由不可关闭的「发现新版本」弹窗呈现。
 */
export function mapCheckResultToToast(result: {
  shouldUpdate?: boolean;
  reason?: string;
}): CheckResultToast {
  if (result.reason === "network-unreachable") {
    return { kind: "error", messageKey: "mw_settings.software.update_network_failed" };
  }
  if (result.shouldUpdate === true) return null;
  switch (result.reason) {
    case "no-update":
    case "version-not-newer":
      return { kind: "success", messageKey: "mw_settings.software.update_latest" };
    case "download-throttled":
      return { kind: "warning", messageKey: "mw_settings.software.update_throttled_toast" };
    case "check-failed":
      return { kind: "error", messageKey: "mw_settings.software.update_network_failed" };
    case "invalid-manifest":
    case "identity-failed":
    case "download-host-not-allowed":
    case "invalid-download-url":
    case "download-root-untrusted":
    case "transaction-write-failed":
      return { kind: "error", messageKey: "mw_settings.software.update_failed" };
    case "force-update-available":
      return null;
    default:
      return null;
  }
}

// ── 强更弹窗的模式推导 ──────────────────────────────────────────────────
// view.force=true 期间弹窗常驻且不可关闭，内容按生命周期状态切换：
//   available   发现新版本（idle 且无错误，等待用户点「去更新」才开始下载）
//   downloading 检查/下载/校验进行中（仅进度条，无任何关闭途径）
//   failed      下载/校验失败（state=failed，或 idle 带错误如探测不通）
//   done        下载完成（停留等待用户点「交付安装包」按钮——按平台分「重启更新」/
//               「打开安装包」，见 deriveUpdateInstallHandoff）

export type ForceDialogMode = "available" | "downloading" | "failed" | "done";

/** 强更弹窗模式推导（纯函数，供单测）。 */
export function deriveForceDialogMode(args: {
  state: UpdateLifecycleState;
  hasError: boolean;
}): ForceDialogMode {
  switch (args.state) {
    case "downloaded":
      return "done";
    case "checking":
    case "downloading":
    case "verifying":
      return "downloading";
    case "failed":
      return "failed";
    default:
      return args.hasError ? "failed" : "available";
  }
}

// ── 「交付安装包」按钮的平台分叉 ─────────────────────────────────────────
// 下载完成后把安装包交给用户的动作只有一个，但按平台实现不同：
//   Windows        重启更新 → 主进程登记「客户端退出后启动安装包」（安装向导起来），
//                  随后渲染层退出客户端
//   macOS / Linux  打开安装包 → 打开安装包所在文件夹并选中（用户手动双击安装），
//                  成功后渲染层退出客户端
// 文案与要调的桥必须成对决定，所以收敛成一个纯函数：谁改这里，三个按钮（非强更
// 卡片 / 强更完成态 / 任务守卫确认）一起跟着变，不会出现「文案说重启、动作却只
// 打开文件夹」的错配。

/** 交付安装包的动作：launch-installer = 退出后启动安装包；reveal-installer = 打开所在文件夹。 */
export type UpdateInstallHandoff = {
  kind: "launch-installer" | "reveal-installer";
  /** 按钮文案的 i18n key（取值就这两个，写错编译期即报）。 */
  labelKey: "mw_settings.software.restart_to_update" | "mw_settings.software.open_installer";
};

/** 桌面平台 → 交付安装包的动作与文案（纯函数，供单测）。 */
export function deriveUpdateInstallHandoff(
  platform: "darwin" | "linux" | "windows" | null,
): UpdateInstallHandoff {
  if (platform === "windows") {
    return { kind: "launch-installer", labelKey: "mw_settings.software.restart_to_update" };
  }
  return { kind: "reveal-installer", labelKey: "mw_settings.software.open_installer" };
}

/** 当前桌面平台；web 模式 / 桥缺失时 null（按非 Windows 分支处理）。 */
export function currentDesktopPlatform(): "darwin" | "linux" | "windows" | null {
  if (typeof window === "undefined") return null;
  return window.__MOBILEWORK_ELECTRON__?.meta?.platform ?? null;
}

// ── 「升级就绪」卡片标题的内测标注 ───────────────────────────────────────
// 服务端用 releaseType 标注这轮目标版本的发布类型，主进程只把「明确为 1（内测
// 专用发布）」归一成 view.betaOnly（2/3/缺省都不标注，语义见 cloud-client.mjs）。
// 卡片标题按它二选一：普通「新版本更新就绪」/ 内测「新版本（内测版）更新就绪」。
// 强更弹窗标题走 update_available_title（「发现新版本」），与卡片文案无关。

/** 「升级就绪」卡片标题的 i18n key（取值就这两个，写错编译期即报）。 */
export type UpdateReadyTitleKey =
  | "mw_settings.software.update_ready_title"
  | "mw_settings.software.update_ready_title_beta";

/** 内测版发布 → 标题带（内测版）标注（纯函数，供单测）。 */
export function deriveUpdateReadyTitleKey(betaOnly: boolean): UpdateReadyTitleKey {
  return betaOnly
    ? "mw_settings.software.update_ready_title_beta"
    : "mw_settings.software.update_ready_title";
}

// ── 「升级就绪」卡片的 24h 免打扰（snooze）─────────────────────────────
// 用户关闭「升级就绪」卡片后：24h 内自动检查不再弹该卡片，超过 24h 未安装则
// 再次弹出（产品需求 2026-08-24）。关闭时间经 localStorage 持久化、跨重启生效；
// 云端换了新目标版本号时旧 snooze 立即失效（新版本应当重新提醒）。手动发起
// 「检查更新」视为用户主动意图，清除 snooze 立即重开卡片。

export const DONE_PROMPT_SNOOZE_MS = 24 * 60 * 60 * 1000;

const DONE_PROMPT_SNOOZE_KEY = "mw.update.donePromptSnooze";

/** localStorage 里的 snooze 记录（关闭时刻 + 被关闭时的目标版本）。 */
export type DonePromptSnooze = {
  at: number;
  version: string | null;
};

export function readDonePromptSnooze(): DonePromptSnooze | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(DONE_PROMPT_SNOOZE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      typeof (parsed as { at?: unknown }).at !== "number" ||
      !Number.isFinite((parsed as { at: number }).at)
    ) {
      return null;
    }
    const version = (parsed as { version?: unknown }).version;
    return {
      at: (parsed as { at: number }).at,
      version: typeof version === "string" ? version : null,
    };
  } catch {
    // 损坏按无 snooze 处理（多弹一次提示好过永不弹）。
    return null;
  }
}

function writeDonePromptSnooze(snooze: DonePromptSnooze | null): void {
  if (typeof window === "undefined") return;
  try {
    if (snooze === null) window.localStorage.removeItem(DONE_PROMPT_SNOOZE_KEY);
    else window.localStorage.setItem(DONE_PROMPT_SNOOZE_KEY, JSON.stringify(snooze));
  } catch (error) {
    console.warn("[auto-update] persist done-prompt snooze failed:", error);
  }
}

/** 记录一次「用户关闭了升级就绪卡片」（× 关闭都算）。 */
export function snoozeDonePrompt(targetVersion: string | null): void {
  writeDonePromptSnooze({ at: Date.now(), version: targetVersion });
}

/**
 * 「升级就绪」卡片当前是否处于免打扰期（纯函数）。
 * 规则：无记录 → false；已过 24h → false；目标版本明确变化 → false（新版本要重新提醒）；
 * 双方版本字段有一方缺失时按同版本处理（只看时间窗，宁可少打扰）。
 */
export function isDonePromptSuppressed(args: {
  nowMs: number;
  snooze: DonePromptSnooze | null;
  targetVersion: string | null;
}): boolean {
  const { snooze } = args;
  if (!snooze) return false;
  if (
    snooze.version != null &&
    args.targetVersion != null &&
    snooze.version !== args.targetVersion
  ) {
    return false;
  }
  return args.nowMs - snooze.at < DONE_PROMPT_SNOOZE_MS;
}

/**
 * 页面卸载（退出客户端）时的兜底免打扰：若「升级就绪」提示正在展示（downloaded
 * 且未被免打扰），用户看到提示后直接退出视为已关闭 —— 立即记录 24h 免打扰，
 * 避免未满 24h 重进客户端又自动弹窗。已在免打扰中不写（不延长窗口）；强更弹窗
 * 不可关闭、不适用（由强更即停后重启重放机制负责）。
 */
export function snoozeDonePromptIfVisible(args: {
  state: UpdateLifecycleState;
  force: boolean;
  targetVersion: string | null;
  snooze: DonePromptSnooze | null;
  nowMs: number;
}): void {
  if (args.state !== "downloaded" || args.force) return;
  if (
    isDonePromptSuppressed({
      nowMs: args.nowMs,
      snooze: args.snooze,
      targetVersion: args.targetVersion,
    })
  ) {
    return;
  }
  snoozeDonePrompt(args.targetVersion);
}

// ── 「下载中/失败」卡片的本地显隐 ─────────────────────────────────────────
// 不复制主进程状态，只记用户「关闭/关注」意图（高保真 Message 卡右上 ×）：
//   - downloadCardDismissed：× 关卡片不打断后台下载，再次发起手动检查时复位重显；
//   - progressRevealed：自动检查的在途下载期间用户点过「检查更新」（表达了
//   关注）—— 卡片显隐据此绕过 checkSource==="manual" 的门，让进度立即可见，
//   本轮回 idle/downloaded 后由 UpdatePromptLayer 清除，下一轮自动检查仍静默。

type UpdatePromptUiState = {
  /** 「下载中/失败」卡片被用户 × 关闭；再次发起手动检查时复位重显。 */
  downloadCardDismissed: boolean;
  dismissDownloadCard: () => void;
  resetDownloadCard: () => void;
  /** 用户对当前这轮在途下载表达了关注（手动点过「检查更新」）。 */
  progressRevealed: boolean;
  revealProgress: () => void;
  resetProgressRevealed: () => void;
  /**
   * 手动检查清除「升级就绪」免打扰的事件戳（每清一次 +1）。免打扰记录持久化
   * 在 localStorage，但 UpdatePromptLayer 在本地缓存了一份且只随 downloaded/
   * targetVersion 变化重读 —— 清除动作发生在层外（runManualUpdateCheck），必须
   * 靠此戳通知层内重读，否则关闭卡片后点「检查更新」卡片不会重开。
   */
  snoozeClearStamp: number;
  bumpSnoozeClearStamp: () => void;
};

export const useUpdatePromptUiStore = create<UpdatePromptUiState>()((set) => ({
  downloadCardDismissed: false,
  dismissDownloadCard: () => set({ downloadCardDismissed: true }),
  resetDownloadCard: () => set({ downloadCardDismissed: false }),
  progressRevealed: false,
  revealProgress: () => set({ progressRevealed: true }),
  resetProgressRevealed: () => set({ progressRevealed: false }),
  snoozeClearStamp: 0,
  bumpSnoozeClearStamp: () => set((s) => ({ snoozeClearStamp: s.snoozeClearStamp + 1 })),
}));

/**
 * 发起一次手动检查更新（「我的」下拉框入口 / 失败卡片「重新下载」共用）。
 * web / bridge 缺失时静默降级为 no-op。
 */
export async function runManualUpdateCheck(): Promise<void> {
  const bridge = autoUpdateBridge();
  if (!bridge?.getState || !bridge.checkForUpdates) return;
  try {
    // 复位本地显隐意图：本次触发的下载卡片要能重显（× 关闭过的也要恢复）；
    // 已 downloaded 时「升级就绪」卡片要能重开（手动检查是用户主动意图，不受
    // 24h 免打扰约束）。主进程另有忙时守卫（already-in-progress）兜底拒绝重入检查。
    useUpdatePromptUiStore.getState().resetDownloadCard();
    const current = await bridge.getState();
    const state = current?.state ?? "idle";
    if (state === "checking" || state === "downloading" || state === "verifying") {
      // 在途下载（含自动检查触发的）：不重入、不打断后台下载；但用户主动点
      // 「检查更新」即表达了关注 —— 置位本地标记让进度卡片绕过 checkSource 门
      // 立即重显（本轮结束后由 UpdatePromptLayer 清除，下一轮自动检查仍静默）。
      useUpdatePromptUiStore.getState().revealProgress();
      return;
    }
    if (state === "downloaded") {
      // 已下载也照常再调一次检查接口（服务端为准）：主进程判定安装包已存在则
      // 跳过下载、直接上报成功并重开完成提示；安装包缺失/版本变化则走正常下载。
      // 先清 24h 免打扰并通知层内重读：层内缓存的 doneSnooze 不会随 downloaded/
      // targetVersion 变化刷新，光清 localStorage 卡片不会重开。
      clearDonePromptSnooze();
      useUpdatePromptUiStore.getState().bumpSnoozeClearStamp();
    }
    const result = await bridge.checkForUpdates();
    showToast(mapCheckResultToToast(result ?? {}));
  } catch (error) {
    console.warn("[auto-update] manual check failed:", error);
  }
}

/** 清除完成提示免打扰（手动发起检查时用）。导出供测试与层内复用。 */
export function clearDonePromptSnooze(): void {
  writeDonePromptSnooze(null);
}

/**
 * 强更弹窗的「去更新 / 重新下载」：带 apply 的手动检查，检查通过后直接进入
 * 下载链路（.part 断点续传）。返回值只负责拥堵 toast —— download-throttled →
 * warning「当前下载人数较多」且弹窗停留；其余终态不弹 toast，由 view 驱动的
 * 强更弹窗模式呈现。强更开始下载前不过任务守卫：下载不打断任何会话。
 */
export async function startForceDownload(): Promise<void> {
  const bridge = autoUpdateBridge();
  if (!bridge?.checkForUpdates) return;
  try {
    const result = await bridge.checkForUpdates({ apply: true });
    showToast(mapCheckResultToToast(result ?? {}));
  } catch (error) {
    console.warn("[auto-update] force download failed:", error);
  }
}

/** 交接安装包后的收尾：成功才退出客户端；失败只提示，用户可以重试。 */
export async function finishInstallHandoff(
  handedOff: boolean,
  actions: { quit: () => Promise<unknown>; notifyFailed: () => void },
): Promise<void> {
  if (handedOff) await actions.quit();
  else actions.notifyFailed();
}

function showToast(result: CheckResultToast): void {
  if (!result) return;
  const message = t(result.messageKey);
  if (result.kind === "success") toast.success(message, { position: "top-center" });
  else if (result.kind === "warning") toast.warning(message, { position: "top-center" });
  else toast.error(message, { position: "top-center" });
}
