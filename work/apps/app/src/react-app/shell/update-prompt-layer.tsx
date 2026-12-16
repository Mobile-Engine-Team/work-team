/** @jsxImportSource react */
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import { isUpdateNetworkError, quitDesktopApp } from "@/app/lib/desktop";
import { Dialog, DialogOverlay, DialogPortal } from "@/components/ui/dialog";
import { toast } from "@/components/ui/sonner";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import {
  deriveBusySessionCount,
  useSessionActivityStore,
} from "@/react-app/domains/session/status/session-activity-store";
import { useAutoUpdateState } from "@/react-app/domains/settings/state/auto-update-state";
import {
  ChangelogDialog,
  ChangelogEntryBody,
  UpdateLogBodySection,
  UpdateLogDialogShell,
} from "@/react-app/domains/settings/mobilework/components/changelog-dialog";
import updateAvailableIcon from "@/assets/settings/update-available-icon.png";
import {
  currentDesktopPlatform,
  DONE_PROMPT_SNOOZE_MS,
  deriveForceDialogMode,
  finishInstallHandoff,
  deriveUpdateInstallHandoff,
  deriveUpdateReadyTitleKey,
  isDonePromptSuppressed,
  readDonePromptSnooze,
  snoozeDonePrompt,
  snoozeDonePromptIfVisible,
  type DonePromptSnooze,
  type ForceDialogMode,
  runManualUpdateCheck,
  startForceDownload,
  useUpdatePromptUiStore,
} from "./auto-update-check";

/**
 * 客户端更新的全局提示层（手动安装版，MasterGo「mobile8.27 版本交付」高保真）：
 *   - 手动检查（view.checkSource === "manual" 且非强更）下载/校验中 → 左下角
 *     「下载中」Message 卡（360×58，渐变进度条 + 百分比；无遮罩，右上 × 关闭不
 *     打断后台下载，再次点「检查更新」重显）；检查阶段（checking）不显示卡片，
 *     避免无更新时「下载弹窗一闪而过」（checking 几十毫秒即回 idle）。失败 →
 *     左下角「下载失败」Message 卡（红标题 + 红色进度条，「重新下载」断点续传，
 *     × 同「下载中」）。自动检查的在途下载期间点「检查更新」：不重入、不打断
 *     下载，但经本地 progressRevealed 标记同样重显卡片（本轮终态后清除，下一轮
 *     自动检查仍静默）。
 *   - 下载+校验完成（downloaded，非强制）→ 左下角「升级就绪」Message 卡
 *     （最小 430×58，内测版标题更长时自然加宽、标题恒一行；标题按发布类型二选一：
 *     普通「新版本更新就绪」/ 内测版发布「新版本（内测版）更新就绪」，
 *     见 deriveUpdateReadyTitleKey；
 *     动作 [更新日志][重启更新/打开安装包][×]）；× 关闭后进入 24h 免打扰：期间自动检查
 *     不再弹，超过 24h 未安装再次弹出（关闭时间经 localStorage 持久化、跨重启；
 *     云端换新版本号立即解除免打扰；手动点「检查更新」视为主动意图，清除免打扰
 *     立即重开）。提示正展示时未点 × 直接退出客户端同样按关闭处理：页面卸载
 *     （pagehide）时若卡片在展示且未在免打扰中，立即记录免打扰。「更新日志」打开更新日志弹窗（OTA 版本/日期/更新说明）；
 *     「交付安装包」按钮按平台分叉（见 deriveUpdateInstallHandoff）——Windows
 *     「重启更新」登记「退出后启动安装包」，macOS/Linux「打开安装包」打开所在文件夹；
 *     两者都先过任务守卫：有忙碌会话先弹确认弹窗，确认后交接成功才退出客户端。
 *   - 强制更新（view.force，来自协议 isForceUpdate）：检查发现即常驻不可关闭的
 *     「发现新版本」弹窗（主体与「更新日志」弹窗一致：同款装饰壳/版本条目样式，
 *     仅底部按钮不同：[退出系统][去更新]，不过任务守卫）；
 *     「去更新」以 apply:true 重查并直接进入下载链路，进行中弹窗复用「下载中」
 *     Message 卡样式（居中带遮蔽、无 ×/按钮，Esc/点遮罩均无效）；失败切失败模式
 *     （[退出系统][重新下载] 断点续传）；下载拥堵弹 warning toast 并停留弹窗；
 *     完成后停留完成态（[退出系统][重启更新/打开安装包]，按平台交接安装包并退出
 *     客户端 —— 避免占用安装进程；有忙碌会话先弹确认弹窗）。
 *     重启后 resume 恢复 downloaded+force 同样弹出完成态。
 *   - 自动检查（checkSource === "auto"）保持静默：进行中不显卡片；仅网络类失败弹
 *     顶部居中错误 toast，会话内一次。完成后同样进入「升级就绪」卡片。
 *
 * 挂载在 app-root 全局层，任意页面都能弹。卡片/提示的显隐由 view.state 驱动，
 * 本地只记用户「关注」意图（useUpdatePromptUiStore），不复制主进程状态。
 */

