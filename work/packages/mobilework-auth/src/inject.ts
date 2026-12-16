import { AUTH_BOOTSTRAP_SCRUB_NAMES, INTERNAL_AUTH_ENV_NAMES } from "@openwork/types/skill-auth-env";
import type { ProvidedVariableName } from "./constants";
import { MobileworkAuthError } from "./errors";
import { validateRequestedVariable } from "./resolve";
import type { RemoteConfigValues } from "./providers/remote-config";

export interface SessionEnvironmentGrant {
  subject: string;
  authSessionId: string;
  accountId: string;
  environment: "uat" | "prod";
  gatewayBase: string;
  skillId: string;
  remoteValues?: Readonly<RemoteConfigValues>;
  exchangeValues?: Readonly<Partial<Record<ProvidedVariableName, string>>>;
  variables: readonly ProvidedVariableName[];
}

export type SessionGrantIdentity = Pick<SessionEnvironmentGrant,
  "subject" | "authSessionId" | "accountId" | "environment" | "gatewayBase"
>;

function identityKey(identity: SessionGrantIdentity): string {
  return [identity.subject, identity.authSessionId, identity.accountId, identity.environment, identity.gatewayBase].join("\0");
}

export function sameSessionGrantIdentity(left: SessionGrantIdentity, right: SessionGrantIdentity): boolean {
  return identityKey(left) === identityKey(right);
}

export interface SessionGrantRegistry {
  begin(sessionId: string, signal?: AbortSignal): AuthorizationOperation;
  bind(operation: AuthorizationOperation, identity: SessionGrantIdentity): void;
  isCurrent(operation: AuthorizationOperation): boolean;
  commit(operation: AuthorizationOperation, grant: SessionEnvironmentGrant): void;
  fail(operation: AuthorizationOperation): void;
  dispose(): void;
  authorize(sessionId: string, grant: SessionEnvironmentGrant): void;
  get(sessionId: string): SessionEnvironmentGrant | null;
  revokeSession(sessionId: string): void;
  revokeAll(): void;
  isActive(identity: SessionGrantIdentity): boolean;
  size(): number;
}

export interface AuthorizationOperation {
  readonly sessionId: string;
  readonly sequence: number;
  readonly signal: AbortSignal;
}

export function supersededRequest(): MobileworkAuthError {
  return new MobileworkAuthError("AUTH_REQUEST_SUPERSEDED", "授权请求已取消或被新请求替代，请重新授权");
}

export function createSessionGrantRegistry(): SessionGrantRegistry {
  const grants = new Map<string, SessionEnvironmentGrant>();
  const pending = new Map<string, {
    operation: AuthorizationOperation;
    controller: AbortController;
    detach: () => void;
  }>();
  let activeIdentityKey: string | null = null;
  let sequence = 0;
  let identitySequence = 0;
  let disposed = false;

  const registry: SessionGrantRegistry = {
    begin(sessionId, signal) {
      registry.revokeSession(sessionId);
      const controller = new AbortController();
      const operation = { sessionId, sequence: ++sequence, signal: controller.signal };
      const cancel = () => registry.fail(operation);
      if (disposed || signal?.aborted) controller.abort();
      else {
        pending.set(sessionId, { operation, controller, detach: () => signal?.removeEventListener("abort", cancel) });
        signal?.addEventListener("abort", cancel, { once: true });
      }
      return operation;
    },
    bind(operation, identity) {
      if (!registry.isCurrent(operation)) throw supersededRequest();
      const nextKey = identityKey(identity);
      if (activeIdentityKey !== null && activeIdentityKey !== nextKey) {
        if (operation.sequence < identitySequence) throw supersededRequest();
        grants.clear();
        for (const [sessionId, entry] of pending) {
          if (entry.operation === operation) continue;
          entry.controller.abort();
          entry.detach();
          pending.delete(sessionId);
        }
      }
      activeIdentityKey = nextKey;
      identitySequence = Math.max(identitySequence, operation.sequence);
    },
    isCurrent(operation) {
      return !disposed && !operation.signal.aborted && pending.get(operation.sessionId)?.operation === operation;
    },
    commit(operation, grant) {
      if (!registry.isCurrent(operation) || !registry.isActive(grant)) throw supersededRequest();
      grants.set(operation.sessionId, Object.freeze({
        subject: grant.subject,
        authSessionId: grant.authSessionId,
        accountId: grant.accountId,
        environment: grant.environment,
        gatewayBase: grant.gatewayBase,
        skillId: grant.skillId,
        ...(grant.remoteValues ? { remoteValues: Object.freeze({ ...grant.remoteValues }) } : {}),
        ...(grant.exchangeValues ? { exchangeValues: Object.freeze({ ...grant.exchangeValues }) } : {}),
        variables: Object.freeze([...grant.variables]),
      }));
      pending.get(operation.sessionId)?.detach();
      pending.delete(operation.sessionId);
    },
    fail(operation) {
      if (registry.isCurrent(operation)) registry.revokeSession(operation.sessionId);
    },
    authorize(sessionId, grant) {
      const operation = registry.begin(sessionId);
      registry.bind(operation, grant);
      registry.commit(operation, grant);
    },
    get(sessionId) {
      return grants.get(sessionId) ?? null;
    },
    revokeSession(sessionId) {
      grants.delete(sessionId);
      pending.get(sessionId)?.controller.abort();
      pending.get(sessionId)?.detach();
      pending.delete(sessionId);
    },
    revokeAll() {
      grants.clear();
      for (const entry of pending.values()) {
        entry.controller.abort();
        entry.detach();
      }
      pending.clear();
      activeIdentityKey = null;
    },
    dispose() {
      disposed = true;
      registry.revokeAll();
    },
    isActive(identity) {
      return activeIdentityKey === identityKey(identity);
    },
    size() {
      return grants.size;
    },
  };
  return registry;
}

