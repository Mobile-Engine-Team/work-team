import { t } from "@/i18n";
import { toast } from "@/components/ui/sonner";
import { isElectronRuntime } from "@/app/utils";
import { MOBILEWORK_REL_PATH_PREFIX } from "@openwork/mobilework-paths/constants";
import {
  revealDesktopItemInDir,
  saveDesktopFileBytes,
  showDesktopSaveFileDialog,
} from "@/app/lib/desktop";
import type { OpenworkServerClient } from "@/app/lib/openwork-server";
import {
  getComposerDraft,
  getComposerMentions,
  useComposerStateStore,
} from "@/react-app/domains/session/surface/composer-state-store";
import { encodeComposerMentionValue } from "@/react-app/domains/session/surface/composer/mention-encoding";
import type { OpenTarget } from "./open-target";
import { matchPathByCandidates } from "./open-target";
import { loadArtifactContent } from "./artifact-content";
import { resolveWorkspaceFileAbsolutePath } from "./workspace-file-path";

/**
 * 产物右键菜单的共享动作层（单一权威来源）。
 *
 * 消息列表（ResultFileRow，经 MessageListProvider 桥接）与工作台
 * （FilesPickerDropdown / OpenFileTabs）两处菜单的四项操作都收敛到这里：
 * 「打开」由各宿主复用既有预览通道（onOpenTarget / openWorkbenchFilePreview），
 * 其余三项（在文件夹中显示、另存为、添加到对话框）在这里实现一次、两处消费。
 *
 * 行为守则：绝对路径一律经服务端解析（FILE-27）；另存为文件名用展示名、
 * 取数走统一原语 loadArtifactContent（FILE-28）；菜单不含删除入口（FILE-15）。
 */

/** 「另存为」的取数来源：远端直链或工作区相对路径。 */
export type ArtifactSaveInput =
  | { kind: "url"; url: string; name: string }
  | { kind: "file"; path: string; name: string };

/**
 * 右键菜单四项的可用性（纯函数，供单测锁定置灰口径）。
 *
 * 能力位由宿主折算：消息列表把 MessageListProvider 桥是否注入（session-surface
 * 场景按运行环境提供）折算成 canReveal/canSaveAs/canQuote；工作台把
 * 桌面运行时 + 本地工作区折算进 canReveal。「打开」跟随预览通道的既有判定。
 */
export function deriveArtifactMenuState(input: {
  kind: "file" | "url";
  /** 该产物当前能否进预览（工作台已核验，或直链可预览）。 */
  canPreview: boolean;
  /** 「打开所在文件夹」能力：桌面运行时 + 本地工作区 + 服务端可解析路径。 */
  canReveal: boolean;
  /** 「另存为」能力：可取字节（直链或工作区文件）。 */
  canSaveAs: boolean;
  /** 「添加到对话框」能力。 */
  canQuote: boolean;
}): {
  open: boolean;
  reveal: boolean;
  saveAs: boolean;
  quote: boolean;
} {
  return {
    open: input.canPreview,
    // 远端工作区没有本机路径，Web 端没有文件管理器（FILE-27）。
    reveal: input.kind === "file" && input.canReveal,
    saveAs: input.canSaveAs,
    quote: input.canQuote,
  };
}

export function canRevealArtifact(env: {
  desktop: boolean;
  remoteWorkspace: boolean;
}): boolean {
  return env.desktop && !env.remoteWorkspace;
}

/**
 * 「打开所在文件夹」：服务端解析绝对路径（FILE-27，界面不拼路径）后交给桌面壳
 * 打开并高亮选中。失败（文件已被移动/删除、解析失败）统一 toast 提示。
 */
export async function revealArtifactInFolder(deps: {
  client: OpenworkServerClient;
  workspaceId: string;
  sessionId: string;
  path: string;
  /** 远端工作区没有本机路径，调用方传入以统一置灰口径。 */
  remoteWorkspace: boolean;
}): Promise<void> {
  if (!canRevealArtifact({ desktop: isElectronRuntime(), remoteWorkspace: deps.remoteWorkspace })) return;
  try {
    const absolutePath = await resolveWorkspaceFileAbsolutePath(
      deps.client,
      deps.workspaceId,
      deps.path,
      deps.sessionId,
    );
    await revealDesktopItemInDir(absolutePath);
  } catch (error) {
    toast.error(t("workbench.reveal_in_folder_failed"), {
      description: error instanceof Error ? error.message : String(error),
    });
  }
}

