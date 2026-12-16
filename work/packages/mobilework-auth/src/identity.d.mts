export interface CurrentIdentity {
  token: string;
  subject: string;
  authSessionId: string;
  accountId: string;
  displayName: string;
}

export interface IdentityReadPaths {
  reportTokenPath: string;
  currentAccountPath: string;
}

export interface IdentityReadOptions {
  /** Both paths must be absolute. When provided, env and HOME are never consulted. */
  paths?: IdentityReadPaths;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  /** Defaults to true for existing Skill callers; host recording callers must pass false. */
  allowLegacyJwt?: boolean;
  /** Defaults to local. Online callers must validate this exact token before authorization; no legacy JWT fallback. */
  expiryValidation?: "local" | "online";
}

export function resolveIdentityHome(env: NodeJS.ProcessEnv): string;
export function resolveReportTokenPath(env: NodeJS.ProcessEnv): string;
export function resolveCurrentAccountPath(env: NodeJS.ProcessEnv): string;
export function readCurrentIdentity(options?: IdentityReadOptions): Promise<CurrentIdentity>;
