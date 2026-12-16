import type { ToolUIPart, DynamicToolUIPart } from "ai";

export interface ToolMetadata {
  truncated?: boolean;
  outputPath?: string;
}

export interface InvalidInput {
  tool: string;
  error: string;
}

export interface InvalidMetadata extends ToolMetadata {}

export interface QuestionOption {
  label: string;
  description: string;
}

export interface QuestionPrompt {
  question: string;
  header: string;
  options: QuestionOption[];
  multiple?: boolean;
}

export interface QuestionInput {
  questions: QuestionPrompt[];
}

export interface QuestionMetadata extends ToolMetadata {
  answers: string[][];
}

export interface BashInput {
  command: string;
  timeout?: number;
  workdir?: string;
  description: string;
}

export interface BashMetadata extends ToolMetadata {
  output: string;
  exit: number | null;
  description: string;
  truncated: boolean;
}

export interface ReadInput {
  filePath: string;
  offset?: number;
  limit?: number;
}

export interface ReadMetadata extends ToolMetadata {
  preview: string;
  truncated: boolean;
  loaded: string[];
}

export interface GlobInput {
  pattern: string;
  path?: string;
}

export interface GlobMetadata extends ToolMetadata {
  count: number;
  truncated: boolean;
}

export interface GrepInput {
  pattern: string;
  path?: string;
  include?: string;
}

export interface GrepMetadata extends ToolMetadata {
  matches: number;
  truncated: boolean;
}

export interface FileDiff {
  file: string;
  patch: string;
  additions: number;
  deletions: number;
}

export interface EditInput {
  filePath: string;
  oldString: string;
  newString: string;
  replaceAll?: boolean;
}

export interface EditMetadata extends ToolMetadata {
  diagnostics: unknown;
  diff: string;
  filediff: FileDiff;
}

export interface WriteInput {
  content: string;
  filePath: string;
}

export interface WriteMetadata extends ToolMetadata {
  diagnostics: unknown;
  filepath: string;
  exists: boolean;
}

export interface TaskModel {
  modelID: string;
  providerID: string;
}

export interface TaskInput {
  description: string;
  prompt: string;
  subagent_type: string;
  task_id?: string;
  command?: string;
  background?: boolean;
}

export interface TaskMetadata extends ToolMetadata {
  parentSessionId: string;
  sessionId: string;
  model: TaskModel;
  background?: true;
  jobId?: string;
}

export type TaskStatusState = "running" | "completed" | "error" | "cancelled";

export interface TaskStatusInput {
  task_id: string;
  wait?: boolean;
  timeout_ms?: number;
}

export interface TaskStatusMetadata extends ToolMetadata {
  task_id: string;
  state: TaskStatusState;
  timed_out: boolean;
}

export type WebFetchFormat = "text" | "markdown" | "html";

export interface WebFetchInput {
  url: string;
  format?: WebFetchFormat;
  timeout?: number;
}

export interface WebFetchMetadata extends ToolMetadata {}

export interface TodoItem {
  content: string;
  status: string;
  priority: string;
}

export interface TodoWriteInput {
  todos: TodoItem[];
}

export interface TodoWriteMetadata extends ToolMetadata {
  todos: TodoItem[];
}

export type WebSearchLivecrawl = "fallback" | "preferred";
export type WebSearchType = "auto" | "fast" | "deep";
export type WebSearchProvider = "exa" | "parallel";

export interface WebSearchInput {
  query: string;
  numResults?: number;
  livecrawl?: WebSearchLivecrawl;
  type?: WebSearchType;
  contextMaxCharacters?: number;
}

export interface WebSearchMetadata extends ToolMetadata {
  provider: WebSearchProvider;
}

export type RepoCloneStatus = "cached" | "cloned" | "refreshed";

export interface RepoCloneInput {
  repository: string;
  refresh?: boolean;
  branch?: string;
}

export interface RepoCloneMetadata extends ToolMetadata {
  repository: string;
  host: string;
  remote: string;
  localPath: string;
  status: RepoCloneStatus;
  head?: string;
  branch?: string;
}

export interface RepoOverviewInput {
  repository?: string;
  path?: string;
  depth?: number;
}

export interface RepoOverviewMetadata extends ToolMetadata {
  path: string;
  repository?: string;
  branch?: string;
  head?: string;
  package_manager?: string;
  ecosystems: string[];
  dependency_files: string[];
  entrypoints: string[];
  depth: number;
  truncated: boolean;
}

export interface SkillInput {
  name: string;
}

