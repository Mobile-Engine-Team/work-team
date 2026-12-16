import type { UIMessage } from "ai";

import { normalizeFileUri } from "../sync/prompt-file-parts";
import { spreadsheetFamilyForPath } from "./spreadsheet-family";

type OpenTargetKind = "url" | "file";
export type OpenTargetPreview = "browser" | "markdown" | "sheet" | "slides" | "document" | "image" | "video" | "pdf" | "html" | "text" | "mindmap" | "external";

export interface TextData {
  kind: "text";
  data: string;
}

export interface BinaryData {
  kind: "binary";
  data: ArrayBuffer;
}

export type Data = TextData | BinaryData;

export type OpenTarget = {
  id: string;
  kind: OpenTargetKind;
  value: string;
  name: string;
  preview: OpenTargetPreview;
  confidence: number;
  reason: string;
  exists?: boolean;
  size?: number;
  updatedAt?: number;
};

const WORKSPACES_PREFIX_PATTERN = /^workspaces\/[^/]+\//i;
const WORKSPACE_ID_PREFIX_PATTERN = /^workspace\/(?:ws_[^/]+|\d+|[0-9a-f-]{6,})\//i;

const FILE_PATTERN = /(?:^|[\s"'`([{])((?:\.{1,2}[/\\]|~[/\\]|[/\\])?[\w.\-]+(?:[/\\][\w.\-]+)+\.[a-z][a-z0-9]{0,9}|[\w.\-]+\.[a-z][a-z0-9]{0,9})/gi;
const URL_PATTERN = /https?:\/\/[^\s)\]}>"'`]+/gi;
const SOCKET_PATTERN = /(?:ws|wss):\/\/[^\s)\]}>"'`]+/gi;
const ARTIFACT_FILE_PREVIEWS = new Set<OpenTargetPreview>(["markdown", "sheet", "slides", "document", "image", "video", "pdf", "html", "text", "mindmap"]);
const ASSISTANT_ARTIFACT_MENTION_PATTERN = /\b(?:artifact|created|deck|deliverable|exported|file|generated|opened|presentation|saved|slides?|updated|wrote)\b/i;
const DISCOVERY_TOOL_NAMES = new Set(["glob", "grep", "search", "find"]);
const ARTIFACT_METADATA_TOOL_NAMES = new Set(["openwork_extension_call"]);
const RESULT_FILE_TOOL_NAMES = new Set(["result_file"]);
const WRITE_TOOL_NAMES = new Set([
  "apply_patch",
  "edit",
  "edit_file",
  "multi_edit",
  "multiedit",
  "patch",
  "str_replace_editor",
  "write",
  "write_file",
]);
const FILE_METADATA_KEYS = ["path", "file", "filePath", "filepath", "output_path", "outputPath", "output_file"];
const FILE_METADATA_ARRAY_KEYS = ["files", "output_paths", "outputPaths"];
const PATCH_FILE_PATTERN = /^\*\*\* (?:Add File|Update File):\s*(.+)$/gmi;
const PATCH_MOVE_TO_PATTERN = /^\*\*\* Move to:\s*(.+)$/gmi;
const URI_PATTERN = /^(?:https?|wss?|file):\/\//i;

type DeriveOpenTargetsOptions = {
  includeFileMentions?: boolean;
};

