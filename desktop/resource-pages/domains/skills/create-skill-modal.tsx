/** @jsxImportSource react */
import { useEffect, useRef, useState } from "react";
import { CheckCircle2, Loader2, Trash2 } from "lucide-react";

import { toast } from "@/components/ui/sonner";
import { t } from "@/i18n";
import { ConfirmModal } from "../../design-system/modals/confirm-modal";
import { ModalShell } from "../shared/modal-shell";
import { MobileWorkErrorDisplay } from "../shared/errors/mobilework-error-display";
import {
  resolveMobileWorkExtensionError,
  type MobileWorkError,
} from "../shared/errors/mobilework-error";
import { resolveActiveWorkspaceRoot } from "../shared/use-workspace-root";
import {
  droppedPath,
  hasNativeDialogs,
  importSkillFolder,
  importSkillZip,
  pickDirectoryPath,
  pickFilePath,
  type SkillInstallFailure,
  type SkillInstallResult,
} from "../auth/mobilework-client";

/** MasterGo 上传区图标：粉文档 + ZIP 角标 + 点击指示（内联避免 public 资源路径 404）。 */
function SkillUploadIcon({ className }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 45 45"
      width="45"
      height="45"
      fill="none"
      className={className}
      aria-hidden
    >
      <defs>
        <linearGradient id="skillUploadDoc" x1="0.5" y1="0" x2="0.5" y2="1">
          <stop offset="0" stopColor="#FFECED" />
          <stop offset="1" stopColor="#FFCECF" />
        </linearGradient>
        <linearGradient id="skillUploadZip" x1="-0.1031" y1="0.2315" x2="1.1031" y2="0.7685">
          <stop offset="0.11" stopColor="#FF737A" />
          <stop offset="0.91" stopColor="#FF4651" />
        </linearGradient>
      </defs>
      <g transform="translate(6 0)">
        <path
          d="M35,11L35,35.556004C34.999992,38.010357,33.041458,40,30.625488,40L4.374507,40C1.9585336,40,0,38.010357,0,35.556004L0,4.4439998C0,1.99,1.9588815,0,4.374507,0L24.172009,0L35,11Z"
          fill="url(#skillUploadDoc)"
        />
        <path
          d="M24.142486572265625,6.5480013L24.142486572265625,0L34.958662572265624,10.988001L28.513056272265626,10.988001C26.099255872265626,10.988001,24.142486572265625,9.0001459,24.142486572265625,6.5480013Z"
          fill="#FEBEC0"
        />
      </g>
      <g transform="translate(0 13)">
        <path
          d="M16.833332,21L4.166666,21C1.8749998,21,0,19.125,0,16.833332L0,4.166666C0,1.8749998,1.8749998,0,4.166666,0L16.833332,0C19.125,0,21,1.8749998,21,4.166666L21,16.833332C21,19.125,19.125,21,16.833332,21Z"
          fill="url(#skillUploadZip)"
        />
        <path
          d="M11.8599997,13.163666L11.8599997,16.072742C11.8599176,16.265709,11.7722743,16.450722,11.6163998,16.586979C11.4604447,16.723387,11.2490876,16.799999,11.0287004,16.799999L9.33130044,16.799999C9.11097938,16.800016,8.899638060000001,16.723454,8.74360082,16.587097C8.587648779,16.450758,8.5,16.265646,8.5,16.072622L8.5,13.163666L11.8599997,13.163666Z M11.0287271,14.830293L9.33127266,14.830293L9.33127266,16.290976L11.0287271,16.290976L11.0287271,14.830293Z M11.8321815,10.254638L11.8321815,11.715321L10.1627361,11.715321L10.1627361,10.254614L11.8321815,10.254638Z M10.1835454,0L10.1835454,1.4727319L11.8599997,1.4727319L11.8599997,2.9454639L10.1833268,2.9454639L10.1833268,4.3090801L11.8599997,4.3090801L11.8599997,5.7818117L10.1835175,5.7818117L10.1835175,7.2364697L11.8599997,7.2364697L11.8599997,8.6911278L10.1835175,8.6911278L10.1835175,10.145664L8.5,10.145664L8.5,8.6910076L10.176482,8.6910076L10.176482,7.2363505L8.5,7.2363505L8.5,5.7818117L10.176482,5.7818117L10.176482,4.3090801L8.5,4.3090801L8.5,2.8363478L10.176482,2.8363478L10.176482,1.4727319L8.5,1.4727319L8.5,0L10.1835454,0Z"
          fill="#FFFFFF"
        />
      </g>
      <g transform="translate(29 29)">
        <path
          d="M9.6950006,14.584002L11.041,11.416002L14.263001,14.437002L15.000001,13.650001L11.777,10.6290007L14.853,9.0810013L6.8150005,6.6290007L9.6950006,14.584002Z M7.5910006,3.5040002C7.5910006,3.892,7.2780004,4.2060001,6.8910003,4.2060001C6.5030003,4.2060001,6.1890001,3.892,6.1890001,3.5039997L6.1890006,1.70100009C6.1880007,1.3130000499999999,6.5020003,1,6.8910003,1C7.2780004,1,7.5910006,1.3130000499999999,7.5910006,1.70100009L7.5910006,3.5040002Z M4.8510003,4.0829999C5.125,4.3559999000000005,5.125,4.8000001999999995,4.8510003,5.0740004C4.5780005,5.3470001,4.1330001,5.3470001,3.8600001,5.0740004L2.585,3.7990003C2.3120000000000003,3.526,2.3120000000000003,3.0820003,2.585,2.809C2.8590001000000003,2.5350001,3.303,2.5350001,3.5760002,2.809L4.8510003,4.0829999Z M8.6760001,3.8180001C8.4030004,4.0920000000000005,8.4030004,4.536,8.6760001,4.8100002C8.9489999,5.0830002,9.394001,5.0830002,9.6680002,4.8100002L10.9410009,3.5350003C11.215,3.2620001,11.215,2.8170003,10.9410009,2.544C10.6679993,2.27,10.224,2.27,9.9510002,2.544L8.6760001,3.8180001Z M3.5040002,6.2620006C3.8910003,6.2620006,4.205000399999999,6.5750003,4.205000399999999,6.9630003C4.205000399999999,7.3500004,3.8920002,7.6640005,3.5040002,7.6640005L1.70100009,7.6630001C1.3130000499999999,7.6630001,1,7.3500004,1,6.9620008C1,6.5750003,1.3130000499999999,6.2620006,1.70100009,6.2620006L3.5040002,6.2620006Z M4.347000400000001,8.7000003C4.6200004,8.427001,5.0640001,8.427001,5.3380003,8.7020006C5.6120005,8.9740009,5.6120005,9.4190006,5.3390002,9.6920013L4.063999900000001,10.9659996C3.7909999,11.240001,3.3459997,11.240001,3.0729997,10.9659996C2.7989997,10.6920004,2.7989997,10.2480001,3.0729997,9.9750004L4.347000400000001,8.7000003Z"
          fill="#000000"
        />
      </g>
    </svg>
  );
}

