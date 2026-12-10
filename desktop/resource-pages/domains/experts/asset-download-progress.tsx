/** @jsxImportSource react */
import { formatDownloadBytes, type AssetDownloadState } from "./asset-download-store";

/**
 * 卡片/按钮内的资产下载进度条：有 Content-Length 时显示确定性百分比，
 * 否则退化为 shimmer + 已下载字节数。取代原全屏遮罩的 running 态。
 */
export function AssetDownloadProgress({
  download,
}: {
  download: AssetDownloadState;
}) {
  const ratio = download.loaded !== null && download.total !== null && download.total > 0
    ? Math.min(download.loaded / download.total, 1)
    : null;
  const percent = ratio === null ? null : Math.round(ratio * 100);
  const valueText = percent !== null
    ? `${percent}%`
    : download.loaded !== null && download.loaded > 0
      ? formatDownloadBytes(download.loaded)
      : null;

  return (
    <div className="flex w-full flex-col gap-1" role="status" aria-live="polite">
      <div className="flex items-center justify-between gap-2 text-[11px] leading-4 text-dls-secondary">
        <span className="truncate">{download.label}</span>
        {valueText ? <span className="shrink-0 tabular-nums">{valueText}</span> : null}
      </div>
      <div className="h-1 w-full overflow-hidden rounded-full bg-dls-border">
        {percent !== null ? (
          <div
            className="h-full rounded-full transition-[width] duration-150 bg-[color:var(--mw-brand)]"
            style={{ width: `${percent}%` }}
          />
        ) : (
          <div className="animate-progress-shimmer motion-reduce:animate-none h-full w-1/2 rounded-full motion-reduce:w-full bg-[color:var(--mw-brand)]" />
        )}
      </div>
    </div>
  );
}
