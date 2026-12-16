/** @jsxImportSource react */
import { useRef, useState, type ChangeEvent, type DragEvent } from "react";
import { Check, ChevronLeft, Copy, Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/components/ui/sonner";
import { cn } from "@/lib/utils";
import { t } from "@/i18n";
import {
  droppedPath,
  hasNativeDialogs,
  importMyExpertPackage,
  pickDirectoryPath,
  pickFilePath,
} from "@/react-app/domains/auth/mobilework-client";

export type UploadExpertSource = {
  kind: "directory" | "zip";
  path: string;
  /** 网页端选择时保留文件列表用于导入前校验；桌面端走路径，不填。 */
  files?: File[];
};

type UploadPhase = "idle" | "ready" | "uploading";

/** MasterGo 上传区图标：粉色文档 + ZIP 角标 + 点击指示（内联避免 public 资源路径 404）。 */
function ExpertUploadIcon({ className }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      fill="none"
      version="1.1"
      width="57"
      height="50"
      viewBox="0 0 57 50"
      className={className}
      aria-hidden
    >
      <defs>
        <linearGradient id="expertUploadDoc" x1="0.5" y1="0" x2="0.5" y2="1">
          <stop offset="0%" stopColor="#FFECED" stopOpacity="1" />
          <stop offset="100%" stopColor="#FFCECF" stopOpacity="1" />
        </linearGradient>
        <filter
          id="expertUploadZipShadow"
          filterUnits="objectBoundingBox"
          colorInterpolationFilters="sRGB"
          x="-0.7619047619047619"
          y="-0.5714285714285714"
          width="2.5238095238095237"
          height="2.5238095238095237"
        >
          <feFlood floodOpacity="0" result="BackgroundImageFix" />
          <feColorMatrix
            in="SourceAlpha"
            type="matrix"
            values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 127 0"
          />
          <feOffset dy="4" dx="0" />
          <feGaussianBlur stdDeviation="4" />
          <feColorMatrix
            type="matrix"
            values="0 0 0 0 1 0 0 0 0 0.5098039507865906 0 0 0 0 0.5372549295425415 0 0 0 0.20000000298023224 0"
          />
          <feBlend mode="normal" in2="BackgroundImageFix" result="effect1_dropShadow" />
          <feBlend mode="normal" in="SourceGraphic" in2="effect1_dropShadow" result="shape" />
        </filter>
        <linearGradient id="expertUploadZip" x1="0" y1="0.37495118379592896" x2="0.9643799066543579" y2="0.79937744140625">
          <stop offset="0%" stopColor="#FF737A" stopOpacity="1" />
          <stop offset="100.00003576278687%" stopColor="#FF4651" stopOpacity="1" />
        </linearGradient>
        <clipPath id="expertUploadAsteriskClip">
          <rect x="41" y="29" width="16" height="16" rx="0" />
        </clipPath>
      </defs>
      <path
        d="M53,11L53,35.556004C52.999992,38.010357,51.041458,40,48.625488000000004,40L22.374507,40C19.9585336,40,18,38.010357,18,35.556004L18,4.4439998C18,1.99,19.9588815,0,22.374507,0L42.172009,0L53,11Z"
        fill="url(#expertUploadDoc)"
        fillOpacity="1"
      />
      <path
        d="M42.142486572265625,6.5480013L42.142486572265625,0L52.958662572265624,10.988001L46.51305627226562,10.988001C44.09925587226562,10.988001,42.142486572265625,9.0001459,42.142486572265625,6.5480013Z"
        fill="#FEBEC0"
        fillOpacity="1"
      />
      <path
        d="M28.833332,34L16.166666,34C13.8749998,34,12,32.125,12,29.833332L12,17.166666C12,14.8749998,13.8749998,13,16.166666,13L28.833332,13C31.125,13,33,14.8749998,33,17.166666L33,29.833332C33,32.125,31.125,34,28.833332,34Z"
        fill="url(#expertUploadZip)"
        fillOpacity="1"
        style={{ opacity: 0.8999999761581421 }}
        filter="url(#expertUploadZipShadow)"
      />
      <path
        d="M23.8599997,26.163666L23.8599997,29.072742C23.8599176,29.265709,23.7722743,29.450722,23.6163998,29.586979C23.4604447,29.723387,23.2490876,29.799999,23.028700399999998,29.799999L21.33130044,29.799999C21.11097938,29.800016,20.89963806,29.723454,20.74360082,29.587097C20.587648779,29.450758,20.5,29.265646,20.5,29.072622L20.5,26.163666L23.8599997,26.163666ZM23.0287271,27.830292999999998L21.33127266,27.830292999999998L21.33127266,29.290976L23.0287271,29.290976L23.0287271,27.830292999999998ZM23.8321815,23.254638L23.8321815,24.715321L22.1627361,24.715321L22.1627361,23.254614L23.8321815,23.254638ZM22.1835454,13L22.1835454,14.4727319L23.8599997,14.4727319L23.8599997,15.9454639L22.1833268,15.9454639L22.1833268,17.3090801L23.8599997,17.3090801L23.8599997,18.7818117L22.1835175,18.7818117L22.1835175,20.2364697L23.8599997,20.2364697L23.8599997,21.6911278L22.1835175,21.6911278L22.1835175,23.145664L20.5,23.145664L20.5,21.6910076L22.176482,21.6910076L22.176482,20.2363505L20.5,20.2363505L20.5,18.7818117L22.176482,18.7818117L22.176482,17.3090801L20.5,17.3090801L20.5,15.8363478L22.176482,15.8363478L22.176482,14.4727319L20.5,14.4727319L20.5,13L22.1835454,13Z"
        fill="#FFFFFF"
        fillOpacity="1"
      />
      <g clipPath="url(#expertUploadAsteriskClip)">
        <path
          d="M50.6950006,43.584002L52.041,40.416002L55.263001,43.437002L56.000001,42.650001L52.777,39.6290007L55.853,38.0810013L47.8150005,35.6290007L50.6950006,43.584002ZM48.5910006,32.5040002C48.5910006,32.892,48.278000399999996,33.2060001,47.8910003,33.2060001C47.5030003,33.2060001,47.1890001,32.892,47.1890001,32.5039997L47.1890006,30.70100009C47.1880007,30.31300005,47.5020003,30,47.8910003,30C48.278000399999996,30,48.5910006,30.31300005,48.5910006,30.70100009L48.5910006,32.5040002ZM45.8510003,33.0829999C46.125,33.3559999,46.125,33.8000002,45.8510003,34.0740004C45.5780005,34.3470001,45.1330001,34.3470001,44.8600001,34.0740004L43.585,32.7990003C43.312,32.525999999999996,43.312,32.0820003,43.585,31.809C43.8590001,31.5350001,44.303,31.5350001,44.5760002,31.809L45.8510003,33.0829999ZM49.6760001,32.8180001C49.403000399999996,33.092,49.403000399999996,33.536,49.6760001,33.8100002C49.9489999,34.0830002,50.394001,34.0830002,50.6680002,33.8100002L51.9410009,32.5350003C52.215,32.2620001,52.215,31.8170003,51.9410009,31.544C51.6679993,31.27,51.224000000000004,31.27,50.951000199999996,31.544L49.6760001,32.8180001ZM44.5040002,35.2620006C44.8910003,35.2620006,45.2050004,35.5750003,45.2050004,35.9630003C45.2050004,36.3500004,44.8920002,36.6640005,44.5040002,36.6640005L42.70100009,36.6630001C42.31300005,36.6630001,42,36.3500004,42,35.9620008C42,35.5750003,42.31300005,35.2620006,42.70100009,35.2620006L44.5040002,35.2620006ZM45.3470004,37.7000003C45.6200004,37.427001,46.0640001,37.427001,46.3380003,37.7020006C46.6120005,37.9740009,46.6120005,38.419000600000004,46.3390002,38.6920013L45.0639999,39.9659996C44.7909999,40.240001,44.3459997,40.240001,44.0729997,39.9659996C43.7989997,39.6920004,43.7989997,39.2480001,44.0729997,38.9750004L45.3470004,37.7000003Z"
          fill="#000000"
          fillOpacity="1"
        />
      </g>
    </svg>
  );
}

