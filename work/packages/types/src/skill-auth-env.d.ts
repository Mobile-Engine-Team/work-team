export interface BuiltinAuthVariable {
  name: string;
  provider: "session" | "context" | "identity" | "exchange";
  sensitivity: "public" | "identity" | "credential";
}
export const BUILTIN_AUTH_VARIABLES: readonly Readonly<BuiltinAuthVariable>[];
export const DEFAULT_AUTH_ENV_NAMES: readonly string[];
export const RETIRED_AUTH_ENV_NAMES: readonly string[];
export const INTERNAL_AUTH_ENV_NAMES: readonly string[];
export const LEGACY_CLOUD_ENV_NAMES: readonly string[];
export const AUTH_BOOTSTRAP_SCRUB_NAMES: readonly string[];
export function builtinAuthVariable(name: string): Readonly<BuiltinAuthVariable> | undefined;
export function skillAuthEnvNameError(name: string): "ENV_NAME_RETIRED" | "ENV_NOT_ALLOWED" | null;
