import { readFile } from "node:fs/promises";
import { parseDefaultWorkspaceBootstrap } from "@openwork/types/workspace-bootstrap";
import { dirname, resolve } from "node:path";
import { resolveServerConfigPath } from "@openwork/mobilework-paths";
import { findWorkspacePathConflict, readWorkdirOwnershipEntries } from "@openwork/mobilework-paths/workdir-ownership";
import { writeFileAtomic } from "./atomic-write.js";
import { createWorkdirOwnershipStore } from "./workdir-ownership.js";
import { cleanupRemovedExtensionData } from "./extensions/removed-extension-cleanup.js";
import type { ServerConfig, WorkspaceConfig, LogFormat } from "./types.js";
import { buildWorkspaceInfos } from "./workspaces.js";
import { parseList, shortId } from "./utils.js";

export interface CliArgs {
  configPath?: string;
  /** MobileWork: 全局单份 provider 配置文件绝对路径(见 ServerConfig.globalProvidersPath)。 */
  globalProvidersPath?: string;
  /** MobileWork: MCP connector 全局注册表绝对路径(见 ServerConfig.globalMcpServersPath)。 */
  globalMcpServersPath?: string;
  host?: string;
  port?: number;
  token?: string;
  hostToken?: string;
  opencodeBaseUrl?: string;
  opencodeDirectory?: string;
  opencodeUsername?: string;
  opencodePassword?: string;
  workspaces: string[];
  corsOrigins?: string[];
  readOnly?: boolean;
  verbose?: boolean;
  logFormat?: LogFormat;
  logRequests?: boolean;
  version?: boolean;
  help?: boolean;
}

interface FileConfig {
  defaultWorkspaceBootstrap?: import("@openwork/types/workspace-bootstrap").DefaultWorkspaceBootstrap;
  host?: string;
  globalProvidersPath?: string;
  globalMcpServersPath?: string;
  port?: number;
  token?: string;
  hostToken?: string;
  workspaces?: WorkspaceConfig[];
  corsOrigins?: string[];
  authorizedRoots?: string[];
  readOnly?: boolean;
  opencodeBaseUrl?: string;
  opencodeDirectory?: string;
  opencodeUsername?: string;
  opencodePassword?: string;
  logFormat?: LogFormat;
  logRequests?: boolean;
}

const DEFAULT_PORT = 8787;
const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_LOG_FORMAT: LogFormat = "pretty";
const DEFAULT_LOG_REQUESTS = true;

function normalizeLogFormat(value: string | undefined): LogFormat | undefined {
  if (!value) return undefined;
  const normalized = value.trim().toLowerCase();
  if (normalized === "json") return "json";
  if (normalized === "pretty" || normalized === "text" || normalized === "human") return "pretty";
  return undefined;
}

function parseBoolean(value: string | undefined): boolean | undefined {
  if (!value) return undefined;
  const normalized = value.trim().toLowerCase();
  if (["true", "1", "yes", "on"].includes(normalized)) return true;
  if (["false", "0", "no", "off"].includes(normalized)) return false;
  return undefined;
}

