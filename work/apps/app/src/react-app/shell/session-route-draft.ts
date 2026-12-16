import type { AgentPartInput, FilePartInput, TextPartInput } from "@opencode-ai/sdk/v2/client";
import type { ComposerAttachment, ComposerDraft } from "@/app/types";
import type { OpenworkServerClient } from "@/app/lib/openwork-server";
import type { OpenworkServerInfo } from "@/app/lib/desktop";
import type { AgentTone } from "@/react-app/kernel/local-provider";
import { MOBILEWORK_REL_PATH_PREFIX } from "@openwork/mobilework-paths/constants";
import { buildOpenworkEnvRuntimeKey } from "@/app/lib/openwork-env-runtime";
import { buildOpenworkEnvSystemContext } from "@/react-app/domains/session/sync/env-context";
import {
  buildSessionLanguageSystemPrompt,
  mergeSystemPrompts,
} from "@/react-app/domains/session/sync/language-system-prompt";
import { buildOutputChunkingSystemPrompt } from "@/react-app/domains/session/sync/output-chunking-system-prompt";
import { buildWorkspaceContextSystemPrompt } from "@/react-app/domains/session/sync/workspace-context-prompt";
import { buildPersonalizationSystemPrompt } from "@/react-app/domains/settings/mobilework/personalization-system-prompt";
import { firstLineLocalFileParts, toFileUrl } from "@/react-app/domains/session/sync/prompt-file-parts";
import {
  buildAttachmentParts,
  formatAttachmentFileToken,
  isBinaryFilePath,
  type AttachmentUploader,
  type ModelInputCaps,
} from "@/react-app/domains/session/sync/prompt-attachment-parts";
import { skillPromptRequestText } from "@/react-app/domains/shared/skill-display-names";
import {
  buildKnowledgeReferenceSystemPrompt,
  resolveKnowledgeReferenceTargets,
} from "@/react-app/domains/knowledge/knowledge-reference-prompt";
import { retrieveLingxiWithReauth } from "@/react-app/domains/knowledge/lingxi-auth-gate";
import { buildLingxiReferenceSystemPrompt } from "@/react-app/domains/knowledge/lingxi-reference-prompt";
import { splitKnowledgeIds, type LingxiSlice } from "@/react-app/domains/knowledge/lingxi-types";

