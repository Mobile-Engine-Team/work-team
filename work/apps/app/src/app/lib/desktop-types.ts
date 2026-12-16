// Type definitions for the desktop bridge.
// These types were previously colocated with the Tauri bridge implementation.
// They are runtime-agnostic and shared by the Electron bridge.

export type EngineInfo = {
  running: boolean;
  runtime: "direct";
  baseUrl: string | null;
  projectDir: string | null;
  hostname: string | null;
  port: number | null;
  opencodeUsername: string | null;
  opencodePassword: string | null;
  opencodeBinPath: string | null;
  opencodeBinSource: string | null;
  pid: number | null;
  lastStdout: string | null;
  lastStderr: string | null;
  execution: OpencodeExecutionSnapshot | null;
};

export type OpencodeExecutionEnvEntry = {
  name: string;
  value: string;
  redacted: boolean;
};

export type OpencodeExecutionSnapshot = {
  command: string;
  args: string[];
  cwd: string;
  env: OpencodeExecutionEnvEntry[];
};

export type OpenworkServerInfo = {
  identity?: import("@openwork/types/execution-identity").ExecutionIdentity | null;
  serverInstanceId?: string | null;
  snapshotVersion?: number;
  serverConnectionRevision?: number;
  engineConnectionRevision?: number;
  engineAvailability?: "down" | "restarting" | "ready";
  running: boolean;
  remoteAccessEnabled: boolean;
  host: string | null;
  port: number | null;
  baseUrl: string | null;
  connectUrl: string | null;
  mdnsUrl: string | null;
  lanUrl: string | null;
  clientToken: string | null;
  ownerToken: string | null;
  hostToken: string | null;
  managedOpencodeBinPath: string | null;
  managedOpencodeBinSource: string | null;
  pid: number | null;
  lastStdout: string | null;
  lastStderr: string | null;
  managedOpencodeExecution: OpencodeExecutionSnapshot | null;
};

export type EngineDoctorResult = {
  found: boolean;
  inPath: boolean;
  resolvedPath: string | null;
  resolvedSource: string | null;
  version: string | null;
  supportsServe: boolean;
  notes: string[];
  serveHelpStatus: number | null;
  serveHelpStdout: string | null;
  serveHelpStderr: string | null;
};

export type WorkspaceInfo = {
  id: string;
  name: string;
  path: string;
  preset: string;
  /** True for THE default workspace — the one that gets per-session subdir isolation. */
  isDefault?: boolean;
  workspaceType: "local" | "remote";
  remoteType?: "openwork" | "opencode" | null;
  baseUrl?: string | null;
  directory?: string | null;
  displayName?: string | null;
  openworkHostUrl?: string | null;
  openworkToken?: string | null;
  openworkClientToken?: string | null;
  openworkHostToken?: string | null;
  openworkWorkspaceId?: string | null;
  openworkWorkspaceName?: string | null;
  opencode?: {
    baseUrl?: string | null;
    directory?: string | null;
    username?: string | null;
    password?: string | null;
  } | null;
  sandboxBackend?: "docker" | "microsandbox" | null;
  sandboxRunId?: string | null;
  sandboxContainerName?: string | null;
};

/**
 * 一次性工作区提示：由主进程 drain 下发，渲染层只负责展示。
 * - ignored-registration：盘上还有、但不属于当前账号（或无法确认真实路径）的登记；
 * - legacy-claim：升级后首次登录把旧共享数据复制进账号根，磁盘多占一份。
 */
export type WorkspaceNotice =
  | { kind: "ignored-registration"; count: number; paths: string[] }
  | { kind: "legacy-claim"; itemCount: number };

export type WorkspaceList = {
  selectedId?: string;
  watchedId?: string | null;
  activeId?: string | null;
  workspaces: WorkspaceInfo[];
  /** 一次性启动提示（旧数据领取 / 被隔离过滤掉的登记），消费一次即清空。 */
  notices?: WorkspaceNotice[];
};

export type WorkspaceExportSummary = {
  outputPath: string;
  included: number;
  excluded: string[];
};

export type OpencodeCommandDraft = {
  name: string;
  description?: string;
  template: string;
  agent?: string;
  model?: string;
  subtask?: boolean;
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

export type AppBuildInfo = {
  /** Internal semver for tooling, e.g. "2026.1.1-0". */
  version: string;
  /** User-visible MW-Vx.y.z product version. */
  productVersion?: string | null;
  gitSha?: string | null;
  /** Human Build ID surfaced for feedback, e.g. "MW-V1.0.1+abc1234". */
  buildId?: string | null;
  /** Local git tag cut for this build, e.g. "release/v0.15.4-20260706153012-6700c30a". */
  tagName?: string | null;
  /** Uncommitted changes were present when stamped → tag may not match code. */
  dirty?: boolean | null;
  buildEpoch?: string | null;
  openworkDevMode?: boolean;
  os?: string | null;
  arch?: string | null;
};

export type OrchestratorDetachedHost = {
  openworkUrl: string;
  token: string;
  ownerToken?: string | null;
  hostToken: string;
  port: number;
  sandboxBackend?: "docker" | "microsandbox" | null;
  sandboxRunId?: string | null;
  sandboxContainerName?: string | null;
};

export type SandboxDoctorResult = {
  installed: boolean;
  daemonRunning: boolean;
  permissionOk: boolean;
  ready: boolean;
  clientVersion?: string | null;
  serverVersion?: string | null;
  error?: string | null;
  debug?: {
    candidates: string[];
    selectedBin?: string | null;
    versionCommand?: {
      status: number;
      stdout: string;
      stderr: string;
    } | null;
    infoCommand?: {
      status: number;
      stdout: string;
      stderr: string;
    } | null;
  } | null;
};

export type OpenworkDockerCleanupResult = {
  candidates: string[];
  removed: string[];
  errors: string[];
};

export type ExecResult = {
  ok: boolean;
  status: number;
  stdout: string;
  stderr: string;
};

export type LocalSkillCard = {
  name: string;
  path: string;
  description?: string;
  trigger?: string;
};

export type LocalSkillContent = {
  path: string;
  content: string;
};

export type OpencodeConfigFile = {
  path: string;
  exists: boolean;
  content: string | null;
};

export type UpdaterEnvironment = {
  supported: boolean;
  reason: string | null;
  executablePath: string | null;
  appBundlePath: string | null;
};

export type CacheResetResult = {
  removed: string[];
  missing: string[];
  errors: string[];
};