export function parseCliArgs(argv: string[]): CliArgs {
  const args: CliArgs = { workspaces: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (!value) continue;
    if (value === "--help" || value === "-h") {
      args.help = true;
      continue;
    }
    if (value === "--version") {
      args.version = true;
      continue;
    }
    if (value === "--verbose") {
      args.verbose = true;
      continue;
    }
    if (value === "--log-format") {
      args.logFormat = argv[index + 1] as LogFormat | undefined;
      index += 1;
      continue;
    }
    if (value === "--log-requests") {
      args.logRequests = true;
      continue;
    }
    if (value === "--no-log-requests") {
      args.logRequests = false;
      continue;
    }
    if (value === "--config") {
      args.configPath = argv[index + 1];
      index += 1;
      continue;
    }
    if (value === "--host") {
      args.host = argv[index + 1];
      index += 1;
      continue;
    }
    if (value === "--port") {
      const port = Number(argv[index + 1]);
      if (!Number.isNaN(port)) args.port = port;
      index += 1;
      continue;
    }
    if (value === "--token") {
      args.token = argv[index + 1];
      index += 1;
      continue;
    }
    if (value === "--host-token") {
      args.hostToken = argv[index + 1];
      index += 1;
      continue;
    }
    if (value === "--opencode-base-url") {
      args.opencodeBaseUrl = argv[index + 1];
      index += 1;
      continue;
    }
    if (value === "--opencode-directory") {
      args.opencodeDirectory = argv[index + 1];
      index += 1;
      continue;
    }
    if (value === "--opencode-username") {
      args.opencodeUsername = argv[index + 1];
      index += 1;
      continue;
    }
    if (value === "--opencode-password") {
      args.opencodePassword = argv[index + 1];
      index += 1;
      continue;
    }
    if (value === "--workspace") {
      const path = argv[index + 1];
      if (path) args.workspaces.push(path);
      index += 1;
      continue;
    }
    if (value === "--cors") {
      args.corsOrigins = parseList(argv[index + 1]);
      index += 1;
      continue;
    }
    if (value === "--read-only") {
      args.readOnly = true;
      continue;
    }
  }
  return args;
}

export function printHelp(): void {
  const message = [
    "openwork-server",
    "",
    "Options:",
    "  --config <path>          Path to server.json",
    "  --host <host>            Hostname (default 127.0.0.1)",
    "  --port <port>            Port (default 8787)",
    "  --token <token>          Client bearer token",
    "  --host-token <token>     Host privileged token",
    "  --opencode-base-url <url> OpenCode base URL to share",
    "  --opencode-directory <path> OpenCode workspace directory to share",
    "  --opencode-username <user> OpenCode server username",
    "  --opencode-password <pass> OpenCode server password",
    "  --workspace <path>       Workspace root (repeatable)",
    "  --cors <origins>          Comma-separated origins or *",
    "  --read-only              Disable writes",
    "  --log-format <format>     Log output format: pretty | json",
    "  --log-requests           Log incoming requests (default: true)",
    "  --no-log-requests        Disable request logging",
    "  --verbose                Print resolved config",
    "  --version                Show version",
  ].join("\n");
  console.log(message);
}

async function loadFileConfig(configPath: string): Promise<FileConfig> {
  try {
    const parsed: FileConfig = JSON.parse(await readFile(configPath, "utf8"));
    parsed.defaultWorkspaceBootstrap = parseDefaultWorkspaceBootstrap(parsed.defaultWorkspaceBootstrap);
    return parsed;
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    const initial: FileConfig = { workspaces: [], defaultWorkspaceBootstrap: { state: "pending" } };
    await writeFileAtomic(configPath, `${JSON.stringify(initial, null, 2)}\n`);
    return initial;
  }
}

