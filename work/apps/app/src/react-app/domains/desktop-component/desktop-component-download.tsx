/** @jsxImportSource react */
// LibreOffice 组件下发在 UI 上的三种呈现（形态对齐需求文档的界面示意图）：
//   · LibreofficePreviewGate —— 会话「预览工作台」：面板居中一句话 + 进度条 + 右侧整数百分比；
//     失败换成红字标题 + 「重新下载」+ 红条（图 1 / 图 2）。
//   · LibreofficeProvisionRow —— 知识中心「源文件」页：进度行「下载/更新进度 + 说明 + 百分比」
//     下面一条通栏细进度条；失败是红字 + 重新下载 + 红条（图 3 / 图 5 / 图 6）。
//   · LibreofficeMissingAlert —— 知识库里的轻提示条「缺少文档预览插件，是否下载？」（图 4）。
//
// 颜色一律取变量（--mw-brand / --mw-danger / --mw-gray-*），不写死色值。

import { useEffect, type ReactNode } from "react";
import { Info, RotateCw } from "lucide-react";

import { t } from "@/i18n";
import { cn } from "@/lib/utils";

import {
  ensureDesktopComponentReady,
  retryDesktopComponentProvision,
  selectComponentGate,
  useDesktopComponentStore,
} from "./desktop-component-store";
import {
  isBlockingGateState,
  isProvisioningGateState,
  resolveBarPercent,
  resolveDisplayPercent,
  type ComponentGateState,
} from "./desktop-component-view";

/** 组件门控的当前状态与百分比（多处 UI 共用）。 */
export function useLibreofficeGate(): {
  state: ComponentGateState;
  percent: number | null;
  lastPercent: number | null;
  blocking: boolean;
  provisioning: boolean;
  retry: () => void;
} {
  const state = useDesktopComponentStore(selectComponentGate);
  // 这里只认当前这一轮的进度事件：上一轮的 lastPercent 单独暴露，只给失败态兜底长度用
  // （见 resolveBarPercent）。混进 percent 会让首帧借用上一轮的 100%。
  const percent = useDesktopComponentStore((store) => resolveDisplayPercent(store.progress, null));
  const lastPercent = useDesktopComponentStore((store) => store.lastPercent);
  return {
    state,
    percent,
    lastPercent,
    blocking: isBlockingGateState(state),
    provisioning: isProvisioningGateState(state),
    retry: () => {
      void retryDesktopComponentProvision();
    },
  };
}

/** 进度条公共样式：品牌蓝 / 危险红，圆角通铺。 */
function ProgressBar({
  percent,
  tone = "brand",
  className,
}: {
  percent: number | null;
  tone?: "brand" | "danger";
  className?: string;
}) {
  const fillClass = tone === "danger" ? "bg-[var(--mw-danger)]" : "bg-[var(--mw-brand)]";
  return (
    <div className={cn("overflow-hidden rounded-full bg-[var(--mw-gray-8)]", className)}>
      {percent === null ? (
        // 总长度未知：给一段不确定的脉冲填充（不用 /70 之类的透明度修饰，Tailwind v4 对
        // 任意变量的透明度修饰不生效，会渲染成透明条）。
        <div className={cn("h-full w-1/3 rounded-full opacity-70 animate-pulse", fillClass)} />
      ) : (
        // 已知百分比时必须是稳定填充：这里原本还叠了 animate-pulse（透明度脉冲），
        // 与 transition-[width] 叠在一起会被读成「涨一点又退一点」，实机反复被反馈。
        <div
          className={cn("h-full rounded-full transition-[width] duration-200 ease-out", fillClass)}
          style={{ width: `${percent}%` }}
        />
      )}
    </div>
  );
}

/** 可按下的文字按钮（「重新下载」/「下载」）。 */
function TextAction({ label, onClick, className }: { label: string; onClick: () => void; className?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex shrink-0 items-center gap-1 text-[14px] leading-[22px] text-[var(--mw-brand)] transition-opacity hover:opacity-80",
        className,
      )}
    >
      <RotateCw className="size-3.5" />
      {label}
    </button>
  );
}

function previewTitle(state: ComponentGateState): string {
  if (state === "updating") return t("components.libreoffice.preview_updating");
  return t("components.libreoffice.preview_downloading");
}

/**
 * 会话预览工作台的组件门控。
 *
 * - ready / unavailable / unknown：直接渲染 children（web 构建与未配置地址的环境
 *   不能被挡住，宁可让原有 fallback 生效）；
 * - missing / outdated：先渲染下载态并自动触发一次下发（需求 4.1「会在预览工作台弹出提示」）；
 * - downloading / updating：显示进度；
 * - failed：显示失败标题与「重新下载」，点后重新下发。
 */
