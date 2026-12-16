import type { ExecutionIdentity } from "@openwork/types/execution-identity";
import { ExecutionIdentityStaleError } from "@openwork/types/execution-identity";
import { getIdentitySnapshot } from "./execution-identity";
import { qualifyClient } from "./qualified-client";
import type { DefaultWorkspaceBootstrapResult } from "@openwork/types/workspace-bootstrap";
import { createExecutionRequestScope, type ExecutionRequestScope } from "./execution-request";
import type { Message, Part, Session, Todo } from "@opencode-ai/sdk/v2/client";
import { t } from "@/i18n";
import { isMobileWorkConnectorErrorId } from "@openwork/types/connector-errors";
import {
  formatMobileWorkError,
  isMobileWorkErrorId,
  resolveMobileWorkError,
  resolveMobileWorkConnectorError,
  resolveMobileWorkHttpError,
} from "@/react-app/domains/shared/errors/mobilework-error";
import { redactMobileWorkDiagnosticText } from "@openwork/types/error-diagnostics";
import {
  classifyMobileWorkHttpStatus,
  isMobileWorkErrorCode,
  MOBILEWORK_HTTP_ERROR_DEFINITIONS,
  type MobileWorkErrorAction,
  type MobileWorkErrorRetryability,
} from "@openwork/types/errors";
import { desktopFetch } from "./desktop";
import { isDesktopRuntime } from "../utils";
import {
  recordRuntimeRequestOutcome,
  runtimePhaseForHttpStatus,
  serverEndpointKey,
} from "./runtime-availability";
import type { ExecResult, OpencodeConfigFile, WorkspaceInfo, WorkspaceList } from "./desktop";

export type OpenworkServerCapabilities = {
  skills: { read: boolean; write: boolean; source: "openwork" | "opencode" };
  hub?: {
    skills?: {
      read: boolean;
      install: boolean;
      repo?: { owner: string; name: string; ref: string };
    };
  };
  plugins: { read: boolean; write: boolean };
  mcp: { read: boolean; write: boolean };
  commands: { read: boolean; write: boolean };
  config: { read: boolean; write: boolean };
  sandbox?: { enabled: boolean; backend: "none" | "docker" | "container" };
  proxy?: { opencode: boolean };
  toolProviders?: {
    browser?: {
      enabled: boolean;
      placement: "in-sandbox" | "host-machine" | "client-machine" | "external";
      mode: "none" | "headless" | "interactive";
    };
    files?: {
      injection: boolean;
      outbox: boolean;
      resultFileFinalizer?: boolean;
      inboxPath: string;
      outboxPath: string;
      /** 新任务产物目录的命名模式（`YYYY-MM-DD-HH-mm-ss`，任务创建时刻）。 */
      artifactDirName?: string;
      maxBytes: number;
    };
  };
};

export type OpenworkServerStatus = "connected" | "disconnected" | "limited";

/** MobileWork 知识中心 —— GET /knowledge/list 响应条目（snake_case 与服务端契约一致）。 */
export type OpenworkKnowledgeListItem = {
  /** 知识库 UUID */
  id: string;
  /** 知识库名称 */
  name: string;
  /** 源文件绝对目录列表 */
  source_dir: string[];
  /** 知识库（wiki）绝对目录 */
  wiki_dir: string;
  /** 知识库状态：create 创建中 / update 更新中 / ready 可用 */
  status: "create" | "update" | "ready";
  /** 知识库描述 */
  desc: string;
  /** 是否开启引用 */
  open_ref: boolean;
  /** 解析模型 ID */
  model_id: string;
  /** 是否自动更新 */
  open_update: boolean;
  /** 自动更新时间（HH:mm） */
  update_time: string;
  /** 是否生成记忆 */
  open_memory_gen: boolean;
  /** 会话中使用记忆 */
  open_memory_session: boolean;
  /** 知识库存放位置（绝对目录；wiki/知识卡片/记忆文件均在其下） */
  storage_dir: string;
  /** 创建时间（YYYY-MM-DD HH:mm）；旧知识库没有此字段。 */
  created_at?: string;
  /** 最近更新时间（服务端返回时已格式化，YYYY-MM-DD HH:mm） */
  updated_at: string;
  /** 资源索引提示：源文件/Wiki/知识卡片/记忆目录任一本地缺失时返回告警文案，
   *  全部存在时为空串；前端据非空值展示「资源索引丢失」告警横幅。 */
  index_message: string;
};

/**
 * MobileWork 知识中心统一响应信封（SSOT）：所有 /knowledge/* 接口均返回
 * `{ success, message, data }`，具体接口只需指定 data 载荷类型。
 */
export type OpenworkKnowledgeResponse<T> = {
  /** 是否成功："true" 成功，"false" 失败 */
  success: "true" | "false";
  message: string;
  /** 业务载荷：object / string / list，依接口而定 */
  data: T;
};

export type OpenworkKnowledgeListResponse = OpenworkKnowledgeResponse<OpenworkKnowledgeListItem[]>;

/** MobileWork 知识卡片列表项（服务端 snake_case 契约）。 */
export type OpenworkKnowledgeCardKind = "concept" | "entity";

export type OpenworkKnowledgeCardListItem = {
  id: string;
  title: string;
  summary: string;
  tags: OpenworkKnowledgeCardKind[];
  updated_at: string;
};

export type OpenworkKnowledgeRelatedCard = OpenworkKnowledgeCardListItem & {
  shared_wiki_count: number;
};

export type OpenworkKnowledgeRelatedWiki = {
  id: string;
  title: string;
  summary: string;
  updated_at: string;
  relative_path: string;
};

/** Markdown YAML 头部的受控字段。未知字段不会跨接口暴露。 */
export type OpenworkKnowledgeDocumentMetadata = {
  tags: string[];
  date: string;
  sources: string[];
  summary: string;
};

export type OpenworkKnowledgeCardDetail = OpenworkKnowledgeCardListItem & {
  metadata: OpenworkKnowledgeDocumentMetadata;
  content: string;
  related_cards: OpenworkKnowledgeRelatedCard[];
  related_wikis: OpenworkKnowledgeRelatedWiki[];
};

export type OpenworkKnowledgeWikiPreview = OpenworkKnowledgeRelatedWiki & {
  metadata: OpenworkKnowledgeDocumentMetadata;
  content: string;
};

export type OpenworkKnowledgeCardListResponse = OpenworkKnowledgeResponse<OpenworkKnowledgeCardListItem[]>;
export type OpenworkKnowledgeCardDetailResponse = OpenworkKnowledgeResponse<OpenworkKnowledgeCardDetail>;

export type OpenworkKnowledgeGraphNode = {
  id: string;
  label: string;
  kind: OpenworkKnowledgeCardKind;
  has_source: boolean;
  has_content: boolean;
};

export type OpenworkKnowledgeGraphEdge = {
  id: string;
  source: string;
  target: string;
  label: string;
  strength: "strong" | "weak";
};

export type OpenworkKnowledgeGraph = {
  nodes: OpenworkKnowledgeGraphNode[];
  edges: OpenworkKnowledgeGraphEdge[];
};

export type OpenworkKnowledgeGraphResponse = OpenworkKnowledgeResponse<OpenworkKnowledgeGraph>;
export type OpenworkKnowledgeWikiPreviewResponse = OpenworkKnowledgeResponse<OpenworkKnowledgeWikiPreview>;

/**
 * MobileWork 知识中心 —— Wiki 文件管理契约类型（与服务端
 * service/knowledge-wiki-service.ts 对齐）。
 *
 * 服务端以知识库 wiki_dir 自身为根节点（目录名 wiki），其下仅保留
 * concepts / entities / sources 三个子目录递归构建树形结构：目录节点带
 * children 数组，文件节点为叶子。节点无独立 id 字段，唯一标识由
 * path（绝对路径）承担。
 */
export type OpenworkKnowledgeWikiNodeType = "file" | "directory";

export type OpenworkKnowledgeWikiTreeNode = {
  /** 节点类型：file 文件 / directory 目录 */
  type: OpenworkKnowledgeWikiNodeType;
  /** 节点名（不含目录） */
  name: string;
  /** 节点绝对路径（亦用作前端唯一标识） */
  path: string;
  /** 相对 Wiki 根目录（wiki_dir）的 POSIX 路径；根节点（wiki_dir 自身）为空串 */
  relative_path: string;
  /** 子节点列表（仅目录节点有） */
  children?: OpenworkKnowledgeWikiTreeNode[];
};

export type OpenworkKnowledgeWikiTreeResponse =
  OpenworkKnowledgeResponse<OpenworkKnowledgeWikiTreeNode[]>;

/** 单个 Wiki 文件内容响应载荷。 */
export type OpenworkKnowledgeWikiFileContent = {
  /** 文件绝对路径 */
  path: string;
  /** Markdown 一级标题或文件名 */
  title: string;
  /** YAML 头部的受控字段 */
  metadata: OpenworkKnowledgeDocumentMetadata;
  /** 文件文本内容 */
  content: string;
  /** 当前文档中 [[sources/xxx]] 链接指向的关联 Wiki 文档列表 */
  related_wikis: OpenworkKnowledgeRelatedWiki[];
  /** 当前文档中 [[concepts/xxx]] / [[entities/xxx]] 链接指向的关联知识卡片列表 */
  related_cards: OpenworkKnowledgeRelatedCard[];
};

export type OpenworkKnowledgeWikiFileContentResponse =
  OpenworkKnowledgeResponse<OpenworkKnowledgeWikiFileContent>;

/** PUT /knowledge/:id/wiki/file 响应信封：data 固定为空串，message 为保存结果提示。 */
export type OpenworkKnowledgeWikiFileSaveResponse = OpenworkKnowledgeResponse<string>;

/**
 * 知识库日志条目（与服务端 service/knowledge-log-service.ts 对齐：
 * 新格式 `## [YYYY-MM-DD HH:mm] 动作 | 对象类型 | 对象名称`，
 * 旧格式按 ingest→新增 / query·lint→变更、对象类型 源文件 兼容映射；
 * 旧条目 time 只有 YYYY-MM-DD）。
 */
export type OpenworkKnowledgeLogEntry = {
  /** 操作时间：YYYY-MM-DD HH:mm（旧格式条目为 YYYY-MM-DD） */
  time: string;
  /** 操作动作：新增 / 变更 / 删除（未知动作原样保留） */
  action: string;
  /** 对象类型：实体 / 概念 / 源文件（旧格式条目统一为 源文件） */
  objectType: string;
  /** 对象名称：被操作对象标题 */
  objectName: string;
  /** 条目正文残留（无法归入字段的内容），无则缺省 */
  detail?: string;
};

/** 知识库日志分页响应载荷（与服务端 service/knowledge-log-service.ts 对齐）。 */
export type OpenworkKnowledgeLogPage = {
  /** 本页条目（服务端已按时间倒序，最新置顶） */
  entries: OpenworkKnowledgeLogEntry[];
  /** 是否还有更早的历史日志可拉取 */
  hasMore: boolean;
  /** 下一页起始偏移 */
  nextOffset: number;
};

export type OpenworkKnowledgeLogResponse =
  OpenworkKnowledgeResponse<OpenworkKnowledgeLogPage>;

/**
 * MobileWork 知识中心 —— 源文件管理契约类型（与服务端
 * service/knowledge-source-service.ts 对齐）。
 *
 * 源文件目录来自知识库配置的 source_dir 字段（绝对目录数组），可包含多个
 * 独立的源数据根目录；服务端为每个根目录独立构建子树，返回森林结构
 * （每个根节点的 relative_path 为空串）。
 */
export type OpenworkKnowledgeSourceNodeType = "file" | "directory";

export type OpenworkKnowledgeSourceTreeNode = {
  /** 节点类型：file 文件 / directory 目录 */
  type: OpenworkKnowledgeSourceNodeType;
  /** 节点名（不含目录）；根节点取 source_dir 项的 basename */
  name: string;
  /** 节点绝对路径（亦用作前端唯一标识） */
  path: string;
  /** 相对其所属 source_dir 根目录的 POSIX 路径；根节点为空串 */
  relative_path: string;
  /** 目录节点是否仍可创建子目录；仅目录节点返回。 */
  can_create_directory?: boolean;
  /**
   * 文件状态（仅文件节点；来自 knowledge-file-status-service，
   * 未命中状态记录时服务端回退 "unparsed"）。取值见
   * knowledge-data.ts 的 KnowledgeFileStatus 联合类型。
   */
  status?: string;
  /**
   * 文件状态消息（仅文件节点；失败/无法解析等状态的过程消息）。
   */
  message?: string;
  /** 子节点列表（仅目录节点有） */
  children?: OpenworkKnowledgeSourceTreeNode[];
};

export type OpenworkKnowledgeSourceTreeResponse =
  OpenworkKnowledgeResponse<OpenworkKnowledgeSourceTreeNode[]>;

export type OpenworkKnowledgeMemoryListItem = {
  id: string;
  title: string;
  summary: string;
  updated_at: string;
};

