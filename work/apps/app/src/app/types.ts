import type {
  Message,
  Part,
  PermissionRequest as ApiPermissionRequest,
  QuestionRequest,
  ProviderListResponse,
  Session,
} from "@opencode-ai/sdk/v2/client";
import type { createClient } from "./lib/opencode";
import type { OpencodeConfigFile, WorkspaceInfo } from "./lib/desktop";

export type Client = ReturnType<typeof createClient>;

export type ProviderListItem = ProviderListResponse["all"][number];

export type SidebarSessionItem = {
  id: string;
  title: string;
  slug?: string | null;
  status?: unknown;
  state?: unknown;
  runStatus?: unknown;
  parentID?: string | null;
  time?: {
    updated?: number | null;
    created?: number | null;
    archived?: number | null;
  };
  directory?: string | null;
};

export type WorkspaceSessionGroup = {
  workspace: WorkspaceInfo;
  sessions: SidebarSessionItem[];
  status: "idle" | "loading" | "ready" | "error";
  error?: string | null;
};

export type PlaceholderMessageInfo = {
  id: string;
  sessionID: string;
  role: "assistant" | "user";
  time: {
    created: number;
    completed?: number;
  };
  parentID: string;
  modelID: string;
  providerID: string;
  mode: string;
  agent: string;
  path: {
    cwd: string;
    root: string;
  };
  cost: number;
  tokens: {
    input: number;
    output: number;
    reasoning: number;
    cache: {
      read: number;
      write: number;
    };
  };
};

export type PlaceholderAssistantMessage = PlaceholderMessageInfo & {
  role: "assistant";
};

export type MessageInfo = Message | PlaceholderMessageInfo;

export type MessageWithParts = {
  info: MessageInfo;
  parts: Part[];
};

export type SessionErrorTurn = {
  id: string;
  text: string;
  afterMessageID: string | null;
  time: number;
};

export const SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX = "session-error:";

/**
 * MAF 合规提示消息的 id 前缀。
 *
 * 内容被合规检测拦下时，提示语是**独立一条消息**而不是拼进被拦的正文——正文保留
 * 已揭示的部分，提示另起一个气泡说明为什么戛然而止。拼在一起既读不出边界，也会
 * 让「已揭示内容」与「系统说明」混成同一段文本。
 *
 * 与 {@link SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX} 分开，是因为二者语义不同：
 * 那个表示引擎/网络出错，这个表示内容被拦——不是故障，样式与文案都不该走错误态。
 */
export const MAF_NOTICE_MESSAGE_PREFIX = "maf-notice:";

/**
 * 前端在「每轮结束」时合成的「本轮交付文件」汇总消息的 id 前缀。这类消息不来自
 * server 快照，只在渲染期由 {@link withDeliverableCards} 派生（见
 * `react-app/domains/session/artifacts/deliverable-cards.ts`），不写入 transcript 缓存。
 */
export const SYNTHETIC_DELIVERABLES_MESSAGE_PREFIX = "session-deliverables:";

export type StepGroupMode = "exploration" | "standalone";

export type MessageGroup =
  | { kind: "text"; part: Part; segment: "intent" | "result" }
  | { kind: "steps"; id: string; parts: Part[]; segment: "execution"; mode: StepGroupMode };

export type PromptMode = "prompt" | "shell";

export type ComposerPart =
  | { type: "text"; text: string }
  | { type: "agent"; name: string }
  | { type: "skill"; name: string }
  | { type: "file"; path: string; label?: string }
  | { type: "paste"; id: string; label: string; text: string; lines: number };

export type ComposerAttachment = {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  kind: "image" | "file";
  file: File;
  previewUrl?: string;
};

export type SlashCommandOption = {
  id: string;
  name: string;
  displayName?: string;
  displayIcon?: string;
  /** 资产平台图标下载地址（需鉴权拉取，与专家工作区技能一致）。 */
  iconDownloadUrl?: string;
  description?: string;
  source?: "command" | "mcp" | "skill";
};

export type ComposerDraft = {
  mode: PromptMode;
  parts: ComposerPart[];
  attachments: ComposerAttachment[];
  /** Editor-visible text (may include collapsed paste placeholders). */
  text: string;
  /**
   * Resolved text to send to the model.
   * When a paste is collapsed into a placeholder (e.g. "[pasted text 1]"),
   * this includes the full pasted text instead.
   */
  resolvedText?: string;
  /** When set, draft is a slash command invocation */
  command?: { name: string; arguments: string } | undefined;
  /** Stable user-message identity shared by the optimistic row and promptAsync. */
  promptMessageId?: string;
};

export type ArtifactItem = {
  id: string;
  name: string;
  path?: string;
  kind: "file" | "text";
  size?: string;
  messageId?: string;
};

export type OpencodeEvent = {
  type: string;
  properties?: unknown;
};

export type SessionCompactionState = {
  running: boolean;
  startedAt: number | null;
  finishedAt: number | null;
  mode: "auto" | "manual" | null;
  messageID: string | null;
};