function normalizePath(path: string) {
  return path
    .trim()
    .replace(/[\\]+/g, "/")
    .replace(/^\.\//, "")
    .replace(WORKSPACES_PREFIX_PATTERN, "")
    .replace(WORKSPACE_ID_PREFIX_PATTERN, "");
}

function basename(value: string) {
  const clean = value.split(/[?#]/)[0] ?? value;
  return clean.split("/").filter(Boolean).pop() ?? value;
}

/**
 * 展示用文件名：basename 之后做百分号解码。远端文件 URL
 * 的路径分段是 encodeURIComponent 编码的，不解码会把 `%E6%A4%8D…` 直接显示给用户；
 * 非法编码序列保留原样。仅用于展示名，匹配逻辑（matchFileTargetByPath）仍用原始值。
 */
function displayName(value: string) {
  const base = basename(value);
  try {
    return decodeURIComponent(base);
  } catch {
    return base;
  }
}

function extname(value: string) {
  const name = basename(value).toLowerCase();
  const index = name.lastIndexOf(".");
  return index >= 0 ? name.slice(index) : "";
}

/**
 * 交付物 `preview` 的唯一事实源(前端)——按扩展名派生 `OpenTargetPreview`（Phase 2）。
 * `targetFromFile` / `fileTargetFromCatalogPath` / `classifyOpenTarget` 都经此派生,
 * 前端不再有第二套按扩展名的映射。server 端 `artifactPreviewForPath`
 * (`apps/server/src/server.ts`)按**同一套规则**回填,两侧须保持一致——各自的
 * preview-classify 测试锁定同一张映射表(video/sheet/slides/... → external)。
 * 注:A 侧渲染仍用 `file-preview.ts` 的 `classifyFilePreview`(FilePreviewKind,含
 * office/audio 更细粒度),其与本函数的合并留待渲染注册表统一(Phase 3)。
 */
export function previewForPath(value: string): OpenTargetPreview {
  const ext = extname(value);
  if ([".md", ".markdown", ".mdx"].includes(ext)) return "markdown";
  if (ext === ".markmap") return "mindmap";
  // 表格扩展名判定收敛到 spreadsheet-family.ts（SSOT）；.xlsm 由此并入 sheet（有本地渲染器）。
  if (spreadsheetFamilyForPath(value) !== null) return "sheet";
  if ([".ppt", ".pptx", ".pptm", ".pot", ".potx", ".odp", ".key", ".sxi"].includes(ext)) return "slides";
  if ([".doc", ".docx", ".docm"].includes(ext)) return "document";
  if ([".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"].includes(ext)) return "image";
  if ([".mp4", ".webm", ".mov", ".m4v", ".ogv"].includes(ext)) return "video";
  if (ext === ".pdf") return "pdf";
  if ([".html", ".htm"].includes(ext)) return "html";
  if ([
    // 纯文本 / 标记 / 配置
    ".txt", ".log", ".json", ".jsonc", ".json5", ".yaml", ".yml", ".toml", ".xml", ".ini", ".conf", ".cfg", ".env", ".properties",
    // 前端 / Web
    ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".css", ".scss", ".sass", ".less", ".styl", ".vue", ".svelte", ".astro", ".graphql", ".gql",
    // 脚本 / 后端语言
    ".py", ".pyi", ".sh", ".bash", ".zsh", ".fish", ".rb", ".go", ".rs", ".java", ".kt", ".kts", ".c", ".h", ".cpp", ".cc", ".hpp", ".hh",
    ".cs", ".php", ".swift", ".m", ".mm", ".scala", ".pl", ".lua", ".r", ".sql", ".dart", ".ex", ".exs", ".clj", ".hs", ".ml", ".proto",
    ".gradle", ".groovy",
  ].includes(ext)) return "text";
  return "external";
}

function classifyOpenTarget(value: string, kind: OpenTargetKind): OpenTargetPreview {
  return kind === "url" ? "browser" : previewForPath(value);
}

function shouldScanAssistantFileMentions(text: string) {
  return ASSISTANT_ARTIFACT_MENTION_PATTERN.test(text);
}

function targetFromFile(path: string, confidence: number, reason: string): OpenTarget | null {
  const normalized = normalizePath(path).replace(/[.,;:]+$/, "");
  if (!normalized || normalized.length > 500 || !normalized.includes(".")) return null;
  return {
    id: `file:${normalized.toLowerCase()}`,
    kind: "file",
    value: normalized,
    name: displayName(normalized),
    preview: classifyOpenTarget(normalized, "file"),
    confidence,
    reason,
  };
}

/**
 * Build an OpenTarget for a file known to exist in the workspace (e.g. a node
 * picked from the file-catalog tree). Unlike `targetFromFile`, this marks
 * `exists: true` so artifact-type files pass `isCollectibleArtifactTarget` and
 * open in the preview pane.
 */
export function fileTargetFromCatalogPath(path: string): OpenTarget {
  const normalized = normalizePath(path);
  return {
    id: `file:${normalized.toLowerCase()}`,
    kind: "file",
    value: normalized,
    name: displayName(normalized),
    preview: classifyOpenTarget(normalized, "file"),
    confidence: 1,
    reason: "catalog",
    exists: true,
  };
}

function targetFromUrl(url: string, confidence: number, reason: string): OpenTarget | null {
  const stripped = url.trim().replace(/[.,;:`\\]+$/, "");
  let clean = stripped;
  try {
    const parsed = new URL(stripped);
    if (/^\/+$/i.test(parsed.pathname) && !parsed.search && !parsed.hash) {
      clean = parsed.origin;
    }
  } catch {
    // Keep the stripped value; regex extraction already validated the shape.
  }
  if (!clean) return null;
  return {
    id: `url:${clean}`,
    kind: "url",
    value: clean,
    name: displayName(clean) || clean,
    preview: "browser",
    confidence,
    reason,
  };
}

function addTarget(map: Map<string, OpenTarget>, target: OpenTarget | null) {
  if (!target) return;
  const existing = map.get(target.id);
  if (!existing || target.confidence >= existing.confidence) map.set(target.id, target);
}

function isArtifactTarget(target: OpenTarget) {
  return target.kind === "url" || ARTIFACT_FILE_PREVIEWS.has(target.preview);
}

export function isCollectibleArtifactTarget(target: OpenTarget) {
  return target.kind === "file" && target.exists === true && ARTIFACT_FILE_PREVIEWS.has(target.preview);
}

/**
 * 路径口径匹配的唯一顺序：精确 → 相对路径后缀 → basename 兜底。
 * {@link matchFileTargetByPath}（对 OpenTarget 集合）与产物引用的引擎列表
 * 匹配（artifact-actions.quoteArtifactFileMatched，对 file.list 字符串集合）
 * 共用此核心，防止两套规则漂移。
 */
export function matchPathByCandidates<C>(
  value: string,
  candidates: C[],
  pathOf: (candidate: C) => string,
): C | undefined {
  // Windows agent 报的是反斜杠绝对路径（`C:\Users\…\x.md`），而 server 归一后的
  // target.value 用正斜杠。后缀/basename 匹配都以 `/` 为分隔符，故先统一成正斜杠，
  // 否则 Windows 路径永远命中不了（`\x.md` 不以 `/x.md` 结尾，basename 取不到）。
  const norm = (input: string) => input.trim().replace(/\\/g, "/").toLowerCase();
  const lower = norm(value);
  if (!lower) return undefined;
  const exact = candidates.find((candidate) => norm(pathOf(candidate)) === lower);
  if (exact) return exact;
  const suffix = candidates.find((candidate) => lower.endsWith(`/${norm(pathOf(candidate))}`));
  if (suffix) return suffix;
  const base = basename(lower);
  return candidates.find((candidate) => basename(norm(pathOf(candidate))) === base);
}

/**
 * 把一个文件路径对回一组 OpenTarget。
 *
 * agent 报文件时常给**绝对路径**（`/Users/…/ws/x.md`），而 server 归一后的
 * OpenTarget 是**工作区相对路径**（`x.md`，带 `exists`）。要复用 `exists`/preview
 * 门控就得跨这两种口径命中,匹配顺序见 {@link matchPathByCandidates}。交付卡
 * （{@link file://./deliverable-cards.ts}）与 result_file 卡（`ResultFileRow`）
 * 共用此函数,保证两条路径的预览门控一致。
 */
export function matchFileTargetByPath(value: string, targets: OpenTarget[]): OpenTarget | undefined {
  return matchPathByCandidates(
    value,
    targets.filter((target) => target.kind === "file"),
    (target) => target.value,
  );
}

/**
 * 产物路径 →「可收集目标」的唯一判定：在已核验的目标集里按
 * {@link matchFileTargetByPath} 命中，且该目标 `exists` 为真、类型可预览。
 *
 * 气泡里的直传文件卡片（FileMessage）与交付卡行/附件卡片共用此判定，避免各写
 * 一遍「matchFileTargetByPath + isCollectibleArtifactTarget」组合；拿不到命中
 * （文件已被删除、尚未被核验）时返回 null，调用方保持不可点，不要改用路径兜底
 * 打开——那会把失效路径带进预览并报 File not found。
 */
export function resolveCollectibleTargetByPath(value: string, targets: OpenTarget[]): OpenTarget | null {
  const match = matchFileTargetByPath(value, targets);
  return match && isCollectibleArtifactTarget(match) ? match : null;
}

/**
 * 交付物列表合并 SSOT：按「逻辑文件」去重，`preferred`（通常是 outbox）优先。
 *
 * 刮取路径（`story.md`）与 outbox 列举路径（`.mobilework/outbox/<sid>/story.md`）
 * 的 `OpenTarget.id` 恒不等价，禁止再按 id 字符串并集。身份对齐复用
 * {@link matchFileTargetByPath}，不另写第二套规则。
 *
 * URL 仍按 id 去重（无路径口径分裂问题）。
 */
export function mergeDeliverableOpenTargets(input: {
  preferred: OpenTarget[];
  supplemental: OpenTarget[];
}): OpenTarget[] {
  const result: OpenTarget[] = [];
  const seenUrlIds = new Set<string>();

  for (const target of input.preferred) {
    result.push(target);
    if (target.kind === "url") seenUrlIds.add(target.id);
  }

  for (const target of input.supplemental) {
    if (target.kind === "url") {
      if (seenUrlIds.has(target.id)) continue;
      seenUrlIds.add(target.id);
      result.push(target);
      continue;
    }
    const existingFiles = result.filter((item) => item.kind === "file");
    if (matchFileTargetByPath(target.value, existingFiles)) continue;
    result.push(target);
  }

  return result;
}

export type OpenTargetsSnapshot = {
  fingerprint: string;
  targets: OpenTarget[];
};

/**
 * 会话交付物的最终选择：服务端交付目录指向当前任务时即可发布。
 * 服务端目录是路径身份的权威：新本地记录列源路径，历史/远程记录列 outbox，
 * 混合升级任务可逐文件同时包含两种路径；对话核验只补充未被目录登记的刮取目标。
 * 核验指纹过期时省略补充项，不把已就绪的目录打成空列表——否则 run 起停会空闪，
 * 连带右栏 hasOutput 钉宽 580↔340 抖动。
 */
export function mergeResolvedDeliverableOpenTargets(input: {
  currentVerifiedFingerprint: string;
  currentCatalogFingerprint: string;
  verifiedSnapshot: OpenTargetsSnapshot;
  catalogSnapshot: OpenTargetsSnapshot;
}): OpenTarget[] {
  const catalogIsCurrent = input.catalogSnapshot.fingerprint === input.currentCatalogFingerprint;
  if (!catalogIsCurrent) return [];

  const verificationIsCurrent = input.verifiedSnapshot.fingerprint === input.currentVerifiedFingerprint;
  const verifiedTargets = verificationIsCurrent ? input.verifiedSnapshot.targets : [];
  const existingVerifiedTargets = verifiedTargets.filter(
    (target) => target.kind === "url" || target.exists === true,
  );
  return mergeDeliverableOpenTargets({
    preferred: input.catalogSnapshot.targets,
    supplemental: existingVerifiedTargets,
  });
}

/** 从刮取结果取出显式 `result_file` 登记的路径（用 value，不用易漂移的 id）。 */
export function resultFilePathsFromOpenTargets(targets: OpenTarget[]): string[] {
  const paths: string[] = [];
  const seen = new Set<string>();
  for (const target of targets) {
    if (target.kind !== "file" || target.reason !== "result_file metadata") continue;
    const key = target.value.trim().replace(/\\/g, "/").toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    paths.push(target.value);
  }
  return paths;
}

/**
 * 工作台「结果文件」选择：有显式 result_file 路径时只保留能逻辑命中的项
 * （result_file 指定的顺序）；匹配不到时回退到已去重的 `merged`，
 * **禁止**回退到未去重的双源并集。
 */
export function selectWorkbenchDeliverableTargets(input: {
  merged: OpenTarget[];
  explicitResultFilePaths: string[];
}): OpenTarget[] {
  const paths = input.explicitResultFilePaths.map((path) => path.trim()).filter(Boolean);
  if (paths.length === 0) return input.merged;

  const selected: OpenTarget[] = [];
  const seen = new Set<string>();
  for (const path of paths) {
    const hit = matchFileTargetByPath(path, input.merged);
    if (!hit || seen.has(hit.id)) continue;
    seen.add(hit.id);
    selected.push(hit);
  }
  return selected.length > 0 ? selected : input.merged;
}

export function isLocalhostBrowserTarget(target: OpenTarget) {
  return target.kind === "url" && /(?:https?|wss?):\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])/i.test(target.value);
}

function scanText(
  map: Map<string, OpenTarget>,
  text: string,
  confidence: number,
  reason: string,
  options: { includeFiles: boolean },
) {
  if (!text) {
    return;
  }

  URL_PATTERN.lastIndex = 0;

  for (const match of text.matchAll(URL_PATTERN)) {
    if (match[0]) addTarget(map, targetFromUrl(match[0], confidence, reason));
  }

  SOCKET_PATTERN.lastIndex = 0;

  for (const match of text.matchAll(SOCKET_PATTERN)) {
    if (match[0]) addTarget(map, targetFromUrl(match[0], confidence, reason));
  }

  if (!options.includeFiles) return;

  FILE_PATTERN.lastIndex = 0;
  for (const match of text.matchAll(FILE_PATTERN)) {
    if (match[1]) addTarget(map, targetFromFile(match[1], confidence, reason));
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

function normalizedToolName(toolName: string) {
  return toolName.trim().toLowerCase().replace(/^functions[._-]/, "");
}

function isDiscoveryTool(toolName: string) {
  return DISCOVERY_TOOL_NAMES.has(normalizedToolName(toolName));
}

function isWriteTool(toolName: string) {
  return WRITE_TOOL_NAMES.has(normalizedToolName(toolName));
}

function isArtifactMetadataTool(toolName: string) {
  return ARTIFACT_METADATA_TOOL_NAMES.has(normalizedToolName(toolName));
}

function isResultFileTool(toolName: string) {
  return RESULT_FILE_TOOL_NAMES.has(normalizedToolName(toolName));
}

function collectFileMetadataValues(value: unknown) {
  if (!isObject(value)) return [];
  const values: string[] = [];
  for (const key of FILE_METADATA_KEYS) {
    const file = value[key];
    if (typeof file === "string") values.push(file);
  }
  for (const key of FILE_METADATA_ARRAY_KEYS) {
    const files = value[key];
    if (Array.isArray(files)) {
      for (const file of files) {
        if (typeof file === "string") values.push(file);
      }
    }
  }
  return values;
}

function collectNestedFileMetadataValues(value: unknown) {
  if (!isObject(value)) return [];
  return [value, value.result].flatMap(collectFileMetadataValues);
}

function collectPatchFileValues(value: unknown) {
  if (!isObject(value)) return [];
  const patchText = value.patchText ?? value.patch ?? value.diff;
  if (typeof patchText !== "string") return [];
  const values: string[] = [];
  PATCH_FILE_PATTERN.lastIndex = 0;
  for (const match of patchText.matchAll(PATCH_FILE_PATTERN)) {
    if (match[1]) values.push(match[1]);
  }
  PATCH_MOVE_TO_PATTERN.lastIndex = 0;
  for (const match of patchText.matchAll(PATCH_MOVE_TO_PATTERN)) {
    if (match[1]) values.push(match[1]);
  }
  return values;
}

/** Known file writers share the same path extraction as deliverable discovery. */
export function fileWriteToolPaths(toolName: string, input: unknown): string[] | undefined {
  if (!isWriteTool(toolName)) return undefined;
  return [...collectFileMetadataValues(input), ...collectPatchFileValues(input)];
}

function addFileValues(map: Map<string, OpenTarget>, values: string[], confidence: number, reason: string) {
  for (const value of values) {
    addTarget(map, targetFromFile(value, confidence, reason));
  }
}

export function deriveOpenTargets(messages: UIMessage[], options: DeriveOpenTargetsOptions = {}): OpenTarget[] {
  const targets = new Map<string, OpenTarget>();

  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type === "text" && typeof part.text === "string") {
        scanText(targets, part.text, message.role === "assistant" ? 65 : 40, "message", {
          includeFiles: options.includeFileMentions === true || (message.role === "assistant" && shouldScanAssistantFileMentions(part.text)),
        });
        continue;
      }

      if (part.type === "source-document") {
        addTarget(
          targets,
          part.filename
            ? targetFromFile(part.filename, 95, "attachment source")
            : URI_PATTERN.test(part.title)
              ? targetFromUrl(part.title, 95, "attachment source")
              : targetFromFile(part.title, 95, "attachment source"),
        );
        continue;
      }

      if (part.type === "file") {
        // 用户「添加到对话框」引用并发送的工作区文件（file part，url 是 toFileUrl
        // 出来的 file:// 绝对地址）。这是意图最强的目标信号——此前 file part 不
        // 参与扫描，引用的文件只有在路径碰巧经写工具/助手文案等其他通道进入目标
        // 集时卡片才可点。置信 90，照常走 resolveArtifacts 核验：文件已删除时
        // exists 不成立依旧不可点，「失效路径不兜底打开」的防御不变。http(s) 与
        // data: URL 在 normalizeFileUri 返回空，不产目标。
        const path = normalizeFileUri(part.url);
        if (path) addTarget(targets, targetFromFile(path, 90, "user quoted file"));
        continue;
      }

      if (part.type !== "dynamic-tool") {
        continue;
      }

      const discoveryTool = isDiscoveryTool(part.toolName);
      const writeTool = isWriteTool(part.toolName);
      const artifactMetadataTool = isArtifactMetadataTool(part.toolName);
      const resultFileTool = isResultFileTool(part.toolName);

      if (writeTool) {
        addFileValues(
          targets,
          [part.input, part.output].flatMap(collectFileMetadataValues),
          95,
          "write tool metadata",
        );
        addFileValues(targets, collectPatchFileValues(part.input), 95, "patch metadata");
        if (typeof part.output === "string") {
          scanText(targets, part.output, 90, "write tool output", { includeFiles: true });
        }
      }

      if (artifactMetadataTool) {
        addFileValues(
          targets,
          [part.input, part.output].flatMap(collectNestedFileMetadataValues),
          95,
          "artifact tool metadata",
        );
      }

      if (resultFileTool) {
        addFileValues(
          targets,
          [part.input, part.output].flatMap(collectNestedFileMetadataValues),
          100,
          "result_file metadata",
        );
      }

      if (!discoveryTool) {
        scanText(targets, JSON.stringify(part.output ?? part.input ?? ""), 75, "tool output", { includeFiles: false });
      }
    }
  }

  return Array.from(targets.values())
    .filter(isArtifactTarget)
    .sort((left, right) => right.confidence - left.confidence);
}
