import type { FilePartInput, TextPartInput } from "@opencode-ai/sdk/v2/client";

import type { ComposerAttachment } from "@/app/types";

/**
 * 上传附件的发送策略（MobileWork）。
 *
 * 默认不再把任意文件直接塞给模型（data URL）——那对非多模态模型只是一堆无法
 * 利用的字节。改为：先把文件**落盘到工作区**，再在提示词里给出**实际路径 +
 * mime-type**，引导模型调用工具（read/bash 等）自行读取处理。
 *
 * 例外：当模型本身支持对应模态时，图片/视频仍按原方式直传，让模型直接看图/看视频。
 * 判定按 mime 前缀（image/ video/）配模型能力位（input.image / input.video）。
 *
 * 落盘失败（如远程工作空间不支持 inbox、网络错误）时回退为直传，绝不静默丢文件。
 */

export type ModelInputCaps = {
  /** 模型可直接接收图片输入。 */
  image: boolean;
  /** 模型可直接接收视频输入。 */
  video: boolean;
};

/** opencode Model.capabilities 的最小形状（只取本模块关心的输入模态位）。 */
type ModelLike = {
  capabilities?: {
    attachment?: boolean;
    input?: { image?: boolean; video?: boolean };
  };
};

/**
 * 解析当前模型的输入模态能力。拿不到模型对象（自定义模型、provider 未返回
 * capabilities）时返回全 false —— 保守地走「落盘 + 路径」路线，而非误判直传。
 */
export function resolveModelInputCaps(model: ModelLike | null | undefined): ModelInputCaps {
  const input = model?.capabilities?.input;
  return {
    image: input?.image === true,
    video: input?.video === true,
  };
}

function isImageMime(mime: string) {
  return mime.toLowerCase().startsWith("image/");
}

function isVideoMime(mime: string) {
  return mime.toLowerCase().startsWith("video/");
}

async function fileToDataUrl(file: File, mimeType: string): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`Failed to read attachment: ${file.name}`));
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.readAsDataURL(new Blob([file], { type: mimeType }));
  });
}

/** 直传时对 mime 的归一（沿用旧 attachmentMime 行为：文本类统一成 text/plain）。 */
function inlineMime(attachment: ComposerAttachment): string {
  if (attachment.kind === "image") return attachment.mimeType;
  if (attachment.mimeType === "application/pdf") return attachment.mimeType;
  if (attachment.mimeType === "application/json") return "text/plain";
  if (attachment.mimeType.startsWith("text/")) return "text/plain";
  return attachment.mimeType;
}

async function inlineFilePart(attachment: ComposerAttachment): Promise<FilePartInput> {
  const mime = inlineMime(attachment);
  return {
    type: "file",
    url: await fileToDataUrl(attachment.file, mime),
    filename: attachment.name,
    mime,
  };
}

/**
 * 落盘附件在 user message 里的标记格式（**单一事实来源**）。
 *
 * 生产端把每个落盘文件写成 `[附件文件:<工作区相对路径>]`，前置到消息最前；前端
 * （`message-list` 的用户气泡）据此把标记渲染成「文件胶囊」（只显示文件名，hover 显示
 * 全路径）。中文前缀「附件文件」既对模型自解释、又作为前端识别锚点。改格式只改这里，
 * 前后端从这里取,避免漂移。
 */
const ATTACHMENT_FILE_TOKEN_LABEL = "附件文件";

/** 单个落盘文件的消息标记，如 `[附件文件:.mobilework/inbox/a.xlsx]`。 */
export function formatAttachmentFileToken(path: string): string {
  return `[${ATTACHMENT_FILE_TOKEN_LABEL}:${path}]`;
}

/**
 * 与 opencode Read 工具（v1.16.2 `read.ts` 的 `isBinaryFile`）的扩展名黑名单保持一致。
 * 这些扩展名的文件若按 `text/plain` file part 发送，server 会在进入 agent 循环前抢先用
 * Read 内联读取并报「Cannot read binary file」；必须改走「附件文件」文本标记路线，
 * 让模型自行用工具/skill（如 powerpoint-pptx）处理。
 */