/** 已选专家包图标：蓝色文档（ZIP 角标）或文件夹，对应上传中/上传完成态。 */
function ExpertSelectedSourceIcon({
  kind,
  className,
}: {
  kind: UploadExpertSource["kind"];
  className?: string;
}) {
  if (kind === "directory") {
    return (
      <svg viewBox="0 0 48 48" fill="none" className={className} aria-hidden>
        <path
          d="M5 12a3 3 0 0 1 3-3h10.4a3 3 0 0 1 2.45 1.27L22.6 14H40a3 3 0 0 1 3 3v21a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3V12Z"
          fill="#4C8DFF"
        />
        <path
          d="M5 20h38v18a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3V20Z"
          fill="#2F7BF5"
        />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 48 48" fill="none" className={className} aria-hidden>
      <path
        d="M9 4h19.5L39 14.5V40a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4V8a4 4 0 0 1 4-4Z"
        fill="#4C8DFF"
      />
      <path d="M28.5 4v10.5H39L28.5 4Z" fill="#9CC0FF" />
      <text
        x="22"
        y="36"
        textAnchor="middle"
        fontSize="10"
        fontWeight="600"
        fill="#FFFFFF"
        fontFamily="Arial, sans-serif"
      >
        ZIP
      </text>
    </svg>
  );
}

function sourceDisplayName(path: string): string {
  const segments = path.split(/[\\/]/).filter(Boolean);
  return segments[segments.length - 1] ?? path;
}

/** 优先取捕获错误里的可读信息，避免 unknown 直接传给 setError 造成类型错误。 */
function resolveCaughtErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  if (typeof error === "string" && error.trim()) return error;
  if (error && typeof error === "object") {
    const record = error as { message?: unknown; error?: unknown };
    if (typeof record.message === "string" && record.message.trim()) return record.message;
    if (typeof record.error === "string" && record.error.trim()) return record.error;
  }
  return "导入失败，请稍后重试。";
}

