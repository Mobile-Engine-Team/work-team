export type SkillAuthNamespace = "mobilework" | "mobileclaw" | "openclaw";

export interface NormalizedSkillAuthContract {
  source: SkillAuthNamespace;
  skillName: string;
  authSkillId: string;
  authContractVersion: number | null;
  packageVersion: string | null;
  tools: string[];
  requiredAll: string[];
  requiredAny: string[][];
  optional: string[];
  purposes: Record<string, string>;
  declaredEnv: string[];
  usedLegacyIdFallback: boolean;
}

export interface SkillAuthContractViolation {
  code:
    | "AUTH_NOT_DECLARED"
    | "SKILL_NAME_INVALID"
    | "AUTH_SKILL_ID_INVALID"
    | "AUTH_SKILL_ID_MISMATCH"
    | "AUTH_CONTRACT_VERSION_UNSUPPORTED"
    | "AUTH_TOOL_REQUIRED"
    | "AUTH_ENV_DUPLICATED"
    | "ENV_NAME_RETIRED"
    | "ENV_NOT_ALLOWED"
    | "AUTH_PURPOSE_REQUIRED";
  field: string;
  message: string;
  value?: unknown;
}

export interface CanonicalSkillAuthContract {
  source: SkillAuthNamespace;
  authContractVersion: number | null;
  authSkillId: string;
  skillName: string;
  requiredAll: string[];
  requiredAny: string[][];
  optional: string[];
  computedAtomicGroups: string[][];
  purposes: Record<string, string>;
}

export const MOBILEWORK_AUTH_TOOL_NAME: "mobilework_auth_request";
export const MOBILEWORK_AUTH_CONTRACT_VERSION: 1;
export const MOBILEWORK_AUTH_NAMESPACES: readonly SkillAuthNamespace[];

export function normalizeSkillAuthContract(
  frontmatter: unknown,
  options?: { directoryName?: string },
): NormalizedSkillAuthContract | null;

export function validateExternalSkillAuthContract(
  contract: NormalizedSkillAuthContract | null,
  options?: {
    directoryName?: string;
  },
): SkillAuthContractViolation[];

export function canonicalSkillAuthContract(
  contract: NormalizedSkillAuthContract,
): CanonicalSkillAuthContract;