/** 稿 office/zip：列表行左侧压缩包图标。 */
function SkillZipFileIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 18 18" width="18" height="18" fill="none" className={className} aria-hidden>
      <path d="M3.5 1.5h8L15.5 5v11.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-14a1 1 0 0 1 1-1Z" fill="#BBC3D4" />
      <path d="M11.5 1.5V5H15.5L11.5 1.5Z" fill="#576A95" />
      <rect x="5.5" y="8" width="7" height="5.5" rx="0.75" fill="#576A95" />
      <path d="M8.25 9.25h1.5v1.25H8.25V9.25Zm0 2h1.5v1H8.25v-1Z" fill="#FFFFFF" />
    </svg>
  );
}

/** 稿 office/MD：列表行左侧文件夹/技能目录图标。 */
function SkillFolderFileIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 18 18" width="18" height="18" fill="none" className={className} aria-hidden>
      <path d="M3.5 1.5h8L15.5 5v11.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-14a1 1 0 0 1 1-1Z" fill="#C4CDFF" />
      <path d="M11.5 1.5V5H15.5L11.5 1.5Z" fill="#7183FF" />
      <path d="M5.5 9.5h7v1H5.5v-1Zm0 2.5h5v1h-5v-1Z" fill="#FFFFFF" />
    </svg>
  );
}

