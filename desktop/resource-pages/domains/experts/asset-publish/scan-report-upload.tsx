import { useRef, useState } from "react";
import { ArrowUp, CheckCircle2, FileText, Loader2, TriangleAlert } from "lucide-react";
import { Progress } from "@/components/ui/progress";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { uploadSecurityReport } from "../../shared/asset-publish-api";

/** 安全扫描报告大小上限（Word 报告体量小，30MB 兜底防误传大文件）。 */
const MAX_SCAN_REPORT_BYTES = 30 * 1024 * 1024;
const ACCEPTED_EXTENSIONS = [".doc", ".docx"] as const;

type UploadStatus = "idle" | "uploading" | "done" | "error";

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)}KB`;
  return `${bytes}B`;
}

function validateFile(file: File): string | null {
  const lowerName = file.name.toLowerCase();
  if (!ACCEPTED_EXTENSIONS.some((ext) => lowerName.endsWith(ext))) {
    return t("skills.report_invalid_type");
  }
  if (file.size > MAX_SCAN_REPORT_BYTES) {
    return t("skills.report_too_large", { size: formatBytes(MAX_SCAN_REPORT_BYTES) });
  }
  if (file.size <= 0) return t("skills.report_empty");
  return null;
}

/**
 * 安全扫描报告上传（/out/manager/resources，hi-fi 982:34014）：
 * 大拖拽区（点击 / 拖入均可），选中即上传，成功后把 fileUrl 通过 onUploaded
 * 交给发布管线（register.securityReportPath）。
 * 桌面代理无上传进度事件，进行中用不确定态进度条 + 文件名/大小文案。
 */
export function ScanReportUpload({
  onUploaded,
}: {
  /** 上传成功回调（携带 register 需要的 securityReportPath）。 */
  onUploaded: (fileUrl: string) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<UploadStatus>("idle");
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const handleFile = (selected: File) => {
    const validationError = validateFile(selected);
    setFile(selected);
    if (validationError) {
      setError(validationError);
      setStatus("error");
      return;
    }
    setError(null);
    setStatus("uploading");
    void (async () => {
      const fileUrl = await uploadSecurityReport(selected);
      setStatus("done");
      onUploaded(fileUrl);
    })().catch((cause: unknown) => {
      setStatus("error");
      const message = cause instanceof Error ? cause.message.trim() : "";
      setError(message || t("skills.publish_upload_failed"));
    });
  };

  const openPicker = () => {
    if (status !== "uploading") inputRef.current?.click();
  };

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <input
        ref={inputRef}
        type="file"
        accept=".doc,.docx"
        className="hidden"
        onChange={(event) => {
          const selected = event.target.files?.[0];
          event.target.value = "";
          if (selected) handleFile(selected);
        }}
      />
      {/* 拖拽上传区（hi-fi：532×197 Gray9 底 + Gray6 虚线 + 12px 圆角） */}
      <div
        onClick={openPicker}
        onDragOver={(event) => {
          event.preventDefault();
          if (status !== "uploading") setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          const dropped = event.dataTransfer.files?.[0];
          if (dropped) handleFile(dropped);
        }}
        className={cn(
          "flex h-[197px] min-w-0 cursor-pointer flex-col items-center justify-center gap-1 overflow-hidden rounded-xl border border-dashed transition-colors",
          dragging
            ? "border-[var(--mw-brand)] bg-[var(--mw-brand-bg)]"
            : "border-[var(--mw-gray-6)] bg-[var(--mw-gray-9)]",
          status === "uploading" && "cursor-default",
        )}
      >
        {status === "idle" ? (
          <>
            {/* hi-fi 上传图标：浅红文档 + 红渐变圆（白箭头），装饰色走 token 中心 */}
            <div className="relative size-[45px]">
              <FileText
                className="absolute left-[6px] top-0 size-9 fill-[var(--mw-error-tint-bg)] text-[var(--mw-error-tint)]"
                strokeWidth={1.2}
              />
              <div className="absolute bottom-[2px] left-0 flex size-[21px] items-center justify-center rounded-full bg-gradient-to-br from-[var(--mw-error-accent)] to-[var(--mw-error-accent-deep)] shadow-[0px_4px_8px_0px_color-mix(in_srgb,var(--mw-error-accent)_20%,transparent)]">
                <ArrowUp className="size-3 text-white" strokeWidth={3} />
              </div>
            </div>
            <span className="text-xs text-[var(--mw-gray-2)]">
              {t("skills.report_drop_prefix")}
              {/* 「点击上传」品牌蓝高亮，与可点击语义一致。 */}
              <span className="text-[var(--mw-brand)]">{t("skills.report_upload_click")}</span>
            </span>
          </>
        ) : status === "uploading" && file ? (
          <>
            <Loader2 className="size-6 animate-spin text-[var(--mw-brand)]" />
            <span className="min-w-0 max-w-full truncate px-8 text-sm text-[var(--mw-gray-1)]">{file.name}</span>
            <span className="text-xs text-[var(--mw-gray-3)]">
              {formatBytes(file.size)} · {t("skills.publish_uploading")}
            </span>
            <Progress className="w-48" value={null} />
          </>
        ) : status === "done" && file ? (
          <>
            <CheckCircle2 className="size-6 text-[var(--mw-success-normal)]" />
            <span className="min-w-0 max-w-full truncate px-8 text-sm text-[var(--mw-gray-1)]">{file.name}</span>
            <div className="flex min-w-0 items-center gap-2">
              <span className="text-xs text-[var(--mw-gray-3)]">{formatBytes(file.size)}</span>
              <Button
                variant="ghost"
                size="sm"
                className="h-5 px-1 text-xs text-[var(--mw-brand)]"
                onClick={(event) => {
                  event.stopPropagation();
                  inputRef.current?.click();
                }}
              >
                {t("skills.publish_reupload")}
              </Button>
            </div>
          </>
        ) : status === "error" && file ? (
          <>
            <TriangleAlert className="size-6 text-[var(--mw-error)]" />
            <span className="min-w-0 max-w-full truncate px-8 text-sm text-[var(--mw-gray-1)]">{file.name}</span>
            <span className="text-xs text-[var(--mw-error)]">{error ?? t("skills.publish_upload_failed")}</span>
          </>
        ) : null}
      </div>
    </div>
  );
}
