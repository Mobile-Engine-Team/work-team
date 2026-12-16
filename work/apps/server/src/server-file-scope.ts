import { AsyncLocalStorage } from "node:async_hooks";
import { dirname, join, resolve } from "node:path";
import { mobileworkRoot, resolveMobileworkConfigDirFallback } from "@openwork/mobilework-paths";
import { createResponseModelStore, type ResponseModelStore } from "@openwork/mobilework-paths/response-model";
import type { ServerConfig, WorkspaceInfo } from "./types.js";
import { directoryComparisonKey } from "@openwork/mobilework-paths/directory-identity";
import { ApiError } from "./errors.js";
import { resolveWorkspaceOpencodeConnection } from "./opencode-connection.js";
import { assertServerExecutionCurrent } from "./execution-context.js";

type FileScope = {
  env: NodeJS.ProcessEnv;
  runtimeDbPath: string;
  responseModels: ResponseModelStore;
  files: <T>(operation: () => Promise<T>) => Promise<T>;
  assertCurrent: () => void;
  qualifyWorkspace?: (workspace: WorkspaceInfo, derived: WorkspaceInfo) => void;
};
const scopes = new WeakMap<object, FileScope>();
const activeScope = new AsyncLocalStorage<FileScope>();

/** 每台服务只取得一次环境快照；不能从换号后的进程环境重新推导账号路径。 */
function scopeFor(config: Pick<ServerConfig, "configPath">, source: NodeJS.ProcessEnv = process.env): FileScope {
  let scope = scopes.get(config);
  if (!scope) {
    const env = Object.freeze({ ...source });
    const override = env.MOBILEWORK_RUNTIME_DB?.trim();
    const configDir = config.configPath?.trim() ? dirname(config.configPath) : resolveMobileworkConfigDirFallback(env);
    scope = {
      env,
      runtimeDbPath: override ? resolve(override) : join(configDir, "runtime.sqlite"),
      responseModels: createResponseModelStore(join(mobileworkRoot(undefined, env), "response-models")),
      files: async () => { throw new Error("服务文件作用域尚未就绪"); },
      assertCurrent: () => {},
    };
    scopes.set(config, scope);
  }
  return scope;
}

export function initializeServerFileScope(config: Pick<ServerConfig, "configPath">, env: NodeJS.ProcessEnv): void {
  scopeFor(config, env);
}

export function runInServerFileScope<T>(config: Pick<ServerConfig, "configPath">, operation: () => T): T {
  return activeScope.run(scopeFor(config), operation);
}
export function setServerFileRunner(config: ServerConfig, files: FileScope["files"], assertCurrent: () => void): void {
  const scope = scopeFor(config);
  scope.files = files;
  scope.assertCurrent = assertCurrent;
}
/** 登记资格只由对应登记管理者持有，文件作用域仅转交能力。 */
export function setWorkspaceQualifier(config: ServerConfig, qualify: NonNullable<FileScope["qualifyWorkspace"]>): void {
  scopeFor(config).qualifyWorkspace = qualify;
}
export function qualifyWorkspace(config: ServerConfig, workspace: WorkspaceInfo, derived: WorkspaceInfo = workspace): WorkspaceInfo {
  scopeFor(config).qualifyWorkspace?.(workspace, derived);
  return derived;
}

/** 本地连接属于传输代次；登记资格只关心目录，远程登记还关心其目标与凭据。 */
function workspaceQualificationKey(config: ServerConfig, workspace: WorkspaceInfo): string {
  return JSON.stringify([
    workspace.workspaceType ?? "local", directoryComparisonKey(workspace.path),
    ...(workspace.workspaceType === "remote" ? [
      workspace.remoteType, resolveWorkspaceOpencodeConnection(config, workspace), workspace.directory,
      workspace.openworkHostUrl, workspace.openworkToken, workspace.openworkWorkspaceId,
    ] : []),
  ]);
}
export function workspaceQualificationKeys(config: ServerConfig): ReadonlyMap<string, string> {
  return new Map(config.workspaces.map((workspace) => [workspace.id, workspaceQualificationKey(config, workspace)]));
}

/** 网络副作用只检查准入资格，不持有文件事务。 */
export function assertServerWorkCurrent(config: ServerConfig): void {
  assertServerExecutionCurrent(config);
  scopeFor(config).assertCurrent();
}
export function inheritServerFileScope(source: ServerConfig, target: ServerConfig): void {
  scopes.set(target, scopeFor(source));
}
export function serverEnvironment(config?: Pick<ServerConfig, "configPath">): NodeJS.ProcessEnv {
  return config ? scopeFor(config).env : activeScope.getStore()?.env ?? process.env;
}
export function serverRuntimeDbPath(config: Pick<ServerConfig, "configPath">): string {
  return scopeFor(config).runtimeDbPath;
}
export function serverResponseModelStore(): ResponseModelStore {
  return activeScope.getStore()?.responseModels ?? createResponseModelStore(join(mobileworkRoot(), "response-models"));
}
/** 无服务作用域的独立工具保持原调用语义；服务内必须经登记管理者排空文件事务。 */
export function withServerFiles<T>(operation: () => Promise<T>): Promise<T> {
  return activeScope.getStore()?.files(operation) ?? operation();
}

export function withServerConfigFiles<T>(config: Pick<ServerConfig, "configPath">, operation: () => Promise<T>): Promise<T> {
  return runInServerFileScope(config, () => withServerFiles(operation));
}

/** 异步读取请求或等待外部产物之后，落盘前再次核对原工作区登记。 */
export function withWorkspaceFiles<T>(config: ServerConfig, workspace: WorkspaceInfo, operation: () => Promise<T>): Promise<T> {
  return withServerConfigFiles(config, () => {
    assertWorkspaceCurrent(config, workspace);
    return operation();
  });
}

/** 等待实例、网络或请求体后，副作用发出前复核登记；不占用文件事务等待网络。 */
export function assertWorkspaceCurrent(config: ServerConfig, workspace: WorkspaceInfo): WorkspaceInfo {
  qualifyWorkspace(config, workspace);
  const current = config.workspaces.find((entry) => entry.id === workspace.id);
  if (!current) throw new ApiError(404, "workspace_not_found", "工作区不存在");
  if (directoryComparisonKey(current.path) !== directoryComparisonKey(workspace.path)) {
    throw new ApiError(409, "workspace_changed", "工作区已变化，请重新读取");
  }
  return current;
}

/** 请求持有的目的端快照；展示名称和激活顺序不参与连接资格。 */
export function captureWorkspaceConnection(config: ServerConfig, workspace: WorkspaceInfo) {
  qualifyWorkspace(config, workspace);
  const identity = (entry: WorkspaceInfo) => JSON.stringify([
    workspaceQualificationKey(config, entry),
    ...(entry.workspaceType !== "remote" ? [
      resolveWorkspaceOpencodeConnection(config, entry), config.engineControl?.generation?.(),
    ] : []),
  ]);
  const captured = identity(workspace);
  return () => {
    const current = assertWorkspaceCurrent(config, workspace);
    if (identity(current) !== captured) throw new ApiError(409, "workspace_changed", "工作区连接已变化，请重新发起操作");
  };
}
