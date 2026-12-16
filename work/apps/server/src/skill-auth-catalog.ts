import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { builtinAuthVariable } from "@openwork/types/skill-auth-env";

import {
  discoverInstalledSkillPackageRoots,
  inspectInstalledSkillAuthPackage,
  SkillAuthPackageError,
  type InspectedSkillAuthPackage,
  type SkillAuthRegistryPolicy,
  type SkillAuthVariableRegistration,
} from "./skill-auth-package.js";

export type SkillAuthEnvironment = "uat" | "prod";
export type SkillAuthState =
  | "not_requested"
  | "ready"
  | "provider_unavailable"
  | "reconcile_failed";

export type SkillInstallOrigin =
  | "builtin"
  | "asset"
  | "local-directory"
  | "local-zip"
  | "creator"
  | "server"
  | "hub"
  | "cloud-skill"
  | "cloud-plugin"
  | "workspace-import"
  | "expert-package"
  | "team-package"
  | "discovered";

export interface SkillAuthCatalogContext {
  accountId: string;
  environment: SkillAuthEnvironment;
}

export interface SkillInstallOriginHint {
  kind: SkillInstallOrigin;
  packageId?: string;
  publisherVerified?: boolean;
  source?: "builtin" | "external";
}

export interface InstalledSkillAuthEntry {
  installId: string;
  skillId: string;
  source: "builtin" | "external";
  origin: {
    kind: SkillInstallOrigin;
    packageId?: string;
    publisherVerified: boolean;
  };
  relativeRoot: string;
  version: string | null;
  contentDigest: string;
  declarationDigest: string;
  declarationSource: "mobilework" | "mobileclaw" | "openclaw" | null;
  requiredAll: string[];
  requiredAny: string[][];
  optional: string[];
  purposes: Record<string, string>;
  computedAtomicGroups: string[][];
  authState: SkillAuthState;
  enabled: boolean;
  failure: {
    code: string;
    blockedEnv: string[];
  } | null;
}

export interface InstalledSkillAuthCatalog {
  schemaVersion: 1;
  accountId: string;
  environment: SkillAuthEnvironment;
  generation: string;
  skills: Record<string, InstalledSkillAuthEntry>;
}

export function skillAuthAuthorizedVariableNames(entry: InstalledSkillAuthEntry): string[] {
  return [...new Set([
    ...entry.requiredAll,
    ...entry.requiredAny.flat(),
    ...entry.optional,
  ])];
}

type InspectionFailure = {
  relativeRoot: string;
  skillId: string;
  error: SkillAuthPackageError;
};

const ACCOUNT_ID_PATTERN = /^[a-f0-9]{12}$/;
export class SkillAuthCatalogError extends Error {
  readonly code: string;
  readonly skillId?: string;
  readonly blockedEnv: readonly string[];