export function injectShellEnvironment(
  output: NodeJS.ProcessEnv,
  values: Readonly<Partial<Record<ProvidedVariableName, string>>>,
  requiredVariables: readonly ProvidedVariableName[] = Object.keys(values),
  managedNames: Iterable<string> = [],
): ProvidedVariableName[] {
  clearManagedShellEnvironment(output, [...managedNames, ...requiredVariables]);
  for (const name of requiredVariables) {
    validateRequestedVariable(name);
    if (!Object.hasOwn(values, name) || values[name] === undefined) {
      throw new Error(`Missing resolved MobileWork environment value: ${name}`);
    }
  }
  const injected: ProvidedVariableName[] = [];
  const next: Partial<Record<ProvidedVariableName, string>> = {};
  for (const name of requiredVariables) {
    const value = values[name];
    if (value === undefined) continue;
    next[name] = value;
    injected.push(name);
  }
  Object.assign(output, next);
  return injected;
}

export function clearManagedShellEnvironment(output: NodeJS.ProcessEnv, additionalNames: Iterable<string> = []): void {
  // Internal and retired bootstrap secrets must never reach external Skill processes,
  // even via an inherited environment with a differently cased key on Unix.
  const internalNames = new Set(INTERNAL_AUTH_ENV_NAMES);
  for (const name of Object.keys(output)) {
    if (internalNames.has(name.toUpperCase())) delete output[name];
  }
  const managedNames = [...AUTH_BOOTSTRAP_SCRUB_NAMES, ...additionalNames];
  if (process.platform !== "win32") {
    for (const name of managedNames) delete output[name];
    return;
  }

  const normalizedNames = new Set(managedNames.map((name) => name.toUpperCase()));
  for (const name of Object.keys(output)) {
    if (normalizedNames.has(name.toUpperCase())) delete output[name];
  }
}

/** 引擎在 shell.env 之后合并 process.env；undefined 显式阻止父进程值被继承。 */
export function suppressInheritedShellEnvironment(
  output: NodeJS.ProcessEnv,
  inherited: NodeJS.ProcessEnv,
  additionalNames: Iterable<string> = [],
): void {
  const unmanaged = { ...inherited };
  clearManagedShellEnvironment(unmanaged, additionalNames);
  for (const name of Object.keys(inherited)) {
    if (Object.hasOwn(unmanaged, name)) continue;
    const authorizedName = Object.keys(output).find((candidate) => output[candidate] !== undefined
      && (process.platform === "win32" ? candidate.toUpperCase() === name.toUpperCase() : candidate === name));
    // Windows 环境名不区分大小写：继承的别名必须与本次授权的规范名取同一值。
    output[name] = authorizedName ? output[authorizedName] : undefined;
  }
}