/** 稿 1505:49488 / 1505:49684：上传后文件行；默认勾选，hover 变 Gray10 + 删除。 */
function SkillSourceFileRow({
  kind,
  name,
  onRemove,
}: {
  kind: "dir" | "zip";
  name: string;
  onRemove: () => void;
}) {
  return (
    <div className="group flex h-[52px] items-center gap-2 rounded-[8px] border border-[var(--mw-gray-7)] px-4 transition-colors hover:bg-[var(--mw-gray-10)]">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        {kind === "zip" ? <SkillZipFileIcon className="shrink-0" /> : <SkillFolderFileIcon className="shrink-0" />}
        <span className="min-w-0 truncate text-[14px] leading-[22px] font-normal text-[var(--mw-gray-2)]" title={name}>
          {name}
        </span>
      </div>
      <CheckCircle2 className="size-4 shrink-0 text-[var(--mw-success-normal)] group-hover:hidden" aria-hidden />
      <button
        type="button"
        onClick={onRemove}
        className="hidden size-4 shrink-0 items-center justify-center text-[var(--mw-error)] group-hover:inline-flex"
        aria-label={t("common.delete")}
      >
        <Trash2 className="size-4" />
      </button>
    </div>
  );
}

/** 上传技能的两种来源：本地技能文件夹，或打包好的 .zip 技能包。 */
type SkillUploadSource = { kind: "dir" | "zip"; path: string };

/**
 * Upload a local skill folder or .zip package. Conversational skill creation is
 * handled by the mobilework-skill-creator handoff and never opens this modal.
 */