export interface SkillMetadata extends ToolMetadata {
  name: string;
  dir: string;
}

export interface ApplyPatchInput {
  patchText: string;
}

export type ApplyPatchFileType = "add" | "update" | "delete" | "move";

export interface ApplyPatchFile {
  filePath: string;
  relativePath: string;
  type: ApplyPatchFileType;
  patch: string;
  additions: number;
  deletions: number;
  movePath?: string;
}

export interface ApplyPatchMetadata extends ToolMetadata {
  diff: string;
  files: ApplyPatchFile[];
  diagnostics: unknown;
}

export type LspOperation =
  | "goToDefinition"
  | "findReferences"
  | "hover"
  | "documentSymbol"
  | "workspaceSymbol"
  | "goToImplementation"
  | "prepareCallHierarchy"
  | "incomingCalls"
  | "outgoingCalls";

export interface LspInput {
  operation: LspOperation;
  filePath: string;
  line: number;
  character: number;
  query?: string;
}

export interface LspMetadata extends ToolMetadata {
  result: unknown[];
}

export interface PlanExitInput {}

export interface PlanExitMetadata extends ToolMetadata {}

type BuiltInDynamicToolPart<ToolName extends string, Input, Output = string> =
  DynamicToolUIPart & { toolName: ToolName } & (
    | { state: "output-available"; input: Input; output: Output }
    | { state: "output-error"; input: Input; errorText: string }
    | {
        state: Exclude<DynamicToolUIPart["state"], "output-available" | "output-error">;
        input: Input;
      }
  );

export type BashToolPart = BuiltInDynamicToolPart<"bash", BashInput>;

export function isBashToolPart(part: ToolUIPart | DynamicToolUIPart): part is BashToolPart {
  return part.type === "dynamic-tool" && part.toolName === "bash";
}

export type EditToolPart = BuiltInDynamicToolPart<"edit", EditInput>;

export function isEditToolPart(part: ToolUIPart | DynamicToolUIPart): part is EditToolPart {
  return part.type === "dynamic-tool" && part.toolName === "edit";
}

export type WriteToolPart = BuiltInDynamicToolPart<"write", WriteInput>;

export function isWriteToolPart(part: ToolUIPart | DynamicToolUIPart): part is WriteToolPart {
  return part.type === "dynamic-tool" && part.toolName === "write";
}

export type ReadToolPart = BuiltInDynamicToolPart<"read", ReadInput>;

export function isReadToolPart(part: ToolUIPart | DynamicToolUIPart): part is ReadToolPart {
  return part.type === "dynamic-tool" && part.toolName === "read";
}

export type GrepToolPart = BuiltInDynamicToolPart<"grep", GrepInput>;

export function isGrepToolPart(part: ToolUIPart | DynamicToolUIPart): part is GrepToolPart {
  return part.type === "dynamic-tool" && part.toolName === "grep";
}

export type GlobToolPart = BuiltInDynamicToolPart<"glob", GlobInput>;

export function isGlobToolPart(part: ToolUIPart | DynamicToolUIPart): part is GlobToolPart {
  return part.type === "dynamic-tool" && part.toolName === "glob";
}

export type LspToolPart = BuiltInDynamicToolPart<"lsp", LspInput>;

export function isLspToolPart(part: ToolUIPart | DynamicToolUIPart): part is LspToolPart {
  return part.type === "dynamic-tool" && part.toolName === "lsp";
}

export type ApplyPatchToolPart = BuiltInDynamicToolPart<"apply_patch", ApplyPatchInput>;

export function isApplyPatchToolPart(part: ToolUIPart | DynamicToolUIPart): part is ApplyPatchToolPart {
  return part.type === "dynamic-tool" && part.toolName === "apply_patch";
}

export interface ResultFileInput {
  /** 最早期单文件字段，仅用于历史会话读取兼容。 */
  path?: string;
  /** 单文件交付物（绝对 http(s) URL）。 */
  output_path?: string;
  /** 多文件交付物：一次挂载一组文件（绝对 http(s) URL）。 */
  output_paths?: string[] | string;
  /**
   * 兼容旧会话：`result_file` 工具早期把参数暴露为 `paths`，历史消息里已固化该字段。
   * 渲染端只认 `output_paths`，导致这些交付物卡片拿不到路径。此处作为读取兜底，
   * 让旧会话重渲染时也能显示预览按钮。新调用已统一为 `output_paths`。
   */
  paths?: string[] | string;
  /** 单文件标题。 */
  title?: string;
  /** 多文件分组标题（如「最终交付文件」）。 */
  label?: string;
}