export type OpenworkKnowledgeMemoryDetail = OpenworkKnowledgeMemoryListItem & {
  content: string;
};

export type OpenworkKnowledgeMemoryListResponse = OpenworkKnowledgeResponse<OpenworkKnowledgeMemoryListItem[]>;
export type OpenworkKnowledgeMemoryDetailResponse = OpenworkKnowledgeResponse<OpenworkKnowledgeMemoryDetail>;
export type OpenworkKnowledgeMemoryDeleteResponse = OpenworkKnowledgeResponse<{ id: string }>;

/** data 为被重命名的知识库 ID。 */
export type OpenworkKnowledgeRenameResponse = OpenworkKnowledgeResponse<string>;

/** POST /knowledge/check_name 响应信封：data.exists=true 表示知识库名称已被占用。 */
export type OpenworkKnowledgeNameCheckResponse = OpenworkKnowledgeResponse<{ exists: boolean }>;

/** GET /knowledge/default_storage_root 响应信封：data.default_storage_root 为知识库
 *  默认存储根（默认路径模式下知识库目录创建于 <默认存储根>/<知识库名> 下）。 */
export type OpenworkKnowledgeDefaultStorageRootResponse = OpenworkKnowledgeResponse<{
  default_storage_root: string;
}>;

/** data 为被刷新的知识库 ID。 */
export type OpenworkKnowledgeRefreshResponse = OpenworkKnowledgeResponse<string>;

/** POST /knowledge/full_update 响应信封：data 为知识库 ID，message 汇总本次更新的成功/失败数量。 */
export type OpenworkKnowledgeFullUpdateResponse = OpenworkKnowledgeResponse<string>;

export type OpenworkKnowledgeParseStage =
  | "parse_source"
  | "read_source"
  | "build_summary"
  | "extract_entities"
  | "extract_concepts"
  | "ingest"
  | "completed";

/** GET /knowledge/:id/progress 响应载荷：全量/单文件解析共享的文件级进度。 */
export type OpenworkKnowledgeParseProgress = {
  /** 进度接口从持久化执行记录读取；解析中或最新批次未全部成功时为空。 */
  readonly completionBatchId?: string | null;
  readonly pause?: { readonly batchId: string; readonly createdAt: number; readonly message: string } | null;
  readonly isActive: boolean;
  readonly stage: OpenworkKnowledgeParseStage;
  readonly message: string;
  readonly currentFile: string | null;
  /** 展示分子 = 已完成文件 + 当前解析中的文件。 */
  readonly processedCount: number;
  /** 已完成文件数，不含正在解析中的文件。 */
  readonly completedCount: number;
  readonly totalCount: number;
};

export type OpenworkKnowledgeParseProgressResponse =
  OpenworkKnowledgeResponse<OpenworkKnowledgeParseProgress>;

/** POST /knowledge/parse_source 响应信封：data 为统一解析队列处理后的单文件摄入结果。 */
export type OpenworkKnowledgeParseSourceResponse = OpenworkKnowledgeResponse<{
  file: string;
  status: string;
  message: string;
}>;

/** PUT /knowledge/:id/source/file 响应信封：data 固定为空串，message 为保存结果提示。 */
export type OpenworkKnowledgeSourceFileSaveResponse = OpenworkKnowledgeResponse<string>;

/** POST /knowledge/:id/source/create-file 响应信封：data 为 { path, name }。 */
export type OpenworkKnowledgeSourceCreateFileResponse = OpenworkKnowledgeResponse<{ path: string; name: string }>;

/** POST /knowledge/:id/source/create-directory 响应信封：data 为 { path, name }。 */
export type OpenworkKnowledgeSourceCreateDirectoryResponse = OpenworkKnowledgeResponse<{ path: string; name: string }>;

/** PUT /knowledge/:id/source/rename 响应信封：data 为 { path, name }。 */
export type OpenworkKnowledgeSourceRenameResponse = OpenworkKnowledgeResponse<{ path: string; name: string }>;

/** DELETE /knowledge/:id/source/item 响应信封：data 为被删除节点。 */
export type OpenworkKnowledgeSourceDeleteResponse = OpenworkKnowledgeResponse<{
  path: string;
  name: string;
  /** delete_wiki=true 时的级联清理结果摘要；未请求级联时缺省。 */
  wiki_deleted?: {
    deleted_pages: string[];
    deleted_raw_files: string[];
    rewritten_files: string[];
    /** frontmatter sources 的 wikilink 写法被规范为裸引用并重写的页面。 */
    canonicalized_files: string[];
    /** frontmatter sources 条目解析不到任何已知源的 `file ← entry` 描述。 */
    unresolved_sources: string[];
    errors: string[];
  };
}>;

export type OpenworkKnowledgeSourceDragRequest =
  | {
      operation: "import";
      source_path: string | string[];
      target: "root" | "directory";
      target_dir?: string;
      conflict_strategy?: "rename" | "skip";
    }
  | { operation: "transfer"; source_path: string; target_dir: string };
export type OpenworkKnowledgeSourceDragResponse = OpenworkKnowledgeResponse<{
  path: string;
  name: string;
  operation: "import" | "move" | "copy";
  imported_count?: number;
  skipped_count?: number;
}>;

/** data 为被移除的知识库 ID。 */
export type OpenworkKnowledgeRemoveResponse = OpenworkKnowledgeResponse<string>;

/** POST /knowledge/add_source 响应信封：data 为新增源目录配置的知识库 ID。 */
export type OpenworkKnowledgeSourceAddResponse = OpenworkKnowledgeResponse<string>;

/** POST /knowledge/remove_source 响应信封：data 为移除源目录配置的知识库 ID。 */
export type OpenworkKnowledgeSourceRemoveResponse = OpenworkKnowledgeResponse<string>;

/** GET /knowledge/:id 响应信封：data 为单个知识库条目。 */
export type OpenworkKnowledgeItemResponse = OpenworkKnowledgeResponse<OpenworkKnowledgeListItem>;

/**
 * POST /knowledge/create 响应信封：业务失败（名称重复、存放位置校验失败等）服务端
 * 不抛 HTTP 错误，统一以 HTTP 200 返回 { success:"false", message, data:"" }，
 * 调用方需按 success 判别成败后再取 data。
 */
export type OpenworkKnowledgeCreateResponse =
  | { success: "true"; message: string; data: OpenworkKnowledgeListItem }
  | { success: "false"; message: string; data: "" };

/** POST /knowledge/update_config 响应信封：data 为被更新配置的知识库 ID。 */
export type OpenworkKnowledgeConfigUpdateResponse = OpenworkKnowledgeResponse<string>;

/** POST /knowledge/change_storage 响应信封：data 为变更存储目录的知识库 ID。 */
export type OpenworkKnowledgeStorageChangeResponse = OpenworkKnowledgeResponse<string>;

/** POST /knowledge/file_info 响应载荷：文件属性信息。 */
export type OpenworkKnowledgeFileInfo = {
  /** 文件名（含扩展名） */
  file_name: string;
  /** 文件所在目录（绝对路径） */
  directory: string;
  /** 文件大小（字节） */
  file_size: number;
};

/** POST /knowledge/file_info 响应信封。 */
export type OpenworkKnowledgeFileInfoResponse = OpenworkKnowledgeResponse<OpenworkKnowledgeFileInfo>;

/** MobileWork 知识中心 —— GET /knowledge/models 响应条目（仅非敏感字段）。 */
export type OpenworkKnowledgeModelItem = {
  /** 模型 ID（用作知识库 model_id 字段的值） */
  id: string;
  /** 模型名称（展示用） */
  name: string;
  /** 是否启用 */
  enabled: boolean;
};

export type OpenworkKnowledgeModelListResponse = OpenworkKnowledgeResponse<OpenworkKnowledgeModelItem[]>;

export type OpenworkServerDiagnostics = {
  ok: boolean;
  version: string;
  uptimeMs: number;
  readOnly: boolean;
  corsOrigins: string[];
  workspaceCount: number;
  activeWorkspaceId?: string | null;
  selectedWorkspaceId?: string | null;
  workspace: OpenworkWorkspaceInfo | null;
  authorizedRoots: string[];
  server: { host: string; port: number; configPath?: string | null };
  tokenSource: { client: string; host: string };
};

export type OpenworkRuntimeServiceName = "openwork-server" | "opencode";

export type OpenworkRuntimeServiceSnapshot = {
  name: OpenworkRuntimeServiceName;
  enabled: boolean;
  running: boolean;
  targetVersion: string | null;
  actualVersion: string | null;
  upgradeAvailable: boolean;
};

export type OpenworkEngineRuntimeState = "ready" | "restarting" | "down";

/**
 * 托管引擎运行时快照（`GET /engine/runtime`）。`managed=false` 表示非托管引擎
 * （外部 base URL），引擎不可用 toast 不介入。`down` = 自动重拉次数已用尽，
 * 等用户手动「重启引擎」。
 */
export type OpenworkEngineRuntimeStatus = {
  managed: boolean;
  state: OpenworkEngineRuntimeState;
  attempts: { used: number; max: number };
  lastError: string | null;
};

export type OpenworkRuntimeSnapshot = {
  ok: boolean;
  worker?: {
    workspace: string;
    sandboxMode: string;
  };
  upgrade?: {
    status: "idle" | "running" | "failed";
    startedAt: number | null;
    finishedAt: number | null;
    error: string | null;
    operationId: string | null;
    services: OpenworkRuntimeServiceName[];
  };
  services: OpenworkRuntimeServiceSnapshot[];
};

export type OpenworkServerSettings = {
  urlOverride?: string;
  portOverride?: number;
  token?: string;
  hostToken?: string;
  remoteAccessEnabled?: boolean;
};

export type OpenworkWorkspaceInfo = WorkspaceInfo;

export type OpenworkWorkspaceList = {
  items: OpenworkWorkspaceInfo[];
  workspaces?: WorkspaceInfo[];
  activeId?: string | null;
};

export type OpenworkRemoteWorkspacePatch = {
  baseUrl: string;
  openworkHostUrl?: string | null;
  openworkToken?: string | null;
  displayName?: string | null;
  directory?: string | null;
  remoteType: "openwork" | "opencode";
  opencode?: {
    baseUrl?: string | null;
    directory?: string | null;
    username?: string | null;
    password?: string | null;
  } | null;
};

export type OpenworkSessionMessage = {
  info: Message;
  parts: Part[];
};

export type OpenworkSessionSnapshot = {
  session: Session;
  messages: OpenworkSessionMessage[];
  todos: Todo[];
  status:
    | { type: "idle" }
    | { type: "busy" }
    | { type: "retry"; attempt: number; message: string; next: number };
};

export type OpenworkPluginItem = {
  spec: string;
  source: "config" | "dir.project" | "dir.global";
  scope: "project" | "global";
  path?: string;
};

export type OpenworkSkillItem = {
  name: string;
  path: string;
  description: string;
  scope: "project" | "global";
  trigger?: string;
};

export type OpenworkSkillContent = {
  item: OpenworkSkillItem;
  content: string;
};

export type OpenworkWorkspaceFileContent = {
  path: string;
  content: string;
  /** 服务端探测到的文件编码（utf-8 / utf-8-bom / gb18030 / utf-16le / utf-16be），保存时回传以按原编码写回。 */
  encoding?: string;
  bytes: number;
  updatedAt: number;
};

export type OpenworkWorkspaceFileWriteResult = {
  ok: boolean;
  path: string;
  bytes: number;
  updatedAt: number;
  revision?: string;
};

export type OpenworkAuthorizedFoldersResponse = {
  folders: string[];
  hiddenCount: number;
  workspaceRoot: string;
};

export type OpenworkAuthorizedFoldersUpdateResponse = {
  folders: string[];
  hiddenCount: number;
  updatedAt: number;
};

export type OpenworkRuntimeConfigMigrationResult = {
  migrated: boolean;
  keys: string[];
  legacyKeys: string[];
  userOpencodeKeys: string[];
  updatedAt: number | null;
  legacyError?: string | null;
};

export type OpenworkRuntimeSkillsPayload = {
  enabled: Record<string, boolean>;
};

export type OpenworkRuntimeSkillsUpdateResult = {
  updatedAt: number;
  path: string;
  permission: Record<string, "allow" | "deny">;
  application: import("@openwork/mobilework-paths/skill-policy").SkillApplicationState;
};

export type OpenworkExpertMetaPayload = {
  agentId: string;
  assetId: string;
  assetName: string;
  /** "group" when the summoned asset is a 专家团 (kind "group"); reports into expertGroupList. */
  kind?: "expert" | "group";
  /** 专家团静态成员 agent id 清单（kind="group" 时上报 expertGroupList.expertIds）。 */
  memberIds?: string[];
  /** 专家/数智员工类型（接口 §3.6 agentType）：1=MobileWork 专家（默认），2=数智员工。 */
  agentType?: 1 | 2;
};

export type OpenworkExpertMetaResult = {
  ok: true;
};

