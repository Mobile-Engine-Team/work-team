import type { ResultFileDeliveryMode } from "./result-file-delivery-mode.js";

export type WorkspaceType = "local" | "remote";

export type RemoteType = "opencode" | "openwork";

export type TokenScope = "owner" | "collaborator" | "viewer";

export type SandboxBackend = "none" | "docker" | "container";

export type ProviderPlacement = "in-sandbox" | "host-machine" | "client-machine" | "external";

export type LogFormat = "pretty" | "json";

export type OpenCodeSkillPermission = "allow" | "deny";

export interface WorkspaceConfig {
  /** Account/job ownership for an allocated automation workspace; survives root changes. */
  automationKey?: string;
  id?: string;
  path: string;
  name?: string;
  preset?: string;
  /** Marks the default (scratch / 快速对话) workspace — its sessions get per-session subdirs. */
  isDefault?: boolean;
  workspaceType?: WorkspaceType;
  remoteType?: RemoteType;
  baseUrl?: string;
  directory?: string;
  displayName?: string;
  openworkHostUrl?: string;
  openworkToken?: string;
  openworkWorkspaceId?: string;
  openworkWorkspaceName?: string;
  sandboxBackend?: string;
  sandboxRunId?: string;
  sandboxContainerName?: string;
  opencodeUsername?: string;
  opencodePassword?: string;
}

export interface WorkspaceInfo {
  automationKey?: string;
  id: string;
  name: string;
  path: string;
  preset: string;
  /** Marks the default (scratch / 快速对话) workspace — its sessions get per-session subdirs. */
  isDefault?: boolean;
  workspaceType: WorkspaceType;
  remoteType?: RemoteType;
  baseUrl?: string;
  directory?: string;
  displayName?: string;
  openworkHostUrl?: string;
  openworkToken?: string;
  openworkWorkspaceId?: string;
  openworkWorkspaceName?: string;
  sandboxBackend?: string;
  sandboxRunId?: string;
  sandboxContainerName?: string;
  opencodeUsername?: string;
  opencodePassword?: string;
  opencode?: {
    baseUrl?: string;
    directory?: string;
    username?: string;
    password?: string;
  };
}

export interface OpencodeConfigFile {
  path: string;
  exists: boolean;
  content: string | null;
}

export interface ServerConfig {
  workspaceOwnership?: import("./workdir-ownership.js").WorkdirOwnershipStore;
  defaultWorkspaceBootstrap?: import("@openwork/types/workspace-bootstrap").DefaultWorkspaceBootstrap;
  executionIdentity?: import("@openwork/types/execution-identity").ExecutionIdentity;
  assertExecutionCurrent?: () => void;
  /** Desktop catalog VIP default; null preserves the standalone/non-VIP knowledge default. */
  resolveKnowledgeVipModel?: () => Promise<string | null>;
  /**
   * 返回 true 的会话对所有 client 侧列表接口隐藏（桌面端注入，用于屏蔽 remote-control
   * 移动端会话）；未注入时列表行为不变。只影响列表，按 id 直达的读取不拦截。
   */
  isSessionHiddenFromClients?: (sessionId: string) => boolean;
  host: string;
  port: number;
  token: string;
  hostToken: string;
  configPath?: string;
  /**
   * MobileWork: 全局单份模型 provider 配置文件的绝对路径(providers.jsonc)。由桌面端
   * runtime.mjs 基于 serverConfigPath 统一算出并传入(dev/prod 都对,不靠 home 派生),
   * 是模型 provider 的唯一落点。managed OpenCode 通过 MOBILE_CODER_CONFIG 直接读取该文件,
   * 让 /instance/dispose 能热加载运行中新增或更新的 provider。
   */
  globalProvidersPath?: string;
  /**
   * MobileWork: MCP connector 全局注册表绝对路径(mcp-servers.json)。桌面端
   * runtime.mjs 传入(与主进程写入端 mcp-servers.mjs 同一绝对路径)。注入时按
   * workspaceOverrides 计算每工作区 effective enabled;standalone 部署未传时
   * 零注入(行为不变)。
   */
  globalMcpServersPath?: string;
  opencodeBaseUrl?: string;
  opencodeDirectory?: string;
  opencodeUsername?: string;
  opencodePassword?: string;
  /**
   * 托管引擎的运行时控制面（managed-opencode-supervisor.ts 是唯一事实源）。
   * - `availability()`：`restarting`（崩溃重拉窗口）/ `down`（重试到上限已放弃）
   *   期间，引擎绑定请求统一回 503 瞬态，驱动渲染层可用性权威降级并在恢复后
   *   发出恢复事件；
   * - `restart()`：用户可见的「重启引擎」入口（`POST /engine/runtime/restart`），
   *   清空重试计数并立即重拉，`down` 态同样可恢复。
   * 缺省（非托管引擎，如外部 `--opencode-base-url`）不参与判定。
   */
  engineControl?: {
    generation?: () => number;
    availability: () => "ready" | "restarting" | "down";
    attempts: () => { used: number; max: number };
    lastError: () => string | null;
    restart: () => Promise<void | string>;
  };
  corsOrigins: string[];
  workspaces: WorkspaceInfo[];
  authorizedRoots: string[];
  readOnly: boolean;
  startedAt: number;
  tokenSource: "cli" | "env" | "file" | "generated";
  hostTokenSource: "cli" | "env" | "file" | "generated";
  logFormat: LogFormat;
  logRequests: boolean;
  /**
   * `result_file` 的持久化策略。仅桌面内嵌运行时显式使用 source；独立/远程服务
   * 缺省为 outbox，保证远程客户端仍能从服务端工作区读取交付物。
   */
  resultFileDeliveryMode?: ResultFileDeliveryMode;
  /**
   * MobileWork: LibreOffice soffice 可执行文件路径,由桌面端解析后注入(env →
   * sidecar → 系统安装)。用于 /workspace/:id/files/pdf-preview 把 ppt/pptx/pptm
   * 转成 PDF;为 null/缺省时该路由回 501 converter_unavailable,前端回退 pptx-preview。
   */
  officeConverterBin?: string | null;
}