/** 按规范字段优先级读取 result_file 路径，并清理空值与重复项。 */
export function resultFileInputPaths(input: ResultFileInput): string[] {
  const normalize = (value: unknown): string[] | null => {
    if (typeof value === "string") return [value];
    if (!Array.isArray(value)) return null;
    return value.filter((entry): entry is string => typeof entry === "string");
  };
  const source = normalize(input.output_paths)
    ?? normalize(input.output_path)
    ?? normalize(input.paths)
    ?? normalize(input.path)
    ?? [];
  return Array.from(new Set(source.map((path) => path.trim()).filter(Boolean)));
}

export type ResultFileToolPart = BuiltInDynamicToolPart<"result_file", ResultFileInput>;

export function isResultFileToolPart(part: ToolUIPart | DynamicToolUIPart): part is ResultFileToolPart {
  return part.type === "dynamic-tool" && part.toolName === "result_file";
}

export interface ResultUrlInput {
  output_url?: string;
  title?: string;
}

export type ResultUrlToolPart = BuiltInDynamicToolPart<"result_url", ResultUrlInput>;

export function isResultUrlToolPart(part: ToolUIPart | DynamicToolUIPart): part is ResultUrlToolPart {
  return part.type === "dynamic-tool" && part.toolName === "result_url";
}

// ---- 专家修改提案（引擎侧 mobilework-expert-manager 插件）------------------

/**
 * 工具名与插件侧的定义必须一致：
 * `apps/server/src/mobilecoder-plugins/mobilework-expert-manager.ts`。
 * 渲染层与 server 互不 import（架构边界），只能两边各写一份并在此互相注明。
 */
export const EXPERT_PROPOSE_CHANGE_TOOL_NAME = "mobilework_expert_propose_change";

export interface ExpertProposeChangeInput {
  expected_revision?: string;
  manifest?: Record<string, unknown>;
  resource_updates?: Array<{ path?: string; content?: string }>;
}

/**
 * output 声明为 unknown 而不是 string：工具本身返回 JSON 字符串，但引擎在不同版本里
 * 可能已经把它解析成对象再交给渲染层。解析函数两种形态都认，类型也如实反映这一点。
 */
export type ExpertProposeChangeToolPart =
  BuiltInDynamicToolPart<"mobilework_expert_propose_change", ExpertProposeChangeInput, unknown>;

export function isExpertProposeChangeToolPart(
  part: ToolUIPart | DynamicToolUIPart,
): part is ExpertProposeChangeToolPart {
  return part.type === "dynamic-tool" && part.toolName === EXPERT_PROPOSE_CHANGE_TOOL_NAME;
}

/** 工具成功产出提案时的回执（工具返回的是 JSON 字符串）。 */
export interface ExpertProposalReceipt {
  proposalId: string;
  /** 专家显示名；主进程按会话绑定填入，模型无法伪造。 */
  expertName: string;
  /** 机器生成的变更摘要（generator 产出，不是模型自述）。 */
  summary: string;
}

/**
 * 从工具输出里解析回执。
 *
 * 取不到就返回 null —— 提案失败（revision 冲突、校验不过、没有绑定专家）时输出里
 * 没有 proposalId，此时这条工具调用按普通工具卡渲染，不出确认卡。
 */