export function LibreofficePreviewGate({ children, className }: { children: ReactNode; className?: string }) {
  const { state, percent, lastPercent, blocking } = useLibreofficeGate();

  useEffect(() => {
    ensureDesktopComponentReady();
  }, [state]);

  if (!blocking) return <>{children}</>;

  if (state === "failed") {
    return (
      <div className={cn("flex h-full w-full flex-col items-center justify-center gap-3 px-6", className)}>
        <div className="flex w-full max-w-[370px] items-center justify-between gap-3">
          <span className="text-[14px] leading-[22px] text-[var(--mw-danger)]">
            {t("components.libreoffice.failed")}
          </span>
          <TextAction label={t("components.libreoffice.retry")} onClick={() => { void retryDesktopComponentProvision(); }} />
        </div>
        <ProgressBar percent={resolveBarPercent(state, percent, lastPercent)} tone="danger" className="h-2 w-full max-w-[370px]" />
      </div>
    );
  }

  return (
    <div className={cn("flex h-full w-full flex-col items-center justify-center gap-4 px-6", className)}>
      <span className="text-[14px] leading-[22px] text-[var(--mw-gray-2)]">{previewTitle(state)}</span>
      <div className="flex w-full max-w-[370px] items-center gap-3">
        <ProgressBar percent={percent} className="h-2 flex-1" />
        <span className="w-9 shrink-0 text-right text-[14px] leading-[22px] tabular-nums text-[var(--mw-gray-2)]">
          {percent === null ? "" : `${percent}%`}
        </span>
      </div>
    </div>
  );
}

/**
 * 知识中心「源文件」页的进度行（图 3 / 图 5 / 图 6）。
 * 只在需要时渲染：调用方按 gate 状态决定是否挂载；失败态也由它自己呈现。
 */
export function LibreofficeProvisionRow({ className }: { className?: string }) {
  const { state, percent, lastPercent } = useLibreofficeGate();
  const updating = state === "updating";
  const failed = state === "failed";
  // 只在「已经开下 / 下过但失败」时出现：缺失或版本低的那一步由 LibreofficeMissingAlert
  // 负责问「是否下载？」，避免没开始就挂一条空进度条（需求图 3/5 都是下载已开始的样子）。
  if (!failed && !isProvisioningGateState(state)) return null;

  const title = updating
    ? t("components.libreoffice.progress_title_update")
    : t("components.libreoffice.progress_title_download");
  // 正文按需求 4.2 原文统一为「开始下载并安装libreoffice组件」——更新在实现上也是一次
  // 下载+安装，只有标题区分「下载进度 / 更新进度」。
  const message = failed ? "" : t("components.libreoffice.progress_message_download");

  return (
    <div className={cn("mx-4 mt-4 h-[60px] shrink-0 pr-4", className)}>
      <div className="flex h-[22px] min-w-0 items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span
            className={cn(
              "shrink-0 whitespace-nowrap text-[14px] leading-[22px]",
              failed ? "text-[var(--mw-danger)]" : "text-[var(--mw-gray-2)]",
            )}
          >
            {failed ? t("components.libreoffice.failed") : title}
          </span>
          {failed ? null : (
            <span className="mw-read-shimmer min-w-0 truncate text-[12px] leading-5" title={message}>
              {message}
            </span>
          )}
        </div>
        {failed ? (
          <TextAction label={t("components.libreoffice.retry")} onClick={() => { void retryDesktopComponentProvision(); }} />
        ) : (
          <span className="shrink-0 whitespace-nowrap text-[14px] leading-[22px] tabular-nums text-[var(--mw-gray-2)]">
            {percent === null ? "" : `${percent}%`}
          </span>
        )}
      </div>
      <ProgressBar
        percent={resolveBarPercent(state, percent, lastPercent)}
        tone={failed ? "danger" : "brand"}
        className="mt-3 h-[6px] w-full"
      />
    </div>
  );
}

/**
 * 「缺少文档预览插件，是否下载？」提示条（图 4）。
 * onDismiss 由调用方决定是否记忆（当前只在本次会话内隐藏）。
 */
export function LibreofficeMissingAlert({
  onDownload,
  onDismiss,
  className,
}: {
  onDownload?: () => void;
  onDismiss?: () => void;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "mx-4 mt-3 flex min-h-[36px] items-center gap-2 rounded-[6px] bg-[var(--mw-brand-bg)] px-3 py-2",
        className,
      )}
      role="status"
    >
      <Info className="size-4 shrink-0 text-[var(--mw-brand)]" aria-hidden />
      <span className="min-w-0 flex-1 text-[13px] leading-5 text-[var(--mw-gray-2)]">
        {t("components.libreoffice.missing_alert")}
      </span>
      <button
        type="button"
        onClick={onDownload ?? (() => { ensureDesktopComponentReady(); })}
        className="shrink-0 text-[13px] leading-5 text-[var(--mw-brand)] transition-opacity hover:opacity-80"
      >
        {t("components.libreoffice.missing_alert_download")}
      </button>
      {onDismiss ? (
        <button
          type="button"
          onClick={onDismiss}
          className="shrink-0 text-[13px] leading-5 text-[var(--mw-gray-3)] transition-opacity hover:opacity-80"
        >
          {t("components.libreoffice.missing_alert_dismiss")}
        </button>
      ) : null}
    </div>
  );
}

/** 置灰时鼠标停留的提示文案（知识中心的文件行/按钮共用，需求 4.2 的两句话）。 */
export function componentDisabledHint(kind: "preview" | "update"): string {
  if (kind === "preview") return t("components.libreoffice.disabled_preview_hint");
  return t("components.libreoffice.disabled_update_hint");
}