const BINARY_FILE_EXTENSIONS = new Set([
  ".zip", ".tar", ".gz", ".exe", ".dll", ".so", ".class", ".jar", ".war", ".7z",
  ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".odt", ".ods", ".odp",
  ".bin", ".dat", ".obj", ".o", ".a", ".lib", ".wasm", ".pyc", ".pyo",
]);

/** 路径（含工作区相对路径）是否指向 server Read 会拒绝内联的二进制文件。 */
export function isBinaryFilePath(path: string): boolean {
  const match = /\.[^./\\]+$/.exec(path);
  return match ? BINARY_FILE_EXTENSIONS.has(match[0].toLowerCase()) : false;
}

/**
 * Office 二进制文件扩展名（BINARY_FILE_EXTENSIONS 的子集）。
 * 这些文件需要引导模型使用专用 skill（xlsx/docx/powerpoint-pptx）而非通用 read 工具。
 */
const OFFICE_BINARY_EXTENSIONS = new Set([
  ".xlsx", ".xls", ".xlsm", ".xlsb",
  ".docx", ".doc", ".docm",
  ".pptx", ".ppt", ".pptm",
  ".odt", ".ods", ".odp",
]);

/**
 * 路径是否指向 Office 二进制文件（Excel/Word/PPT/OpenDocument）。
 * 复用与 `isBinaryFilePath` 相同的扩展名提取正则，保持单一事实源。
 */
export function isOfficeBinaryPath(path: string): boolean {
  const match = /\.[^./\\]+$/.exec(path);
  return match ? OFFICE_BINARY_EXTENSIONS.has(match[0].toLowerCase()) : false;
}

/**
 * 落盘附件的读取指示（含 Office 二进制引导），随本条消息的附件标记一起进 user parts。
 *
 * 历史上它经 buildAttachmentSystemPrompt 进 per-message system；但「本条消息有无附件」
 * 是消息态开关，夹在 system 串中段会让其后所有段（含引擎侧三段长静态插件注入文本）
 * 的 KV 缓存前缀随附件有无而抖动。移入 user parts 后 system 串逐轮恒定，且 user 区
 * 离消息流更近，指示的 recency 不降。
 *
 * 固定围栏供用户气泡渲染剥离（stripAttachmentPolicyBlock），与
 * stripSessionLanguageUserPromptPrefix 同款做法，避免指令文本暴露在用户气泡里。
 */
const ATTACHMENT_POLICY_START = "<mobilework-attachment-policy>";
const ATTACHMENT_POLICY_END = "</mobilework-attachment-policy>";

const ATTACHMENT_READ_GUIDANCE = [
  "本条消息附带了用户上传的文件（见消息中以「附件文件」标注的路径）。",
  "这些路径相对于你当前的工作目录，可能以上级目录开头（如 `../`），请原样传给读取工具：" +
    "不要省略开头的 `../`，也不要自行拼成绝对路径。",
  "需要处理这些文件时，请使用工具（读取文件、运行命令等）实际读取其内容后再作答，禁止凭空假设文件内容。",
].join("\n");

/**
 * Office 二进制文件读取引导。这些文件是二进制格式，通用 read 工具无法正确解析；
 * 引导模型使用 Python 库或专用 skill 来读取，skill 可能未安装时也能降级到 Python。
 *
 * skill 来源（presets/skills/<name>/SKILL.md，需用户在技能市场手动安装）：
 * - .xlsx / .xls → xlsx
 * - .docx / .doc → docx
 * - .pptx / .ppt → powerpoint-pptx
 * - .odt / .ods / .odp → 暂无专用 skill，用 python 库
 */
const OFFICE_FILE_SKILL_GUIDANCE = [
  "",
  "⚠️ 重要提示：Excel（.xlsx/.xls）、Word（.docx/.doc）、PPT（.pptx/.ppt）等",
  "Office 文件是二进制格式，通用文件读取工具（read）无法正确解析其内容。",
  "请使用以下方式来读取和处理这些文件（按优先级）：",
  "  1. 如果可用，优先使用对应的专用技能（xlsx / docx / powerpoint-pptx）；",
  "  2. 否则使用 Python 库：Excel→openpyxl 或 pandas，Word→python-docx，PPT→python-pptx。",
  "不要直接使用 read 工具读取二进制 Office 文件。",
].join("\n");

