/** @jsxImportSource react */
import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, ExternalLink, X } from "lucide-react";

import type { OpenworkServerClient } from "@/app/lib/openwork-server";
import { openDesktopPath } from "@/app/lib/desktop";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { toast } from "@/components/ui/sonner";
import { t } from "@/i18n";
import { cn, formatFileSize } from "@/lib/utils";
import { type BinaryData, type Data, type OpenTarget, type TextData } from "./open-target";
import { loadArtifactContent } from "./artifact-content";
import {
  autoEditsOnOpen,
  canEditAsText,
  isEditableTarget,
  isTextContent,
  sheetSaveIsLossy,
  textEditorLanguage,
  usesSheetEditor,
} from "./artifact-edit";
import { renderKindForPreview } from "./artifact-render-kind";
import { resolveWorkspaceFileAbsolutePath } from "./workspace-file-path";
import { renderArtifactContent, type LoadedArtifactContent } from "./remote-file-preview";
import { PreviewError, PreviewLoading, PreviewUnavailable } from "./preview";
import { artifactPanelKey, useArtifactRefresh } from "./artifact-refresh";
import { useArtifactTextDraft } from "./artifact-text-draft";

const ArtifactTextEditor = lazy(() =>
  import("./artifact-text-editor").then((module) => ({ default: module.ArtifactTextEditor })),
);
const ArtifactSpreadsheetEditor = lazy(() =>
  import("./artifact-spreadsheet-editor").then((module) => ({ default: module.ArtifactSpreadsheetEditor })),
);

type ArtifactPanelViewProps = {
  client: OpenworkServerClient;
  workspaceId: string;
  serverWorkspaceId?: string;
  workspaceRoot: string;
  isRemoteWorkspace?: boolean;
  /** 产出该文件的会话:默认工作空间按会话子目录隔离文件,读写须带 sessionId 才能命中。 */
  sessionId?: string;
  target: OpenTarget;
  onClose: () => void;
  /** 工作台自带标题行时隐藏本面板工具条（下载/外开/关闭）。 */
  hideChrome?: boolean;
  /**
   * 只读预览（工作台「结果预览」）：true 时 markdown 不随开即编，直接按高保真
   * 渲染为只读预览，而非落入原始文本编辑器。
   */
  previewOnly?: boolean;
};

type ArtifactQueryState =
  | (TextData & { encoding?: string | null; updatedAt: number | null })
  | (BinaryData & { contentType: string | null; updatedAt: number | null });

type SaveArtifactInput = Data & { encoding?: string | null; baseUpdatedAt: number | null; queryKey: ReturnType<typeof artifactPanelKey> };

/** 面板已加载的取数结果 → 共享渲染注册表接收的「已加载内容」判别联合（Phase 3c）。 */
function toLoadedContent(data: ArtifactQueryState): LoadedArtifactContent {
  return data.kind === "text" ? { kind: "text", text: data.data } : { kind: "binary", data: data.data };
}