// session-route 的发送载荷构建簇:draft → prompt parts(附件直传/落盘标记/
// data URL 回退)与发送用 system prompt 组装。从 session-route.tsx 逐字搬出
// (零行为变化);fileToDataUrl / attachmentMime 仅被 draftToParts 使用,保持模块私有。
/** Extract image attachments from a composer draft as Seedance reference inputs. */
export function seedanceImagesFromDraft(draft: ComposerDraft): Array<{ name: string; file: File }> {
  return draft.attachments
    .filter((a) => a.kind === "image" && a.file)
    .map((a) => ({ name: a.name, file: a.file }));
}
async function fileToDataUrl(file: File, mimeType: string) {
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`Failed to read attachment: ${file.name}`));
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.readAsDataURL(new Blob([file], { type: mimeType }));
  });
}
function attachmentMime(attachment: ComposerAttachment) {
  if (attachment.kind === "image") return attachment.mimeType;
  if (attachment.mimeType === "application/pdf") return attachment.mimeType;
  if (attachment.mimeType === "application/json") return "text/plain";
  if (attachment.mimeType.startsWith("text/")) return "text/plain";
  return attachment.mimeType;
}
export async function draftToParts(
  draft: ComposerDraft,
  workspaceRoot: string,
  options?: {
    /**
     * 附件发送策略。提供时：图片/视频按模型能力直传，其余文件落盘后以「路径+mime」
     * 提示模型用工具处理（见 buildAttachmentParts）。缺省时回退为旧的全量 data URL 直传。
     */
    attachment?: { caps: ModelInputCaps; uploadFile: AttachmentUploader };
    /** 禁用技能不得再写成 Load 指令；缺省不过滤（测试/无账号上下文）。 */
    skillInvocable?: (skillId: string) => boolean;
  },
) {
  const parts: Array<TextPartInput | FilePartInput | AgentPartInput> = [];
  const root = workspaceRoot.trim();

  const toAbsolutePath = (path: string) => {
    const trimmed = path.trim();
    if (!trimmed) return "";
    if (trimmed.startsWith("/")) return trimmed;
    if (/^[a-zA-Z]:\\/.test(trimmed)) return trimmed;
    if (!root) return "";
    return `${root}/${trimmed}`.replace(/\/\/+/g, "/");
  };

  const filenameFromPath = (path: string) => {
    const normalized = path.replace(/\\/g, "/");
    const segments = normalized.split("/").filter(Boolean);
    return segments[segments.length - 1] ?? "file";
  };

  for (const part of draft.parts) {
    if (part.type === "text") {
      parts.push({ type: "text", text: part.text });
      continue;
    }
    if (part.type === "paste") {
      parts.push({ type: "text", text: part.text });
      continue;
    }
    if (part.type === "agent") {
      parts.push({ type: "agent", name: part.name });
      continue;
    }
    if (part.type === "skill") {
      if (options?.skillInvocable && !options.skillInvocable(part.name)) continue;
      parts.push({ type: "text", text: skillPromptRequestText(part.name) });
      continue;
    }
    if (part.type === "file") {
      // inbox 路径（`.mobilework/…`）是相对模型 CWD 而非 workspace root，
      // 若拼 workspace root 会得到错误绝对路径。转为「附件文件」文本引用，
      // 与首次上传落盘标记格式一致，模型在自身 CWD 下解析，不会 File not found。
      // 二进制文件（pptx/docx 等，见 isBinaryFilePath）同样走文本标记：
      // server 对 text/plain file part 会抢先用 Read 内联并报 Cannot read binary file，
      // 改为让模型自行用工具/skill 读取。
      if (part.path.startsWith(MOBILEWORK_REL_PATH_PREFIX) || isBinaryFilePath(part.path)) {
        parts.push({ type: "text", text: formatAttachmentFileToken(part.path) });
      } else {
        const absolute = toAbsolutePath(part.path);
        if (!absolute) continue;
        parts.push({
          type: "file",
          mime: "text/plain",
          // 统一走 toFileUrl：Windows 反斜杠/盘符与中文文件名在此规范化。
          url: toFileUrl(absolute),
          filename: filenameFromPath(part.path),
        });
      }
    }
  }

  parts.push(...firstLineLocalFileParts(draft.resolvedText ?? draft.text, root));

  let uploadedFileCount = 0;
  let routedPaths: string[] = [];

  if (options?.attachment) {
    const built = await buildAttachmentParts({
      attachments: draft.attachments,
      caps: options.attachment.caps,
      uploadFile: options.attachment.uploadFile,
    });
    uploadedFileCount = built.routedFileCount;
    routedPaths = built.routedPaths;
    // 直传的图片/视频保持在用户正文之后（行为不变）；落盘文件的「文件标记 + 读取指示」
    // 文本前置到消息最前，供前端渲染文件胶囊（读取指示经围栏段剥离，不进气泡）。
    parts.push(...built.fileParts);
    if (built.leadingText) parts.unshift(built.leadingText);
  } else {
    // Fallback (no attachment strategy supplied): legacy inline data-URL upload.
    parts.push(
      ...(await Promise.all(
        draft.attachments.map(async (attachment) => {
          const mime = attachmentMime(attachment);
          return {
            type: "file" as const,
            url: await fileToDataUrl(attachment.file, mime),
            filename: attachment.name,
            mime,
          };
        }),
      )),
    );
  }

  return { parts, uploadedFileCount, routedPaths };
}
/**
 * 统一构建一次发送所用的 system prompt:语言约束 + 输出分块约束 + 环境上下文 +
 * 工作区目录语义 + 个性化偏好。
 * 两条发送路径(新建会话首发 / 已有会话续发)共用此构建器,避免各自拼装时逐渐漂移
 * (顺序、缺项、trading 团队并发上限等)。在专家/主智能体准备完成后调用,
 * 以便按最终的 agentForSend 决定是否附加 trading 并发上限,并取到最新环境上下文。
 *
 * 段落顺序按可变性排列(固定静态 → 半静态),保证逐轮字节一致、最大化 KV 缓存命中:
 * 上游 opencode 把 per-message system 并入 system 数组中段(插件静态长文在其尾部),
 * 本串任何轮间抖动都会使其后全部前缀缓存失效。语言约束与输出分块约束是恒定文本
 * (前者 locale 不变时),放最前锚定前缀;个性化是用户最可能改的配置,放末尾。
 * 附件读取指示属消息态开关,不进 system——随附件标记进 user parts
 * (见 prompt-attachment-parts.ts)。
 */