export interface Capabilities {
  schemaVersion: number;
  serverVersion: string;
  skills: { read: boolean; write: boolean; source: "openwork" | "opencode"; mutation?: "sparse-v1" };
  hub: {
    skills: {
      read: boolean;
      install: boolean;
      repo: { owner: string; name: string; ref: string };
    };
  };
  plugins: { read: boolean; write: boolean };
  mcp: { read: boolean; write: boolean };
  commands: { read: boolean; write: boolean };
  config: { read: boolean; write: boolean };

  sandbox: { enabled: boolean; backend: SandboxBackend };
  ui: { toy: boolean };
  tokens: { scoped: boolean; scopes: TokenScope[] };
  proxy: {
    opencode: boolean;
  };
  toolProviders: {
    browser: {
      enabled: boolean;
      placement: ProviderPlacement;
      mode: "none" | "headless" | "interactive";
    };
    files: {
      injection: boolean;
      outbox: boolean;
      resultFileFinalizer: boolean;
      inboxPath: string;
      outboxPath: string;
      /** 新任务产物目录的命名模式（`YYYY-MM-DD-HH-mm-ss`，任务创建时刻）。 */
      artifactDirName: string;
      maxBytes: number;
    };
  };
}

export type ReloadReason = "plugins" | "skills" | "mcp" | "config" | "agents" | "commands";

export type ReloadTrigger = {
  type: "skill" | "plugin" | "config" | "mcp" | "agent" | "command";
  name?: string;
  action?: "added" | "removed" | "updated";
  path?: string;
};

export interface ReloadEvent {
  id: string;
  seq: number;
  workspaceId: string;
  reason: ReloadReason;
  trigger?: ReloadTrigger;
  timestamp: number;
}

export type { MobileWorkHttpErrorBody as ApiErrorBody } from "@openwork/types/errors";

export interface McpItem {
  name: string;
  config: Record<string, unknown>;
  source: "config.project" | "config.global" | "config.remote" | "config.registry";
  disabledByTools?: boolean;
}

export interface SkillItem {
  name: string;
  path: string;
  description: string;
  scope: "project" | "global";
  trigger?: string;
}

export interface CommandItem {
  name: string;
  description?: string;
  template: string;
  agent?: string;
  model?: string | null;
  subtask?: boolean;
  scope: "workspace" | "global";
}

export interface Actor {
  type: "remote" | "host";
  clientId?: string;
  tokenHash?: string;
  scope?: TokenScope;
}

export interface AuditEntry {
  id: string;
  workspaceId: string;
  actor: Actor;
  action: string;
  target: string;
  summary: string;
  timestamp: number;
}