/**
 * 本条消息的附件读取指示（带围栏）。附件包含 Office 二进制文件时追加专用技能引导。
 * 文件标记本身固定为中文（`[附件文件:…]`），故指示语不随 UI 语言切换。
 */
export function buildAttachmentPolicyText(attachmentPaths: string[]): string {
  const guidance = attachmentPaths.some((p) => isOfficeBinaryPath(p))
    ? ATTACHMENT_READ_GUIDANCE + OFFICE_FILE_SKILL_GUIDANCE
    : ATTACHMENT_READ_GUIDANCE;
  return `${ATTACHMENT_POLICY_START}\n${guidance}\n${ATTACHMENT_POLICY_END}`;
}

/** 从用户消息文本中剥离附件策略围栏段（含其后一个换行），供气泡渲染使用。 */
export function stripAttachmentPolicyBlock(text: string): string {
  const pattern = new RegExp(
    `${ATTACHMENT_POLICY_START}[\\s\\S]*?${ATTACHMENT_POLICY_END}\\n?`,
  );
  return text.replace(pattern, "");
}

/**
 * 文件标记的正则源（无内层捕获组），供前端拼接「切分正则」的一个 alternation 分支用。
 * 前缀无正则元字符，直接由 label 派生。
 */
export const ATTACHMENT_FILE_TOKEN_SOURCE = `\\[${ATTACHMENT_FILE_TOKEN_LABEL}:[^\\]]+\\]`;

/**
 * 剥离用户消息文本里所有「给模型的机器文案」，得到用户视角的可读副本。
 *
 * 覆盖两类发送期注入、不应再暴露给用户的内容：
 *   1. `[附件文件:path]` 落盘文件标记（已渲染成文件胶囊，见 UserFileCard）；
 *   2. `<mobilework-attachment-policy>…</…>` 读取指示（仅模型需要，气泡渲染本就会剥）。
 *
 * 气泡渲染（UserMessage）、单条/整组复制（CopyMessageButton）等复制管道必须共用
 * 本函数，避免清洗口径漂移——历史上复制管道漏调
 * stripAttachmentPolicyBlock，导致 policy 段被复制进剪贴板、粘回输入框当正文发出去。
 *
 * 注意：本函数不处理技能 Load 行（`Load [skill x]…`）与历史语言策略前缀
 * （`<mobilework-language-policy>`），二者各有专属展示/剥离逻辑。
 */
export function stripUserMessageMachineText(text: string): string {
  const tokenPattern = new RegExp(
    `\\[${ATTACHMENT_FILE_TOKEN_LABEL}:[^\\]]+\\]\\n?`,
    "g",
  );
  return stripAttachmentPolicyBlock(text.replace(tokenPattern, "")).trimStart();
}

/** 若整个片段恰好是一个文件标记，返回其中的路径，否则返回 null。 */
export function attachmentFileTokenPath(segment: string): string | null {
  const match = segment.match(new RegExp(`^\\[${ATTACHMENT_FILE_TOKEN_LABEL}:([^\\]]+)\\]$`));
  return match?.[1] ?? null;
}

/** 提取一段文本里所有文件标记的路径（供会话文件派生等消费方使用）。 */
export function extractAttachmentFilePaths(text: string): string[] {
  const pattern = new RegExp(`\\[${ATTACHMENT_FILE_TOKEN_LABEL}:([^\\]]+)\\]`, "g");
  const paths: string[] = [];
  for (const match of text.matchAll(pattern)) {
    if (match[1]) paths.push(match[1]);
  }
  return paths;
}

/** 文件胶囊的展示文案：路径 basename。 */
export function attachmentFileName(path: string): string {
  const normalized = path.replace(/\\/g, "/").replace(/\/+$/, "");
  const segments = normalized.split("/").filter(Boolean);
  return segments[segments.length - 1] ?? path;
}