/** 专家上传失败提示：Message 药丸样式，感叹号底色用 `--mw-error`。 */
function ExpertImportFailureToast({ message }: { message: string }) {
  return (
    <div
      className="flex w-max max-w-[min(582px,92vw)] items-start gap-2 rounded-[6px] border border-[var(--mw-gray-6)] bg-white px-6 py-[13px] shadow-[var(--mw-message-shadow)] dark:bg-dls-surface"
      role="status"
    >
      <svg
        className="size-5 shrink-0 text-[var(--mw-error)]"
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 20 20"
        fill="none"
        aria-hidden
      >
        <circle cx="10" cy="10" r="8.75" fill="currentColor" />
        <path d="M10 5.4v6" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" />
        <circle cx="10" cy="14.35" r="0.95" fill="#fff" />
      </svg>
      <p className="min-w-0 whitespace-pre-wrap break-words text-[14px] leading-[22px] font-normal text-[var(--mw-gray-1)]">{message}</p>
    </div>
  );
}

/** 底部错误提示：错误信息 + 复制按钮。 */
function UploadErrorPanel({ message }: { message: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="mt-3 flex max-h-20 items-start gap-2 overflow-y-auto rounded-[6px] bg-[var(--mw-error-surface)] px-2.5 py-1.5">
      <p className="min-w-0 flex-1 whitespace-pre-wrap break-words text-xs leading-4 text-[var(--mw-danger)]">
        {message}
      </p>
      <button
        type="button"
        className="inline-flex shrink-0 items-center gap-1 text-xs leading-4 text-[var(--mw-danger)] transition-colors hover:text-[color-mix(in_srgb,var(--mw-danger),white_20%)]"
        onClick={() => {
          if (!navigator.clipboard) return;
          void navigator.clipboard.writeText(message).then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
          }).catch(() => undefined);
        }}
      >
        {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
        <span className="w-9 whitespace-nowrap">{copied ? "已复制" : "复制"}</span>
      </button>
    </div>
  );
}

/** 上传专家弹窗（稿 2881:007336）：选择专家文件夹或 ZIP 压缩包。
 * 选中只记录路径并展示；点击「导入」经 `myExperts:import` 导入本机 ZIP 专家包，
 * 成功后刷新列表并自动关闭。 */