function fileExtensionOf(name: string): string {
  const index = name.lastIndexOf(".");
  return index > 0 ? name.slice(index + 1).toLowerCase() : "";
}

/**
 * 是否为本机绝对路径（Windows 盘符 / UNC / POSIX 根）。与服务端
 * resolveRequestedWorkspaceFile 的 isAbsolute 分支同口径：这类路径不可能是引擎
 * file.list 的工作区相对列表项，列表匹配未命中时改走服务端授权核验。
 */
function isAbsoluteArtifactPath(value: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(value) || value.startsWith("/") || value.startsWith("\\\\");
}

/**
 * 「另存为」落盘失败的可读原因：主进程 reason 带诊断后缀（如
 * `invalid_input:Object`、`permission_denied:EACCES`、`write_failed:unknown:…`），
 * 按前缀映射为本地化文案，并把原始 reason 透出到括号里供排障。
 */
export function describeSaveFailureReason(reason: string): string {
  const prefix = reason.split(":", 1)[0] ?? reason;
  const key = prefix === "invalid_input"
    ? "artifact.context_save_as_invalid"
    : prefix === "permission_denied" || prefix === "not_granted"
      ? "artifact.context_save_as_permission_denied"
      : prefix === "write_failed"
        ? "artifact.context_save_as_write_failed"
        : "artifact.context_save_as_failed";
  return `${t(key)}（${reason}）`;
}