// 自动检查网络类失败的会话级门闩：整个渲染层生命周期只弹一次，避免断网期间
// 每次登录/重试都重复打扰。整页刷新或重启后重置。
let autoNetworkFailToastShown = false;

/**
 * 「交付安装包」按钮文案（非强更卡片 / 强更完成态 / 任务守卫确认三处共用）。
 * 与层内实际的交接动作同源（deriveUpdateInstallHandoff），文案与行为不会错配。
 */
function installHandoffLabel(): string {
  return t(deriveUpdateInstallHandoff(currentDesktopPlatform()).labelKey);
}

export function UpdatePromptLayer() {
  const { view, revealPackage, launchInstaller } = useAutoUpdateState();
  const downloadCardDismissed = useUpdatePromptUiStore((s) => s.downloadCardDismissed);
  const dismissDownloadCard = useUpdatePromptUiStore((s) => s.dismissDownloadCard);
  const progressRevealed = useUpdatePromptUiStore((s) => s.progressRevealed);
  const resetProgressRevealed = useUpdatePromptUiStore((s) => s.resetProgressRevealed);
  const snoozeClearStamp = useUpdatePromptUiStore((s) => s.snoozeClearStamp);
  const [taskGuardOpen, setTaskGuardOpen] = useState(false);
  const [changelogOpen, setChangelogOpen] = useState(false);
  // 「升级就绪」卡片免打扰（snooze）：用户关闭后 24h 内自动检查不再弹，跨重启持久化。
  const [doneSnooze, setDoneSnooze] = useState<DonePromptSnooze | null>(() => readDonePromptSnooze());
  const [nowMs, setNowMs] = useState(() => Date.now());

  const state = view?.state ?? "idle";
  const checkSource = view?.checkSource ?? null;
  const manual = checkSource === "manual";
  const force = view?.force === true;
  // 「下载中」卡只在真正下载/校验阶段显示。检查（checking）虽同样是手动触发的
  // 进行中状态，但它几十毫秒内即终态：无更新时回 idle，若此刻渲染卡片会出现
  // 「下载弹窗一闪而过」——checking 阶段不显示，进入 downloading 才出现。
  const downloadInFlight = state === "downloading" || state === "verifying";
  const downloaded = state === "downloaded";
  const targetVersion = view?.targetProductVersion ?? null;
  const progress = view?.progress;
  const percent =
    progress && progress.total > 0
      ? Math.min(100, Math.round((progress.received / progress.total) * 100))
      : 0;

  // 进入 downloaded / 目标版本变化 / 手动检查清除免打扰（snoozeClearStamp 递增）
  // 时重读免打扰记录：手动点「检查更新」是主动意图，清除 24h 免打扰后卡片应立即
  // 重开 —— 清除动作发生在层外（runManualUpdateCheck），只清 localStorage 而层内
  // 缓存不同步刷新的话，卡片仍会被残留的免打扰记录抑制。
  useEffect(() => {
    setDoneSnooze(readDonePromptSnooze());
  }, [downloaded, targetVersion, snoozeClearStamp]);

  // 免打扰窗口到期时唤醒重渲染，让「升级就绪」卡片在 24h 后自动重新出现。
  useEffect(() => {
    if (!doneSnooze) return;
    const remaining = doneSnooze.at + DONE_PROMPT_SNOOZE_MS - Date.now();
    if (remaining <= 0) {
      setNowMs(Date.now());
      return;
    }
    const timer = setTimeout(() => setNowMs(Date.now()), Math.min(remaining, 2_147_483_647));
    return () => clearTimeout(timer);
  }, [doneSnooze]);

  // 退出客户端（页面卸载）时兜底免打扰：若「升级就绪」提示正在展示，用户未点 ×
  // 直接退出视同已关闭 —— 立即写 24h 免打扰记录，避免未满 24h 重进客户端又自动弹。
  // 用 ref 取卸载瞬间的最新状态：监听器只在挂载时注册一次，闭包里的值会错过提示
  // 展示前后的状态变化。
  const quitSnapshotRef = useRef({ state, force, targetVersion, doneSnooze });
  quitSnapshotRef.current = { state, force, targetVersion, doneSnooze };
  useEffect(() => {
    const onPageHide = () => {
      const latest = quitSnapshotRef.current;
      snoozeDonePromptIfVisible({
        state: latest.state,
        force: latest.force,
        targetVersion: latest.targetVersion,
        snooze: latest.doneSnooze,
        nowMs: Date.now(),
      });
    };
    window.addEventListener("pagehide", onPageHide);
    return () => window.removeEventListener("pagehide", onPageHide);
  }, []);

  // 强更弹窗内容模式：available/downloading/failed/done（纯函数推导，见 deriveForceDialogMode）。
  const forceMode: ForceDialogMode | null = force
    ? deriveForceDialogMode({ state, hasError: view?.error != null })
    : null;

  // 用户「关注」标记（progressRevealed）只服务当前这一轮：回到 idle/downloaded
  // 即本轮已终态（失败态保留，失败卡片还要靠它显示），清除后下一轮自动检查恢复静默。
  useEffect(() => {
    if (progressRevealed && (state === "idle" || state === "downloaded")) {
      resetProgressRevealed();
    }
  }, [progressRevealed, state, resetProgressRevealed]);

  // 自动检查的网络类失败（check 请求失败 / 下载前探测不通）→ 全局错误 toast
  // （顶部居中 Message 提示样式）。覆盖两种形态：check 失败停在 idle、探测失败置
  // failed，判定都只看 error 字段。
  const autoNetworkFailed = checkSource === "auto" && isUpdateNetworkError(view?.error);
  useEffect(() => {
    if (!autoNetworkFailed || autoNetworkFailToastShown) return;
    autoNetworkFailToastShown = true;
    toast.error(t("mw_settings.software.update_network_failed"), { position: "top-center" });
  }, [autoNetworkFailed]);

  // 「交付安装包」按钮的平台分叉（文案 + 动作成对，见 deriveUpdateInstallHandoff）：
  // Windows 是「重启更新」（退出后启动安装包），macOS/Linux 是「打开安装包」。
  const installHandoff = deriveUpdateInstallHandoff(currentDesktopPlatform());

  /**
   * 「交付安装包」（非强更卡片 / 强更完成态共用）：按平台把安装包交给用户 ——
   * Windows 登记「退出后启动安装包」，macOS/Linux 打开安装包所在文件夹并选中；
   * 交接成功后才退出客户端（退出后安装进程才能拿稳安装包，避免占用）。有忙碌会话
   * 先弹任务守卫确认，确认后同样执行交接+退出。
   */
  const handoffThenQuit = useCallback(async () => {
    const handedOff =
      installHandoff.kind === "launch-installer" ? await launchInstaller() : await revealPackage();
    await finishInstallHandoff(handedOff, {
      quit: quitDesktopApp,
      notifyFailed: () => toast.error(t("mw_settings.software.update_failed"), { position: "top-center" }),
    });
  }, [installHandoff.kind, launchInstaller, revealPackage]);

  /** 「交付安装包」：有忙碌会话先弹任务守卫确认，否则交接安装包并退出客户端。 */
  const onGoUpdate = useCallback(() => {
    const busyCount = deriveBusySessionCount(
      useSessionActivityStore.getState().statusesByWorkspaceId,
    );
    if (busyCount > 0) {
      setTaskGuardOpen(true);
      return;
    }
    void handoffThenQuit();
  }, [handoffThenQuit]);

  const onConfirmUpgrade = useCallback(() => {
    setTaskGuardOpen(false);
    void handoffThenQuit();
  }, [handoffThenQuit]);

  /** 关闭「升级就绪」卡片：记录免打扰（24h 内自动检查不再弹，跨重启生效）。 */
  const onDismissDonePrompt = useCallback(() => {
    snoozeDonePrompt(targetVersion);
    setDoneSnooze(readDonePromptSnooze());
    setNowMs(Date.now());
  }, [targetVersion]);

  return (
    <>
      {(manual || progressRevealed) && !force && downloadInFlight && !downloadCardDismissed ? (
        <DownloadingCard percent={percent} onClose={dismissDownloadCard} />
      ) : null}
      {(manual || progressRevealed) && !force && state === "failed" && !downloadCardDismissed ? (
        <DownloadFailedCard
          percent={percent}
          onClose={dismissDownloadCard}
          onResume={() => void runManualUpdateCheck()}
        />
      ) : null}

      {downloaded && !force && !isDonePromptSuppressed({ nowMs, snooze: doneSnooze, targetVersion }) ? (
        <UpdateAvailableCard
          betaOnly={view?.betaOnly === true}
          onOpenChangelog={() => setChangelogOpen(true)}
          onGoUpdate={onGoUpdate}
          onDismiss={onDismissDonePrompt}
        />
      ) : null}
      <ChangelogDialog
        open={changelogOpen}
        onOpenChange={setChangelogOpen}
        entry={{
          version: targetVersion,
          date: view?.updateDate ?? null,
          notes: view?.releaseNote ?? null,
        }}
      />
      <ForceUpdateDialog
        open={force}
        mode={forceMode}
        version={targetVersion}
        releaseNote={view?.releaseNote ?? null}
        updateDate={view?.updateDate ?? null}
        percent={percent}
        onQuit={() => void quitDesktopApp()}
        onGoUpdate={() => void startForceDownload()}
        onResume={() => void startForceDownload()}
        // 完成态「交付安装包」：按平台交接安装包成功后退出客户端（忙碌会话先弹确认弹窗）。
        onHandoff={onGoUpdate}
      />
      {/* 任务守卫弹窗最后渲染：与强更弹窗同为 z-[60]，DOM 后置者盖在上层 ——
          强更完成态点「打开安装包」弹确认时不被强更弹窗压住。 */}
      <TaskGuardDialog
        open={taskGuardOpen}
        onCancel={() => setTaskGuardOpen(false)}
        onConfirm={onConfirmUpgrade}
      />
    </>
  );
}

