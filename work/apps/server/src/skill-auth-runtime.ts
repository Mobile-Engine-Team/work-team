import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { mobileworkRoot, mobileworkSkillsDir } from "@openwork/mobilework-paths";
import { mobileworkGatewayMatchesEnvironment } from "@openwork/types/mobilework-environment";
import { BUILTIN_AUTH_VARIABLES, RETIRED_AUTH_ENV_NAMES } from "@openwork/types/skill-auth-env";

import {
  SkillAuthCatalogError,
  SkillAuthCatalogService,
  type InstalledSkillAuthCatalog,
  type SkillAuthCatalogContext,
  type SkillInstallOriginHint,
} from "./skill-auth-catalog.js";
import type {
  SkillAuthRegistryPolicy,
  SkillAuthVariableRegistration,
} from "./skill-auth-package.js";

const ACCOUNT_ID_PATTERN = /^[a-f0-9]{12}$/;
const MAX_CURRENT_ACCOUNT_BYTES = 128 * 1024;

export interface EffectiveSkillAuthRegistry {
  policy: SkillAuthRegistryPolicy;
  remoteConfig: RemoteConfigReadiness;
}

export interface RemoteConfigReadiness {
  status: "enabled" | "not_configured";
  code: "CONFIG_ENDPOINT_INVALID" | null;
  authorization: "not_checked";
}

export interface SkillAuthRuntimeOptions {
  env?: NodeJS.ProcessEnv;
  catalogRoot?: string;
  skillsRoot?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function remoteConfigReadiness(env: NodeJS.ProcessEnv): RemoteConfigReadiness {
  const unavailable: RemoteConfigReadiness = {
    status: "not_configured", code: "CONFIG_ENDPOINT_INVALID", authorization: "not_checked",
  };
  const environment = trustedEnvironmentName(env);
  if (!environment) return unavailable;
  const raw = String(env.MOBILEWORK_GATEWAY_BASE || env.CMCC_BASE || env.OIDC_BASE_URL || "").trim();
  try {
    const gateway = new URL(raw);
    if ((gateway.protocol !== "http:" && gateway.protocol !== "https:") || gateway.username || gateway.password
      || !mobileworkGatewayMatchesEnvironment(gateway.origin, environment)) return unavailable;
    return { status: "enabled", code: null, authorization: "not_checked" };
  } catch {
    return unavailable;
  }
}

function resolveHome(env: NodeJS.ProcessEnv): string {
  return String(env.HOME ?? env.USERPROFILE ?? "").trim() || homedir();
}

export function resolveSkillAuthCurrentAccountPath(env: NodeJS.ProcessEnv = process.env): string {
  const override = String(env.MOBILEWORK_CURRENT_ACCOUNT_PATH ?? "").trim();
  return override || join(mobileworkRoot(resolveHome(env), env), "current-account.json");
}

function trustedEnvironmentName(env: NodeJS.ProcessEnv): "uat" | "prod" | null {
  const value = String(env.MOBILEWORK_ENV_NAME ?? "").trim().toLowerCase();
  return value === "uat" || value === "prod" ? value : null;
}

export async function resolveSkillAuthCatalogContext(
  env: NodeJS.ProcessEnv = process.env,
): Promise<SkillAuthCatalogContext> {
  const environment = trustedEnvironmentName(env);
  if (!environment) {
    throw new SkillAuthCatalogError("ENV_UNRESOLVED", "MobileWork environment is unavailable");
  }

  let parsed: unknown;
  try {
    const raw = await readFile(resolveSkillAuthCurrentAccountPath(env));
    if (raw.length === 0 || raw.length > MAX_CURRENT_ACCOUNT_BYTES) throw new Error("account snapshot size is invalid");
    parsed = JSON.parse(raw.toString("utf8"));
  } catch {
    throw new SkillAuthCatalogError("NOT_LOGGED_IN", "Active OIDC account is unavailable");
  }
  const account = isRecord(parsed) ? Reflect.get(parsed, "account") : undefined;
  if (!isRecord(account)) {
    throw new SkillAuthCatalogError("NOT_LOGGED_IN", "Active OIDC account is unavailable");
  }
  const authType = typeof account.authType === "string" ? account.authType.trim().toLowerCase() : "";
  const accountId = typeof account.id === "string" ? account.id.trim() : "";
  if (authType !== "oidc" || !ACCOUNT_ID_PATTERN.test(accountId)) {
    throw new SkillAuthCatalogError("NOT_LOGGED_IN", "Active OIDC account is unavailable");
  }
  return { accountId, environment };
}

export async function buildEffectiveSkillAuthRegistry(
  env: NodeJS.ProcessEnv = process.env,
): Promise<EffectiveSkillAuthRegistry> {
  const environment = trustedEnvironmentName(env);
  const remoteConfig = remoteConfigReadiness(env);
  const variables = BUILTIN_AUTH_VARIABLES.map((registration): SkillAuthVariableRegistration => {
    if (
      environment !== null
      && registration.provider === "exchange"
    ) {
      return { ...registration, status: "enabled" };
    }
    return { ...registration, status: registration.provider === "exchange" ? "not_configured" : "enabled" };
  });
  return {
    policy: {
      variables,
      retiredNames: [...RETIRED_AUTH_ENV_NAMES],
      atomicGroups: [],
    },
    remoteConfig,
  };
}

export class SkillAuthRuntime {
  readonly registry: SkillAuthRegistryPolicy;
  readonly remoteConfig: RemoteConfigReadiness;
  private readonly env: NodeJS.ProcessEnv;
  private readonly catalog: SkillAuthCatalogService;

  constructor(options: {
    env: NodeJS.ProcessEnv;
    catalogRoot: string;
    skillsRoot: string;
    effectiveRegistry: EffectiveSkillAuthRegistry;
  }) {
    this.env = options.env;
    this.registry = options.effectiveRegistry.policy;
    this.remoteConfig = options.effectiveRegistry.remoteConfig;
    this.catalog = new SkillAuthCatalogService({
      catalogRoot: options.catalogRoot,
      skillsRoot: options.skillsRoot,
      registry: this.registry,
    });
  }

  resolveContext(): Promise<SkillAuthCatalogContext> {
    return resolveSkillAuthCatalogContext(this.env);
  }

  async reconcileActive(
    originHints: Readonly<Record<string, SkillInstallOriginHint>> = {},
  ): Promise<InstalledSkillAuthCatalog> {
    return this.catalog.reconcile(await this.resolveContext(), originHints);
  }

}

export async function createSkillAuthRuntime(
  options: SkillAuthRuntimeOptions = {},
): Promise<SkillAuthRuntime> {
  const env = Object.freeze({ ...(options.env ?? process.env) });
  const currentAccountPath = resolveSkillAuthCurrentAccountPath(env);
  const effectiveRegistry = await buildEffectiveSkillAuthRegistry(env);
  return new SkillAuthRuntime({
    env,
    catalogRoot: options.catalogRoot ?? dirname(currentAccountPath),
    skillsRoot: options.skillsRoot ?? mobileworkSkillsDir(undefined, env),
    effectiveRegistry,
  });
}
