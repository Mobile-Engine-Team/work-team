import { WorkspaceChangedError } from "./workspace-changed-error";
import type { WorkspaceInfo } from "./desktop";
import { captureIdentityGuard, subscribeIdentityRevocation } from "./execution-identity";

export type WorkspaceRegistration = Pick<WorkspaceInfo,
  "id" | "workspaceType" | "remoteType" | "path" | "directory" | "baseUrl"
  | "openworkHostUrl" | "openworkToken" | "openworkClientToken" | "openworkHostToken"
  | "openworkWorkspaceId" | "opencode"
>;

function connectionKey(workspace: WorkspaceRegistration): string {
  // 本地登记只决定目录；引擎地址、凭据和代次由运行时快照拥有，不能撤销保留的业务租约。
  if (workspace.workspaceType !== "remote") return JSON.stringify(["local", workspace.path]);
  return JSON.stringify([workspace.workspaceType, workspace.remoteType, workspace.path, workspace.directory,
    workspace.baseUrl, workspace.openworkHostUrl, workspace.openworkToken, workspace.openworkClientToken,
    workspace.openworkHostToken, workspace.openworkWorkspaceId, workspace.opencode?.baseUrl,
    workspace.opencode?.username, workspace.opencode?.password, workspace.opencode?.directory]);
}

type RegistrationToken = { connection: string };
let registrations: Map<string, RegistrationToken> | null = null;
const listeners = new Set<() => void>();

/** 登记列表是唯一事实源；接收已验证的列表时同步发布，早于 React effect。 */
export function publishWorkspaceRegistrations(workspaces: WorkspaceRegistration[]): void {
  const previous = registrations;
  registrations = new Map(workspaces.map(workspace => {
    const connection = connectionKey(workspace);
    const existing = previous?.get(workspace.id);
    return [workspace.id, existing?.connection === connection ? existing : { connection }];
  }));
  for (const listener of listeners) listener();
}

function captureRegistration(workspaceId: string, options: { connection?: string; requireRegistered?: boolean } = {}): () => void {
  const identityCurrent = captureIdentityGuard();
  const expected = registrations?.get(workspaceId);
  return () => {
    identityCurrent();
    if ((options.requireRegistered && !expected)
      || (registrations && (!expected || registrations.get(workspaceId) !== expected
        || (options.connection !== undefined && expected.connection !== options.connection)))) {
      throw new WorkspaceChangedError("工作区连接已变化，请重新发起操作");
    }
  };
}

export function captureWorkspaceRegistration(workspace: WorkspaceRegistration): () => void {
  return captureRegistration(workspace.id, { connection: connectionKey(workspace) });
}

/** 按本机登记编号写管理配置时，也须固定发起时的登记资格。 */
export function captureWorkspaceRegistrationById(workspaceId: string): () => void {
  return captureRegistration(workspaceId, { requireRegistered: true });
}

/** 未发布为 null；只暴露资格快照，不复制工作区数据。 */
export function getWorkspaceRegistrationSnapshot(): ReadonlyMap<string, RegistrationToken> | null {
  return registrations;
}

export function subscribeWorkspaceRegistrations(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

subscribeIdentityRevocation(() => {
  registrations = null;
  for (const listener of listeners) listener();
});