/**
 * 屏幕左下角 Message 卡外壳（MasterGo「Message 全局提示」）：白底、6px 圆角、
 * 浅投影，无遮罩不挡操作。z-[45]：位于应用内容之上、Dialog 遮罩（z-50）之下，
 * 「更新日志」弹窗打开时卡片随遮罩一起被压暗。
 */
function MessageCardShell(props: { children: ReactNode }) {
  return (
    <div className="fixed bottom-[70px] start-16 z-[45] rounded-md bg-white shadow-[0_4px_10px_0_#E7ECEF]">
      {props.children}
    </div>
  );
}

/** Message 卡右上角关闭钮（灰 ×，24×24 命中区；关闭不打断后台下载）。 */
function CardCloseButton(props: { onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={t("mw_settings.common.close")}
      onClick={props.onClick}
      className="flex size-6 shrink-0 items-center justify-center rounded-md text-[var(--mw-gray-3)] hover:bg-[var(--mw-hover)]"
    >
      <X size={14} />
    </button>
  );
}

/**
 * 下载进度卡正文布局（360 宽：16px 标题行 + 进度行）：「下载中/下载失败」Message 卡
 * 与强更「下载中」弹窗共用，保证样式同源。
 */
function UpdateProgressCardBody(props: { head: ReactNode; children: ReactNode }) {
  return (
    <div className="flex w-[360px] flex-col gap-2 px-4 pt-2 pb-3">
      <div className="flex h-6 items-center justify-between">{props.head}</div>
      {props.children}
    </div>
  );
}