export type AttachmentUploader = (file: File) => Promise<string | null>;

export type BuildAttachmentPartsInput = {
  attachments: ComposerAttachment[];
  /** 当前模型的输入模态能力（决定图片/视频是否直传）。 */
  caps: ModelInputCaps;
  /**
   * 把文件落盘到工作区并返回**工作区相对路径**；失败返回 null（调用方据此回退直传）。
   * 通常封装 openworkServerClient.uploadInbox(workspaceId, file)。
   */
  uploadFile: AttachmentUploader;
};

export type BuiltAttachmentParts = {
  /**
   * 落盘文件的「文件标记 + 读取指示（围栏段）」文本 part
   *（`[附件文件:p1][附件文件:p2]…\n<mobilework-attachment-policy>…</…>\n`），需由调用方
   * **前置到消息最前**；无落盘文件时为 null。前端据标记渲染成文件胶囊，并经
   * stripAttachmentPolicyBlock 剥离读取指示，两者都不暴露在用户气泡里。
   */
  leadingText: TextPartInput | null;
  /** 直传的 file parts（图片/视频，按模型能力）。位置保持在用户正文之后，行为不变。 */
  fileParts: FilePartInput[];
  /** 落盘文件数量。 */
  routedFileCount: number;
  /** 实际落盘成功的文件路径列表（工作区相对路径，如 .mobilework/inbox/a.xlsx）。 */
  routedPaths: string[];
};

/**
 * 把一组附件转换为发送给模型的 parts。
 *
 * - 图片 + 模型支持图片 → 直传；视频 + 模型支持视频 → 直传（进 `fileParts`）。
 * - 其余（含模型不支持的图片/视频、所有普通文件）→ 落盘，只收集路径。落盘失败的单个
 *   文件回退直传。
 *
 * 落盘文件**不**附 file part（file part 会让 server 读取文件内容注入消息，正是本改造要
 * 避免的；且 inbox 相对路径拼 file:// 也会被 server 读坏）——改为把路径写进 `leadingText`
 * 的「文件标记」里，由调用方前置到消息最前，让模型自己调工具读取。
 */
export async function buildAttachmentParts(
  input: BuildAttachmentPartsInput,
): Promise<BuiltAttachmentParts> {
  const { attachments, caps, uploadFile } = input;
  if (attachments.length === 0) return { leadingText: null, fileParts: [], routedFileCount: 0, routedPaths: [] };

  // 逐附件并行处理（此前 for 循环串行 await，多附件时上传/读盘时间线性累加）。
  // Promise.all + map 保序：fileParts 与 routedPaths 的顺序与 attachments 一致。
  const results = await Promise.all(attachments.map(async (attachment) => {
    const mime = attachment.mimeType || "application/octet-stream";
    const directVisionAllowed =
      (isImageMime(mime) && caps.image) || (isVideoMime(mime) && caps.video);

    if (directVisionAllowed) {
      return { part: await inlineFilePart(attachment), savedPath: null as string | null };
    }

    // 落盘拿路径；失败则回退直传，绝不丢文件。
    let savedPath: string | null = null;
    try {
      savedPath = await uploadFile(attachment.file);
    } catch {
      savedPath = null;
    }

    if (!savedPath) {
      return { part: await inlineFilePart(attachment), savedPath: null as string | null };
    }

    return { part: null as FilePartInput | null, savedPath };
  }));

  const fileParts = results.flatMap((result) => (result.part ? [result.part] : []));
  const routedPaths = results.flatMap((result) => (result.savedPath ? [result.savedPath] : []));

  const leadingText: TextPartInput | null =
    routedPaths.length > 0
      ? {
          type: "text",
          text: `${routedPaths.map(formatAttachmentFileToken).join("")}\n${buildAttachmentPolicyText(routedPaths)}\n`,
        }
      : null;

  return { leadingText, fileParts, routedFileCount: routedPaths.length, routedPaths };
}