export function UploadExpertDialog({
  onClose,
  onBack,
  onImported,
}: {
  onClose: () => void;
  onBack: () => void;
  onImported?: () => void;
}) {
  const [source, setSource] = useState<UploadExpertSource | null>(null);
  const [phase, setPhase] = useState<UploadPhase>("idle");
  const [dragActive, setDragActive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const zipInputRef = useRef<HTMLInputElement | null>(null);
  const native = hasNativeDialogs();

  /** 仅记录用户选择的文件夹/压缩包，不做读取或上传；路径留给「导入」交给 IPC。 */
  const selectSource = (next: UploadExpertSource) => {
    setSource(next);
    setError(null);
    setPhase("ready");
  };

  const handleImport = async () => {
    if (!source) {
      setError("请先选择专家文件夹或 ZIP 压缩包。");
      return;
    }
    setError(null);
    setPhase("uploading");
    try {
      const result = await importMyExpertPackage({ filePath: source.path });
      if (!result.ok) {
        throw result.message || result.error;
      }
      onImported?.();
      toast.success("专家上传成功", { position: "top-center" });
      onClose();
    } catch (error) {
      const message = resolveCaughtErrorMessage(error);
      setPhase("ready");
      setError(message);
      toast.custom(() => <ExpertImportFailureToast message={message} />, { position: "top-center" });
    }
  };

  const handlePickFolder = async () => {
    if (phase === "uploading") return;
    setError(null);
    if (!native) {
      folderInputRef.current?.click();
      return;
    }
    const picked = await pickDirectoryPath({ title: "选择专家文件夹" });
    if (picked) selectSource({ kind: "directory", path: picked });
  };

  const handlePickZip = async () => {
    if (phase === "uploading") return;
    setError(null);
    if (!native) {
      zipInputRef.current?.click();
      return;
    }
    const picked = await pickFilePath({
      title: "选择专家压缩包（.zip）",
      filters: [{ name: "专家压缩包", extensions: ["zip"] }],
    });
    if (picked) selectSource({ kind: "zip", path: picked });
  };

  const handleFolderInput = (event: ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files;
    if (!files || files.length === 0) return;
    const relative = (files[0] as File & { webkitRelativePath?: string }).webkitRelativePath ?? "";
    const root = relative.split("/")[0] || files[0].name;
    selectSource({ kind: "directory", path: root, files: Array.from(files) });
    event.target.value = "";
  };

  const handleZipInput = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (!/\.zip$/i.test(file.name)) {
      setError("所选文件不是有效的 zip 压缩包，请重新选择。");
      event.target.value = "";
      return;
    }
    selectSource({ kind: "zip", path: file.name, files: [file] });
    event.target.value = "";
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragActive(false);
    if (phase === "uploading") return;

    // Electron 32+ 移除了 File.path，只能经桌面桥的 webUtils 解析绝对路径；
    // webkitGetAsEntry() 必须在任何 await 之前同步读取。
    const item = event.dataTransfer.items[0];
    const file = item?.getAsFile();
    const isDirectory = item?.webkitGetAsEntry()?.isDirectory === true;
    if (!file) return;
    const path = droppedPath(file);
    if (!path) {
      setError("无法读取拖拽项的路径，请使用下方按钮选择。");
      return;
    }
    if (!isDirectory && !/\.zip$/i.test(path)) {
      setError("所选文件不是有效的 zip 压缩包，请重新选择。");
      return;
    }
    selectSource({ kind: isDirectory ? "directory" : "zip", path });
  };

  const uploading = phase === "uploading";

  return (
    <Dialog
      open
      disablePointerDismissal
      onOpenChange={(open) => {
        if (!open && !uploading) onClose();
      }}
    >
      <DialogContent className="flex max-h-[calc(100vh-20px)] max-w-[570px] flex-col gap-0 overflow-hidden rounded-lg p-0 sm:max-w-[570px] [&_[data-slot=dialog-close]]:size-6 [&_[data-slot=dialog-close]]:rounded-[3px] [&_[data-slot=dialog-close]]:bg-transparent [&_[data-slot=dialog-close]]:text-[var(--mw-gray-3)] [&_[data-slot=dialog-close]]:hover:bg-secondary [&_[data-slot=dialog-close]]:hover:text-secondary-foreground dark:[&_[data-slot=dialog-close]]:text-[var(--mw-gray-1)] dark:[&_[data-slot=dialog-close]]:hover:bg-white/10">
        <div className="shrink-0 px-6 pt-6">
          <DialogHeader className="flex-row items-center gap-2">
            <button
              type="button"
              onClick={onBack}
              disabled={uploading}
              aria-label="返回"
              className="-ml-1 flex size-7 shrink-0 items-center justify-center rounded text-[var(--mw-gray-2)] transition-colors hover:bg-[var(--mw-gray-9)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <ChevronLeft className="size-4" />
            </button>
            <DialogTitle className="text-[20px] leading-7 font-medium text-[var(--mw-gray-1)]">
              上传专家
            </DialogTitle>
          </DialogHeader>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-6 pb-6">
          <p className="text-[12px] leading-[20px] text-[var(--mw-gray-3)]">
            请选择完整的专家项目文件夹，或上传ZIP压缩包。
          </p>

          <div
            onDragEnter={(event) => {
              event.preventDefault();
              if (phase !== "uploading") setDragActive(true);
            }}
            onDragOver={(event) => event.preventDefault()}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragActive(false);
            }}
            onDrop={handleDrop}
            className={cn(
              "mt-3 flex h-[197px] flex-col items-center justify-center rounded-[12px] border border-dashed px-6 py-6 transition-colors",
              uploading || dragActive
                ? "border-[var(--mw-brand)] bg-[var(--mw-brand-bg)]"
                : "border-[var(--mw-gray-6)] bg-[var(--mw-gray-10)] dark:border-[var(--mw-gray-5)] dark:bg-[var(--mw-composer-inner)]",
            )}
          >
            {phase === "idle" ? (
              <>
                <ExpertUploadIcon className="size-11.25 shrink-0" />
                <p className="mt-3 text-center text-sm leading-[22px] text-[var(--mw-gray-2)]">
                  拖拽文件夹或ZIP压缩包到此处，或点击下方按钮上传
                </p>
              </>
            ) : (
              <>
                {source ? <ExpertSelectedSourceIcon kind={source.kind} className="size-11 shrink-0" /> : null}
                <p className="mt-1 max-w-full break-all text-center text-sm leading-[22px] text-[var(--mw-gray-2)]" title={source?.path}>
                  {source ? sourceDisplayName(source.path) : ""}
                </p>
                {uploading ? (
                  <p className="mt-2 flex items-center gap-2 text-sm leading-[22px] text-[var(--mw-gray-3)]">
                    <Loader2 className="size-4 animate-spin text-[var(--mw-brand)]" />
                    正在上传文件，请等待...
                  </p>
                ) : (
                  <p className="mt-1 text-[12px] leading-4 text-[var(--mw-gray-3)]">
                    可拖拽新文件夹或ZIP压缩包到此处，或点击下方按钮替换
                  </p>
                )}
              </>
            )}

            {uploading ? null : (
              <div className="mt-4 flex items-center justify-center gap-3 text-sm leading-[22px]">
                <button
                  type="button"
                  onClick={() => void handlePickFolder()}
                  className="text-[var(--mw-brand)] transition-colors hover:text-[color-mix(in_srgb,var(--mw-brand),white_20%)]"
                >
                  选择文件夹
                </button>
                <span aria-hidden className="text-[var(--mw-gray-7)] dark:text-[var(--mw-gray-5)]">
                  |
                </span>
                <button
                  type="button"
                  onClick={() => void handlePickZip()}
                  className="text-[var(--mw-brand)] transition-colors hover:text-[color-mix(in_srgb,var(--mw-brand),white_20%)]"
                >
                  选择压缩包
                </button>
              </div>
            )}

            <input
              ref={folderInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={handleFolderInput}
              {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
            />
            <input
              ref={zipInputRef}
              type="file"
              accept=".zip,application/zip"
              className="hidden"
              onChange={handleZipInput}
            />
          </div>

          {!native ? (
            <p className="mt-3 text-sm leading-[22px] text-[var(--mw-gray-3)]">
              网页预览仅用于界面预览，实际导入请在 MobileWork 桌面端完成。
            </p>
          ) : null}

          <div className="mt-6">
            <h3 className="text-[16px] leading-[24px] font-medium text-[var(--mw-gray-1)]">文件要求</h3>
            <div className="mt-2 flex flex-col gap-1 text-[14px] leading-[24px] text-[var(--mw-gray-3)]">
              <p>
                1、文件夹或者.zip包内应包含专家信息文件 expert.json、运行配置文件 opencode.json、说明文档 README.md，以及对应的智能体md文件。
              </p>
              <p>2、expert.json 和 opencode.json 必须是有效的 JSON，不能为空。</p>
              <p>
                3、expert.json 中专家基本信息完整，包括slug、type、name、summary、description、tags、quick_prompts，name/summary/description应能说明专家的用途。
              </p>
               <p>
                4、zip目录要求：压缩包根目录需直接展示 expert.json、.opencode 等文件，不要外层多套一层文件夹，否则上传报错。
              </p>
            </div>
          </div>
        </div>

        <div className="shrink-0 px-6 pb-6">
          {error ? <UploadErrorPanel key={error} message={error} /> : null}
          <div className={cn("flex items-center justify-center gap-6", error ? "mt-4" : "mt-6")}>
            <Button
              variant="outline"
              className="h-10 w-[216px] rounded border-[var(--mw-gray-6)] bg-white text-sm text-[var(--mw-gray-2)] shadow-none before:shadow-none dark:before:shadow-none hover:bg-[var(--mw-gray-9)] dark:border-[var(--mw-dialog-cancel-border)] dark:bg-[var(--mw-dialog-cancel-bg)] dark:text-[var(--mw-dialog-cancel-fg)] dark:hover:bg-[var(--mw-gray-6)]"
              disabled={uploading}
              onClick={onClose}
            >
              {t("common.cancel")}
            </Button>
            <Button
              className="h-10 w-[216px] rounded bg-[var(--mw-brand)] text-sm text-white shadow-none before:shadow-none dark:before:shadow-none hover:bg-[var(--mw-brand)]/85 disabled:pointer-events-auto disabled:cursor-not-allowed"
              disabled={!source || uploading}
              onClick={() => void handleImport()}
            >
              导入
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