/** 下载进度条：6px 轨道 + 91° 渐变填充 + 右侧百分比（failed 切红色渐变）。 */
function UpdateProgressBar(props: { percent: number; failed?: boolean }) {
  return (
    <div className="flex items-center gap-2">
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--mw-gray-8)]">
        <div
          className={`h-full rounded-full ${
            props.failed
              ? "bg-[linear-gradient(91deg,rgba(229,97,110,0.6)_1%,#E5616E_99%)]"
              : "bg-[linear-gradient(91deg,rgba(24,144,255,0.6)_1%,#1890FF_99%)]"
          }`}
          style={{ width: `${props.percent}%` }}
        />
      </div>
      <span className="text-[12px] leading-4 text-[var(--mw-gray-3)]">{props.percent}%</span>
    </div>
  );
}

/** 「下载中」Message 卡：标题 + 渐变进度条/百分比（360×58，右上 × 关闭）。 */
function DownloadingCard(props: { percent: number; onClose: () => void }) {
  return (
    <MessageCardShell>
      <UpdateProgressCardBody
        head={
          <>
            <span className="text-[16px] leading-6 text-[var(--mw-gray-1)]">
              {t("mw_settings.software.update_downloading_title")}
            </span>
            <CardCloseButton onClick={props.onClose} />
          </>
        }
      >
        <UpdateProgressBar percent={props.percent} />
      </UpdateProgressCardBody>
    </MessageCardShell>
  );
}