/** Connector MCP server → 资产 id/name，供上报模块把引擎工具 id 映射回资产。 */
export type OpenworkToolMetaPayload = {
  /** Connector id — the renderer writes it as the MCP server name in opencode.jsonc. */
  serverName: string;
  assetId: string;
  assetName: string;
};

export type OpenworkToolMetaResult = {
  ok: true;
};

function arrayBufferToBase64(data: ArrayBuffer): string {
  const bytes = new Uint8Array(data);
  let binary = "";
  const chunkSize = 0x8000;
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }
  return btoa(binary);
}

export type OpenworkCommandItem = {
  name: string;
  description?: string;
  template: string;
  agent?: string;
  model?: string | null;
  subtask?: boolean;
  scope: "workspace" | "global";
};

export type OpenworkMcpItem = {
  name: string;
  config: Record<string, unknown>;
  source: "config.project" | "config.global" | "config.remote";
  disabledByTools?: boolean;
};

export type OpenworkWorkspaceExport = {
  workspaceId: string;
  exportedAt: number;
  opencode?: Record<string, unknown>;
  openwork?: Record<string, unknown>;
  skills?: Array<{ name: string; description?: string; trigger?: string; content: string }>;
  commands?: Array<{ name: string; description?: string; template?: string }>;
  files?: Array<{ path: string; content: string }>;
};

export type OpenworkWorkspaceImportChange = {
  kind: "opencode" | "openwork" | "skill" | "command" | "file";
  action: "create" | "update" | "replace" | "delete" | "unchanged";
  label: string;
  path: string;
};

export type OpenworkWorkspaceImportPreview = {
  fingerprint: string;
  summary: {
    total: number;
    create: number;
    update: number;
    replace: number;
    delete: number;
    unchanged: number;
  };
  changes: OpenworkWorkspaceImportChange[];
};

export type OpenworkWorkspaceExportSensitiveMode = "auto" | "include" | "exclude";

export type OpenworkWorkspaceExportWarning = {
  id: string;
  label: string;
  detail: string;
};

export type OpenworkArtifactItem = {
  id: string;
  name?: string;
  path?: string;
  size?: number;
  createdAt?: number;
  updatedAt?: number;
  mime?: string;
};

export type OpenworkArtifactList = {
  items: OpenworkArtifactItem[];
};

/** A short-lived file-access lease scoped to a workspace (read-only here). */
export type OpenworkFileSession = {
  id: string;
  workspaceId: string;
  createdAt: number;
  expiresAt: number;
  ttlMs: number;
  canWrite: boolean;
};

/** One entry in a workspace file catalog snapshot. */
export type OpenworkCatalogEntry = {
  path: string;
  kind: "file" | "dir";
  size: number;
  mtimeMs: number;
  revision: string;
};

/** Response of `/files/sessions/:id/catalog/snapshot`. */
export type OpenworkCatalogSnapshot = {
  sessionId: string;
  workspaceId: string;
  generatedAt: number;
  total: number;
  truncated: boolean;
  nextAfter?: string;
  items: OpenworkCatalogEntry[];
};

export type OpenworkExtensionActionCall = {
  extensionId: string;
  action: string;
  args?: Record<string, unknown>;
  context?: Record<string, unknown>;
};

export type OpenworkExtensionActionResult = {
  ok: boolean;
  extensionId: string;
  action: string;
  result: unknown;
  context?: Record<string, unknown>;
};

export type OpenworkResolvedArtifactTarget = {
  id: string;
  kind: "file" | "url";
  value: string;
  name: string;
  preview: "browser" | "markdown" | "sheet" | "slides" | "image" | "pdf" | "html" | "text" | "external";
  confidence: number;
  reason: string;
  exists?: boolean;
  size?: number;
  updatedAt?: number;
  contentType?: string;
};

export type OpenworkWorkspaceFileStat = {
  ok: boolean;
  path: string;
  exists: boolean;
  kind?: "file" | "dir" | "other";
  size?: number;
  updatedAt?: number;
};

/**
 * HTML 预览 `<base href>` 的解析结果：被预览文件**所在目录**的绝对路径。
 * 默认工作空间下会是该会话的 per-session 子目录（详见服务端 files/preview-base）。
 */
export type OpenworkWorkspaceFilePreviewBase = {
  ok: boolean;
  path: string;
  directory: string;
};

/**
 * 工作区文件**本身**的绝对路径。与 `OpenworkWorkspaceFilePreviewBase` 同源
 * （服务端同一个 resolveWorkspaceFileAbsPath），但用途不同：那个是给预览签发
 * handle 用的目录，这个是给桌面「在文件夹中显示 / 用系统程序打开」用的文件路径。
 */
export type OpenworkWorkspaceFileAbsolutePath = {
  ok: boolean;
  path: string;
  absolutePath: string;
};

export type OpenworkInboxItem = {
  id: string;
  name?: string;
  path?: string;
  size?: number;
  updatedAt?: number;
};

export type OpenworkInboxList = {
  items: OpenworkInboxItem[];
};

export type OpenworkInboxUploadResult = {
  ok: boolean;
  /**
   * Path of the uploaded file RELATIVE TO THE MODEL'S WORKING DIRECTORY (the
   * session's directory), ready to inject into the prompt for the model to open
   * with its file tools — e.g. `.mobilework/inbox/<file>` (default
   * workspace) or `.mobilework/inbox/<sessionId>/<file>` (shared-root
   * workspace). The server decides the prefix; the client uses it verbatim.
   */
  path: string;
  bytes: number;
};

export type OpenworkUserEnvItem = {
  key: string;
  updatedAt: number;
  hasValue: boolean;
  value?: string;
};

export type OpenworkActor = {
  type: "remote" | "host";
  clientId?: string;
  tokenHash?: string;
};

export type OpenworkReloadTrigger = {
  type: "skill" | "plugin" | "config" | "mcp" | "agent" | "command";
  name?: string;
  action?: "added" | "removed" | "updated";
  path?: string;
};

export type OpenworkReloadEvent = {
  id: string;
  seq: number;
  workspaceId: string;
  reason: "plugins" | "skills" | "mcp" | "config" | "agents" | "commands";
  trigger?: OpenworkReloadTrigger;
  timestamp: number;
};

// Fallback for explicit server-mode URL derivation. Desktop local workers replace this
// with the persisted runtime-discovered port once the host reports it.
export const DEFAULT_MOBILEWORK_SERVER_PORT = 8787;

const STORAGE_URL_OVERRIDE = "openwork.server.urlOverride";
const STORAGE_PORT_OVERRIDE = "openwork.server.port";
const STORAGE_TOKEN = "openwork.server.token";
const STORAGE_HOST_AUTH_KEY = "openwork.server.hostToken";
const STORAGE_REMOTE_ACCESS = "openwork.server.remoteAccessEnabled";

export function normalizeOpenworkServerUrl(input: string) {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const withProtocol = /^https?:\/\//.test(trimmed) ? trimmed : `http://${trimmed}`;
  return withProtocol.replace(/\/+$/, "");
}

export function isLoopbackOpenworkServerUrl(input: string) {
  const normalized = normalizeOpenworkServerUrl(input) ?? "";
  if (!normalized) return false;
  try {
    const hostname = new URL(normalized).hostname.toLowerCase();
    return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1" || hostname === "[::1]";
  } catch {
    return false;
  }
}