async function downloadViaAnchor(name: string, buffer: ArrayBuffer, contentType: string | null): Promise<void> {
  const url = URL.createObjectURL(new Blob([buffer], { type: contentType ?? "application/octet-stream" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * 「另存为」：桌面端先弹系统保存对话框（取消则静默中止），再按统一取数原语
 * 取回字节，经 IPC 落盘到用户选定路径；Web 端退化为浏览器下载（Blob 锚点，
 * 保存到默认下载目录）。文件名用展示名（FILE-28）。
 */
export async function saveArtifactAs(deps: {
  client: OpenworkServerClient;
  workspaceId: string;
  sessionId: string;
  input: ArtifactSaveInput;
}): Promise<void> {
  const { input } = deps;
  const source =
    input.kind === "url"
      ? ({ kind: "url", url: input.url } as const)
      : ({
          kind: "workspace",
          client: deps.client,
          workspaceId: deps.workspaceId,
          path: input.path,
          sessionId: deps.sessionId,
        } as const);

  try {
    if (isElectronRuntime()) {
      const ext = fileExtensionOf(input.name);
      const outputPath = await showDesktopSaveFileDialog({
        title: t("artifact.context_save_as"),
        defaultPath: input.name,
        filters: ext ? [{ name: ext.toUpperCase(), extensions: [ext] }] : undefined,
      });
      // 用户取消保存对话框：静默中止，不算错误。
      if (!outputPath) return;

      const content = await loadArtifactContent(source, "binary");
      // 显式以 Uint8Array 视图过桥（同一 buffer 零拷贝），避开部分 Electron
      // 序列化路径对裸 ArrayBuffer 的兼容性问题。
      const result = await saveDesktopFileBytes(outputPath, new Uint8Array(content.data));
      if (!result.ok) throw new Error(describeSaveFailureReason(result.reason));
      toast.success(t("artifact.context_save_as_success"));
      return;
    }

    const content = await loadArtifactContent(source, "binary");
    await downloadViaAnchor(input.name, content.data, content.contentType);
  } catch (error) {
    toast.error(t("artifact.context_save_as_failed"), {
      description: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * 「添加到对话框」文件分支：以 @mention 形式插入当前会话输入框（与文件卡片
 * 「引用」按钮、键入 @ 选文件的行为一致）。若草稿末尾已有半截 @abc 则替换，
 * 否则追尾新加。
 */
export function quoteFileToComposer(sessionId: string, filePath: string): void {
  const store = useComposerStateStore.getState();
  const currentDraft = getComposerDraft(store, sessionId);
  const currentMentions = getComposerMentions(store, sessionId);
  const encoded = encodeComposerMentionValue(filePath);

  const nextDraft = /@[^\s@]*$/.test(currentDraft)
    ? currentDraft.replace(/@[^\s@]*$/, `@${encoded} `)
    : `${currentDraft}${currentDraft ? " " : ""}@${encoded} `;
  store.setDraft(sessionId, nextDraft);
  store.setMentions(sessionId, { ...currentMentions, [filePath]: "file" });
  window.dispatchEvent(new Event("openwork:focusPrompt"));
}

/**
 * 「添加到对话框」：文件走 @mention（quoteFileToComposer）；URL 直链以裸链接
 * 文本追加。插入后聚焦输入框。
 */
export function quoteArtifactToComposer(
  sessionId: string,
  target: Pick<OpenTarget, "kind" | "value">,
): void {
  if (target.kind === "url") {
    const store = useComposerStateStore.getState();
    const currentDraft = getComposerDraft(store, sessionId);
    const nextDraft = `${currentDraft}${currentDraft ? " " : ""}${target.value} `;
    store.setDraft(sessionId, nextDraft);
    window.dispatchEvent(new Event("openwork:focusPrompt"));
    return;
  }
  quoteFileToComposer(sessionId, target.value);
}

/**
 * 「添加到对话框」的引用值同源：产物行无论是否命中服务端归一目标（localTarget），
 * 产物路径都可能是裸文件名刮取形态（缺会话目录前缀）或 agent 上报的绝对路径——
 * 直接以 @mention 插入要等**发送后**才以 sessionFailed(File not found) 暴雷。
 * 改为复用 @ 引用的同一数据源（引擎 file.list 的工作区相对路径全量列表；调用方
 * 传入 searchFiles 以复用其 30s 缓存）做口径匹配：命中 → 插入列表形态路径（与
 * 输入框 @ 引入同形态，发送拼工作区根必中、气泡渲染同款文件卡）。
 *
 * 工作区外的绝对路径（source 模式交付，如用户指定的桌面输出目录）永远不在引擎
 * file.list 里，列表匹配必然失败——改为经服务端 resolve-path（FILE-7 的同一套
 * 授权：路径须为当前任务成功登记的 source 交付路径，且文件存在）核验后引用原始
 * 绝对路径；发送链路 draftToParts 对 `X:\` 绝对路径原样透传，引擎按本机路径读取。
 * 未命中列表且核验失败（未登记/已删除/相对路径）→ toast 且不插入。
 * `.mobilework/` 落盘标记由发送链路特判（draftToParts），免匹配直接引用。
 */
export async function quoteArtifactFileMatched(deps: {
  searchFiles: (query: string) => Promise<string[]>;
  sessionId: string;
  path: string;
  /** 绝对路径核验通道（服务端 resolve-path）。缺省/为 null 时绝对路径一律拒绝。 */
  client?: OpenworkServerClient | null;
  workspaceId?: string;
}): Promise<boolean> {
  const raw = deps.path.trim();
  if (!raw) return false;
  if (raw.replace(/\\/g, "/").startsWith(MOBILEWORK_REL_PATH_PREFIX)) {
    quoteFileToComposer(deps.sessionId, raw);
    return true;
  }

  const quoteAbsolutePath = async (): Promise<boolean> => {
    if (!deps.client || !deps.workspaceId) {
      toast.error(t("artifact.quote_match_failed"));
      return false;
    }
    try {
      // resolve-path 对工作区内路径也能解析，但工作区内路径已被上面的列表匹配
      // 以列表形态插入（与 @ 引用同形态）；这里只兜列表里不存在的绝对路径。
      await resolveWorkspaceFileAbsolutePath(deps.client, deps.workspaceId, raw, deps.sessionId);
    } catch (error) {
      toast.error(t("artifact.quote_match_failed"), {
        description: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
    quoteFileToComposer(deps.sessionId, raw);
    return true;
  };

  try {
    const candidates = await deps.searchFiles("");
    const matched = matchPathByCandidates(raw, candidates, (candidate) => candidate);
    if (!matched) {
      if (isAbsoluteArtifactPath(raw)) return await quoteAbsolutePath();
      toast.error(t("artifact.quote_match_failed"));
      return false;
    }
    quoteFileToComposer(deps.sessionId, matched);
    return true;
  } catch (error) {
    // 列表查询失败（引擎不可达等）时绝对路径仍可走服务端授权核验兜底。
    if (isAbsoluteArtifactPath(raw)) return await quoteAbsolutePath();
    toast.error(t("artifact.quote_match_failed"), {
      description: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}
