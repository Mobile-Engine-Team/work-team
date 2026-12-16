import { z } from "zod";

import { findSkillAuthDeclaration } from "./skill-declaration";
import { skillAuthEnvNameError, type ProvidedVariableName } from "./constants";
import { resolveMobileworkEnvironment } from "./environment";
import { isMobileworkAuthError, MobileworkAuthError } from "./errors";
import { readCurrentIdentity } from "./identity";
import {
  clearManagedShellEnvironment,
  suppressInheritedShellEnvironment,
  createSessionGrantRegistry,
  injectShellEnvironment,
  sameSessionGrantIdentity,
  supersededRequest,
} from "./inject";
import {
  IDENTITY_VARIABLE_NAMES,
  readIdentityVariableValues,
  isIdentityVariableName,
  type IdentityVariableValues,
} from "./providers/identity";
import {
  exchangeOaTickets,
  isOaTicketVariableName,
  type OaTicketFetch,
  type OaTicketValues,
} from "./providers/oa-ticket";
import {
  isRemoteConfigVariableName,
  resolveRemoteConfig,
} from "./providers/remote-config";
import {
  resolveRequestedVariables,
  resolveVariableValues,
  type VariableAvailability,
} from "./resolve";

export const mobileworkAuthRequestArgsSchema = z.object({
  skill_id: z.string().trim().min(1).max(128).describe("调用来源标识；省略 env 时用于查找已安装 Skill 的 authSkillId"),
  env: z.array(z.string().trim().min(1).max(128)).max(32).optional()
    .describe("需要注入的环境变量名列表；省略则使用技能声明"),
});

interface ToolContext {
  sessionID?: string;
  abort?: AbortSignal;
  directory?: string;
  worktree?: string;
}

interface ShellEnvironmentInput {
  sessionID?: string;
}

export interface MobileworkAuthPluginOptions {
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  fetch?: OaTicketFetch;
}