export function parseOpenworkWorkspaceIdFromUrl(input: string) {
  const normalized = normalizeOpenworkServerUrl(input) ?? "";
  if (!normalized) return null;

  try {
    const url = new URL(normalized);
    const segments = url.pathname.split("/").filter(Boolean);
    const legacyIndex = segments.indexOf("w");
    if (legacyIndex >= 0 && segments[legacyIndex + 1]) {
      return decodeURIComponent(segments[legacyIndex + 1]);
    }
    const workspaceIndex = segments.indexOf("workspace");
    if (workspaceIndex >= 0 && segments[workspaceIndex + 1]) {
      return decodeURIComponent(segments[workspaceIndex + 1]);
    }
    return null;
  } catch {
    const match = normalized.match(/\/(?:w|workspace)\/([^/?#]+)/);
    if (!match?.[1]) return null;
    try {
      return decodeURIComponent(match[1]);
    } catch {
      return match[1];
    }
  }
}

export function buildOpenworkWorkspaceBaseUrl(hostUrl: string, workspaceId?: string | null) {
  const normalized = normalizeOpenworkServerUrl(hostUrl) ?? "";
  if (!normalized) return null;

  try {
    const url = new URL(normalized);
    const segments = url.pathname.split("/").filter(Boolean);
    const workspaceIndex = segments.indexOf("workspace");
    const legacyIndex = segments.indexOf("w");
    const mountIndex = workspaceIndex >= 0 ? workspaceIndex : legacyIndex;
    if (mountIndex >= 0 && segments[mountIndex + 1]) {
      const prefix = segments.slice(0, mountIndex).join("/");
      url.pathname = `${prefix ? `/${prefix}` : ""}/workspace/${encodeURIComponent(
        decodeURIComponent(segments[mountIndex + 1]),
      )}`;
      return url.toString().replace(/\/+$/, "");
    }

    const id = (workspaceId ?? "").trim();
    if (!id) return url.toString().replace(/\/+$/, "");

    const basePath = url.pathname.replace(/\/+$/, "");
    url.pathname = `${basePath}/workspace/${encodeURIComponent(id)}`;
    return url.toString().replace(/\/+$/, "");
  } catch {
    const id = (workspaceId ?? "").trim();
    if (!id) return normalized;
    return `${normalized.replace(/\/+$/, "")}/workspace/${encodeURIComponent(id)}`;
  }
}

const MOBILEWORK_INVITE_PARAM_URL = "ow_url";
const MOBILEWORK_INVITE_PARAM_TOKEN = "ow_token";
const MOBILEWORK_INVITE_PARAM_STARTUP = "ow_startup";
const MOBILEWORK_INVITE_PARAM_AUTO_CONNECT = "ow_auto_connect";

export type OpenworkConnectInvite = {
  url: string;
  token?: string;
  startup?: "server";
  autoConnect?: boolean;
};

export function readOpenworkConnectInviteFromSearch(input: string | URLSearchParams) {
  const search =
    typeof input === "string"
      ? new URLSearchParams(input.startsWith("?") ? input.slice(1) : input)
      : input;

  const rawUrl = search.get(MOBILEWORK_INVITE_PARAM_URL)?.trim() ?? "";
  const url = normalizeOpenworkServerUrl(rawUrl);
  if (!url) return null;

  const token = search.get(MOBILEWORK_INVITE_PARAM_TOKEN)?.trim() ?? "";
  const startupRaw = search.get(MOBILEWORK_INVITE_PARAM_STARTUP)?.trim() ?? "";
  const startup = startupRaw === "server" ? "server" : undefined;
  const autoConnect = search.get(MOBILEWORK_INVITE_PARAM_AUTO_CONNECT)?.trim() === "1";

  return {
    url,
    token: token || undefined,
    startup,
    autoConnect: autoConnect || undefined,
  } satisfies OpenworkConnectInvite;
}

export function stripOpenworkConnectInviteFromUrl(input: string) {
  try {
    const url = new URL(input);
    url.searchParams.delete(MOBILEWORK_INVITE_PARAM_URL);
    url.searchParams.delete(MOBILEWORK_INVITE_PARAM_TOKEN);
    url.searchParams.delete(MOBILEWORK_INVITE_PARAM_STARTUP);
    url.searchParams.delete(MOBILEWORK_INVITE_PARAM_AUTO_CONNECT);
    return url.toString();
  } catch {
    return input;
  }
}

export function readOpenworkServerSettings(): OpenworkServerSettings {
  if (typeof window === "undefined") return {};
  try {
    const urlOverride = normalizeOpenworkServerUrl(
      window.localStorage.getItem(STORAGE_URL_OVERRIDE) ?? "",
    );
    const portRaw = window.localStorage.getItem(STORAGE_PORT_OVERRIDE) ?? "";
    const portOverride = portRaw ? Number(portRaw) : undefined;
    const token = window.localStorage.getItem(STORAGE_TOKEN) ?? undefined;
    const hostToken = window.localStorage.getItem(STORAGE_HOST_AUTH_KEY) ?? undefined;
    const remoteAccessRaw = window.localStorage.getItem(STORAGE_REMOTE_ACCESS) ?? "";
    return {
      urlOverride: urlOverride ?? undefined,
      portOverride: Number.isNaN(portOverride) ? undefined : portOverride,
      token: token?.trim() || undefined,
      hostToken: hostToken?.trim() || undefined,
      remoteAccessEnabled: remoteAccessRaw === "1",
    };
  } catch {
    return {};
  }
}

export function writeOpenworkServerSettings(next: OpenworkServerSettings): OpenworkServerSettings {
  if (typeof window === "undefined") return next;
  try {
    const urlOverride = normalizeOpenworkServerUrl(next.urlOverride ?? "");
    const portOverride = typeof next.portOverride === "number" ? next.portOverride : undefined;
    const token = next.token?.trim() || undefined;
    const hostToken = next.hostToken?.trim() || undefined;
    const remoteAccessEnabled = next.remoteAccessEnabled === true;

    if (urlOverride) {
      window.localStorage.setItem(STORAGE_URL_OVERRIDE, urlOverride);
    } else {
      window.localStorage.removeItem(STORAGE_URL_OVERRIDE);
    }

    if (typeof portOverride === "number" && !Number.isNaN(portOverride)) {
      window.localStorage.setItem(STORAGE_PORT_OVERRIDE, String(portOverride));
    } else {
      window.localStorage.removeItem(STORAGE_PORT_OVERRIDE);
    }

    if (token) {
      window.localStorage.setItem(STORAGE_TOKEN, token);
    } else {
      window.localStorage.removeItem(STORAGE_TOKEN);
    }

    if (hostToken) {
      window.localStorage.setItem(STORAGE_HOST_AUTH_KEY, hostToken);
    } else {
      window.localStorage.removeItem(STORAGE_HOST_AUTH_KEY);
    }

    if (remoteAccessEnabled) {
      window.localStorage.setItem(STORAGE_REMOTE_ACCESS, "1");
    } else {
      window.localStorage.removeItem(STORAGE_REMOTE_ACCESS);
    }

    return readOpenworkServerSettings();
  } catch {
    return next;
  }
}

export function hydrateOpenworkServerSettingsFromEnv() {
  if (typeof window === "undefined") return;

  const envUrl = typeof import.meta.env?.VITE_MOBILEWORK_URL === "string"
    ? import.meta.env.VITE_MOBILEWORK_URL.trim()
    : "";
  const envPort = typeof import.meta.env?.VITE_MOBILEWORK_PORT === "string"
    ? import.meta.env.VITE_MOBILEWORK_PORT.trim()
    : "";
  const envToken = typeof import.meta.env?.VITE_MOBILEWORK_TOKEN === "string"
    ? import.meta.env.VITE_MOBILEWORK_TOKEN.trim()
    : "";
  const envHostToken = typeof import.meta.env?.VITE_MOBILEWORK_HOST_TOKEN === "string"
    ? import.meta.env.VITE_MOBILEWORK_HOST_TOKEN.trim()
    : "";

  if (!envUrl && !envPort && !envToken && !envHostToken) return;

  try {
    const current = readOpenworkServerSettings();
    const next: OpenworkServerSettings = { ...current };
    let changed = false;

    if (!current.urlOverride && envUrl) {
      next.urlOverride = normalizeOpenworkServerUrl(envUrl) ?? undefined;
      changed = true;
    }

    if (!current.portOverride && envPort) {
      const parsed = Number(envPort);
      if (Number.isFinite(parsed) && parsed > 0) {
        next.portOverride = parsed;
        changed = true;
      }
    }

    if (!current.token && envToken) {
      next.token = envToken;
      changed = true;
    }

    if (!current.hostToken && envHostToken) {
      next.hostToken = envHostToken;
      changed = true;
    }

    if (changed) {
      writeOpenworkServerSettings(next);
    }
  } catch {
    // ignore
  }
}

export class OpenworkServerError extends Error {
  response?: Response;
  status: number;
  errorId?: string;
  code: string;
  causeCode: string;
  diagnosticMessage: string;
  details?: unknown;
  retryable: MobileWorkErrorRetryability;
  action: MobileWorkErrorAction;
  traceId?: string;

  constructor(
    status: number,
    code: string,
    diagnosticMessage: string,
    details?: unknown,
    metadata: {
      causeCode?: string;
      retryable?: MobileWorkErrorRetryability;
      action?: MobileWorkErrorAction;
      traceId?: string;
      errorId?: string;
    } = {},
  ) {
    const presentation = metadata.errorId && isMobileWorkErrorId(metadata.errorId) && !isMobileWorkConnectorErrorId(metadata.errorId)
      ? resolveMobileWorkError(metadata.errorId)
      : metadata.errorId
      ? resolveMobileWorkConnectorError({
          errorId: metadata.errorId,
          code,
          causeCode: metadata.causeCode,
          diagnosticMessage,
          retryable: metadata.retryable,
          action: metadata.action,
          traceId: metadata.traceId,
          boundary: "server",
        })
      : resolveMobileWorkHttpError(status, code);
    const defaults = MOBILEWORK_HTTP_ERROR_DEFINITIONS[classifyMobileWorkHttpStatus(status)];
    super(formatMobileWorkError(presentation));
    this.name = "OpenworkServerError";
    this.status = status;
    this.errorId = metadata.errorId;
    this.code = presentation.code;
    this.causeCode = metadata.causeCode ?? (isMobileWorkErrorCode(code) ? "request_failed" : code);
    this.diagnosticMessage = redactMobileWorkDiagnosticText(diagnosticMessage);
    this.details = details;
    this.retryable = metadata.retryable ?? presentation.retryable ?? defaults.retryable;
    this.action = metadata.action ?? presentation.action ?? defaults.action;
    this.traceId = metadata.traceId;
  }
}

function errorString(value: unknown, key: string): string | undefined {
  if (!value || typeof value !== "object") return undefined;
  const field = Reflect.get(value, key);
  return typeof field === "string" && field.trim() ? field : undefined;
}

function errorRetryability(value: unknown): MobileWorkErrorRetryability | undefined {
  if (value === true || value === false || value === "conditional") return value;
  return undefined;
}

function errorAction(value: unknown): MobileWorkErrorAction | undefined {
  switch (value) {
    case "CHECK_INPUT":
    case "REAUTHENTICATE":
    case "REQUEST_PERMISSION":
    case "REFRESH":
    case "CHECK_ENVIRONMENT":
    case "OPEN_SETTINGS":
    case "RESOLVE_BLOCKER":
    case "COMPLETE_PREREQUISITE":
    case "REVIEW_RESULT":
    case "RECOVER_OR_SUPPORT":
    case "RETRY":
    case "RETRY_LATER":
    case "CONTACT_SUPPORT":
    case "NONE":
      return value;
    default:
      return undefined;
  }
}

function createOpenworkServerError(status: number, payload: unknown, fallbackMessage: string, response?: Response) {
  const responseCode = errorString(payload, "code") ?? "request_failed";
  const diagnosticMessage = errorString(payload, "diagnosticMessage") ?? errorString(payload, "message") ?? fallbackMessage;
  const details = payload && typeof payload === "object" ? Reflect.get(payload, "details") : undefined;
  return Object.assign(new OpenworkServerError(status, responseCode, diagnosticMessage, details, {
    causeCode: errorString(payload, "causeCode"),
    retryable: errorRetryability(payload && typeof payload === "object" ? Reflect.get(payload, "retryable") : undefined),
    action: errorAction(payload && typeof payload === "object" ? Reflect.get(payload, "action") : undefined),
    traceId: errorString(payload, "traceId"),
    errorId: errorString(payload, "errorId"),
  }), { response });
}

function buildHeaders(
  token?: string,
  hostToken?: string,
  extra?: Record<string, string>,
) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (hostToken) {
    headers["X-OpenWork-Host-Token"] = hostToken;
  }
  if (extra) {
    Object.assign(headers, extra);
  }
  return headers;
}

function buildAuthHeaders(token?: string, hostToken?: string, extra?: Record<string, string>) {
  const headers: Record<string, string> = {};
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (hostToken) {
    headers["X-OpenWork-Host-Token"] = hostToken;
  }
  if (extra) {
    Object.assign(headers, extra);
  }
  return headers;
}

// Use Tauri's fetch when running in the desktop app to avoid CORS issues.
// Stream URLs (SSE) bypass the plugin because its `fetch_read_body` IPC call
// blocks until the body closes — that freezes the webview for infinite bodies.
const MOBILEWORK_STREAM_URL_RE = /\/events(\b|\?)|\/event-stream\b|\/stream\b/;

function isStreamUrl(url: string): boolean {
  return MOBILEWORK_STREAM_URL_RE.test(url);
}

const resolveFetch = (url?: string) => {
  if (!isDesktopRuntime()) return globalThis.fetch;
  if (url && isStreamUrl(url)) {
    return typeof window !== "undefined" ? window.fetch.bind(window) : globalThis.fetch;
  }
  return desktopFetch;
};

const DEFAULT_MOBILEWORK_SERVER_TIMEOUT_MS = 10_000;

/**
 * 首次/boot 门控的任务列表加载预算:per-directory 实例冷启 60-120s+,期间请求在引擎内
 * 挂起、实例就绪即完成(请求完成本身就是就绪信号,无需轮询)。12s 的 sessionRead 会把
 * 这个「等待就绪」切断成超时。预算对齐 desktop 实例预热的 120s 上限(main.mjs engine
 * prewarm)+ 余量。稳态加载仍用 sessionRead。
 */
export const MOBILEWORK_SESSION_LIST_INITIAL_TIMEOUT_MS = 125_000;

/**
 * 语言无关的「请求超时」标记。超时消息本身是本地化文案(中文 / 10 种语言),用消息子串
 * 判断是否可重试极易漏判 —— 例如 session-route 的冷启动静默重试曾只匹配英文,导致中文
 * 「请求超时」被判为不可重试,把一次正常的冷启动超时升级成永久错误。给超时错误盖一个稳定
 * 的 name,调用方据此判定,不再依赖文案。
 */
export const MOBILEWORK_REQUEST_TIMEOUT_ERROR_NAME = "OpenworkRequestTimeoutError";

function createRequestTimeoutError(): Error {
  const error = new OpenworkServerError(
    504,
    "request_timeout",
    t("mw_settings.common.request_timed_out"),
  );
  error.name = MOBILEWORK_REQUEST_TIMEOUT_ERROR_NAME;
  return error;
}

/** 判断一个错误是否为(语言无关的)MobileWork 请求超时。 */
export function isOpenworkRequestTimeoutError(error: unknown): boolean {
  return error instanceof Error && error.name === MOBILEWORK_REQUEST_TIMEOUT_ERROR_NAME;
}

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

async function fetchWithTimeout(
  fetchImpl: FetchLike,
  url: string,
  requestInit: RequestInit,
  timeoutMs: number,
  executionScope?: ExecutionRequestScope,
): Promise<{ response: Response; data: ArrayBuffer }> {
  const init = executionScope?.request(requestInit) ?? requestInit;
  const controller = new AbortController();
  const signal = init.signal ? AbortSignal.any([controller.signal, init.signal]) : controller.signal;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let rejectAborted: (reason: unknown) => void = () => {};
  const aborted = new Promise<never>((_, reject) => { rejectAborted = reject; });
  const onAbort = () => {
    // 主动取消正文读取；仅让上层 Promise 超时会留下占用连接的旧请求。
    void reader?.cancel(signal.reason).catch(() => {});
    rejectAborted(signal.reason);
  };
  signal.addEventListener("abort", onAbort, { once: true });
  if (signal.aborted) onAbort();
  const timeoutId = Number.isFinite(timeoutMs) && timeoutMs > 0
    ? setTimeout(() => controller.abort(createRequestTimeoutError()), timeoutMs)
    : null;
  const consume = async () => {
    signal.throwIfAborted();
    const response = await fetchImpl(url, { ...init, signal });
    try {
      signal.throwIfAborted();
      executionScope?.assertCurrent();
    } catch (error) {
      void response.body?.cancel(error).catch(() => {});
      throw error;
    }
    reader = response.body?.getReader();
    const chunks: Uint8Array[] = [];
    let length = 0;
    try {
      if (reader) {
        for (;;) {
          const part = await reader.read();
          signal.throwIfAborted();
          if (part.done) break;
          chunks.push(part.value);
          length += part.value.byteLength;
        }
      }
    } finally {
      reader?.releaseLock();
      reader = undefined;
    }
    executionScope?.assertCurrent();
    const data = new ArrayBuffer(length);
    const bytes = new Uint8Array(data);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return { response, data };
  };
  try {
    const result = await Promise.race([consume(), aborted]);
    executionScope?.assertCurrent();
    recordRuntimeRequestOutcome(serverEndpointKey(url), runtimePhaseForHttpStatus(result.response.status));
    return result;
  } catch (error) {
    executionScope?.assertCurrent();
    recordRuntimeRequestOutcome(serverEndpointKey(url), "transient-failure");
    if (error instanceof OpenworkServerError) throw error;
    throw new OpenworkServerError(
      503,
      "network_unavailable",
      error instanceof Error ? error.message : "Network request failed",
    );
  } finally {
    if (timeoutId !== null) clearTimeout(timeoutId);
    signal.removeEventListener("abort", onAbort);
  }
}

async function requestJson<T>(
  baseUrl: string,
  path: string,
  options: { method?: string; token?: string; hostToken?: string; body?: unknown; timeoutMs?: number; executionScope?: ExecutionRequestScope } = {},
): Promise<T> {
  const url = `${baseUrl}${path}`;
  const fetchImpl = resolveFetch(url);
  const { response, data } = await fetchWithTimeout(
    fetchImpl,
    url,
    {
      method: options.method ?? "GET",
      headers: buildHeaders(options.token, options.hostToken),
      body: options.body ? JSON.stringify(options.body) : undefined,
    },
    options.timeoutMs ?? DEFAULT_MOBILEWORK_SERVER_TIMEOUT_MS,
    options.executionScope,
  );

  const text = new TextDecoder().decode(data);
  options.executionScope?.assertCurrent();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    if (!response.ok) throw createOpenworkServerError(response.status, null, response.statusText, response);
    throw createOpenworkServerError(502, null, "Server returned an invalid JSON response");
  }

  if (!response.ok) {
    throw createOpenworkServerError(response.status, json, response.statusText, response);
  }

  return json as T;
}

async function requestMultipartRaw(
  baseUrl: string,
  path: string,
  options: { method?: string; token?: string; hostToken?: string; body?: FormData; timeoutMs?: number; executionScope?: ExecutionRequestScope } = {},
): Promise<{ ok: boolean; status: number; text: string }>{
  const url = `${baseUrl}${path}`;
  const fetchImpl = resolveFetch(url);
  const { response, data } = await fetchWithTimeout(
    fetchImpl,
    url,
    {
      method: options.method ?? "POST",
      headers: buildAuthHeaders(options.token, options.hostToken),
      body: options.body,
    },
    options.timeoutMs ?? DEFAULT_MOBILEWORK_SERVER_TIMEOUT_MS,
    options.executionScope,
  );
  const text = new TextDecoder().decode(data);
  options.executionScope?.assertCurrent();
  return { ok: response.ok, status: response.status, text };
}

async function requestBinary(
  baseUrl: string,
  path: string,
  options: { method?: string; token?: string; hostToken?: string; timeoutMs?: number; executionScope?: ExecutionRequestScope } = {},
): Promise<{ data: ArrayBuffer; contentType: string | null; filename: string | null }>{
  const url = `${baseUrl}${path}`;
  const fetchImpl = resolveFetch(url);
  const { response, data } = await fetchWithTimeout(
    fetchImpl,
    url,
    {
      method: options.method ?? "GET",
      headers: buildAuthHeaders(options.token, options.hostToken),
    },
    options.timeoutMs ?? DEFAULT_MOBILEWORK_SERVER_TIMEOUT_MS,
    options.executionScope,
  );

  if (!response.ok) {
    const text = new TextDecoder().decode(data);
    options.executionScope?.assertCurrent();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    throw createOpenworkServerError(response.status, json, response.statusText, response);
  }

  const contentType = response.headers.get("content-type");
  const disposition = response.headers.get("content-disposition") ?? "";
  const filenameMatch = disposition.match(/filename\*=UTF-8''([^;]+)|filename="?([^";]+)"?/i);
  const filenameRaw = filenameMatch?.[1] ?? filenameMatch?.[2] ?? null;
  const filename = filenameRaw ? decodeURIComponent(filenameRaw) : null;
  options.executionScope?.assertCurrent();
  return { data, contentType, filename };
}

