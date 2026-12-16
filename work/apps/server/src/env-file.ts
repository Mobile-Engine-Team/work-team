import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { resolveEnvStorePath } from "@openwork/mobilework-paths";
import { AUTH_BOOTSTRAP_SCRUB_NAMES, INTERNAL_AUTH_ENV_NAMES } from "@openwork/types/skill-auth-env";

import { exists } from "./utils.js";

// User-level environment variables, persisted so the desktop shell can inject
// them into every spawned child (OpenCode, OpenWork server).
// Motivation: Linux GUI launches don't inherit shell env, so users set
// ANTHROPIC_API_KEY / GCLOUD_* / GCP_* in .bashrc and hit silent auth failures.
// Scope: user/machine, not workspace. Not synced to the cloud.

const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

// 启动环境只清除内置身份与历史残留；动态业务键由授权插件按实际请求管理。
export const MOBILEWORK_AUTH_MANAGED_ENV_KEYS = AUTH_BOOTSTRAP_SCRUB_NAMES;
export const MOBILEWORK_AUTH_INTERNAL_ENV_KEYS = INTERNAL_AUTH_ENV_NAMES;

const MOBILEWORK_AUTH_MANAGED_ENV_KEY_SET = new Set<string>(
  [...MOBILEWORK_AUTH_MANAGED_ENV_KEYS, ...MOBILEWORK_AUTH_INTERNAL_ENV_KEYS]
    .map((key) => key.toUpperCase()),
);

// Keys reserved for internal wiring by the shell/server. This UI
// is for service credentials, not OpenWork/OpenCode runtime knobs; users who
// need OPENCODE_* / MOBILE_CODER_* process settings should set them from the launching shell.
// We refuse writes to these and strip them when reading for injection, so a
// tampered file cannot shadow auth credentials, token paths, or process
// identity.
const RESERVED_PREFIXES = ["MOBILEWORK_", "OPENCODE_", "MOBILE_CODER_"] as const;

export type EnvRecord = {
  key: string;
  value: string;
  updatedAt: number;
};

type EnvStoreFile = {
  schemaVersion: number;
  updatedAt: number;
  variables: EnvRecord[];
};

export function isValidEnvKey(key: string): boolean {
  return ENV_KEY_PATTERN.test(key);
}

export function isMobileworkAuthManagedEnvKey(key: string): boolean {
  return MOBILEWORK_AUTH_MANAGED_ENV_KEY_SET.has(key.toUpperCase());
}

export function isReservedEnvKey(key: string): boolean {
  const normalized = key.toUpperCase();
  return RESERVED_PREFIXES.some((prefix) => normalized.startsWith(prefix))
    || isMobileworkAuthManagedEnvKey(normalized);
}

export function stripMobileworkAuthManagedEnv<T extends Record<string, unknown>>(env: T): T {
  for (const key of Object.keys(env)) {
    if (isMobileworkAuthManagedEnvKey(key)) delete env[key];
  }
  return env;
}

// Deterministic, matches what the Rust/Node shells compute independently.
// Do NOT key this off ServerConfig.configPath — the shell resolves the path
// before the server config exists, and must agree with us byte-for-byte.
export function resolveDefaultEnvStorePath(): string {
  return resolveEnvStorePath(process.env);
}

function parseRecord(raw: unknown): EnvRecord | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Partial<EnvRecord>;
  const key = typeof record.key === "string" ? record.key : "";
  const value = typeof record.value === "string" ? record.value : "";
  if (!isValidEnvKey(key) || isReservedEnvKey(key)) return null;
  return {
    key,
    value,
    updatedAt: typeof record.updatedAt === "number" ? record.updatedAt : Date.now(),
  };
}

function emptyStore(): EnvStoreFile {
  return { schemaVersion: 1, updatedAt: Date.now(), variables: [] };
}

async function readStore(
  path: string,
  options: { tolerateInvalid?: boolean } = {},
): Promise<EnvStoreFile> {
  if (!(await exists(path))) {
    return emptyStore();
  }
  let raw = "";
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return emptyStore();
    if (options.tolerateInvalid) return emptyStore();
    throw new EnvStoreReadError("Environment variable store could not be read");
  }

  let parsed: Partial<EnvStoreFile>;
  try {
    parsed = JSON.parse(raw) as Partial<EnvStoreFile>;
  } catch {
    if (options.tolerateInvalid) return emptyStore();
    throw new EnvStoreReadError("Environment variable store is invalid JSON");
  }

  if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.variables)) {
    if (options.tolerateInvalid) return emptyStore();
    throw new EnvStoreReadError("Environment variable store has an invalid format");
  }

  const variables = parsed.variables
    .map(parseRecord)
    .filter((entry): entry is EnvRecord => Boolean(entry));
  return {
    schemaVersion: typeof parsed.schemaVersion === "number" ? parsed.schemaVersion : 1,
    updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : Date.now(),
    variables,
  };
}

export class EnvService {
  private readonly path: string;
  private loaded = false;
  private loadPromise: Promise<void> | null = null;
  private variables: EnvRecord[] = [];

  constructor(options?: { path?: string }) {
    this.path = options?.path ? resolve(options.path) : resolveDefaultEnvStorePath();
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    if (!this.loadPromise) {
      this.loadPromise = readStore(this.path)
        .then((store) => {
          this.variables = store.variables;
          this.loaded = true;
        })
        .finally(() => {
          this.loadPromise = null;
        });
    }
    await this.loadPromise;
  }

  async list(): Promise<EnvRecord[]> {
    await this.ensureLoaded();
    return this.variables.slice();
  }

  // Used by the Electron + desktop shells at spawn time. The Tauri Rust
  // shell has its own equivalent in src-tauri/src/env_file.rs — keep the two
  // readers byte-for-byte in sync on path resolution and reserved-keys policy.
  static async readForInjection(overridePath?: string): Promise<Record<string, string>> {
    const path = overridePath?.trim() ? resolve(overridePath.trim()) : resolveDefaultEnvStorePath();
    const store = await readStore(path, { tolerateInvalid: true });
    const out: Record<string, string> = {};
    for (const entry of store.variables) {
      if (isReservedEnvKey(entry.key)) continue;
      out[entry.key] = entry.value;
    }
    return out;
  }
}

export class EnvStoreReadError extends Error {
  readonly code = "invalid_env_store";
}