export type MobileworkAuthRequestResult =
  | {
      schema_version: 1;
      ok: true;
      code: "AUTHORIZED";
      message: string;
      skill_id: string;
      environment: "UAT" | "PROD";
      authorized_env: readonly ProvidedVariableName[];
    }
  | {
      schema_version: 1;
      ok: false;
      code: MobileworkAuthError["code"];
      skill_id: string;
      message: string;
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function field(value: unknown, key: string): unknown {
  return isRecord(value) ? Reflect.get(value, key) : undefined;
}

function shellFailureText(error: MobileworkAuthError): string {
  return `认证失败[${error.code}]：${error.message}。`;
}

function successResult(
  skillId: string,
  environmentName: "uat" | "prod",
  variables: readonly ProvidedVariableName[],
): string {
  const result: MobileworkAuthRequestResult = {
    schema_version: 1,
    ok: true,
    code: "AUTHORIZED",
    message: "授权成功",
    skill_id: skillId,
    environment: environmentName === "uat" ? "UAT" : "PROD",
    authorized_env: variables,
  };
  return JSON.stringify(result);
}

function failureResult(skillId: string, error: MobileworkAuthError): string {
  const result: MobileworkAuthRequestResult = {
    schema_version: 1,
    ok: false,
    code: error.code,
    skill_id: skillId,
    message: error.message,
  };
  return JSON.stringify(result);
}

function deletedSessionId(eventInput: unknown): string {
  const event = field(eventInput, "event");
  if (field(event, "type") !== "session.deleted") return "";
  const info = field(field(event, "properties"), "info");
  const id = field(info, "id");
  return typeof id === "string" ? id : "";
}

function isServerDisposed(eventInput: unknown): boolean {
  return field(field(eventInput, "event"), "type") === "server.instance.disposed";
}

function needsIdentityVariables(variables: readonly ProvidedVariableName[]): boolean {
  return variables.some(isIdentityVariableName);
}

function identityContext(
  identity: Awaited<ReturnType<typeof readCurrentIdentity>>,
  environment: ReturnType<typeof resolveMobileworkEnvironment>,
) {
  return {
    subject: identity.subject,
    authSessionId: identity.authSessionId,
    accountId: identity.accountId,
    environment: environment.name,
    gatewayBase: environment.gatewayBase,
  };
}

async function resolveIdentityProviderState(
  env: NodeJS.ProcessEnv,
  identity: Awaited<ReturnType<typeof readCurrentIdentity>>,
): Promise<{ values: IdentityVariableValues; availability: VariableAvailability }> {
  let values: IdentityVariableValues = {};
  let providerError: MobileworkAuthError | null = null;
  try {
    values = await readIdentityVariableValues({ env, currentIdentity: identity });
  } catch (error) {
    if (!isMobileworkAuthError(error)) throw error;
    providerError = error;
  }

  const availability: Partial<Record<ProvidedVariableName, MobileworkAuthError | null>> = {};
  for (const name of IDENTITY_VARIABLE_NAMES) {
    availability[name] = providerError ?? (values[name]
      ? null
      : new MobileworkAuthError(
          "IDENTITY_FIELD_MISSING",
          `当前登录用户缺少身份字段 ${name}，请更新用户资料后重新登录`,
        ));
  }
  return { values, availability };
}

export function createMobileworkAuthPlugin(options: MobileworkAuthPluginOptions = {}) {
  return async () => {
    const env = options.env ?? process.env;
    const grants = createSessionGrantRegistry();
    // 只保存名称，失败/撤销后仍需屏蔽父进程同名值，直到本插件实例销毁。
    const managedNames = new Set<string>();
    const assertCurrentContext = async (
      identity: Awaited<ReturnType<typeof readCurrentIdentity>>,
      environment: ReturnType<typeof resolveMobileworkEnvironment>,
    ) => {
      const currentIdentity = await readCurrentIdentity({ env, now: options.now });
      const currentEnvironment = resolveMobileworkEnvironment(env);
      if (!sameSessionGrantIdentity(
        identityContext(identity, environment), identityContext(currentIdentity, currentEnvironment),
      )) {
        throw new MobileworkAuthError("NOT_LOGGED_IN", "登录状态或运行环境在凭证解析期间发生变化，请重新调用 mobilework_auth_request");
      }
      // A token refresh within the same login is allowed; use the newest token
      // for shell injection, while decrypting each response with its request snapshot.
      return currentIdentity;
    };

    const plugin = {
      tool: {
        mobilework_auth_request: {
          description:
            "解析并注入当前登录用户与运行环境对应的受管认证变量。"
            + "可通过 env 指定变量；省略时读取已安装 Skill 的声明，无需按账号登记 Skill。"
            + "返回值是不含凭证值的单个 JSON 对象字符串。",
          args: mobileworkAuthRequestArgsSchema.shape,
          async execute(rawArgs: unknown, context: ToolContext) {
            const sessionId = context.sessionID?.trim();
            if (!sessionId) throw new Error("mobilework_auth_request 缺少引擎会话标识");
            // Revoke before any asynchronous work. Only the latest start can commit.
            const operation = grants.begin(sessionId, context.abort);
            let args: ReturnType<typeof mobileworkAuthRequestArgsSchema.parse>;
            try {
              args = mobileworkAuthRequestArgsSchema.parse(rawArgs);
              for (const name of args.env ?? []) {
                if (skillAuthEnvNameError(name) === null) managedNames.add(name);
              }
            } catch (error) {
              grants.fail(operation);
              throw error;
            }
            let requestIdentity: Awaited<ReturnType<typeof readCurrentIdentity>> | undefined;
            try {
              const identity = await readCurrentIdentity({ env, now: options.now });
              requestIdentity = identity;
              const environment = resolveMobileworkEnvironment(env);
              grants.bind(operation, identityContext(identity, environment));
              const declaration = args.env === undefined ? await findSkillAuthDeclaration({
                env,
                skillId: args.skill_id,
              }) : null;
              const requestedNames = args.env ?? declaration?.requiresEnv ?? [];
              for (const name of requestedNames) {
                if (skillAuthEnvNameError(name) === null) managedNames.add(name);
              }
              const declarationNeedsIdentity = requestedNames.some((name) =>
                IDENTITY_VARIABLE_NAMES.some((identityName) => identityName === name)
              );
              const identityState = declarationNeedsIdentity
                ? await resolveIdentityProviderState(env, identity)
                : null;
              const variables = resolveRequestedVariables(
                declaration,
                args.env,
                identityState?.availability,
              );
              if (!grants.isCurrent(operation)) throw supersededRequest();
              const remoteVariables = variables.filter(isRemoteConfigVariableName);
              const remote = remoteVariables.length > 0
                ? await resolveRemoteConfig({
                    environment, token: identity.token, skillId: args.skill_id,
                    variables: remoteVariables, signal: operation.signal, fetch: options.fetch,
                  }) : { values: {} };
              const ticketVariables = variables.filter(isOaTicketVariableName);
              let exchangeValues: OaTicketValues = {};
              if (ticketVariables.length > 0) {
                // “当前登录用户”取票接口只凭当前 JWT 识别取票人，不读取 OA 账号，
                // 也不做身份字段预检；身份变量仅在 Skill 自己声明时才解析。
                exchangeValues = await exchangeOaTickets({
                  env,
                  environment,
                  token: identity.token,
                  variables: ticketVariables,
                  fetch: options.fetch,
                  signal: operation.signal,
                });
              }
              const providerValues = {
                ...(identityState?.values ?? {}),
                ...remote.values,
                ...exchangeValues,
              };
              // Resolve every value before publishing the grant. A missing
              // identity field therefore cannot result in a partial grant.
              resolveVariableValues(variables, identity, environment, providerValues);
              await assertCurrentContext(identity, environment);
              grants.commit(operation, {
                ...identityContext(identity, environment),
                skillId: args.skill_id,
                remoteValues: remote.values,
                ...(ticketVariables.length > 0 ? { exchangeValues } : {}),
                variables,
              });
              return successResult(args.skill_id, environment.name, variables);
            } catch (error) {
              if (!grants.isCurrent(operation)) return failureResult(args.skill_id, supersededRequest());
              // A delayed 401 for a pre-refresh token must not revoke newer grants.
              if (isMobileworkAuthError(error) && error.code === "TOKEN_EXPIRED" && requestIdentity) {
                const current = await readCurrentIdentity({ env, now: options.now }).catch(() => null);
                if (!grants.isCurrent(operation)) return failureResult(args.skill_id, supersededRequest());
                if (current?.token === requestIdentity.token
                  && current.authSessionId === requestIdentity.authSessionId
                  && current.accountId === requestIdentity.accountId) grants.revokeAll();
              }
              grants.fail(operation);
              if (!isMobileworkAuthError(error)) throw error;
              return failureResult(args.skill_id, error);
            }
          },
        },
      },
      "shell.env": async (
        shellInput: ShellEnvironmentInput,
        output: { env: NodeJS.ProcessEnv },
      ) => {
        clearManagedShellEnvironment(output.env, managedNames);
        const sessionId = shellInput.sessionID?.trim();
        const grant = sessionId ? grants.get(sessionId) : undefined;
        try {
          if (!sessionId || !grant) return;
          const identity = await readCurrentIdentity({ env, now: options.now });
          const environment = resolveMobileworkEnvironment(env);
          if (
            !sameSessionGrantIdentity(identityContext(identity, environment), grant)
            || !grants.isActive(identityContext(identity, environment))
          ) {
            throw new MobileworkAuthError(
              "NOT_LOGGED_IN",
              "当前登录账号、登录代次或运行环境已变化，请重新调用 mobilework_auth_request 获取授权",
            );
          }
          const identityValues = needsIdentityVariables(grant.variables)
            ? await readIdentityVariableValues({ env, currentIdentity: identity })
            : {};
          const providerValues = {
            ...identityValues,
            ...grant.remoteValues,
            ...grant.exchangeValues,
          };
          const currentIdentity = await assertCurrentContext(identity, environment);
          // No await between this check and injection: deleted/replaced grants stay dead.
          if (grants.get(sessionId) !== grant) throw supersededRequest();
          const values = resolveVariableValues(grant.variables, currentIdentity, environment, providerValues);
          injectShellEnvironment(
            output.env,
            values,
            grant.variables,
            managedNames,
          );
        } catch (error) {
          if (sessionId && grants.get(sessionId) === grant) grants.revokeSession(sessionId);
          if (isMobileworkAuthError(error)) {
            throw new Error(shellFailureText(error));
          }
          throw error;
        } finally {
          suppressInheritedShellEnvironment(output.env, env, managedNames);
        }
      },
      event: async (eventInput: unknown) => {
        if (isServerDisposed(eventInput)) {
          grants.dispose();
          return;
        }
        const sessionId = deletedSessionId(eventInput);
        if (sessionId) grants.revokeSession(sessionId);
      },
    };

    return plugin;
  };
}

export const MobileworkAuth = createMobileworkAuthPlugin();

export default MobileworkAuth;