export async function resolveServerConfig(cli: CliArgs): Promise<ServerConfig> {
  const env = { ...process.env };
  const workdirOwnershipStore = createWorkdirOwnershipStore({ env });
  const envConfigPath = env.MOBILEWORK_SERVER_CONFIG;
  const configPath = cli.configPath ?? envConfigPath ?? resolveServerConfigPath(env);
  const fileConfig = await loadFileConfig(configPath);
  const configDir = dirname(configPath);
  const accountId = env.MOBILEWORK_ACCOUNT_ID?.trim();
  const ownership = accountId ? await readWorkdirOwnershipEntries(env) : [];
  const pathAllowed = (path: string) => {
    if (!accountId) return true;
    const conflict = findWorkspacePathConflict(
      resolve(configDir, path), ownership, accountId, env.MOBILEWORK_WORKSPACE_STORAGE_ROOT,
    );
    if (conflict) console.warn(`[workspace] 移除无效工作区授权 (${conflict.rule}): ${path}`);
    return !conflict;
  };
  const workspaceAllowed = (workspace: WorkspaceConfig) =>
    !accountId || workspace.workspaceType === "remote" || Boolean(workspace.path && pathAllowed(workspace.path)
      && (!workspace.directory || pathAllowed(workspace.directory)));
  // 修复历史错误登记，只收回列表与授权，不移动或删除任何用户文件。
  const storedWorkspaces = fileConfig.workspaces?.filter(workspaceAllowed);
  const storedRoots = fileConfig.authorizedRoots?.filter(pathAllowed);
  if (storedWorkspaces?.length !== fileConfig.workspaces?.length
    || storedRoots?.length !== fileConfig.authorizedRoots?.length) {
    fileConfig.workspaces = storedWorkspaces;
    fileConfig.authorizedRoots = storedRoots;
    const readOnly = cli.readOnly ?? parseBoolean(env.MOBILEWORK_READONLY) ?? fileConfig.readOnly;
    if (!readOnly) await writeFileAtomic(configPath, `${JSON.stringify(fileConfig, null, 2)}\n`);
  }

  // 已移除扩展的残留凭据：Google Workspace 移除后，已连接过的用户仍留有 OAuth 令牌，
  // 而管理它们的代码已不存在。启动时静默清掉，避免令牌无限期滞留在磁盘上。
  await cleanupRemovedExtensionData(configDir);

  const envWorkspaces = parseList(env.MOBILEWORK_WORKSPACES);
  let workspaceConfigs: WorkspaceConfig[] =
    cli.workspaces.length > 0
      ? cli.workspaces.map((path) => ({ path }))
      : envWorkspaces.length > 0
        ? envWorkspaces.map((path) => ({ path }))
        : fileConfig.workspaces ?? [];
  // CLI/env 播种也必须走准入，不能绕过 POST /workspaces/local 的属主规则。
  workspaceConfigs = workspaceConfigs.filter(workspaceAllowed);

  const envOpencodeBaseUrl = env.MOBILEWORK_OPENCODE_BASE_URL;
  const envOpencodeDirectory = env.MOBILEWORK_OPENCODE_DIRECTORY;
  const envOpencodeUsername = env.MOBILEWORK_OPENCODE_USERNAME;
  const envOpencodePassword = env.MOBILEWORK_OPENCODE_PASSWORD;
  const opencodeBaseUrl = cli.opencodeBaseUrl ?? envOpencodeBaseUrl ?? fileConfig.opencodeBaseUrl;
  const requestedOpencodeDirectory = cli.opencodeDirectory ?? envOpencodeDirectory ?? fileConfig.opencodeDirectory;
  const opencodeDirectory = accountId && requestedOpencodeDirectory && !pathAllowed(requestedOpencodeDirectory)
    ? undefined : requestedOpencodeDirectory;
  const opencodeUsername = cli.opencodeUsername ?? envOpencodeUsername ?? fileConfig.opencodeUsername;
  const opencodePassword = cli.opencodePassword ?? envOpencodePassword ?? fileConfig.opencodePassword;

  if (workspaceConfigs.length > 0 && (opencodeBaseUrl || opencodeDirectory || opencodeUsername || opencodePassword)) {
    const allowDirectoryOverride = workspaceConfigs.length === 1 && opencodeDirectory;
    workspaceConfigs = workspaceConfigs.map((workspace, index) => {
      const nextDirectory =
        workspace.directory ?? (allowDirectoryOverride && index === 0 ? opencodeDirectory : undefined);
      return {
        ...workspace,
        baseUrl: workspace.baseUrl ?? opencodeBaseUrl,
        directory: nextDirectory,
        opencodeUsername: workspace.opencodeUsername ?? opencodeUsername,
        opencodePassword: workspace.opencodePassword ?? opencodePassword,
      };
    });
  }

  const workspaces = buildWorkspaceInfos(workspaceConfigs, configDir);
  if (accountId) {
    for (const workspace of workspaces) {
      if (workspace.workspaceType !== "remote" && workspace.path) {
        await workdirOwnershipStore.claim(workspace.path, {
          workspaceId: workspace.id, origin: workspace.isDefault ? "default" : "migrate",
        });
      }
    }
  }

  const tokenFromEnv = env.MOBILEWORK_TOKEN;
  const hostTokenFromEnv = env.MOBILEWORK_HOST_TOKEN;

  const token = cli.token ?? tokenFromEnv ?? fileConfig.token ?? shortId();
  const hostToken = cli.hostToken ?? hostTokenFromEnv ?? fileConfig.hostToken ?? shortId();

  const tokenSource: ServerConfig["tokenSource"] = cli.token
    ? "cli"
    : tokenFromEnv
      ? "env"
      : fileConfig.token
        ? "file"
        : "generated";

  const hostTokenSource: ServerConfig["hostTokenSource"] = cli.hostToken
    ? "cli"
    : hostTokenFromEnv
      ? "env"
      : fileConfig.hostToken
        ? "file"
        : "generated";

  const envCorsOrigins = env.MOBILEWORK_CORS_ORIGINS;
  const parsedEnvCors = envCorsOrigins ? parseList(envCorsOrigins) : null;
  const corsOrigins = cli.corsOrigins ?? parsedEnvCors ?? fileConfig.corsOrigins ?? ["*"];

  const envReadOnly = env.MOBILEWORK_READONLY;
  const parsedReadOnly = envReadOnly
    ? ["true", "1", "yes"].includes(envReadOnly.toLowerCase())
    : undefined;
  const readOnly = cli.readOnly ?? parsedReadOnly ?? fileConfig.readOnly ?? false;

  const envLogFormat = env.MOBILEWORK_LOG_FORMAT;
  const logFormat =
    cli.logFormat ??
    normalizeLogFormat(envLogFormat) ??
    normalizeLogFormat(fileConfig.logFormat) ??
    DEFAULT_LOG_FORMAT;

  const envLogRequests = parseBoolean(env.MOBILEWORK_LOG_REQUESTS);
  const logRequests = cli.logRequests ?? envLogRequests ?? fileConfig.logRequests ?? DEFAULT_LOG_REQUESTS;

  const authorizedRoots =
    fileConfig.authorizedRoots?.length
      ? fileConfig.authorizedRoots.map((root) => resolve(configDir, root))
      : workspaces.map((workspace) => workspace.path);

  const host = cli.host ?? env.MOBILEWORK_HOST ?? fileConfig.host ?? DEFAULT_HOST;
  const port = cli.port ?? (env.MOBILEWORK_PORT ? Number(env.MOBILEWORK_PORT) : undefined) ?? fileConfig.port ?? DEFAULT_PORT;

  const globalProvidersPath =
    cli.globalProvidersPath ?? env.MOBILEWORK_GLOBAL_PROVIDERS_PATH ?? fileConfig.globalProvidersPath;

  const globalMcpServersPath =
    cli.globalMcpServersPath ?? env.MOBILEWORK_GLOBAL_MCP_SERVERS_PATH ?? fileConfig.globalMcpServersPath;

  return {
    defaultWorkspaceBootstrap: fileConfig.defaultWorkspaceBootstrap,
    host,
    port: Number.isNaN(port) ? DEFAULT_PORT : port,
    token,
    hostToken,
    configPath,
    workspaceOwnership: workdirOwnershipStore,
    globalProvidersPath,
    globalMcpServersPath,
    opencodeBaseUrl,
    opencodeDirectory,
    opencodeUsername,
    opencodePassword,
    corsOrigins,
    workspaces,
    authorizedRoots,
    readOnly,
    startedAt: Date.now(),
    tokenSource,
    hostTokenSource,
    logFormat,
    logRequests,
  };
}