/** 「下载失败」Message 卡：红标题 + 红色进度条 + 右上「重新下载」与 ×。 */
function DownloadFailedCard(props: {
  percent: number;
  onClose: () => void;
  onResume: () => void;
}) {
  return (
    <MessageCardShell>
      <UpdateProgressCardBody
        head={
          <>
            <span className="text-[16px] leading-6 text-[var(--mw-error)]">
              {t("mw_settings.software.update_failed_title")}
            </span>
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                onClick={props.onResume}
                className="text-[14px] leading-[22px] text-[var(--mw-brand)] hover:opacity-80"
              >
                {t("mw_settings.software.update_resume")}
              </button>
              <CardCloseButton onClick={props.onClose} />
            </div>
          </>
        }
      >
        <UpdateProgressBar percent={props.percent} failed />
      </UpdateProgressCardBody>
    </MessageCardShell>
  );
}

/**
 * 「新版本更新就绪」Message 卡（下载+校验完成，非强制）：蓝白渐变底，最小宽
 * 430×58（内测版标题更长时按内容自然加宽，标题恒一行、不折行），
 * 火箭图标 + 标题（内测版发布时标题为「新版本（内测版）更新就绪」，见
 * deriveUpdateReadyTitleKey），动作 [更新日志][重启更新/打开安装包]（按平台，见
 * installHandoffLabel），右上 × 关闭（进入 24h 免打扰）。
 */