export function CreateSkillModal({
  workspaceRoot,
  onClose,
  onImported,
}: {
  workspaceRoot: string;
  onClose: () => void;
  onImported?: (id: string) => void | Promise<void>;
}) {
  const [source, setSource] = useState<SkillUploadSource | null>(null);
  const [phase, setPhase] = useState<"idle" | "importing" | "verifying" | "success">("idle");
  const [dragActive, setDragActive] = useState(false);
  const [overwriteTarget, setOverwriteTarget] = useState<string | null>(null);
  const [pendingVerificationId, setPendingVerificationId] = useState<string | null>(null);
  const [error, setError] = useState<string | MobileWorkError | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 组件卸载时清理成功态的延时关闭定时器，避免在已卸载组件上触发回调。
  useEffect(() => () => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
  }, []);

  const native = hasNativeDialogs();

  const sourceDisplayName = (p: string): string =>
    p.split(/[\\/]/).filter(Boolean).pop() ?? "";

  const errorText = (value: unknown): string =>
    value instanceof Error ? value.message : typeof value === "string" ? value : "";

  const installFailure = (value: unknown): SkillInstallFailure | null => {
    if (!value || typeof value !== "object" || !("ok" in value) || value.ok !== false) return null;
    if (!("errorCode" in value) || typeof value.errorCode !== "string") return null;
    if (!("error" in value) || typeof value.error !== "string") return null;
    const errorCode = value.errorCode;
    if (
      errorCode !== "skill_already_exists"
      && errorCode !== "invalid_skill"
      && errorCode !== "invalid_zip"
      && errorCode !== "skill_locked"
      && errorCode !== "io_error"
    ) return null;
    return {
      ok: false,
      errorCode,
      ...("id" in value && typeof value.id === "string" ? { id: value.id } : {}),
      ...("causeCode" in value && typeof value.causeCode === "string" ? { causeCode: value.causeCode } : {}),
      error: value.error,
    };
  };

  const resolveError = (value: unknown): MobileWorkError => {
    const failure = installFailure(value);
    if (failure) {
      const resolved = resolveMobileWorkExtensionError(failure, "extensionIoFailed");
      // invalid_skill 的失败体里，error 是桌面预检给出的具体不合规原因
      // （哪条规则、实际长度/名称），比泛化指引文案更可操作，直接替换展示。
      if (failure.errorCode === "invalid_skill" && failure.error.trim()) {
        return { ...resolved, description: failure.error };
      }
      if (failure.causeCode === "skill_auth_catalog_sync_failed" && failure.error.trim()) {
        return { ...resolved, description: t("create_skill.err_auth_catalog_sync") };
      }
      return resolved;
    }

    const raw = errorText(value);
    if (/kebab-?case/i.test(raw)) return resolveMobileWorkExtensionError("skillInvalid");
    if (/frontmatter|SKILL\.md.*(?:name|description)|must match skill directory/i.test(raw)) {
      return resolveMobileWorkExtensionError("skillInvalid");
    }
    if (/未找到 SKILL\.md|Missing required skill file SKILL\.md/i.test(raw)) return resolveMobileWorkExtensionError("skillInvalid");
    if (/被占用|locked/i.test(raw)) return resolveMobileWorkExtensionError("skillLocked");
    if (/zip/i.test(raw)) return resolveMobileWorkExtensionError("skillArchiveInvalid");
    if (raw) console.error("[create-skill]", raw);
    return resolveMobileWorkExtensionError("extensionIoFailed");
  };

  const selectFolder = (dir: string) => {
    setSource({ kind: "dir", path: dir });
    setPendingVerificationId(null);
  };

  const handlePickFolder = async () => {
    setError(null);
    const dir = await pickDirectoryPath({ title: t("create_skill.folder_dialog_title") });
    if (dir) selectFolder(dir);
  };

  const handlePickZip = async () => {
    setError(null);
    const file = await pickFilePath({
      title: t("create_skill.zip_dialog_title"),
      filters: [{ name: t("create_skill.zip_filter_name"), extensions: ["zip"] }],
    });
    if (file) {
      setSource({ kind: "zip", path: file });
      setPendingVerificationId(null);
    }
  };

  // 拖入技能文件夹或 .zip。Electron 32+ 移除了 File.path，只能经桌面桥的
  // webUtils 解析绝对路径；webkitGetAsEntry 必须在任何 await 之前同步读取。
  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragActive(false);
    if (phase !== "idle") return;
    const item = event.dataTransfer.items[0];
    const file = item?.getAsFile();
    const isDirectory = item?.webkitGetAsEntry()?.isDirectory === true;
    if (!file) return;
    const path = droppedPath(file);
    if (!path) {
      setError(t("create_skill.err_drop_unsupported"));
      return;
    }
    if (!isDirectory && !/\.zip$/i.test(path)) {
      setError(t("create_skill.err_not_zip"));
      return;
    }
    setError(null);
    if (isDirectory) selectFolder(path);
    else {
      setSource({ kind: "zip", path });
      setPendingVerificationId(null);
    }
  };

  const verifyAndFinish = async (importedId: string) => {
    setPhase("verifying");
    setPendingVerificationId(importedId);
    setError(null);
    try {
      await onImported?.(importedId);
    } catch (value) {
      if (errorText(value)) console.error("[create-skill] reconcile failed", value);
      setPhase("idle");
      setError(t("create_skill.err_verify_failed"));
      return;
    }
    setPendingVerificationId(null);
    setPhase("success");
    toast.success(
      importedId ? t("create_skill.import_success_named", { name: importedId }) : t("create_skill.import_success"),
      { position: "top-center" },
    );
    closeTimer.current = setTimeout(() => {
      onClose();
    }, 900);
  };

  const handleImportFailure = (value: unknown, overwrite: boolean) => {
    const failure = installFailure(value);
    setPhase("idle");
    if (!overwrite && failure?.errorCode === "skill_already_exists" && failure.id) {
      setOverwriteTarget(failure.id);
    }
    else setError(resolveError(value));
  };

  const runImport = async (overwrite: boolean) => {
    if (!source) {
      setError(t("create_skill.err_no_source"));
      return;
    }
    // Re-resolve at submit time in case the async workspace lookup hadn't
    // settled when the page mounted.
    const root = workspaceRoot || (await resolveActiveWorkspaceRoot());
    if (!root) {
      setError(t("create_skill.err_no_workspace"));
      return;
    }
    setPhase("importing");
    setPendingVerificationId(null);
    setError(null);
    try {
      let result: SkillInstallResult;
      if (source.kind === "zip") {
        result = await importSkillZip(root, source.path, { overwrite });
      } else {
        result = await importSkillFolder(root, source.path, { overwrite });
      }
      if (!result.ok) {
        handleImportFailure(result, overwrite);
        return;
      }
      await verifyAndFinish(result.id);
    } catch (value) {
      handleImportFailure(value, overwrite);
    }
  };

  const handleImport = () => runImport(false);

  const handleSubmit = () => {
    if (pendingVerificationId) {
      void verifyAndFinish(pendingVerificationId);
      return;
    }
    void handleImport();
  };

  const handleClearSource = () => {
    setSource(null);
    setPendingVerificationId(null);
    setError(null);
  };

  const pickButtonClass =
    "inline-flex h-[26px] items-center justify-center rounded-[4px] border border-[var(--mw-gray-6)] bg-[var(--mw-surface)] px-2 text-[14px] leading-6 font-normal text-[var(--mw-gray-2)] transition-colors hover:border-[var(--mw-brand)] hover:text-[var(--mw-brand)] disabled:cursor-not-allowed disabled:opacity-60 dark:border-[var(--mw-dialog-cancel-border)] dark:bg-[var(--mw-composer-shell)] dark:text-[var(--mw-dialog-cancel-fg)]";

  const footerButtonBase =
    "inline-flex h-10 w-[194px] items-center justify-center rounded-[4px] text-[14px] leading-6 font-normal transition-colors disabled:cursor-not-allowed disabled:opacity-60";

  return (
    <ModalShell
      title="上传技能"
      onClose={onClose}
      width={576}
      closeOnBackdropClick={false}
      // 稿 1483:51079：圆角 8、标题 20/28、内边距 24、底栏无分割线居中 194×40
      shellClassName="rounded-[8px]"
      headerClassName="border-b-0 px-6 pb-0 pt-6"
      titleClassName="text-[20px] leading-7 font-medium"
      bodyClassName="px-6 pt-4 pb-0"
      footerClassName="justify-center border-t-0 px-6 pt-8 pb-6"
      footer={
        <div className="flex w-full items-center justify-center gap-8">
          <button
            type="button"
            onClick={onClose}
            disabled={phase !== "idle"}
            className={`${footerButtonBase} border border-[var(--mw-dialog-cancel-border)] bg-[var(--mw-dialog-cancel-bg)] text-[var(--mw-dialog-cancel-fg)] hover:border-[var(--mw-brand)] hover:text-[var(--mw-brand)]`}
          >
            取消
          </button>
          <button
            type="button"
            onClick={handleSubmit}
            disabled={phase !== "idle" || (!source && !pendingVerificationId)}
            className={`${footerButtonBase} bg-[var(--mw-brand)] text-white hover:bg-[var(--mw-brand-dark)]`}
          >
            {phase === "importing" || phase === "verifying" ? (
              <span className="flex items-center gap-1.5">
                <Loader2 className="size-4 animate-spin" />
                {pendingVerificationId ? t("create_skill.verify_again") : "导入"}
              </span>
            ) : pendingVerificationId ? (
              t("create_skill.verify_again")
            ) : (
              "导入"
            )}
          </button>
        </div>
      }
    >
      <div className="flex flex-col gap-6">
        {/* 稿 1505:49488：上传区 + 已选文件列表（gap 8） */}
        <div className="flex flex-col gap-2">
          <div
            onDragEnter={(e) => {
              e.preventDefault();
              if (phase === "idle") setDragActive(true);
            }}
            onDragOver={(e) => e.preventDefault()}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragActive(false);
            }}
            onDrop={handleDrop}
            className={`relative flex h-[197px] flex-col overflow-hidden rounded-[12px] border border-dashed transition-colors ${
              dragActive
                ? "border-[var(--mw-brand)] bg-[var(--mw-brand-50)]"
                : "border-[var(--mw-gray-6)] bg-[var(--mw-gray-10)] dark:bg-[var(--mw-composer-inner)]"
            }`}
          >
            {phase === "importing" || phase === "verifying" ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 px-4">
                <Loader2 className="size-6 animate-spin text-[var(--mw-brand)]" />
                <span className="text-[14px] leading-[22px] text-[var(--mw-gray-1)]">
                  {phase === "verifying" ? t("create_skill.verifying") : t("create_skill.importing")}
                </span>
                {source ? (
                  <span className="max-w-full truncate px-4 text-center text-[12px] text-[var(--mw-gray-3)]">
                    {sourceDisplayName(source.path)}
                  </span>
                ) : null}
              </div>
            ) : phase === "success" ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 px-4">
                <CheckCircle2 className="size-6 text-[var(--mw-success-normal)]" />
                <span className="text-[14px] leading-[22px] text-[var(--mw-gray-1)]">{t("create_skill.import_success")}</span>
              </div>
            ) : (
              <>
                <div className="flex flex-1 flex-col items-center justify-center gap-4 px-4 pb-8">
                  <SkillUploadIcon className="size-[45px]" />
                  <span className="text-center text-[14px] leading-[22px] font-normal text-[var(--mw-gray-2)]">
                    {t("create_skill.upload_prompt")}
                  </span>
                  {phase === "idle" && !native ? (
                    <span className="text-[12px] text-[var(--mw-warning)]">{t("create_skill.web_preview_hint")}</span>
                  ) : null}
                </div>
                <div className="absolute right-3 bottom-3 flex gap-[11px]">
                  <button type="button" onClick={handlePickFolder} disabled={phase !== "idle"} className={pickButtonClass}>
                    {t("create_skill.pick_folder")}
                  </button>
                  <button type="button" onClick={handlePickZip} disabled={phase !== "idle"} className={pickButtonClass}>
                    {t("create_skill.pick_zip")}
                  </button>
                </div>
              </>
            )}
          </div>
          {phase === "idle" && source ? (
            <SkillSourceFileRow
              kind={source.kind}
              name={sourceDisplayName(source.path)}
              onRemove={handleClearSource}
            />
          ) : null}
        </div>
        <div className="flex flex-col gap-2">
          <p className="text-[16px] leading-6 font-normal text-[var(--mw-gray-1)]">文件要求</p>
          <div className="text-[14px] leading-[22px] font-normal text-[var(--mw-gray-3)]">
            <p>文件夹或者.zip 需要包含 SKILL.md 文件</p>
            <p>SKILL.md 需包含 YAML格式的技能名称(name)和描述(description)</p>
            <p>name 需为小写字母、数字或连字符(如 my-skill)，且与技能文件夹同名</p>
            <p>name 不超过 64 字符，description 不超过 1024 字符</p>
          </div>
        </div>
      </div>

      {typeof error === "string" ? (
        <div className="mt-3 text-sm text-[var(--mw-danger)]">{error}</div>
      ) : error ? (
        <MobileWorkErrorDisplay
          error={error}
          variant="standard"
          className="mt-3 space-y-1 text-sm text-[var(--mw-danger)]"
          titleClassName="font-medium"
          descriptionClassName="text-xs leading-5"
        />
      ) : null}

      <ConfirmModal
        open={overwriteTarget !== null}
        variant="danger"
        title={t("create_skill.overwrite_title")}
        message={t("create_skill.overwrite_message", { name: overwriteTarget ?? "" })}
        confirmLabel={t("create_skill.overwrite_confirm")}
        cancelLabel={t("common.cancel")}
        onConfirm={() => {
          setOverwriteTarget(null);
          void runImport(true);
        }}
        onCancel={() => {
          // 放弃覆盖时把冲突原因留在弹窗里，避免「点了导入却什么都没发生」。
          setError(resolveMobileWorkExtensionError("skillAlreadyExists"));
          setOverwriteTarget(null);
        }}
      />
    </ModalShell>
  );
}