/**
 * Release channel the desktop app is subscribed to.
 *
 * - "stable": default. Auto-updates from the rolling stable GitHub release.
 * - "alpha": macOS-only. Auto-updates from the rolling alpha release that
 *   every merge to `dev` publishes to.
 *
 * See `apps/app/src/app/lib/release-channels.ts` for URL resolution.
 */
export type ReleaseChannel = "stable" | "alpha";

export type EngineRuntime = "direct";

export type OnboardingStep = "welcome" | "local" | "server" | "connecting";

export const SETTINGS_TAB_VALUES = [
  "general",
  "ai",
  "preferences",
  "permissions",
  "shell",
  "cloud-account",
  "cloud-marketplaces",
  "cloud-workers",
  "cloud-providers",
  "skills",
  "extensions",
  "environment",
  "advanced",
  "appearance",
  "recovery",
  "debug",
] as const;

export type WorkspacePreset = "starter" | "automation" | "minimal";

export type WorkspaceConnectionStatus = "idle" | "connecting" | "connected" | "error";

export type WorkspaceConnectionState = {
  status: WorkspaceConnectionStatus;
  message?: string | null;
  checkedAt?: number | null;
};

export type ResetOpenworkMode = "onboarding" | "all";

export type WorkspaceBlueprintStarterKind = "prompt" | "session" | "action";

export type WorkspaceBlueprintStarterAction = "connect-openai";

export type WorkspaceBlueprintStarter = {
  id?: string | null;
  kind?: WorkspaceBlueprintStarterKind | null;
  title?: string | null;
  description?: string | null;
  prompt?: string | null;
  action?: WorkspaceBlueprintStarterAction | null;
};

export type WorkspaceOpenworkConfig = {
  version: number;
  workspace?: {
    name?: string | null;
    createdAt?: number | null;
    preset?: string | null;
  } | null;
  authorizedRoots: string[];
  reload?: {
    auto?: boolean;
    resume?: boolean;
  } | null;
};

export type SkillCard = {
  name: string;
  displayName?: string;
  displayIcon?: string;
  /** 资产平台图标下载地址（需鉴权拉取，与专家工作区技能一致）。 */
  iconDownloadUrl?: string;
  path: string;
  description?: string;
  trigger?: string;
};

export type PluginInstallStep = {
  title: string;
  description: string;
  command?: string;
  url?: string;
  path?: string;
  note?: string;
};

export type PluginScope = "project" | "global";

export type McpServerSource = "config.project" | "config.global" | "config.remote";

export type McpStatus =
  | { status: "connected" }
  | { status: "disabled" }
  | { status: "failed"; error: string }
  | { status: "needs_auth" }
  | { status: "needs_client_registration"; error: string };

export type McpStatusMap = Record<string, McpStatus>;

export type ReloadReason = "plugins" | "skills" | "mcp" | "config" | "agents" | "commands";

export type ReloadTrigger = {
  type: "skill" | "plugin" | "config" | "mcp" | "agent" | "command";
  name?: string;
  action?: "added" | "removed" | "updated";
  path?: string;
};

export type PendingPermission = ApiPermissionRequest & {
  receivedAt: number;
};

export type PendingQuestion = QuestionRequest & {
  receivedAt: number;
};

export type TodoItem = {
  id: string;
  content: string;
  status: string;
  priority: string;
};

export type ModelRef = {
  providerID: string;
  modelID: string;
};

export type ModelBehaviorOption = {
  value: string | null;
  label: string;
  description: string;
};

export type ModelOption = {
  providerID: string;
  modelID: string;
  title: string;
  description?: string;
  /** Model-specific description displayed on hover. */
  featureDescription?: string;
  /** 云端目录下发的模型倍率（积分消耗统计），行右侧以 `0.31x` 形式展示；
   *  缺失（云端未配置/非官方模型）不显示。 */
  modelRatio?: number;
  footer?: string;
  behaviorTitle: string;
  behaviorLabel: string;
  behaviorDescription: string;
  behaviorValue: string | null;
  behaviorOptions?: ModelBehaviorOption[];
  disabled?: boolean;
  isFree: boolean;
  isConnected: boolean;
  isRecommended?: boolean;
};

export type SelectedSessionSnapshot = {
  session: Session | null;
  status: string;
  modelLabel: string;
};

export type WorkspaceState = {
  active: WorkspaceInfo | null;
  path: string;
  root: string;
};

export type PluginState = {
  scope: PluginScope;
  config: OpencodeConfigFile | null;
  list: string[];
};

export type WorkspaceDisplay = WorkspaceInfo & {
  name: string;
};

export type UpdateHandle = {
  available: boolean;
  currentVersion: string;
  version: string;
  date?: string;
  body?: string;
  rawJson: Record<string, unknown>;
  close: () => Promise<void>;
  download: (onEvent?: (event: any) => void) => Promise<void>;
  install: () => Promise<void>;
  downloadAndInstall: (onEvent?: (event: any) => void) => Promise<void>;
};