function UpdateAvailableCard(props: {
  /** 内测版发布（view.betaOnly）：标题标注（内测版）。 */
  betaOnly: boolean;
  onOpenChangelog: () => void;
  onGoUpdate: () => void;
  onDismiss: () => void;
}) {
  return (
    <MessageCardShell>
      <div className="flex h-[58px] min-w-[430px] items-center gap-2 rounded-md bg-[linear-gradient(180deg,#E3F4FF_0%,#FFFFFF_100%)] ps-4 pe-3">
        <img
          src={updateAvailableIcon}
          alt=""
          aria-hidden="true"
          draggable={false}
          className="h-[26px] w-6 shrink-0 select-none object-contain"
        />
        <span className="whitespace-nowrap text-[16px] font-medium leading-6 text-[var(--mw-gray-1)]">
          {t(deriveUpdateReadyTitleKey(props.betaOnly))}
        </span>
        <div className="ms-auto flex shrink-0 items-center gap-4">
          <button
            type="button"
            onClick={props.onOpenChangelog}
            className="text-[14px] leading-6 text-[var(--mw-gray-3)] hover:text-[var(--mw-gray-2)]"
          >
            {t("mw_settings.help.changelog")}
          </button>
          <button
            type="button"
            onClick={props.onGoUpdate}
            className="text-[14px] leading-6 text-[var(--mw-brand)] hover:opacity-80"
          >
            {installHandoffLabel()}
          </button>
          <CardCloseButton onClick={props.onDismiss} />
        </div>
      </div>
    </MessageCardShell>
  );
}

/** 居中弹窗外壳：与更新日志弹窗同款遮罩/定位；onOpenChange 缺省时不响应 Esc/点遮罩。 */
function CenterDialogShell(props: {
  open: boolean;
  label: string;
  widthClassName?: string;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <Dialog open={props.open} onOpenChange={(next) => props.onOpenChange?.(next)}>
      <DialogPortal>
        <DialogOverlay className="bg-[rgba(2,1,1,0.41)]" />
        <DialogPrimitive.Popup
          aria-label={props.label}
          className={cn(
            "fixed start-1/2 top-1/2 z-[60] flex -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-lg bg-white shadow-[0_5px_12px_0_rgba(59,64,80,0.1)] outline-none",
            props.widthClassName ?? "w-[440px]",
          )}
        >
          {props.children}
        </DialogPrimitive.Popup>
      </DialogPortal>
    </Dialog>
  );
}

/** 弹窗双按钮（取消为描边弱按钮，主操作为品牌色实心；144×40、间距 24）。 */
function DialogButtonPair(props: {
  cancelLabel: string;
  confirmLabel: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <>
      <button
        type="button"
        onClick={props.onCancel}
        className="h-10 w-36 rounded-[4px] border border-[var(--mw-gray-6)] bg-white text-[16px] leading-6 text-[var(--mw-gray-2)] hover:bg-[var(--mw-gray-9)]"
      >
        {props.cancelLabel}
      </button>
      <button
        type="button"
        onClick={props.onConfirm}
        className="h-10 w-36 rounded-[4px] bg-[var(--mw-brand)] text-[16px] leading-6 text-white hover:opacity-90"
      >
        {props.confirmLabel}
      </button>
    </>
  );
}

/** 强更弹窗底部按钮行（同更新日志弹窗：absolute 贴底居中）。 */
function DialogButtonRow(props: {
  cancelLabel: string;
  confirmLabel: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <footer className="absolute inset-x-0 bottom-5 z-10 flex items-center justify-center gap-6">
      <DialogButtonPair {...props} />
    </footer>
  );
}

/**
 * 任务守卫确认弹窗（MasterGo「确认升级弹窗」412×186 高保真：左对齐标题 +
 * 右上关闭钮、居中说明文字、居中 [取消][重启更新/打开安装包] 双按钮，按平台）。
 */
