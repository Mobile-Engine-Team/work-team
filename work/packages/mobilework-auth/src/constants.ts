export {
  BUILTIN_AUTH_VARIABLES,
  DEFAULT_AUTH_ENV_NAMES as DEFAULT_ENVIRONMENT_VARIABLES,
  builtinAuthVariable,
  skillAuthEnvNameError,
} from "@openwork/types/skill-auth-env";

// 云端配置接受动态变量名；本地 Provider 自己保留所实现变量的字面量类型。
export type ProvidedVariableName = string;