  constructor(code: string, message: string, options: { skillId?: string; blockedEnv?: readonly string[] } = {}) {
    super(message);
    this.name = "SkillAuthCatalogError";
    this.code = code;
    this.skillId = options.skillId;
    this.blockedEnv = options.blockedEnv ?? [];
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertContext(context: SkillAuthCatalogContext): void {
  if (!ACCOUNT_ID_PATTERN.test(context.accountId)) {
    throw new SkillAuthCatalogError("CATALOG_ACCOUNT_MISMATCH", "Invalid active account identity");
  }
  if (context.environment !== "uat" && context.environment !== "prod") {
    throw new SkillAuthCatalogError("ENV_UNRESOLVED", "Invalid MobileWork environment");
  }
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

function registryEntry(
  registry: SkillAuthRegistryPolicy,
  name: string,
): SkillAuthVariableRegistration | undefined {
  return builtinAuthVariable(name) ? registry.variables.find((entry) => entry.name === name) : undefined;
}

function providerFailure(
  snapshot: InspectedSkillAuthPackage,
  registry: SkillAuthRegistryPolicy,
): { code: string; blockedEnv: string[] } | null {
  if (!snapshot.contract) return null;
  const blocked: SkillAuthVariableRegistration[] = [];
  for (const name of snapshot.contract.requiredAll) {
    const registration = registryEntry(registry, name);
    if (!registration || registration.status !== "enabled") {
      if (registration) blocked.push(registration);
    }
  }
  for (const group of snapshot.contract.requiredAny) {
    // 云端变量的可用性只由取值响应判定，安装检查不预测业务配置状态。
    if (group.some((name) => !builtinAuthVariable(name))) continue;
    const registrations = group
      .map((name) => registryEntry(registry, name))
      .filter((entry): entry is SkillAuthVariableRegistration => Boolean(entry));
    if (!registrations.some((entry) => entry.status === "enabled")) blocked.push(...registrations);
  }
  if (blocked.length === 0) return null;
  const blockedEnv = unique(blocked.map((entry) => entry.name));
  if (blocked.some((entry) => entry.status === "disabled")) {
    return { code: "ENV_PROVIDER_DISABLED", blockedEnv };
  }
  if (blocked.some((entry) => entry.provider === "remote-config" || entry.unavailableCode === "CONFIG_ENDPOINT_INVALID")) {
    return { code: "CONFIG_ENDPOINT_INVALID", blockedEnv };
  }
  if (blocked.some((entry) => entry.provider === "exchange")) {
    return { code: "EXCHANGE_NOT_CONFIGURED", blockedEnv };
  }
  return { code: "ENV_UNRESOLVED", blockedEnv };
}

function defaultOrigin(hint?: SkillInstallOriginHint): InstalledSkillAuthEntry["origin"] {
  return {
    kind: hint?.kind ?? "discovered",
    ...(hint?.packageId ? { packageId: hint.packageId } : {}),
    publisherVerified: hint?.publisherVerified === true,
  };
}

function nextState(
  snapshot: InspectedSkillAuthPackage,
  failure: InstalledSkillAuthEntry["failure"],
): SkillAuthState {
  if (!snapshot.contract) return "not_requested";
  if (failure) return "provider_unavailable";
  return "ready";
}

function entryFromSnapshot(input: {
  snapshot: InspectedSkillAuthPackage;
  registry: SkillAuthRegistryPolicy;
  originHint?: SkillInstallOriginHint;
}): InstalledSkillAuthEntry {
  const { snapshot } = input;
  const failure = providerFailure(snapshot, input.registry);
  const authState = nextState(snapshot, failure);
  return {
    installId: snapshot.contentDigest,
    skillId: snapshot.skillId,
    source: input.originHint?.source ?? "external",
    origin: defaultOrigin(input.originHint),
    relativeRoot: snapshot.relativeRoot,
    version: snapshot.version,
    contentDigest: snapshot.contentDigest,
    declarationDigest: snapshot.declarationDigest,
    declarationSource: snapshot.declarationSource,
    requiredAll: snapshot.contract?.requiredAll ?? [],
    requiredAny: snapshot.contract?.requiredAny ?? [],
    optional: snapshot.contract?.optional ?? [],
    purposes: snapshot.contract?.purposes ?? {},
    computedAtomicGroups: snapshot.contract?.computedAtomicGroups ?? [],
    authState,
    enabled: true,
    failure,
  };
}

function entryFromFailure(
  failure: InspectionFailure,
): InstalledSkillAuthEntry {
  return {
    installId: failure.relativeRoot,
    skillId: failure.skillId,
    source: "external",
    origin: defaultOrigin(),
    relativeRoot: failure.relativeRoot,
    version: null,
    contentDigest: `sha256:${"0".repeat(64)}`,
    declarationDigest: `sha256:${"0".repeat(64)}`,
    declarationSource: null,
    requiredAll: [],
    requiredAny: [],
    optional: [],
    purposes: {},
    computedAtomicGroups: [],
    authState: "reconcile_failed",
    enabled: true,
    failure: { code: failure.error.code, blockedEnv: [] },
  };
}

/** Compatibility diagnostics only: never persists or grants credential permission. */
export class SkillAuthCatalogService {
  private readonly catalogRoot: string;
  private readonly skillsRoot: string;
  private readonly registry: SkillAuthRegistryPolicy;

  constructor(options: { catalogRoot: string; skillsRoot: string; registry: SkillAuthRegistryPolicy }) {
    this.catalogRoot = resolve(options.catalogRoot);
    this.skillsRoot = resolve(options.skillsRoot);
    this.registry = options.registry;
  }

  async reconcile(
    context: SkillAuthCatalogContext,
    originHints: Readonly<Record<string, SkillInstallOriginHint>> = {},
  ): Promise<InstalledSkillAuthCatalog> {
    assertContext(context);
    let settings: unknown = {};
    try {
      settings = JSON.parse(await readFile(join(this.catalogRoot, "data", context.accountId, "skills", "registry.json"), "utf8"));
      if (!isRecord(settings)) throw new Error("Invalid Skill settings");
    } catch (error) {
      if (!isRecord(error) || error.code !== "ENOENT") {
        throw new SkillAuthCatalogError("SKILL_SETTINGS_INVALID", "Skill settings are unreadable or invalid");
      }
    }
    const roots = await discoverInstalledSkillPackageRoots(this.skillsRoot);
    const inspections: (InspectedSkillAuthPackage | InspectionFailure)[] = [];
    for (const packageRoot of roots) {
      try {
        inspections.push(await inspectInstalledSkillAuthPackage({
          skillsRoot: this.skillsRoot, packageRoot,
        }));
      } catch (error) {
        const relativeRoot = packageRoot.slice(this.skillsRoot.length + 1).replaceAll("\\", "/");
        inspections.push({
          relativeRoot,
          skillId: relativeRoot.split("/").at(-1) ?? relativeRoot,
          error: error instanceof SkillAuthPackageError ? error : new SkillAuthPackageError("SKILL_AUTH_DECLARATION_INVALID", "Skill package inspection failed"),
        });
      }
    }
    const counts = new Map<string, number>();
    for (const inspection of inspections) counts.set(inspection.skillId, (counts.get(inspection.skillId) ?? 0) + 1);
    const skills: Record<string, InstalledSkillAuthEntry> = {};
    for (const inspection of inspections) {
      const entry = (counts.get(inspection.skillId) ?? 0) > 1
        ? entryFromFailure({ ...inspection, error: new SkillAuthPackageError("SKILL_AUTH_DECLARATION_INVALID", "Duplicate authSkillId") })
        : "error" in inspection
          ? entryFromFailure(inspection)
          : entryFromSnapshot({ snapshot: inspection, registry: this.registry, originHint: originHints[inspection.relativeRoot] });
      const override = isRecord(settings) ? settings[entry.skillId] : undefined;
      entry.enabled = !isRecord(override) || override.enabled !== false;
      skills[entry.skillId] = entry;
    }
    const snapshot = { schemaVersion: 1 as const, accountId: context.accountId, environment: context.environment, skills };
    return { ...snapshot, generation: createHash("sha256").update(JSON.stringify(snapshot)).digest("hex") };
  }
}