function TaskGuardDialog(props: { open: boolean; onCancel: () => void; onConfirm: () => void }) {
  return (
    <CenterDialogShell
      open={props.open}
      widthClassName="w-[412px]"
      label={t("mw_settings.software.task_running_title")}
      onOpenChange={(next) => !next && props.onCancel()}
    >
      <div className="flex flex-col gap-6 p-6">
        <div className="flex items-center gap-4">
          <h2 className="flex-1 text-[18px] font-semibold leading-[26px] text-[var(--mw-gray-1)]">
            {t("mw_settings.software.task_running_title")}
          </h2>
          <button
            type="button"
            aria-label={t("mw_settings.common.close")}
            onClick={props.onCancel}
            className="flex size-6 shrink-0 items-center justify-center rounded-[4px] text-[var(--mw-gray-3)] hover:bg-[var(--mw-hover)]"
          >
            <X size={16} strokeWidth={1.5} />
          </button>
        </div>
        <p className="text-center text-[14px] leading-6 text-[var(--mw-gray-2)]">
          {t("mw_settings.software.task_running_description")}
        </p>
        <div className="flex items-center justify-center gap-6">
          <DialogButtonPair
            cancelLabel={t("mw_settings.common.cancel")}
            confirmLabel={installHandoffLabel()}
            onCancel={props.onCancel}
            onConfirm={props.onConfirm}
          />
        </div>
      </div>
    </CenterDialogShell>
  );
}

/** 强更弹窗标题按模式切换（发现新版本 / 下载中 / 下载失败 / 下载完成）。 */
function forceDialogTitleKey(mode: ForceDialogMode): string {
  switch (mode) {
    case "downloading":
      return "mw_settings.software.update_downloading_title";
    case "failed":
      return "mw_settings.software.update_failed_title";
    case "done":
      return "mw_settings.software.update_done_title";
    default:
      return "mw_settings.software.update_available_title";
  }
}

/** 强更失败模式弹窗内的进度条（红色填充，停在失败位置）。 */
function ForceProgressBar(props: { percent: number }) {
  return (
    <div className="flex items-center gap-3">
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--mw-gray-7)]">
        <div
          className="h-full rounded-full bg-[var(--mw-error)]"
          style={{ width: `${props.percent}%` }}
        />
      </div>
      <span className="w-10 text-end text-[12px] leading-5 text-[var(--mw-gray-2)]">
        {props.percent}%
      </span>
    </div>
  );
}

/**
 * 强更下载中弹窗：复用非强更「下载中」Message 卡样式（白底 6px 圆角卡 + 同款
 * 渐变进度条、360 宽），仅两个细节差异 —— 居中弹窗带遮蔽、不可关闭
 * （无 ×/无按钮，不接 onOpenChange，Esc/点遮罩均无效）。
 */
function ForceDownloadingDialog(props: { percent: number }) {
  return (
    <Dialog open>
      <DialogPortal>
        <DialogOverlay className="bg-[var(--mw-settings-overlay)] backdrop-blur-sm" />
        <DialogPrimitive.Popup
          aria-label={t("mw_settings.software.update_downloading_title")}
          className="fixed start-1/2 top-1/2 z-[60] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-md bg-white shadow-[0_4px_10px_0_#E7ECEF] outline-none"
        >
          <UpdateProgressCardBody
            head={
              <span className="text-[16px] leading-6 text-[var(--mw-gray-1)]">
                {t("mw_settings.software.update_downloading_title")}
              </span>
            }
          >
            <UpdateProgressBar percent={props.percent} />
          </UpdateProgressCardBody>
        </DialogPrimitive.Popup>
      </DialogPortal>
    </Dialog>
  );
}