export function ArtifactPanelView({ client, workspaceId, serverWorkspaceId = workspaceId, workspaceRoot, isRemoteWorkspace = false, sessionId, target, onClose, hideChrome = false, previewOnly = false }: ArtifactPanelViewProps) {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [pendingLossySave, setPendingLossySave] = useState<Data | null>(null);
  const isDirectTextEdit = !previewOnly && autoEditsOnOpen(target);
  const writing = useArtifactRefresh(workspaceId, sessionId, target);
  const queryKey = artifactPanelKey(workspaceId, sessionId, target.id);

  const { data, error, isError, isLoading, isFetching, refetch } = useQuery<ArtifactQueryState>({
    queryKey,
    enabled: !writing,
    queryFn: async ({ signal }) => {
      if (target.kind === "url") {
        throw new Error(t("artifact.error_url_opens_in_browser"));
      }

      // 取数走与工作台远端预览共用的统一原语（Phase 1）。二进制的 updatedAt 下载
      // 响应未必带,沿用 target.updatedAt 以不改动下面保存的乐观并发（baseUpdatedAt）语义。
      const source = { kind: "workspace", client, workspaceId: serverWorkspaceId, localWorkspaceId: workspaceId, path: target.value, sessionId } as const;
      if (isTextContent(target)) {
        const content = await loadArtifactContent(source, "text");
        signal.throwIfAborted();
        return content;
      }

      const content = await loadArtifactContent(source, "binary");
      signal.throwIfAborted();

      return { ...content, updatedAt: target.updatedAt ?? null };
    },
    refetchOnMount: "always",
    refetchOnReconnect: "always",
    refetchOnWindowFocus: "always",
    staleTime: Infinity,
    retry: false,
  });
  const textDraft = useArtifactTextDraft(JSON.stringify(queryKey), data?.kind === "text" ? data : undefined);
  const draft = textDraft.value;

  const [binaryObjectUrl, setBinaryObjectUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!data || data.kind !== "binary") {
      setBinaryObjectUrl(null);

      return;
    }

    const url = URL.createObjectURL(new Blob([data.data], { type: data.contentType ?? "application/octet-stream" }));

    setBinaryObjectUrl(url);

    return () => URL.revokeObjectURL(url);
  }, [data]);

  useEffect(() => {
    setEditing(false);
  }, [target.id, workspaceId, sessionId]);

  const { mutate, mutateAsync, isPending: isSaving } = useMutation({
    mutationFn: async (input: SaveArtifactInput) => {
      if (target.kind !== "file") {
        throw new Error(t("artifact.error_save_non_file"));
      }

      if (input.kind === "text") {
        return client.writeWorkspaceFile(serverWorkspaceId, { path: target.value, content: input.data, encoding: input.encoding ?? null, baseUpdatedAt: input.baseUpdatedAt, sessionId });
      }

      return client.writeWorkspaceBinaryFile(serverWorkspaceId, { path: target.value, data: input.data, baseUpdatedAt: input.baseUpdatedAt, sessionId });
    },
    onSuccess: (result, input) => {
      queryClient.setQueryData<ArtifactQueryState>(
        input.queryKey,
        input.kind === "text"
          ? { kind: "text", data: input.data, encoding: input.encoding ?? null, updatedAt: result.updatedAt ?? null }
          : { kind: "binary", data: input.data, contentType: data?.kind === "binary" ? data.contentType : null, updatedAt: result.updatedAt ?? null },
      );

      if (input.kind === "text" && JSON.stringify(input.queryKey) === JSON.stringify(queryKey) && draft === input.data) {
        textDraft.reset();
      }
    },
    onError: (error) => toast.error(t("artifact.save_failed"), {
      description: error instanceof Error ? error.message : String(error),
    }),
  });

  const download = async () => {
    if (target.kind === "url") {
      return;
    }
    
    const result = await client.downloadWorkspaceFile(serverWorkspaceId, target.value, sessionId);
    const url = URL.createObjectURL(new Blob([result.data], { type: result.contentType ?? "application/octet-stream" }));
    const anchor = document.createElement("a");

    anchor.href = url;
    anchor.download = target.name;
    anchor.click();

    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const openExternal = async () => {
    if (target.kind === "url") {
      window.open(target.value, "_blank", "noopener,noreferrer");

      return;
    }
    else if (!isRemoteWorkspace) {
      // 绝对路径必须问服务端：默认工作空间的文件在会话子目录里，渲染层算不出 dirId。
      // 见 ./workspace-file-path.ts 的注释。
      void resolveWorkspaceFileAbsolutePath(client, serverWorkspaceId, target.value, sessionId)
        .then((absolutePath) => openDesktopPath(absolutePath))
        .catch((error) => {
          toast.error(t("workbench.open_externally_failed"), {
            description: error instanceof Error ? error.message : String(error),
          });
        });

      return;
    }

    await download();
  };

  const save = () => {
    if (!canEditAsText(target) || data?.kind !== "text") {
      return;
    }

    mutate(
      {
        kind: "text",
        data: draft,
        encoding: data.encoding ?? null,
        baseUpdatedAt: textDraft.baseUpdatedAt,
        queryKey,
      },
      { onSuccess: () => setEditing(false) },
    );
  };

  const saveSpreadsheetContent = async (payload: Data) => {
    if (!isEditableTarget(target)) {
      return;
    }
    // xls/ods 写回只保留单 sheet 纯值（serializeSpreadsheet 有损）：保存前显式确认。
    if (sheetSaveIsLossy(target)) {
      setPendingLossySave(payload);
      return;
    }

    await persistSpreadsheet(payload);
  };

  const persistSpreadsheet = async (payload: Data) => {
    await mutateAsync({
      ...payload,
      // 电子表格编辑器只感知行列、不感知编码；写回时沿用加载时探测到的原始编码，
      // 否则 GBK CSV 一经保存就被悄悄转成 UTF-8（Excel 再打开反而乱码）。
      encoding: payload.kind === "text" && data?.kind === "text" ? data.encoding ?? null : null,
      baseUpdatedAt: data?.kind === payload.kind ? data.updatedAt : target.updatedAt ?? null,
      queryKey,
    });
  };

  return (
    <div className={cn("flex h-full min-h-0 min-w-0 flex-1 flex-col", hideChrome ? "bg-transparent" : "bg-background")}>
      {!hideChrome ? (
      <div className="shrink-0 border-b border-border bg-background mac:bg-background/80 mac:backdrop-blur-2xl mac:backdrop-saturate-150">
        <div className="flex h-10 items-center gap-2 pe-2 ps-4">
          <div className="min-w-0 flex-1 flex items-center gap-1.5">
            <h3 className="text-sm font-medium text-foreground">
              <span className="truncate">{target.name}</span>
            </h3>
            <span className="truncate text-xs text-muted-foreground">
              {target.exists === false ? t("artifact.missing") : target.size !== undefined ? `${formatFileSize(target.size)}` : ""}
            </span>
          </div>
          {canEditAsText(target) && data?.kind === "text" ? (
            editing || isDirectTextEdit ? (
              <>
                <Tooltip>
                  <TooltipTrigger
                    render={(
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          textDraft.reset();
                          setEditing(false);
                        }}
                        disabled={isSaving}
                      >
                        {t("artifact.discard")}
                      </Button>
                    )}
                  />
                  <TooltipContent>{t("artifact.discard_changes")}</TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger
                    render={(
                      <Button variant="default" size="sm" onClick={() => void save()} disabled={isSaving || writing || draft === data.data}>{isSaving ? t("artifact.saving") : t("common.save")}</Button>
                    )}
                  />
                  <TooltipContent>{t("artifact.save_changes")}</TooltipContent>
                </Tooltip>
              </>
            ) : (
              <Tooltip>
                <TooltipTrigger
                  render={(
                    <Button variant="ghost" size="sm" onClick={() => setEditing(true)}>{t("common.edit")}</Button>
                  )}
                />
                <TooltipContent>{t("artifact.edit_artifact")}</TooltipContent>
              </Tooltip>
            )
          ) : null}
          {target.kind === "file" ? (
            <Tooltip>
              <TooltipTrigger
                render={(
                  <Button variant="ghost" size="icon-sm" onClick={() => void download()} aria-label={t("artifact.download_artifact")}>
                    <Download />
                  </Button>
                )}
              />
              <TooltipContent>{t("artifact.download_artifact")}</TooltipContent>
            </Tooltip>
          ) : null}
          <Tooltip>
            <TooltipTrigger
              render={(
                <Button variant="ghost" size="icon-sm" onClick={() => void openExternal()} aria-label={isRemoteWorkspace ? t("artifact.download_artifact") : t("artifact.open_externally")}>
                  <ExternalLink />
                </Button>
              )}
            />
            <TooltipContent>{isRemoteWorkspace ? t("artifact.download_artifact") : t("artifact.open_externally")}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger
              render={(
                <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label={t("artifact.close_artifact")}>
                  <X />
                </Button>
              )}
            />
            <TooltipContent>{t("artifact.close_artifact")}</TooltipContent>
          </Tooltip>
        </div>
      </div>
      ) : canEditAsText(target) && data?.kind === "text" && (editing || isDirectTextEdit) ? (
        <div className="flex shrink-0 items-center justify-end gap-2 border-b border-border px-3 py-1.5">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              textDraft.reset();
              setEditing(false);
            }}
            disabled={isSaving}
          >
            {t("artifact.discard")}
          </Button>
          <Button variant="default" size="sm" onClick={() => void save()} disabled={isSaving || writing || draft === data.data}>
            {isSaving ? t("artifact.saving") : t("common.save")}
          </Button>
        </div>
      ) : null}
      {writing || isFetching || textDraft.changedExternally || (isError && data) ? (
        <div role="status" className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2 text-xs text-muted-foreground">
          <span className="flex-1">
            {textDraft.changedExternally ? t("artifact.file_changed_draft")
              : writing || isFetching ? t("artifact.preview_updating") : t("artifact.preview_refresh_failed")}
          </span>
          {isError && !writing ? <Button variant="ghost" size="sm" onClick={() => void refetch()}>{t("common.refresh")}</Button> : null}
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-hidden">
        {isLoading || (writing && !data) || (data?.kind === "binary" && !binaryObjectUrl) ? (
          <PreviewLoading />
        ) : isError && !data ? (
          <PreviewError message={error instanceof Error ? error.message : t("artifact.load_failed") } />
        ) : canEditAsText(target) && data?.kind === "text" && (editing || isDirectTextEdit) ? (
          <TextEditor value={draft} language={textEditorLanguage(target.preview)} onChange={textDraft.change} />
        ) : usesSheetEditor(target) ? (
          <SheetEditor
            name={target.name}
            content={data ?? { kind: "binary", data: new ArrayBuffer(0) }}
            saving={isSaving}
            onSave={saveSpreadsheetContent}
          />
        ) : data ? (
          // 只读渲染收敛到共享注册表（Phase 3c）:Panel B 用自己预计算的 target.preview
          // 选渲染器,把已加载内容 + 工作区来源的展示线索喂进与工作台同一套渲染器。二进制
          // 媒体(图片/PDF/视频)用 blob objectUrl 作 mediaUrl(工作区文件无公网直链)。
          renderArtifactContent(renderKindForPreview(target.preview), toLoadedContent(data), {
            name: target.name,
            markdown: target.preview === "markdown",
            mediaUrl: binaryObjectUrl,
            // 工作区文件才有的服务端来源;slide 据此优先走 soffice→PDF,
            // html 据此解析 <base href>（相对资源 css/js/图片）。
            workspaceSource:
              target.kind === "file" ? { client, workspaceId: serverWorkspaceId, localWorkspaceId: workspaceId, path: target.value, sessionId, updating: writing } : undefined,
          })
        ) : (
          <PreviewUnavailable />
        )}
      </div>
      <AlertDialog
        open={pendingLossySave !== null}
        onOpenChange={(open) => {
          if (!open) setPendingLossySave(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("artifact.lossy_save_title")}</AlertDialogTitle>
            <AlertDialogDescription>{t("artifact.lossy_save_description")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("artifact.lossy_save_cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const payload = pendingLossySave;
                setPendingLossySave(null);
                if (payload) void persistSpreadsheet(payload);
              }}
            >
              {t("artifact.lossy_save_confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

interface TextEditorProps extends React.ComponentProps<typeof ArtifactTextEditor> {
  value: string;
  language: "markdown" | "text";
  onChange: (value: string) => void;
}

function TextEditor({ value, language, onChange, ...props }: TextEditorProps) {
  return (
    <Suspense fallback={<PreviewLoading />}>
      <ArtifactTextEditor value={value} language={language} onChange={onChange} {...props} />
    </Suspense>
  );
}

interface SheetEditorProps extends React.ComponentProps<typeof ArtifactSpreadsheetEditor> {
  
}

function SheetEditor({ className, ...props }: SheetEditorProps) {
  return (
    <Suspense fallback={<PreviewLoading />}>
      <ArtifactSpreadsheetEditor
        className={className}
        {...props}
      />
    </Suspense>
  );
}

