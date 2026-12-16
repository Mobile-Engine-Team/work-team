import {
  assertExecutionIdentity,
  ExecutionIdentityStaleError,
  isExecutionIdentity,
  sameExecutionIdentity,
  type ExecutionIdentity,
} from "@openwork/types/execution-identity";
import { resolveLocalServerToken } from "./local-server-token";

export type { ExecutionIdentity, ScopedRequestOptions } from "@openwork/types/execution-identity";
export type IdentitySnapshot = {
  snapshotVersion: number;
  identity: ExecutionIdentity | null;
  operationId: string | null;
  phase: "idle" | "cleaning" | "committing" | "failed";
  error: { message: string } | null;
};

let snapshot: IdentitySnapshot = {
  snapshotVersion: -1, identity: null, operationId: null, phase: "idle", error: null,
};
const listeners = new Set<() => void>();
const revocationListeners = {
  owners: new Set<(previous: ExecutionIdentity | null) => void>(),
  state: new Set<(previous: ExecutionIdentity | null) => void>(),
};
/** 先停止旧写入者，再清理内存；不依赖 React 卸载或订阅注册的先后顺序。 */
export function subscribeIdentityRevocation(listener: (previous: ExecutionIdentity | null) => void, phase: keyof typeof revocationListeners = "state") {
  revocationListeners[phase].add(listener);
  return () => { revocationListeners[phase].delete(listener); };
}
let identityLifetime = new AbortController();
export const getIdentitySnapshot = () => snapshot;
export function subscribeIdentitySnapshot(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
/** 只接收主进程同源快照，先订阅后补读时拒绝迟到版本。 */
export function acceptIdentitySnapshot(value: unknown): void {
  if (!value || typeof value !== "object") throw new Error("账号状态响应无效");
  const version = Reflect.get(value, "snapshotVersion");
  const identity = Reflect.get(value, "identity");
  const phase = Reflect.get(value, "phase");
  const operationId = Reflect.get(value, "operationId");
  const error = Reflect.get(value, "error");
  if (typeof version !== "number" || (identity !== null && !isExecutionIdentity(identity))
    || !["idle", "cleaning", "committing", "failed"].includes(phase)
    || (operationId !== null && typeof operationId !== "string")) throw new Error("账号状态响应无效");
  if (version <= snapshot.snapshotVersion) return;
  const previousIdentity = snapshot.identity;
  const revoked = !sameExecutionIdentity(identity, snapshot.identity)
    || (snapshot.phase === "idle" && phase !== "idle");
  if (revoked) {
    identityLifetime.abort();
    identityLifetime = new AbortController();
  }
  snapshot = { snapshotVersion: version, identity, operationId, phase,
    error: error && typeof error.message === "string" ? { message: error.message } : null };
  if (revoked) {
    localAuthority = null;
    serverLifetime.abort();
    engineLifetime.abort();
    for (const phase of ["owners", "state"] as const) {
      for (const listener of revocationListeners[phase]) {
        try { listener(previousIdentity); }
        catch (error) { console.error("[identity] 旧身份状态清理失败", error); }
      }
    }
  }
  for (const listener of listeners) listener();
}
export function captureExecutionIdentity(): ExecutionIdentity {
  if (!snapshot.identity || snapshot.phase !== "idle") throw new ExecutionIdentityStaleError();
  return snapshot.identity;
}
export function assertExecutionIdentityCurrent(identity: ExecutionIdentity): void {
  assertExecutionIdentity(identity, snapshot.phase === "idle" ? snapshot.identity : null);
}

export function executionIdentitySignal(): AbortSignal { return identityLifetime.signal; }

/** 在首个 await 前捕获；网页独立模式允许无桌面身份，后续身份变化仍会撤销回执。 */
export function captureIdentityGuard(): () => void {
  const signal = identityLifetime.signal;
  const assertCurrent = () => {
    if (signal.aborted || snapshot.phase !== "idle") throw new ExecutionIdentityStaleError();
  };
  assertCurrent();
  return assertCurrent;
}

/** 读取成功和失败都先核对原登录，防止 catch 把旧失败写进新状态。 */
export async function qualifyIdentityResult<T>(result: T | PromiseLike<T>, assertCurrent: () => void): Promise<T> {
  try {
    const value = await result;
    assertCurrent();
    return value;
  } catch (error) {
    assertCurrent();
    throw error;
  }
}

/** 持久历史归账号，不归临时连接或本次登录；无桌面身份保持网页原键。 */
export function accountStorageKey(key: string, identity = snapshot.identity): string {
  return identity ? `${key}:account:${encodeURIComponent(identity.accountId)}` : key;
}

type LocalAuthority = { baseUrl: string; serverInstanceId: string; connectionRevision: number; identity: ExecutionIdentity; signal: AbortSignal; token: string; engineReady: boolean };
let localAuthority: LocalAuthority | null = null;
let runtimeProjection = { snapshotVersion: -1, serverRevision: -1, engineRevision: -1 };
let serverLifetime = new AbortController();
let engineLifetime = new AbortController();
export const executionEngineSignal = () => engineLifetime.signal;
const runtimeListeners = new Set<() => void>();
export const getRuntimeConnectionSnapshot = () => runtimeProjection;
export function subscribeRuntimeConnectionSnapshot(listener: () => void) {
  runtimeListeners.add(listener);
  return () => { runtimeListeners.delete(listener); };
}
/** 接受完整快照或同版本服务端投影；过渡状态立即撤销旧连接资格。 */
export function acceptRuntimeConnectionSnapshot(value: unknown): void {
  if (!value || typeof value !== "object") return;
  const version = Reflect.get(value, "snapshotVersion");
  const serverRevision = Reflect.get(value, "serverConnectionRevision");
  const engineRevision = Reflect.get(value, "engineConnectionRevision");
  if (typeof version !== "number" || typeof serverRevision !== "number" || typeof engineRevision !== "number"
    || version <= runtimeProjection.snapshotVersion) return;
  const server = Reflect.get(value, "openworkServer") ?? value;
  const identity = Reflect.get(value, "identity");
  const instanceId = Reflect.get(value, "serverInstanceId");
  if (isExecutionIdentity(identity) && (snapshot.phase !== "idle" || !sameExecutionIdentity(identity, snapshot.identity))) return;
  const baseUrl = server && typeof server === "object" ? Reflect.get(server, "baseUrl") : null;
  const available = server && typeof server === "object" && Reflect.get(server, "running") === true;
  const clientToken = server && typeof server === "object" ? Reflect.get(server, "clientToken") : null;
  const ownerToken = server && typeof server === "object" ? Reflect.get(server, "ownerToken") : null;
  const engineReady = Reflect.get(value, "engineAvailability") === "ready";
  if (serverRevision !== runtimeProjection.serverRevision || !available) {
    serverLifetime.abort();
    serverLifetime = new AbortController();
  }
  if (engineRevision !== runtimeProjection.engineRevision) {
    engineLifetime.abort();
    engineLifetime = new AbortController();
  }
  localAuthority = available && typeof baseUrl === "string" && typeof instanceId === "string" && isExecutionIdentity(identity)
    ? { baseUrl, serverInstanceId: instanceId, connectionRevision: serverRevision, identity, signal: serverLifetime.signal,
      token: resolveLocalServerToken({ ownerToken, clientToken }), engineReady } : null;
  runtimeProjection = { snapshotVersion: version, serverRevision, engineRevision };
  for (const listener of runtimeListeners) listener();
}
export function localRuntimeAuthorityFor(baseUrl: string): LocalAuthority | null {
  if (!localAuthority) return null;
  const root = localAuthority.baseUrl.replace(/\/+$/, "");
  if (baseUrl.replace(/\/+$/, "") !== root && !baseUrl.startsWith(`${root}/`)) return null;
  assertExecutionIdentityCurrent(localAuthority.identity);
  return localAuthority;
}

export function currentLocalRuntimeAuthority(): LocalAuthority | null {
  if (localAuthority) assertExecutionIdentityCurrent(localAuthority.identity);
  return localAuthority;
}