/**
 * 强制更新弹窗：view.force 期间常驻且不可关闭。available/failed/done 三模式复用
 * 「更新日志」弹窗主体（UpdateLogDialogShell：不接 onOpenChange、无关闭钮 ——
 * Esc/点遮罩均无效，与更新日志弹窗仅底部按钮不同）；下载中态单走
 * ForceDownloadingDialog（复用非强更「下载中」卡样式，见下）。四模式：
 *   available   发现新版本：版本号（品牌色）+ 更新内容 + 更新日期，
 *               与更新日志单条条目同款样式，[退出系统][去更新]
 *               （apply:true 重查并直接下载，不过任务守卫）
 *   downloading 检查/下载/校验进行中：复用「下载中」Message 卡样式
 *               （居中带遮蔽、无按钮/×）
 *   failed      下载失败：红色进度条停在失败位置，[退出系统][重新下载]（断点续传）
 *   done        下载完成：安装包已就绪提示，[退出系统][重启更新/打开安装包]
 *               （按平台交接安装包 —— Windows 重启更新=退出后启动安装包，
 *               macOS/Linux 打开安装包=打开所在文件夹 —— 成功后退出客户端；
 *               忙碌会话先弹确认）
 */
function ForceUpdateDialog(props: {
  open: boolean;
  mode: ForceDialogMode | null;
  version: string | null;
  releaseNote: string | null;
  updateDate: string | null;
  percent: number;
  onQuit: () => void;
  onGoUpdate: () => void;
  onResume: () => void;
  onHandoff: () => void;
}) {
  if (!props.open || props.mode == null) return null;
  // 下载中不与 available/failed/done 共用更新日志主体壳：那个壳带装饰图且是
  // 内容型布局，纯进度态按非强更「下载中」卡样式呈现（居中 + 遮蔽 + 不可关闭）。
  if (props.mode === "downloading") {
    return <ForceDownloadingDialog percent={props.percent} />;
  }
  const mode = props.mode;
  const failed = mode === "failed";
  return (
    <UpdateLogDialogShell
      open
      title={t(forceDialogTitleKey(mode))}
      titleClassName={failed ? "text-[var(--mw-error)]" : undefined}
    >
      {failed ? (
        <UpdateLogBodySection>
          <div className="flex flex-col gap-2">
            {props.version ? (
              <span className="text-[14px] font-bold leading-6 text-[var(--mw-gray-1)]">
                {t("mw_settings.software.update_version", { version: props.version })}
              </span>
            ) : null}
            <ForceProgressBar percent={props.percent} />
          </div>
        </UpdateLogBodySection>
      ) : null}

      {mode === "available" ? (
        <UpdateLogBodySection>
          <ChangelogEntryBody
            entry={{
              version: props.version,
              date: props.updateDate,
              notes: props.releaseNote,
            }}
          />
        </UpdateLogBodySection>
      ) : null}

      {mode === "done" ? (
        <UpdateLogBodySection>
          <div className="flex flex-col gap-2">
            {props.version ? (
              <span className="text-[14px] font-bold leading-6 text-[var(--mw-gray-1)]">
                {t("mw_settings.software.update_version", { version: props.version })}
              </span>
            ) : null}
            <span className="text-[14px] leading-[22px] text-[var(--mw-gray-2)]">
              {t("mw_settings.software.update_force_done_prompt")}
            </span>
          </div>
        </UpdateLogBodySection>
      ) : null}

      {mode === "available" ? (
        <DialogButtonRow
          cancelLabel={t("mw_settings.software.exit_system")}
          confirmLabel={t("mw_settings.software.go_update")}
          onCancel={props.onQuit}
          onConfirm={props.onGoUpdate}
        />
      ) : null}
      {failed ? (
        <DialogButtonRow
          cancelLabel={t("mw_settings.software.exit_system")}
          confirmLabel={t("mw_settings.software.update_resume")}
          onCancel={props.onQuit}
          onConfirm={props.onResume}
        />
      ) : null}
      {mode === "done" ? (
        <DialogButtonRow
          cancelLabel={t("mw_settings.software.exit_system")}
          confirmLabel={installHandoffLabel()}
          onCancel={props.onQuit}
          onConfirm={props.onHandoff}
        />
      ) : null}
    </UpdateLogDialogShell>
  );
}