export async function buildSendSystemPrompt(params: {
  client: OpenworkServerClient | null;
  hostInfo: OpenworkServerInfo | null;
  sessionId: string;
  /** 工作区根目录（界面上的「工作空间目录」）；与引擎 CWD（会话时间子目录）可能不同。 */
  workspaceRoot?: string;
  agentForSend: string | null;
  prefs: { agentTone: AgentTone; customInstruction: string; tradingConcurrencyCap: number };
  /** 当前会话选中的知识库 id 集合；为空时不注入知识库引用提示。 */
  selectedKnowledgeBaseIds?: string[];
  /** 本轮用户提问；选中灵犀知识库时用于检索。缺省不调灵犀。 */
  promptText?: string;
}): Promise<string> {
  const envRuntimeKey = buildOpenworkEnvRuntimeKey({
    baseUrl: params.client?.baseUrl ?? null,
    pid: params.hostInfo?.pid ?? null,
    port: params.hostInfo?.port ?? null,
  });
  const envSystemContext = await buildOpenworkEnvSystemContext(params.client, {
    // 环境变量是账号级（server 维度），缓存键不含 sessionId——新会话首条也命中；
    // 设置页保存/删除变量时已调 clearOpenworkEnvSystemContextCache 即时失效。
    runtimeKey: envRuntimeKey,
  });
  // 知识库引用：本地 id 解析为 wiki 引用目标（拉取失败 fail-open，不阻塞发送）；
  // 灵犀 id（lx: 前缀）按本轮提问经主进程 MCP 检索，切片注入 system 由当前模型润色。
  // 灵犀切片随提问变化，放在最末段，不影响前面半静态段的前缀缓存。
  const { localIds, lingxiIds } = splitKnowledgeIds(params.selectedKnowledgeBaseIds ?? []);
  const promptText = params.promptText?.trim() ?? "";
  const shouldRetrieveLingxi = lingxiIds.length > 0 && promptText.length > 0;
  const [knowledgeReferenceTargets, lingxiRetrieval] = await Promise.all([
    localIds.length > 0
      ? resolveKnowledgeReferenceTargets(localIds).catch(() => null)
      : Promise.resolve(null),
    shouldRetrieveLingxi
      ? retrieveLingxiWithReauth({ content: promptText, knowledgeBaseIds: lingxiIds })
      : Promise.resolve(null),
  ]);
  const knowledgeRefPrompt = buildKnowledgeReferenceSystemPrompt(knowledgeReferenceTargets);
  const lingxiSlices: LingxiSlice[] | null = lingxiRetrieval?.ok ? lingxiRetrieval.slices : null;
  // 灵犀失败不阻塞发送，但如实注入「检索失败」让模型告知用户，而不是当作无结果。
  const hasLingxiRetrievalFailed = lingxiRetrieval !== null && !lingxiRetrieval.ok;
  if (lingxiRetrieval && !lingxiRetrieval.ok) {
    console.warn("[lingxi] 检索失败", { sessionId: params.sessionId, code: lingxiRetrieval.error.code });
  }
  const lingxiRefPrompt = shouldRetrieveLingxi
    ? buildLingxiReferenceSystemPrompt(lingxiSlices, {
        isLingxiOnly: localIds.length === 0,
        hasRetrievalFailed: hasLingxiRetrievalFailed,
      })
    : null;

  return mergeSystemPrompts(
    buildSessionLanguageSystemPrompt(),
    buildOutputChunkingSystemPrompt(),
    envSystemContext,
    buildWorkspaceContextSystemPrompt(params.workspaceRoot),
    buildPersonalizationSystemPrompt({
      agentTone: params.prefs.agentTone,
      customInstruction: params.prefs.customInstruction,
      ...(params.agentForSend === "trading-team-lead"
        ? { tradingConcurrencyCap: params.prefs.tradingConcurrencyCap }
        : {}),
    }),
    knowledgeRefPrompt,
    lingxiRefPrompt,
  );
}