export function expertProposalReceiptFromToolPart(
  part: ExpertProposeChangeToolPart,
): ExpertProposalReceipt | null {
  if (part.state !== "output-available") return null;
  const raw: unknown = part.output;
  let payload: unknown = raw;
  if (typeof raw === "string") {
    try {
      payload = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  if (Reflect.get(payload, "ok") !== true) return null;
  const proposalId = Reflect.get(payload, "proposalId");
  if (typeof proposalId !== "string" || !proposalId.trim()) return null;
  const expert = Reflect.get(payload, "expert");
  const expertName = expert && typeof expert === "object" && !Array.isArray(expert)
    ? String(Reflect.get(expert, "name") ?? "").trim()
    : "";
  const summary = Reflect.get(payload, "summary");
  return {
    proposalId: proposalId.trim(),
    expertName,
    summary: typeof summary === "string" ? summary : "",
  };
}

// ---- Seedance (A2A video generation) synthetic cards ----------------------

export interface SeedanceExpertCardInput {
  label?: string;
  description?: string;
  icon?: string;
  agentCount?: number;
  experts?: Array<{ id: string; name: string; role?: string; description?: string }>;
}

export type SeedanceExpertCardToolPart = BuiltInDynamicToolPart<"seedance_expert_card", SeedanceExpertCardInput>;

export function isSeedanceExpertCardToolPart(
  part: ToolUIPart | DynamicToolUIPart,
): part is SeedanceExpertCardToolPart {
  return part.type === "dynamic-tool" && part.toolName === "seedance_expert_card";
}

export interface SeedanceStatusInput {
  taskId?: string;
  state?: string;
  /** True while queued (cluster busy) — surfaced as「排队中」. */
  queued?: boolean;
}

export type SeedanceStatusToolPart = BuiltInDynamicToolPart<"seedance_status", SeedanceStatusInput>;

export function isSeedanceStatusToolPart(
  part: ToolUIPart | DynamicToolUIPart,
): part is SeedanceStatusToolPart {
  return part.type === "dynamic-tool" && part.toolName === "seedance_status";
}

export interface SeedanceLifecycleInput {
  expertId?: string;
  expertName?: string;
  status?: string;
  message?: string;
  progress?: number;
  progressText?: string;
  thumbnails?: Array<{ type: string; url: string; title?: string }>;
}

export type SeedanceLifecycleToolPart = BuiltInDynamicToolPart<"seedance_lifecycle", SeedanceLifecycleInput>;

export function isSeedanceLifecycleToolPart(
  part: ToolUIPart | DynamicToolUIPart,
): part is SeedanceLifecycleToolPart {
  return part.type === "dynamic-tool" && part.toolName === "seedance_lifecycle";
}

export interface SeedanceResultInput {
  videoUrl?: string;
  title?: string;
  poster?: string;
}

export type SeedanceResultToolPart = BuiltInDynamicToolPart<"seedance_result", SeedanceResultInput>;

export function isSeedanceResultToolPart(
  part: ToolUIPart | DynamicToolUIPart,
): part is SeedanceResultToolPart {
  return part.type === "dynamic-tool" && part.toolName === "seedance_result";
}

export interface SeedanceFailedInput {
  message?: string;
  code?: number;
  /** Compact technical diagnostic (frames/elapsed/cause) for the failed card. */
  detail?: string;
}

export type SeedanceFailedToolPart = BuiltInDynamicToolPart<"seedance_failed", SeedanceFailedInput>;

export function isSeedanceFailedToolPart(
  part: ToolUIPart | DynamicToolUIPart,
): part is SeedanceFailedToolPart {
  return part.type === "dynamic-tool" && part.toolName === "seedance_failed";
}

export type SkillToolPart = BuiltInDynamicToolPart<"skill", SkillInput>;

export function isSkillToolPart(part: ToolUIPart | DynamicToolUIPart): part is SkillToolPart {
  return part.type === "dynamic-tool" && part.toolName === "skill";
}

export type TodoWriteToolPart = BuiltInDynamicToolPart<"todowrite", TodoWriteInput>;

export function isTodoWriteToolPart(part: ToolUIPart | DynamicToolUIPart): part is TodoWriteToolPart {
  return part.type === "dynamic-tool" && part.toolName === "todowrite";
}

export type WebFetchToolPart = BuiltInDynamicToolPart<"webfetch", WebFetchInput>;

export function isWebFetchToolPart(part: ToolUIPart | DynamicToolUIPart): part is WebFetchToolPart {
  return part.type === "dynamic-tool" && part.toolName === "webfetch";
}

export type WebSearchToolPart = BuiltInDynamicToolPart<"websearch", WebSearchInput> | BuiltInDynamicToolPart<"mobilework_search", import("@openwork/types/search-contract").SearchRequest>;

export function isWebSearchToolPart(part: ToolUIPart | DynamicToolUIPart): part is WebSearchToolPart {
  return part.type === "dynamic-tool" && (part.toolName === "websearch" || part.toolName === "mobilework_search");
}

export type QuestionToolPart = BuiltInDynamicToolPart<"question", QuestionInput>;

export function isQuestionToolPart(part: ToolUIPart | DynamicToolUIPart): part is QuestionToolPart {
  return part.type === "dynamic-tool" && part.toolName === "question";
}

export interface CreateSubagentInput {
  id?: string;
  name?: string;
  role?: string;
  motto?: string;
}

export type CreateSubagentToolPart = BuiltInDynamicToolPart<"create_subagent", CreateSubagentInput>;

export function isCreateSubagentToolPart(
  part: ToolUIPart | DynamicToolUIPart,
): part is CreateSubagentToolPart {
  return part.type === "dynamic-tool" && part.toolName === "create_subagent";
}