export function createOpenworkServerClient(options: { baseUrl: string; token?: string; hostToken?: string; expectedIdentity?: ExecutionIdentity; assertCurrent?: () => void }) {
  const baseUrl = options.baseUrl.replace(/\/+$/, "");
  const token = options.token;
  const hostToken = options.hostToken;
  const identity = options.expectedIdentity ?? (isDesktopRuntime() ? getIdentitySnapshot().identity : null);
  const identityScope = createExecutionRequestScope(baseUrl, identity ?? undefined);
  const assertCurrent = () => {
    if (isDesktopRuntime() && !identity) throw new ExecutionIdentityStaleError();
    identityScope?.assertCurrent();
    options.assertCurrent?.();
  };
  const executionScope = {
    assertCurrent,
    request(init: RequestInit): RequestInit { assertCurrent(); return identityScope?.request(init) ?? init; },
  };
  const scopedJson = <T>(url: string, path: string, input: Parameters<typeof requestJson>[2] = {}) =>
    requestJson<T>(url, path, { ...input, executionScope });
  const scopedBinary = (url: string, path: string, input: Parameters<typeof requestBinary>[2] = {}) =>
    requestBinary(url, path, { ...input, executionScope });
  const scopedMultipart = (url: string, path: string, input: Parameters<typeof requestMultipartRaw>[2]) =>
    requestMultipartRaw(url, path, { ...input, executionScope });

  const timeouts = {
    health: 3_000,
    capabilities: 6_000,
    listWorkspaces: 8_000,
    activateWorkspace: 10_000,
    // 创建会同步完成目录、离线依赖和登记。预置已按 mobile-coder 实际需要精简，
    // 但跨盘与文件扫描耗时仍受环境影响；保留既有独立预算，不通过改时限掩盖性能。
    createWorkspace: 60_000,
    deleteWorkspace: 10_000,
    deleteSession: 12_000,
    sessionRead: 12_000,
    status: 6_000,
    knowledgeList: 6_000,
    // 模型列表走服务端 → opencode 引擎 GET /provider；冷引擎首次查询（全局
    // config/plugin 初始化）实测约 17s，6s 的 knowledgeList 预算必超时，给 30s。
    knowledgeModels: 30_000,
    config: 10_000,
    workspaceExport: 30_000,
    workspaceImport: 30_000,
    binary: 60_000,
    // 全量更新为批处理：服务端逐个解析未解析源文件（单文件转换超时 600s），
    // 文件较多时整体耗时显著长于单库刷新，给宽裕预算避免中途超时。
    knowledgeFullUpdate: 600_000,
    // 单文档解析与服务端单文件转换超时（600s）对齐；旧版 Office 还会先经
    // soffice 预转换，预算不宜低于全量更新的单文件口径。
    knowledgeParseSource: 600_000,
    // 存储目录变更含整目录递归复制，目录较大时明显长于常规配置接口，给 300s。
    knowledgeStorageChange: 300_000,
    // soffice 转换服务端预算 90s(见 apps/server office-pdf-converter),客户端留足余量。
    officeConvert: 120_000,
  };

  const client = {
    baseUrl,
    token,
    health: () =>
      scopedJson<{ ok: boolean; version: string; uptimeMs: number }>(baseUrl, "/health", { token, hostToken, timeoutMs: timeouts.health }),
    runtimeVersions: () =>
      scopedJson<OpenworkRuntimeSnapshot>(baseUrl, "/runtime/versions", { token, hostToken, timeoutMs: timeouts.status }),
    status: () => scopedJson<OpenworkServerDiagnostics>(baseUrl, "/status", { token, hostToken, timeoutMs: timeouts.status }),
    engineRuntimeStatus: () =>
      scopedJson<OpenworkEngineRuntimeStatus>(baseUrl, "/engine/runtime", { token, hostToken, timeoutMs: timeouts.status }),
    restartEngineRuntime: () =>
      scopedJson<OpenworkEngineRuntimeStatus>(baseUrl, "/engine/runtime/restart", {
        token,
        hostToken,
        method: "POST",
        timeoutMs: timeouts.status,
      }),
    capabilities: () => scopedJson<OpenworkServerCapabilities>(baseUrl, "/capabilities", { token, hostToken, timeoutMs: timeouts.capabilities }),
    bootstrapDefaultWorkspace: (payload: { rootPath?: string }) =>
      scopedJson<DefaultWorkspaceBootstrapResult>(baseUrl, "/workspaces/bootstrap", {
        token, hostToken, method: "POST", body: payload, timeoutMs: timeouts.createWorkspace,
      }),
    listWorkspaces: () => scopedJson<OpenworkWorkspaceList>(baseUrl, "/workspaces", { token, hostToken, timeoutMs: timeouts.listWorkspaces }),
    listKnowledgeBases: () =>
      scopedJson<OpenworkKnowledgeListResponse>(baseUrl, "/knowledge/list", { token, hostToken, timeoutMs: timeouts.knowledgeList }),
    listKnowledgeCards: (knowledgeBaseId: string, query?: string) => {
      const params = new URLSearchParams();
      const trimmedQuery = query?.trim() ?? "";
      if (trimmedQuery) params.set("query", trimmedQuery);
      const suffix = params.size ? `?${params.toString()}` : "";
      return scopedJson<OpenworkKnowledgeCardListResponse>(
        baseUrl,
        `/knowledge/${encodeURIComponent(knowledgeBaseId)}/cards${suffix}`,
        { token, hostToken, timeoutMs: timeouts.knowledgeList },
      );
    },
    getKnowledgeCard: (knowledgeBaseId: string, cardId: string) =>
      scopedJson<OpenworkKnowledgeCardDetailResponse>(
        baseUrl,
        `/knowledge/${encodeURIComponent(knowledgeBaseId)}/cards/${encodeURIComponent(cardId)}`,
        { token, hostToken, timeoutMs: timeouts.knowledgeList },
      ),
    getKnowledgeGraph: (knowledgeBaseId: string) =>
      scopedJson<OpenworkKnowledgeGraphResponse>(
        baseUrl,
        `/knowledge/${encodeURIComponent(knowledgeBaseId)}/graph`,
        { token, hostToken, timeoutMs: timeouts.knowledgeList },
      ),
    getKnowledgeWikiPreview: (knowledgeBaseId: string, wikiId: string) =>
      scopedJson<OpenworkKnowledgeWikiPreviewResponse>(
        baseUrl,
        `/knowledge/${encodeURIComponent(knowledgeBaseId)}/wiki/${encodeURIComponent(wikiId)}`,
        { token, hostToken, timeoutMs: timeouts.knowledgeList },
      ),
    /**
     * 查询知识库下 Wiki 文件树（POST /knowledge/:id/wiki）。
     *
     * body: { filename?: string }，filename 传入时服务端对节点名做不区分
     * 大小写的子串匹配并剪枝无命中子项的目录；缺省时返回完整文件树。
     * 文件内容另走 getKnowledgeWikiFileContent。
     */
    listKnowledgeWikiFiles: (knowledgeBaseId: string, filename?: string) =>
      scopedJson<OpenworkKnowledgeWikiTreeResponse>(
        baseUrl,
        `/knowledge/${encodeURIComponent(knowledgeBaseId)}/wiki`,
        {
          token,
          hostToken,
          method: "POST",
          body: filename ? { filename } : {},
          timeoutMs: timeouts.knowledgeList,
        },
      ),
    /**
     * 查询单个 Wiki 文件内容（GET /knowledge/:id/wiki/file?path=<absolute>）。
     *
     * 入参为知识库 ID 和 Wiki 文件绝对路径（来自 listKnowledgeWikiFiles 返回
     * 节点的 path 字段）。服务端校验路径边界并拆分返回 Markdown 头部和正文。
     */
    getKnowledgeWikiFileContent: (knowledgeBaseId: string, filePath: string) => {
      const params = new URLSearchParams();
      params.set("path", filePath);
      return scopedJson<OpenworkKnowledgeWikiFileContentResponse>(
        baseUrl,
        `/knowledge/${encodeURIComponent(knowledgeBaseId)}/wiki/file?${params.toString()}`,
        { token, hostToken, timeoutMs: timeouts.knowledgeList },
      );
    },
    /**
     * 保存 Wiki 文档的在线编辑内容
     * （PUT /knowledge/:id/wiki/file，body: {path, content}）。
     *
     * content 为剥离 YAML 头部与首行标题后的正文；服务端从原文取回头部与
     * 标题原样保留、仅替换正文后整体覆写。业务失败时 success 为 "false"。
     */
    saveKnowledgeWikiFile: (knowledgeBaseId: string, filePath: string, content: string) =>
      scopedJson<OpenworkKnowledgeWikiFileSaveResponse>(
        baseUrl,
        `/knowledge/${encodeURIComponent(knowledgeBaseId)}/wiki/file`,
        {
          token,
          hostToken,
          method: "PUT",
          body: { path: filePath, content },
          timeoutMs: timeouts.knowledgeList,
        },
      ),
    /**
     * 查询知识库日志（GET /knowledge/:id/log?offset=&limit=）。
     *
     * 服务端按知识库 ID 取 wiki_dir 下的 wiki/log.md，解析为结构化条目后
     * 按时间倒序分页返回；日志文件不存在时返回空页，由前端展示空态。
     */
    getKnowledgeLog: (knowledgeBaseId: string, offset?: number, limit?: number) => {
      const params = new URLSearchParams();
      if (offset !== undefined) params.set("offset", String(offset));
      if (limit !== undefined) params.set("limit", String(limit));
      const suffix = params.size ? `?${params.toString()}` : "";
      return scopedJson<OpenworkKnowledgeLogResponse>(
        baseUrl,
        `/knowledge/${encodeURIComponent(knowledgeBaseId)}/log${suffix}`,
        { token, hostToken, timeoutMs: timeouts.knowledgeList },
      );
    },
    /**
     * 查询知识库下源文件目录树（POST /knowledge/:id/source）。
     *
     * body: { filename?: string }，filename 传入时服务端对节点名做不区分
     * 大小写的子串匹配并剪枝无命中子项的目录；缺省时返回完整文件树
     * （森林结构：每个 source_dir 项对应一个根 directory 节点）。
       * 支持预览的文件内容另走 downloadKnowledgeSourceFile。
     * body: { filename?, status? }，filename 传入时服务端对节点名做不区分
     * 大小写的子串匹配并剪枝无命中子项的目录；status 传入时仅保留状态
     * 匹配的文件节点（取值见 knowledge-data.ts 的 KnowledgeFileStatus）；
     * 两者均缺省时返回完整文件树（森林结构：每个 source_dir 项对应一个
     * 根 directory 节点）。文件节点 status 字段始终返回（未命中状态记录
     * 时服务端回退 "unparsed"），与 status 过滤是否启用无关。文件内容
     * 另走 getKnowledgeSourceFileContent。
     */
    listKnowledgeSourceFiles: (
      knowledgeBaseId: string,
      filename?: string,
      status?: string,
    ) => {
      const body: Record<string, string> = {};
      if (filename) body.filename = filename;
      if (status) body.status = status;
      return scopedJson<OpenworkKnowledgeSourceTreeResponse>(
        baseUrl,
        `/knowledge/${encodeURIComponent(knowledgeBaseId)}/source`,
        {
          token,
          hostToken,
          method: "POST",
          body,
          timeoutMs: timeouts.knowledgeList,
        },
      );
    },
    /**
     * 下载当前知识库 source_dir 内的源文件原始字节，供统一文件预览器消费。
     * 服务端会按 knowledgeBaseId 校验路径边界，并返回真实 Content-Type。
     */
    downloadKnowledgeSourceFile: (knowledgeBaseId: string, filePath: string) => {
      const params = new URLSearchParams();
      params.set("path", filePath);
      return scopedBinary(
        baseUrl,
        `/knowledge/${encodeURIComponent(knowledgeBaseId)}/source/file?${params.toString()}`,
        { token, hostToken, timeoutMs: timeouts.binary },
      );
    },
    /**
     * 保存 Markdown 源文件的在线编辑内容
     * （PUT /knowledge/:id/source/file，body: {path, content}，整体覆写）。
     *
     * 服务端复用读取接口的 source_dir 边界校验，仅允许 .md/.markdown/.mdx
     * 扩展名；业务失败时响应 success 为 "false"，由调用方按 message 提示。
     */
    saveKnowledgeSourceFile: (knowledgeBaseId: string, filePath: string, content: string) =>
      scopedJson<OpenworkKnowledgeSourceFileSaveResponse>(
        baseUrl,
        `/knowledge/${encodeURIComponent(knowledgeBaseId)}/source/file`,
        {
          token,
          hostToken,
          method: "PUT",
          body: { path: filePath, content },
          timeoutMs: timeouts.knowledgeList,
        },
      ),
    /**
     * 在指定父目录下创建新 Markdown 文件
     * （POST /knowledge/:id/source/create-file，body: { parent_dir }）。
     *
     * 服务端自动处理「未命名」的重复编号；返回 { path, name }。
     */
    createKnowledgeSourceFile: (knowledgeBaseId: string, parentDir: string) =>
      scopedJson<OpenworkKnowledgeSourceCreateFileResponse>(
        baseUrl,
        `/knowledge/${encodeURIComponent(knowledgeBaseId)}/source/create-file`,
        {
          token,
          hostToken,
          method: "POST",
          body: { parent_dir: parentDir },
          timeoutMs: timeouts.knowledgeList,
        },
      ),
    /**
     * 在指定父目录下创建新目录
     * （POST /knowledge/:id/source/create-directory，body: { parent_dir }）。
     *
     * 服务端自动处理「未命名」的重复编号；返回 { path, name }。
     */
    createKnowledgeSourceDirectory: (knowledgeBaseId: string, parentDir: string) =>
      scopedJson<OpenworkKnowledgeSourceCreateDirectoryResponse>(
        baseUrl,
        `/knowledge/${encodeURIComponent(knowledgeBaseId)}/source/create-directory`,
        {
          token,
          hostToken,
          method: "POST",
          body: { parent_dir: parentDir },
          timeoutMs: timeouts.knowledgeList,
        },
      ),
    /**
     * 重命名源文件或目录
     * （PUT /knowledge/:id/source/rename，body: { old_path, new_name }）。
     *
     * new_name 为新的文件名（含扩展名），不包含路径。
     */
    renameKnowledgeSourceItem: (knowledgeBaseId: string, oldPath: string, newName: string) =>
      scopedJson<OpenworkKnowledgeSourceRenameResponse>(
        baseUrl,
        `/knowledge/${encodeURIComponent(knowledgeBaseId)}/source/rename`,
        {
          token,
          hostToken,
          method: "PUT",
          body: { old_path: oldPath, new_name: newName },
          timeoutMs: timeouts.knowledgeList,
        },
      ),
    deleteKnowledgeSourceItem: (
      knowledgeBaseId: string,
      itemPath: string,
      recycle?: boolean,
      deleteWiki?: boolean,
    ) =>
      scopedJson<OpenworkKnowledgeSourceDeleteResponse>(
        baseUrl,
        `/knowledge/${encodeURIComponent(knowledgeBaseId)}/source/item`,
        {
          token,
          hostToken,
          method: "DELETE",
          body: {
            path: itemPath,
            ...(recycle ? { recycle: true } : {}),
            ...(deleteWiki ? { delete_wiki: true } : {}),
          },
          timeoutMs: timeouts.knowledgeList,
        },
      ),
    dragKnowledgeSourceItem: (
      knowledgeBaseId: string,
      request: OpenworkKnowledgeSourceDragRequest,
    ) =>
      scopedJson<OpenworkKnowledgeSourceDragResponse>(
        baseUrl,
        `/knowledge/${encodeURIComponent(knowledgeBaseId)}/source/drag`,
        { token, hostToken, method: "POST", body: request, timeoutMs: timeouts.knowledgeList },
      ),
    listKnowledgeMemories: (knowledgeBaseId: string, query?: string) => {
      const params = new URLSearchParams();
      const trimmedQuery = query?.trim() ?? "";
      if (trimmedQuery) params.set("query", trimmedQuery);
      const suffix = params.size ? `?${params.toString()}` : "";
      return scopedJson<OpenworkKnowledgeMemoryListResponse>(
        baseUrl,
        `/knowledge/${encodeURIComponent(knowledgeBaseId)}/memories${suffix}`,
        { token, hostToken, timeoutMs: timeouts.knowledgeList },
      );
    },
    getKnowledgeMemory: (knowledgeBaseId: string, memoryId: string) =>
      scopedJson<OpenworkKnowledgeMemoryDetailResponse>(
        baseUrl,
        `/knowledge/${encodeURIComponent(knowledgeBaseId)}/memories/${encodeURIComponent(memoryId)}`,
        { token, hostToken, timeoutMs: timeouts.knowledgeList },
      ),
    updateKnowledgeMemory: (
      knowledgeBaseId: string,
      memoryId: string,
      payload: { title: string; content: string },
    ) =>
      scopedJson<OpenworkKnowledgeMemoryDetailResponse>(
        baseUrl,
        `/knowledge/${encodeURIComponent(knowledgeBaseId)}/memories/${encodeURIComponent(memoryId)}`,
        {
          token,
          hostToken,
          method: "PATCH",
          body: payload,
          timeoutMs: timeouts.knowledgeList,
        },
      ),
    deleteKnowledgeMemory: (knowledgeBaseId: string, memoryId: string) =>
      scopedJson<OpenworkKnowledgeMemoryDeleteResponse>(
        baseUrl,
        `/knowledge/${encodeURIComponent(knowledgeBaseId)}/memories/${encodeURIComponent(memoryId)}`,
        { token, hostToken, method: "DELETE", timeoutMs: timeouts.knowledgeList },
      ),
    listKnowledgeModels: () =>
      scopedJson<OpenworkKnowledgeModelListResponse>(baseUrl, "/knowledge/models", { token, hostToken, timeoutMs: timeouts.knowledgeModels }),
    fetchKnowledgeDefaultStorageRoot: () =>
      scopedJson<OpenworkKnowledgeDefaultStorageRootResponse>(baseUrl, "/knowledge/default_storage_root", { token, hostToken, timeoutMs: timeouts.knowledgeModels }),
    // storage_dir / wiki_dir 缺省时由服务端走默认路径（mobileworkRoot()/mobileworklibrary/<名称>），
    // 传空串与缺省等价；显式传入时作为本次创建的覆盖。
    createKnowledgeBaseInner: (name: string, storageDir?: string) =>
      scopedJson<OpenworkKnowledgeCreateResponse>(baseUrl, "/knowledge/create", {
        token,
        hostToken,
        method: "POST",
        body: { name, create_mode: "inner", storage_dir: storageDir ?? "" },
        timeoutMs: timeouts.knowledgeList,
      }),
    createKnowledgeBaseOuter: (name: string, wikiDir: string | undefined, sourceDir: string) =>
      scopedJson<OpenworkKnowledgeCreateResponse>(baseUrl, "/knowledge/create", {
        token,
        hostToken,
        method: "POST",
        body: { name, create_mode: "outer", wiki_dir: wikiDir ?? "", source_dir: sourceDir },
        timeoutMs: timeouts.knowledgeList,
      }),
    renameKnowledgeBase: (id: string, name: string) =>
      scopedJson<OpenworkKnowledgeRenameResponse>(baseUrl, "/knowledge/rename", {
        token,
        hostToken,
        method: "POST",
        body: { id, name },
        timeoutMs: timeouts.knowledgeList,
      }),
    checkKnowledgeName: (name: string) =>
      scopedJson<OpenworkKnowledgeNameCheckResponse>(baseUrl, "/knowledge/check_name", {
        token,
        hostToken,
        method: "POST",
        body: { name },
        timeoutMs: timeouts.knowledgeList,
      }),
    refreshKnowledgeBase: (id: string) =>
      scopedJson<OpenworkKnowledgeRefreshResponse>(baseUrl, "/knowledge/refresh", {
        token,
        hostToken,
        method: "POST",
        body: { id },
        timeoutMs: timeouts.knowledgeList,
      }),
    fullUpdateKnowledgeBase: (id: string) =>
      scopedJson<OpenworkKnowledgeFullUpdateResponse>(baseUrl, "/knowledge/full_update", {
        token,
        hostToken,
        method: "POST",
        body: { id },
        timeoutMs: timeouts.knowledgeFullUpdate,
      }),
    /** 查询知识库解析进度；无任务时返回 isActive=false、stage=completed。 */
    getKnowledgeUpdateProgress: (id: string) =>
      scopedJson<OpenworkKnowledgeParseProgressResponse>(
        baseUrl,
        `/knowledge/${encodeURIComponent(id)}/progress`,
        { token, hostToken, timeoutMs: timeouts.knowledgeList },
      ),
    /**
     * 单文档解析（POST /knowledge/parse_source，body: {id, source_file}）。
     *
     * 服务端按需将指定源文件经 document_parser 解析为 raw 产物，再以单文件
     * 模式执行 llmwiki-ingest，并按 updating → success / fail / unable_parse
     * 回写文件状态。
     */
    parseKnowledgeSourceFile: (id: string, sourceFile: string) =>
      scopedJson<OpenworkKnowledgeParseSourceResponse>(baseUrl, "/knowledge/parse_source", {
        token,
        hostToken,
        method: "POST",
        body: { id, source_file: sourceFile },
        timeoutMs: timeouts.knowledgeParseSource,
      }),
    removeKnowledgeBase: (id: string, syncDeleteData: boolean) =>
      scopedJson<OpenworkKnowledgeRemoveResponse>(baseUrl, "/knowledge/remove", {
        token,
        hostToken,
        method: "POST",
        body: { id, sync_delete_data: syncDeleteData ? "1" : "0" },
        timeoutMs: timeouts.knowledgeList,
      }),
    addKnowledgeSourceDir: (id: string, sourceDir: string) =>
      scopedJson<OpenworkKnowledgeSourceAddResponse>(baseUrl, "/knowledge/add_source", {
        token,
        hostToken,
        method: "POST",
        body: { id, source_dir: sourceDir },
        timeoutMs: timeouts.knowledgeList,
      }),
    removeKnowledgeSourceDir: (id: string, sourceDir: string, deleteWiki?: boolean) =>
      scopedJson<OpenworkKnowledgeSourceRemoveResponse>(baseUrl, "/knowledge/remove_source", {
        token,
        hostToken,
        method: "POST",
        body: { id, source_dir: sourceDir, delete_wiki: deleteWiki === true },
        timeoutMs: timeouts.knowledgeList,
      }),
    getKnowledgeBase: (id: string) =>
      scopedJson<OpenworkKnowledgeItemResponse>(baseUrl, `/knowledge/${encodeURIComponent(id)}`, {
        token,
        hostToken,
        timeoutMs: timeouts.knowledgeList,
      }),
    updateKnowledgeBaseConfig: (id: string, configs: Record<string, unknown>) =>
      scopedJson<OpenworkKnowledgeConfigUpdateResponse>(baseUrl, "/knowledge/update_config", {
        token,
        hostToken,
        method: "POST",
        body: { id, configs },
        timeoutMs: timeouts.knowledgeList,
      }),
    /**
     * 变更知识库存储目录（POST /knowledge/change_storage，body: {id, storage_dir}）。
     *
     * 服务端校验新目录存在、为目录且为空，再将当前存储目录下全部文件复制到
     * 新目录，并回写 storage_dir / wiki_dir / source_dir（位于旧存储目录下
     * 的项）配置；复制耗时随目录大小增长，使用独立的宽松超时预算。
     */
    changeKnowledgeStorageDir: (id: string, storageDir: string) =>
      scopedJson<OpenworkKnowledgeStorageChangeResponse>(baseUrl, "/knowledge/change_storage", {
        token,
        hostToken,
        method: "POST",
        body: { id, storage_dir: storageDir },
        timeoutMs: timeouts.knowledgeStorageChange,
      }),
    /**
     * 查询文件属性信息（POST /knowledge/file_info，body: {file_path}）。
     */
    getKnowledgeFileInfo: (filePath: string) =>
      scopedJson<OpenworkKnowledgeFileInfoResponse>(baseUrl, "/knowledge/file_info", {
        token,
        hostToken,
        method: "POST",
        body: { file_path: filePath },
        timeoutMs: timeouts.knowledgeList,
      }),
    resolveAutomationWorkspace: (payload: {
      accountId: string; jobId: string; name: string; rootPath?: string;
      workspaceId?: string; executionWorkspaceId?: string; createdAt?: number;
      useDefaultWorkspace?: boolean;
    }) => scopedJson<{ workspace: WorkspaceInfo; autoWorkspaceId?: string }>(baseUrl, "/workspaces/automation", {
      token, hostToken, method: "POST", body: payload, timeoutMs: timeouts.createWorkspace,
    }),
    createLocalWorkspace: (payload: { folderPath: string; name: string; preset: string; isDefault?: boolean }) =>
      scopedJson<WorkspaceList>(baseUrl, "/workspaces/local", {
        token,
        hostToken,
        method: "POST",
        body: payload,
        // 使用创建的独立预算，不能套用激活工作区的短预算。
        timeoutMs: timeouts.createWorkspace,
      }),
    createRemoteWorkspace: (payload: {
      baseUrl: string;
      openworkHostUrl?: string | null;
      openworkToken?: string | null;
      openworkWorkspaceId?: string | null;
      openworkWorkspaceName?: string | null;
      displayName?: string | null;
      directory?: string | null;
      remoteType?: "openwork" | "opencode";
      sandboxBackend?: string | null;
      sandboxRunId?: string | null;
      sandboxContainerName?: string | null;
    }) =>
      scopedJson<WorkspaceList>(baseUrl, "/workspaces/remote", {
        token,
        hostToken,
        method: "POST",
        body: payload,
        timeoutMs: timeouts.activateWorkspace,
      }),
    updateRemoteWorkspace: (
      workspaceId: string,
      payload: OpenworkRemoteWorkspacePatch,
    ) =>
      scopedJson<WorkspaceList>(baseUrl, `/workspaces/${encodeURIComponent(workspaceId)}/remote`, {
        token,
        hostToken,
        method: "PATCH",
        body: payload,
        timeoutMs: timeouts.activateWorkspace,
      }),
    updateWorkspaceDisplayName: (workspaceId: string, displayName: string | null) =>
      scopedJson<WorkspaceList>(baseUrl, `/workspaces/${encodeURIComponent(workspaceId)}/display-name`, {
        token,
        hostToken,
        method: "PATCH",
        body: { displayName },
        timeoutMs: timeouts.activateWorkspace,
      }),
    setDefaultWorkspace: (workspaceId: string) =>
      scopedJson<WorkspaceList>(baseUrl, `/workspaces/${encodeURIComponent(workspaceId)}/default`, {
        token,
        hostToken,
        method: "PATCH",
        timeoutMs: timeouts.activateWorkspace,
      }),
    /**
     * 底层 API — 业务代码请改用 `@/react-app/kernel/engine-reload` 的
     * `requestEngineReload` / `requestWorkspaceActivate`，勿直调。
     */
    activateWorkspace: (workspaceId: string, options?: { persist?: boolean; force?: boolean }) => {
      const params = new URLSearchParams();
      if (options?.persist) params.set("persist", "true");
      if (options?.force) params.set("force", "true");
      const query = params.size ? `?${params.toString()}` : "";
      return scopedJson<{
        activeId: string;
        workspace: OpenworkWorkspaceInfo;
        persisted: boolean;
        reloaded?: boolean;
        deferred?: boolean;
      }>(
        baseUrl,
        `/workspaces/${encodeURIComponent(workspaceId)}/activate${query}`,
        { token, hostToken, method: "POST", timeoutMs: timeouts.activateWorkspace },
      );
    },
    deleteWorkspace: (workspaceId: string) =>
      scopedJson<{ ok: boolean; deleted: boolean; persisted: boolean; activeId: string | null; items: OpenworkWorkspaceInfo[]; workspaces?: WorkspaceInfo[] }>(
        baseUrl,
        `/workspaces/${encodeURIComponent(workspaceId)}`,
        { token, hostToken, method: "DELETE", timeoutMs: timeouts.deleteWorkspace },
      ),
    deleteSession: (workspaceId: string, sessionId: string) =>
      scopedJson<{ ok: boolean }>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/sessions/${encodeURIComponent(sessionId)}`,
        { token, hostToken, method: "DELETE", timeoutMs: timeouts.deleteSession },
      ),
    listSessions: (
      workspaceId: string,
      options?: { roots?: boolean; start?: number; search?: string; limit?: number; timeoutMs?: number },
    ) => {
      const query = new URLSearchParams();
      if (typeof options?.roots === "boolean") query.set("roots", String(options.roots));
      if (typeof options?.start === "number") query.set("start", String(options.start));
      if (options?.search?.trim()) query.set("search", options.search.trim());
      if (typeof options?.limit === "number") query.set("limit", String(options.limit));
      const suffix = query.size ? `?${query.toString()}` : "";
      return scopedJson<{ items: Session[] }>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/sessions${suffix}`,
        { token, hostToken, timeoutMs: options?.timeoutMs ?? timeouts.sessionRead },
      );
    },
    getSession: (workspaceId: string, sessionId: string) =>
      scopedJson<{ item: Session }>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/sessions/${encodeURIComponent(sessionId)}`,
        { token, hostToken, timeoutMs: timeouts.sessionRead },
      ),
    getSessionMessages: (workspaceId: string, sessionId: string, options?: { limit?: number }) => {
      const query = new URLSearchParams();
      if (typeof options?.limit === "number") query.set("limit", String(options.limit));
      const suffix = query.size ? `?${query.toString()}` : "";
      return scopedJson<{ items: OpenworkSessionMessage[] }>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/sessions/${encodeURIComponent(sessionId)}/messages${suffix}`,
        { token, hostToken, timeoutMs: timeouts.sessionRead },
      );
    },
    getSessionSnapshot: (workspaceId: string, sessionId: string, options?: { limit?: number }) => {
      const query = new URLSearchParams();
      if (typeof options?.limit === "number") query.set("limit", String(options.limit));
      const suffix = query.size ? `?${query.toString()}` : "";
      return scopedJson<{ item: OpenworkSessionSnapshot }>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/sessions/${encodeURIComponent(sessionId)}/snapshot${suffix}`,
        { token, hostToken, timeoutMs: timeouts.sessionRead },
      );
    },
    /**
     * per-session 交付物(`result_file`)汇总 —— 左边栏「已完成未查看 / 已查看」
     * 判定用。仅回传有交付物的会话(`{ [sessionId]: { count, lastAt } }`)。
     */
    deliverablesSummary: (workspaceId: string) =>
      scopedJson<{ sessions: Record<string, { count: number; lastAt: number; errored?: boolean }> }>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/deliverables-summary`,
        { token, hostToken, timeoutMs: timeouts.sessionRead },
      ),
    /**
     * 工作区实时活跃态汇总(执行中 / 待确认)——左边栏对**非选中**工作区的低频
     * 轮询兜底。只回传非 idle 的会话:`{ [sessionId]: "busy" | "waiting" }`。
     */
    activitySummary: (workspaceId: string) =>
      scopedJson<{ sessions: Record<string, "busy" | "waiting"> }>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/activity-summary`,
        { token, hostToken, timeoutMs: timeouts.sessionRead },
      ),
    exportWorkspace: (
      workspaceId: string,
      options?: { sensitiveMode?: OpenworkWorkspaceExportSensitiveMode },
    ) => {
      const query = new URLSearchParams();
      if (options?.sensitiveMode) {
        query.set("sensitive", options.sensitiveMode);
      }
      const suffix = query.size ? `?${query.toString()}` : "";
      return scopedJson<OpenworkWorkspaceExport>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/export${suffix}`, {
        token,
        hostToken,
        timeoutMs: timeouts.workspaceExport,
      });
    },
    importWorkspace: (workspaceId: string, payload: Record<string, unknown>) =>
      scopedJson<{ ok: boolean; preview?: OpenworkWorkspaceImportPreview }>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/import`, {
        token,
        hostToken,
        method: "POST",
        body: payload,
        timeoutMs: timeouts.workspaceImport,
      }),
    previewWorkspaceImport: (workspaceId: string, payload: Record<string, unknown>) =>
      scopedJson<OpenworkWorkspaceImportPreview>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/import/preview`,
        {
          token,
          hostToken,
          method: "POST",
          body: payload,
          timeoutMs: timeouts.workspaceImport,
        },
      ),
    getConfig: (workspaceId: string) =>
      scopedJson<{ opencode: Record<string, unknown>; openwork: Record<string, unknown>; updatedAt?: number | null }>(
        baseUrl,
        `/workspace/${workspaceId}/config`,
        { token, hostToken, timeoutMs: timeouts.config },
      ),
    setRuntimeSkills: (workspaceId: string, payload: OpenworkRuntimeSkillsPayload) =>
      scopedJson<OpenworkRuntimeSkillsUpdateResult>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/runtime-config/skills`,
        {
          token,
          hostToken,
          method: "PUT",
          body: payload,
          timeoutMs: timeouts.config,
        },
      ),
    applyRuntimeSkills: (workspaceId?: string, sessionId?: string) =>
      scopedJson<import("@openwork/mobilework-paths/skill-policy").SkillApplicationState>(
        baseUrl,
        workspaceId ? `/workspace/${encodeURIComponent(workspaceId)}/runtime-config/skills/apply` : "/runtime-config/skills/apply",
        { token, hostToken, method: "POST", body: { sessionId }, timeoutMs: timeouts.config },
      ),
    /** 只读查询技能应用状态（含 pendingSkillIds）；全局单份状态，不按工作区分片。 */
    getRuntimeSkillsApplication: () =>
      scopedJson<import("@openwork/mobilework-paths/skill-policy").SkillApplicationState>(
        baseUrl,
        "/runtime-config/skills/application",
        { token, hostToken, timeoutMs: timeouts.config },
      ),
    patchConfig: (workspaceId: string, payload: { opencode?: Record<string, unknown>; openwork?: Record<string, unknown> }) =>
      scopedJson<{ updatedAt?: number | null }>(baseUrl, `/workspace/${workspaceId}/config`, {
        token,
        hostToken,
        method: "PATCH",
        body: payload,
      }),
    // Not workspace-scoped — the map is install-global (one flat agents pool).
    registerExpertMeta: (meta: OpenworkExpertMetaPayload) =>
      scopedJson<OpenworkExpertMetaResult>(baseUrl, "/expert-meta", {
        token,
        hostToken,
        method: "POST",
        body: meta,
        timeoutMs: timeouts.config,
      }),
    /** No `agentIds` clears the whole map; several ids drop a team in one call. */
    clearExpertMeta: (agentIds: string[] = []) => {
      const query = agentIds
        .map((agentId) => `agentId=${encodeURIComponent(agentId)}`)
        .join("&");
      return scopedJson<OpenworkExpertMetaResult>(baseUrl, `/expert-meta${query ? `?${query}` : ""}`, {
        token,
        hostToken,
        method: "DELETE",
        timeoutMs: timeouts.config,
      });
    },
    // Same install-global identity map as expert-meta, for MCP connectors.
    registerToolMeta: (meta: OpenworkToolMetaPayload) =>
      scopedJson<OpenworkToolMetaResult>(baseUrl, "/tool-meta", {
        token,
        hostToken,
        method: "POST",
        body: meta,
        timeoutMs: timeouts.config,
      }),
    /** 断开连接器时清行（防复名误归因）。No `serverNames` clears the whole map. */
    clearToolMeta: (serverNames: string[] = []) => {
      const query = serverNames
        .map((serverName) => `serverName=${encodeURIComponent(serverName)}`)
        .join("&");
      return scopedJson<OpenworkToolMetaResult>(baseUrl, `/tool-meta${query ? `?${query}` : ""}`, {
        token,
        hostToken,
        method: "DELETE",
        timeoutMs: timeouts.config,
      });
    },
    readOpencodeConfigFile: (workspaceId: string, scope: "project" | "global" = "project") => {
      const query = `?scope=${scope}`;
      return scopedJson<OpencodeConfigFile>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/opencode-config${query}`, {
        token,
        hostToken,
      });
    },
    writeOpencodeConfigFile: (workspaceId: string, scope: "project" | "global", content: string) =>
      scopedJson<ExecResult>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/opencode-config`, {
        token,
        hostToken,
        method: "POST",
        body: { scope, content },
      }),
    listReloadEvents: (workspaceId: string, options?: { since?: number }) => {
      const query = typeof options?.since === "number" ? `?since=${options.since}` : "";
      return scopedJson<{ items: OpenworkReloadEvent[]; cursor?: number }>(
        baseUrl,
        `/workspace/${workspaceId}/events${query}`,
        { token, hostToken },
      );
    },
    reloadEngine: (workspaceId: string, options?: { timeoutMs?: number; force?: boolean; ifChanged?: boolean }) => {
      const params = new URLSearchParams();
      if (options?.force) params.set("force", "true");
      if (options?.ifChanged) params.set("ifChanged", "true");
      const query = params.size ? `?${params}` : "";
      return scopedJson<{
        ok: boolean;
        reloaded?: boolean;
        /** 已确认相同配置，不释放实例；仅确认生效，不能结算运行中的会话。 */
        unchanged?: boolean;
        deferred?: boolean;
        reason?: string;
        reloadedAt?: number;
        eventCursor?: number;
      }>(baseUrl, `/workspace/${encodeURIComponent(workspaceId)}/engine/reload${query}`, {
        token,
        hostToken,
        method: "POST",
        timeoutMs: options?.timeoutMs ?? timeouts.config,
      });
    },
    listSkills: (workspaceId: string, options?: { includeGlobal?: boolean }) => {
      const query = options?.includeGlobal ? "?includeGlobal=true" : "";
      return scopedJson<{ items: OpenworkSkillItem[] }>(
        baseUrl,
        `/workspace/${workspaceId}/skills${query}`,
        { token, hostToken },
      );
    },

    listCommands: (workspaceId: string, scope: "workspace" | "global" = "workspace") =>
      scopedJson<{ items: OpenworkCommandItem[] }>(
        baseUrl,
        `/workspace/${workspaceId}/commands?scope=${scope}`,
        { token, hostToken },
      ),
    upsertCommand: (
      workspaceId: string,
      payload: { name: string; description?: string; template: string; agent?: string; model?: string | null; subtask?: boolean },
    ) =>
      scopedJson<{ items: OpenworkCommandItem[] }>(baseUrl, `/workspace/${workspaceId}/commands`, {
        token,
        hostToken,
        method: "POST",
        body: payload,
      }),
    deleteCommand: (workspaceId: string, name: string) =>
      scopedJson<{ ok: boolean }>(baseUrl, `/workspace/${workspaceId}/commands/${encodeURIComponent(name)}`, {
        token,
        hostToken,
        method: "DELETE",
      }),
    uploadInbox: async (workspaceId: string, file: File, options?: { path?: string; sessionId?: string }) => {
      const id = workspaceId.trim();
      if (!id) throw new Error("workspaceId is required");
      if (!file) throw new Error("file is required");
      const form = new FormData();
      form.append("file", file);
      if (options?.path?.trim()) {
        form.append("path", options.path.trim());
      }

      // Scope the upload to the session so its files land in the session's own
      // directory (and the model, whose CWD is that dir, can open the returned
      // path). The server returns `path` already relative to the model's CWD.
      const sessionId = options?.sessionId?.trim();
      const uploadPath = sessionId
        ? `/workspace/${encodeURIComponent(id)}/inbox?sessionId=${encodeURIComponent(sessionId)}`
        : `/workspace/${encodeURIComponent(id)}/inbox`;
      const result = await scopedMultipart(baseUrl, uploadPath, {
        token,
        hostToken,
        method: "POST",
        body: form,
        timeoutMs: timeouts.binary,
      });

      if (!result.ok) {
        let message = result.text.trim();
        try {
          const json = message ? JSON.parse(message) : null;
          if (json && typeof json.message === "string") {
            message = json.message;
          }
        } catch {
          // ignore
        }
        throw new OpenworkServerError(
          result.status,
          "request_failed",
          message || "Shared folder upload failed",
        );
      }

      const body = result.text.trim();
      if (body) {
        try {
          const parsed = JSON.parse(body) as Partial<OpenworkInboxUploadResult>;
          if (typeof parsed.path === "string" && parsed.path.trim()) {
            return {
              ok: parsed.ok ?? true,
              path: parsed.path.trim(),
              bytes: typeof parsed.bytes === "number" ? parsed.bytes : file.size,
            } satisfies OpenworkInboxUploadResult;
          }
        } catch {
          // ignore invalid JSON and fall back
        }
      }

      return {
        ok: true,
        path: options?.path?.trim() || file.name,
        bytes: file.size,
      } satisfies OpenworkInboxUploadResult;
    },

    listInbox: (workspaceId: string, sessionId?: string) =>
      scopedJson<OpenworkInboxList>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/inbox${sessionId?.trim() ? `?sessionId=${encodeURIComponent(sessionId.trim())}` : ""}`,
        {
          token,
          hostToken,
        },
      ),

    downloadInboxItem: (workspaceId: string, inboxId: string, sessionId?: string) =>
      scopedBinary(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/inbox/${encodeURIComponent(inboxId)}${sessionId?.trim() ? `?sessionId=${encodeURIComponent(sessionId.trim())}` : ""}`,
        { token, hostToken, timeoutMs: timeouts.binary },
      ),

    // sessionId 可选:默认(scratch)工作空间对每个会话做子目录物理隔离,文件路由须带
    // sessionId 才能命中该会话子目录,否则只按工作区根解析会 404;其它工作空间共用根,
    // 不带 sessionId 行为不变。
    readWorkspaceFile: (workspaceId: string, path: string, sessionId?: string) =>
      scopedJson<OpenworkWorkspaceFileContent>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/files/content?path=${encodeURIComponent(path)}${sessionId?.trim() ? `&sessionId=${encodeURIComponent(sessionId.trim())}` : ""}`,
        { token, hostToken },
      ),

    statWorkspaceFile: (workspaceId: string, path: string, sessionId?: string) =>
      scopedJson<OpenworkWorkspaceFileStat>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/files/stat?path=${encodeURIComponent(path)}${sessionId?.trim() ? `&sessionId=${encodeURIComponent(sessionId.trim())}` : ""}`,
        { token, hostToken },
      ),

    /** HTML 预览的 <base href> 用：解析被预览文件所在目录的绝对路径。 */
    resolveWorkspaceFilePreviewBase: (workspaceId: string, path: string, sessionId?: string) =>
      scopedJson<OpenworkWorkspaceFilePreviewBase>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/files/preview-base?path=${encodeURIComponent(path)}${sessionId?.trim() ? `&sessionId=${encodeURIComponent(sessionId.trim())}` : ""}`,
        { token, hostToken },
      ),

    /**
     * 桌面「在文件夹中显示 / 用系统程序打开」用：解析工作区文件的绝对路径。
     *
     * **不要**用 `${workspaceRoot}/${relativePath}` 朴素拼接代替 —— 默认工作空间的
     * 会话文件在 per-session 子目录 `<root>/<dirId>/` 里，渲染层只有 sessionId、
     * 算不出 dirId，拼出来的路径不存在，而 shell.showItemInFolder 对不存在的路径是
     * 静默 no-op，表现为「点了没反应」。
     */
    resolveWorkspaceFileAbsolutePath: (workspaceId: string, path: string, sessionId?: string) =>
      scopedJson<OpenworkWorkspaceFileAbsolutePath>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/files/resolve-path?path=${encodeURIComponent(path)}${sessionId?.trim() ? `&sessionId=${encodeURIComponent(sessionId.trim())}` : ""}`,
        { token, hostToken },
      ),

    writeWorkspaceFile: (
      workspaceId: string,
      payload: { path: string; content: string; encoding?: string | null; baseUpdatedAt?: number | null; force?: boolean; sessionId?: string },
    ) =>
      scopedJson<OpenworkWorkspaceFileWriteResult>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/files/content`,
        {
          token,
          hostToken,
          method: "POST",
          body: payload,
        },
      ),

    writeWorkspaceBinaryFile: (
      workspaceId: string,
      payload: { path: string; data: ArrayBuffer; baseUpdatedAt?: number | null; force?: boolean; sessionId?: string },
    ) =>
      scopedJson<OpenworkWorkspaceFileWriteResult>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/files/raw`,
        {
          token,
          hostToken,
          method: "POST",
          body: {
            path: payload.path,
            dataBase64: arrayBufferToBase64(payload.data),
            baseUpdatedAt: payload.baseUpdatedAt,
            force: payload.force,
            sessionId: payload.sessionId,
          },
        },
      ),

    downloadWorkspaceFile: (workspaceId: string, path: string, sessionId?: string) =>
      scopedBinary(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/files/raw?path=${encodeURIComponent(path)}${sessionId?.trim() ? `&sessionId=${encodeURIComponent(sessionId.trim())}` : ""}`,
        { token, hostToken, timeoutMs: timeouts.binary },
      ),

    // 服务端 soffice 转 PDF(doc/ppt/pptx/pptm)。未配置时返回 501 converter_unavailable，
    // DOC 显示预览失败提示；幻灯片保留前端渲染回退。
    convertWorkspaceFileToPdf: (workspaceId: string, path: string, sessionId?: string) =>
      scopedBinary(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/files/pdf-preview?path=${encodeURIComponent(path)}${sessionId?.trim() ? `&sessionId=${encodeURIComponent(sessionId.trim())}` : ""}`,
        { token, hostToken, timeoutMs: timeouts.officeConvert },
      ),

    listArtifacts: (workspaceId: string, sessionId?: string) =>
      scopedJson<OpenworkArtifactList>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/artifacts${sessionId?.trim() ? `?sessionId=${encodeURIComponent(sessionId.trim())}` : ""}`,
        {
          token,
          hostToken,
        },
      ),

    /** Open a read-only file-access lease for browsing a workspace's catalog. */
    createFileSession: (workspaceId: string, options?: { ttlSeconds?: number }) =>
      scopedJson<{ session: OpenworkFileSession }>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/files/sessions`,
        {
          token,
          hostToken,
          method: "POST",
          body: { write: false, ...(options?.ttlSeconds ? { ttlSeconds: options.ttlSeconds } : {}) },
        },
      ),

    /** Read a page of a workspace's file catalog (relative paths, dirs + files). */
    getCatalogSnapshot: (
      fileSessionId: string,
      options?: { prefix?: string; after?: string; includeDirs?: boolean; limit?: number },
    ) => {
      const params = new URLSearchParams();
      if (options?.prefix) params.set("prefix", options.prefix);
      if (options?.after) params.set("after", options.after);
      if (options?.includeDirs === false) params.set("includeDirs", "false");
      if (options?.limit) params.set("limit", String(options.limit));
      const suffix = params.toString() ? `?${params.toString()}` : "";
      return scopedJson<OpenworkCatalogSnapshot>(
        baseUrl,
        `/files/sessions/${encodeURIComponent(fileSessionId)}/catalog/snapshot${suffix}`,
        { token, hostToken },
      );
    },

    resolveArtifacts: (
      workspaceId: string,
      targets: Array<{
        kind: "file" | "url";
        value: string;
        name?: string;
        preview?: string;
        confidence?: number;
        reason?: string;
      }>,
      sessionId?: string,
    ) =>
      scopedJson<{ items: OpenworkResolvedArtifactTarget[] }>(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/artifacts/resolve`,
        {
          token,
          hostToken,
          method: "POST",
          body: { targets, ...(sessionId?.trim() ? { sessionId: sessionId.trim() } : {}) },
        },
      ),

    downloadArtifact: (workspaceId: string, artifactId: string, sessionId?: string) =>
      scopedBinary(
        baseUrl,
        `/workspace/${encodeURIComponent(workspaceId)}/artifacts/${encodeURIComponent(artifactId)}${sessionId?.trim() ? `?sessionId=${encodeURIComponent(sessionId.trim())}` : ""}`,
        { token, hostToken, timeoutMs: timeouts.binary },
      ),

    // User-level env vars (host-auth only — desktop shell is the sole caller).
    // See apps/server/src/env-file.ts and apps/app/pr/environment-variables.md.
    listUserEnvKeys: () =>
      scopedJson<{ keys: string[] }>(
        baseUrl,
        "/env/keys",
        { token, hostToken, timeoutMs: timeouts.config },
      ),

    createVoiceRealtimeSession: (payload?: { model?: string }) =>
      scopedJson<{
        ok: true;
        clientSecret: string;
        expiresAt: number | null;
        model: string;
        transcriptionModel: string;
        tools: string[];
      }>(baseUrl, "/voice/realtime/session", {
        token,
        hostToken,
        method: "POST",
        body: payload ?? {},
        timeoutMs: timeouts.config,
      }),

  };
  return qualifyClient(client, assertCurrent, true);
}

export type OpenworkServerClient = ReturnType<typeof createOpenworkServerClient>;
