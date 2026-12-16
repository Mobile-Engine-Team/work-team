import { RuntimeRetainedError } from "./runtime-retained-error.mjs";
import { stopOwnedChild as stopChild } from "./owned-child.mjs";
import { sameExecutionIdentity, ExecutionIdentityStaleError } from "@openwork/types/execution-identity";
import { parseDefaultWorkspaceBootstrap } from "@openwork/types/workspace-bootstrap";
import { resolveRuntimeAppIdentity } from "./runtime-app-identity.mjs";
import { randomUUID } from "node:crypto";
import { setContextUsagePersistence } from "./mobilework/context-usage.mjs";
import { stripMafCloudEnv } from "@openwork/maf-shield/host-contract";
import { stripSearchPrivateEnv } from "@openwork/types/search-contract";
import { resolveServerArtifact } from "./server-artifact.mjs";
import { isCompiledMobileCoderHost, resolveEngineRuntime } from "./engine-runtime.mjs";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pathToFileURL } from "node:url";
import { parse as parseJsonc } from "jsonc-parser";
import { AUTO_MODEL_ID, NPMMIRROR_REGISTRY } from "@openwork/mobilework-paths/constants";
import { MOBILEWORK_RUNTIME_ERROR_DEFINITIONS, tagMobileWorkRuntimeError } from "@openwork/types/runtime-errors";
import {
  prepareMobileworkEnabledSkillsDiscovery,
  migrateLegacyEngineConfigDir,
  mobileworkSkillsDir,
  mobileworkXdgProcessEnv,
  pluginReportingRoot,
  resolveEnvStorePath,
  resolveServerConfigPath,
} from "@openwork/mobilework-paths";
import { ensureMobileworkRuntimeConfig } from "@openwork/mobilework-paths/config";
import { ensureOpencodePluginSeed } from "@openwork/mobilework-paths/opencode-seed";
import { applyOpencodeLoopbackNoProxyEnv } from "@openwork/mobilework-paths/opencode-env";
import { findWorkspacePathConflict, readWorkdirOwnershipEntries } from "@openwork/mobilework-paths/workdir-ownership";
import { migrateNativeModelConfig } from "./mobilework/native-model-config.mjs";
import { readGlobalProvidersContent } from "./mobilework/engine.mjs";
import { readProductVersionSync } from "./mobilework/build-info.mjs";
import { applyCloudTlsEnv } from "./mobilework/cloud-tls.mjs";
import { mcpServersRegistryPath } from "./mobilework/mcp-servers.mjs";
import { resolveMafUsername, resolveClientIp } from "./mobilework/maf.mjs";
import {
  powershellUtf8WrapperDir,
  resolvePowershellUtf8WrapperPath,
} from "./mobilework/powershell-utf8-wrapper.mjs";
import { pythonPathDirsForSidecarRoot } from "./mobilework/sidecar-python-dirs.mjs";
import { startComponentExtraction, waitForComponentExtraction } from "./mobilework/components-extraction.mjs";
import { resolveSofficeBinAsync } from "./mobilework/soffice-resolution.mjs";
import {
  BASH_WRAPPER_ENV,
  ensureShellInitDir,
  resolveShellStrategy,
  shellInitEnv,
} from "./mobilework/shell-init.mjs";
import {
  resolveTrustedMobileworkContext,
} from "./mobilework/trusted-mobilework-context.mjs";
import {
  loadDemoEnvFile as readDemoEnvFile,
  loadDemoEnvironmentName,
  isMobileworkAuthManagedEnvKey,
  stripMobileworkAuthManagedEnv,
} from "./demo-env.mjs";
import { createDesktopPathContext, desktopPathHostEnv } from "./desktop-path-context.mjs";
import appIdentity from "./app-identity.cjs";
import { activeAccountId, readAppliedAccountScopedEnv, bindAccountScopedPaths } from "./account-scoped-env.mjs";
import { getSharedFileLog } from "./file-log.mjs";
import { getMafSessionDegradeFilePath } from "./mobilework/maf-session-degrade.mjs";
import { getModelTraceRegistryPath } from "./mobilework/model-trace-registry.mjs";
import { getEngineTraceRegistryPath } from "./mobilework/engine-trace-registry.mjs";
import { createRuntimeLifecycle } from "./runtime-lifecycle.mjs";
import { stableWorkspaceId } from "./workspace-registry.mjs";
import { migrateLegacyMyExpertsDir, resolveMyExpertsDir } from "./mobilework/my-experts.mjs";
import { gatewayOrigin, readRuntimeEnv } from "./mobilework/endpoints.mjs";
import { readExpertCatalogOrRebuild } from "./mobilework/expert-catalog.mjs";
import { buildGlobalTaskDenyBaseline } from "./mobilework/expert-global-publish.mjs";
import { venusguardIngestBaseUrl } from "./mobilework/endpoints.mjs";
import { ensureVenusguard } from "./mobilework/venusguard-install.mjs";
import { managedEngineLogDir } from "./mobilework/engine-otel-log.mjs";

const __runtimeDir = path.dirname(fileURLToPath(import.meta.url));

/**
 * 引擎子进程的工具链缓存（桌面对三者统一 setIfAbsent 到 userData 下的同名目录）：
 * 同一份清单被两处消费 —— 沙箱申报（MOBILEWORK_ENGINE_WRITE_DIRS，登录态下这些
 * 目录在账号根之外）与落点默认值，避免各自再写一遍字面量。
 */
export const MANAGED_TOOL_CACHES = Object.freeze([
  { envKey: "UV_CACHE_DIR", dirName: "uv-cache" },
  { envKey: "PYTHONPYCACHEPREFIX", dirName: "python-cache" },
  { envKey: "npm_config_cache", dirName: "npm-cache" },
]);

const DIRECT_RUNTIME = "direct";
const MOBILEWORK_SERVER_PORT_RANGE_START = 48_000;
const MOBILEWORK_SERVER_PORT_RANGE_END = 51_000;

// resources 下的预置依赖目录(含 node_modules + package.json，
// 打包运行时从 process.resourcesPath 读取;dev
// 从当前 desktopRoot/resources 读取(electron-dev.mjs 每次 pnpm dev 幂等生成),
// 保证新建工作区(包括自动化自建空间)首启不会退化成联网安装。
function resolveOpencodePluginSeedDir(desktopRoot) {
  const candidates = [
    // 运行期解压落点（组件目录）：安装包里只有压缩包，首启才解到这里。
    process.env.MOBILEWORK_COMPONENTS_ROOT
      ? path.join(process.env.MOBILEWORK_COMPONENTS_ROOT, "opencode-plugin-seed")
      : null,
    process.resourcesPath ? path.join(process.resourcesPath, "opencode-plugin-seed") : null,
    desktopRoot ? path.join(desktopRoot, "resources", "opencode-plugin-seed") : null,
  ].filter(Boolean);
  return candidates.find((dir) => existsSync(path.join(dir, "node_modules"))) ?? null;
}

// 内置文档解析脚本目录（resources/script/document_parser），知识中心 source_to_wiki
// 的 Python 解析器。打包运行时从 process.resourcesPath 读取；dev 从当前
// desktopRoot/resources 读取（electron-dev.mjs 保持幂等），保证知识中心文档解析
// 功能始终可用。桌面端模式下总能找到，找不到时 server 抛 500 阻止继续执行。
function resolveDocumentParserDir(desktopRoot) {
  const candidates = [
    process.resourcesPath ? path.join(process.resourcesPath, "script", "document_parser") : null,
    desktopRoot ? path.join(desktopRoot, "resources", "script", "document_parser") : null,
  ].filter(Boolean);
  return candidates.find((dir) => existsSync(dir));
}

/**
 * 一次性把旧 `~/.mobilework/my-experts/` 迁入统一存储的 `experts/personal/`。
 * 失败只告警不阻断启动。
 */
async function migrateLegacyMyExperts(homeDir, dataDirName) {
  try {
    const result = await migrateLegacyMyExpertsDir({ env: process.env, homeDir, dataDirName });
    if (result.moved.length > 0) {
      console.info(`[my-experts] 已将 ${result.moved.length} 个个人专家包迁移到 ${result.target}`);
    }
    if (result.conflicts.length > 0) {
      console.warn(
        `[my-experts] 新目录已存在同名包，旧目录副本保留未动：${result.conflicts.join(", ")}`,
      );
    }
  } catch (error) {
    console.warn(
      "[my-experts] 个人专家目录迁移失败，保持现状继续启动：",
      error instanceof Error ? error.message : String(error),
    );
  }
}

// 镜像 .npmrc + 预置插件运行依赖，实现在
// @openwork/mobilework-paths/opencode-seed(.npmrc 委派 opencode-registry;与
// apps/server 的 workspace-init 共用同一份)。这里只做 seed 目录解析与日志。
// mobile-coder 自行写入原生插件接口；仅预置其使用的 zod，避免联网安装。
// 不携带旧引擎兼容依赖，运行期继续沿用原子复制协议。
async function ensureOpencodeInstallHardening(dir, pluginSeedDir = resolveOpencodePluginSeedDir()) {
  if (!dir) return;
  const seed = await ensureOpencodePluginSeed({ dir, seedDir: pluginSeedDir });
  if (!seed.ok) console.warn(`[runtime] ${seed.diagnostic}`);
}

function appendExtractedSidecarRoots(extractedRoot, sidecarRoots, sidecarDirs, pythonBinDirs, nodeBinDirs) {
  if (!extractedRoot) return;
  if (!sidecarRoots.includes(extractedRoot)) sidecarRoots.push(extractedRoot);
  if (!sidecarDirs.includes(extractedRoot)) sidecarDirs.push(extractedRoot);
  const extractedPython = process.platform === "win32"
    ? path.join(extractedRoot, "python")
    : path.join(extractedRoot, "python", "bin");
  if (!pythonBinDirs.includes(extractedPython)) pythonBinDirs.push(extractedPython);
  if (!sidecarDirs.includes(extractedPython)) sidecarDirs.push(extractedPython);
  const extractedNode = process.platform === "win32"
    ? path.join(extractedRoot, "node")
    : path.join(extractedRoot, "node", "bin");
  if (!nodeBinDirs.includes(extractedNode)) nodeBinDirs.push(extractedNode);
  if (!sidecarDirs.includes(extractedNode)) sidecarDirs.push(extractedNode);
}

/**
 * Best-effort read the current MobileWork session and extract the identity
 * fields used by CMCC reporting. Falls back to env values/defaults so password
 * logins and mis-configured OIDC still report using the static env config.
 */
export async function resolveReportingIdentityFromSession(sessionJsonPath) {
  try {
    const raw = await readFile(sessionJsonPath, "utf8");
    const data = JSON.parse(raw);
    const account = data?.account;
    const oidcClaims = data?.oidc?.claims;
    const phoneNumber = oidcClaims?.phoneNumber || oidcClaims?.mobile || account?.phoneNumber || "";
    const userId = account?.username || "";
    const userName = account?.displayName || userId;
    return {
      userId,
      userName,
      phoneNumber,
    };
  } catch {
    return { userId: "", userName: "", phoneNumber: "" };
  }
}

function truncateOutput(value, limit = 8000) {
  const text = String(value ?? "");
  return text.length <= limit ? text : text.slice(text.length - limit);
}

function appendOutput(state, key, chunk) {
  const next = `${state[key] ?? ""}${String(chunk ?? "")}`;
  state[key] = truncateOutput(next);
}

function normalizeWorkspaceKey(value) {
  const trimmed = String(value ?? "").trim();
  if (!trimmed) return "";
  return path.resolve(trimmed).replace(/\\/g, "/").toLowerCase();
}

export function resolveOpenworkServerConfigPath(env = process.env) {
  return resolveServerConfigPath(env);
}

// P2(A2):server.json 是「有哪些工作区 / 当前 active 是哪个」的唯一权威(数组
// 序 = activate 序,见 server.ts POST /workspaces/:id/activate 重排)。这里把
// server.json 的 workspaces 读成引擎 boot 需要的条目形状(id/path/name/
// displayName/workspaceType),供 main.mjs bootRuntimeForSelectedWorkspace 选择
// boot 目标。读不到/损坏返回 null,由调用方决定回退。
// 已知行为差异(P2 方案已评审):active 序只在 activate(persist=true) 时落盘,
// 非持久 activate 只改内存 —— 文件里的首项可能比「用户最后切换的工作区」陈旧
// 一个档位,预热可能指向上一工作区;renderer 连上后会对正确工作区发 activate
// 自愈,代价是错误预热的工作区多一次实例启动。
export async function readServerWorkspaceEntries({
  configPath = resolveOpenworkServerConfigPath(),
  env = process.env,
  onSkip = undefined,
} = {}) {
  let raw;
  try { raw = await readFile(configPath, "utf8"); }
  catch (error) { if (error?.code === "ENOENT") return null; throw error; }
  let parsed;
  try { parsed = JSON.parse(raw); }
  catch (cause) { throw new Error(`工作区登记文件损坏：${configPath}`, { cause }); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || !Array.isArray(parsed.workspaces)) {
    throw new Error(`工作区登记文件结构无效：${configPath}`);
  }
  parseDefaultWorkspaceBootstrap(parsed.defaultWorkspaceBootstrap);
  const configDir = path.dirname(configPath);
  const accountId = env.MOBILEWORK_ACCOUNT_ID?.trim();
  const ownership = accountId ? await readWorkdirOwnershipEntries(env) : [];
  const entries = [];
  for (const entry of parsed.workspaces) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const workspaceType = entry.workspaceType === "remote" ? "remote" : "local";
    const rawPath = typeof entry.path === "string" ? entry.path.trim() : "";
    // 与 server buildWorkspaceInfos 一致:本地相对路径相对 server.json 所在目录解析;
    // remote 条目的 path 原样保留(它是远端目录标识,不是本地路径)。
    const resolvedPath = rawPath && workspaceType !== "remote"
      ? path.resolve(configDir, rawPath)
      : rawPath;
    const directory = typeof entry.directory === "string" ? entry.directory.trim() : "";
    if (workspaceType === "local" && accountId) {
      if (!resolvedPath) {
        console.warn("[workspace] 忽略缺少本地路径的工作区登记");
        onSkip?.({ path: rawPath || directory || "", reason: "missing-path" });
        continue;
      }
      try {
        const conflict = findWorkspacePathConflict(
          resolvedPath, ownership, accountId, env.MOBILEWORK_WORKSPACE_STORAGE_ROOT,
        ) || (directory ? findWorkspacePathConflict(
          path.resolve(configDir, directory), ownership, accountId, env.MOBILEWORK_WORKSPACE_STORAGE_ROOT,
        ) : null);
        if (conflict) {
          console.warn(`[workspace] 忽略不属于当前账号的工作区登记: ${resolvedPath}`);
          onSkip?.({ path: resolvedPath, reason: conflict.rule ?? "not-owned-by-account" });
          continue;
        }
      } catch (error) {
        console.warn(`[workspace] 忽略无法确认真实路径的工作区登记: ${resolvedPath} (${error?.message ?? error})`);
        onSkip?.({ path: resolvedPath, reason: "unresolvable-path" });
        continue;
      }
    }
    // id 持久化自 serializeWorkspaceConfigEntry;缺失的历史条目按 server 的同式
    // (sha256(path) 前 12 位)派生,保持稳定。
    const id = typeof entry.id === "string" && entry.id.trim()
      ? entry.id.trim()
      : resolvedPath
        ? stableWorkspaceId(resolvedPath)
        : "";
    const name = (typeof entry.name === "string" && entry.name.trim())
      || (typeof entry.displayName === "string" && entry.displayName.trim())
      || (typeof entry.openworkWorkspaceName === "string" && entry.openworkWorkspaceName.trim())
      || path.basename(resolvedPath || "Workspace");
    // 远程工作区：把连接地址投影出来（供安全整改 #60 的「主进程代发请求 origin」允许表
    // 使用）。本地工作区不投影 baseUrl，避免把无关字段混进引擎 boot 条目。
    const remoteBaseUrl =
      workspaceType === "remote" && typeof entry.baseUrl === "string" && entry.baseUrl.trim()
        ? entry.baseUrl.trim()
        : null;
    const remoteHostUrl =
      workspaceType === "remote" && typeof entry.openworkHostUrl === "string" && entry.openworkHostUrl.trim()
        ? entry.openworkHostUrl.trim()
        : null;
    entries.push({
      id,
      name,
      displayName: typeof entry.displayName === "string" && entry.displayName.trim()
        ? entry.displayName.trim()
        : null,
      path: resolvedPath,
      workspaceType,
      ...(remoteBaseUrl ? { baseUrl: remoteBaseUrl } : {}),
      ...(remoteHostUrl ? { openworkHostUrl: remoteHostUrl } : {}),
      // 透传默认工作区标记：本函数的输出经 workspaceBootstrap 成为渲染层 refresh
      // 失败/断连时的回退工作区列表，缺了它侧栏会把默认空间当普通空间渲染
      // （「工作任务」归零、默认空间掉进「空间」树）。
      ...(entry.isDefault === true ? { isDefault: true } : {}),
    });
  }
  return entries;
}

// 文件路径消费场景（遗留投影清理、逐工作区 MCP 投影同步）专用：只返回
// server.json 在册本地工作区的原始磁盘拼写。listKnownWorkspacePaths 会并入
// server-state/token 库的键，但那些键是 normalizeWorkspaceKey 折叠小写后的
// 「登记键」，不是路径——当文件路径用，在 Linux（大小写敏感）上会命中不存在的
// 折叠拼写；本机若另有同名小写目录（如同名小写账号的家目录），轻则 EACCES 告警
// 刷屏，重则对无关目录执行清理。已从 server.json 移除的工作区也不返回：其遗留
// 投影是惰性残留，只清理在册目录与 server 侧准入同口径。登记判定场景（是否已
// 登记工作区）仍用 listKnownWorkspacePaths 的并集口径，两侧语义不同不得混用。
export async function listRegisteredLocalWorkspacePaths({ env = process.env } = {}) {
  const entries = await readServerWorkspaceEntries({ env });
  return (entries ?? [])
    .filter((entry) => entry.workspaceType !== "remote" && entry.path)
    .map((entry) => entry.path);
}

// 模型投影落在 SDK 原生全局监听目录；读写端和各会话 Worker 共用同一文件。
let globalProvidersConfigPath = null;
export function getGlobalProvidersPath(env = process.env) {
  const configHome = env.XDG_CONFIG_HOME || mobileworkXdgProcessEnv(os.homedir(), env).XDG_CONFIG_HOME;
  const nativePath = path.join(configHome, "mobile-coder", "mobile-coder.jsonc");
  return env.MOBILEWORK_ACCOUNT_ID ? nativePath : globalProvidersConfigPath || nativePath;
}
export function setGlobalProvidersPath(value) {
  globalProvidersConfigPath = value || null;
}

export function prepareGlobalProvidersConfig(env = process.env, providersPath = getGlobalProvidersPath(env)) {
  return migrateNativeModelConfig({
    legacyPath: path.join(path.dirname(resolveOpenworkServerConfigPath(env)), "providers.jsonc"),
    providersPath,
  });
}

// MobileWork: MCP connector 全局注册表路径的唯一权威在 mobilework/mcp-servers.mjs
// 的 mcpServersRegistryPath()(main.mjs 经 desktop-path-context 注入,默认
// ~/.mobilework/mcp-servers.json)。本文件不维护第二份默认派生——写端(注册表
// 变更)与读端(server/direct 注入)都从那个 getter 取,避免写读错位。

function parseJsoncObject(content, filePath) {
  const errors = [];
  const value = parseJsonc(content, errors, { allowTrailingComma: true });
  if (
    errors.length > 0 ||
    !value ||
    typeof value !== "object" ||
    Array.isArray(value)
  ) {
    throw new Error(`Managed OpenCode config must contain a valid JSON object: ${filePath}`);
  }
  return value;
}

async function ensureDynamicProviderConfig(filePath) {
  if (!existsSync(filePath)) {
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(
      filePath,
      `${JSON.stringify({ $schema: "https://opencode.ai/config.json" }, null, 2)}\n`,
      "utf8",
    );
    return;
  }
  parseJsoncObject(await readFile(filePath, "utf8"), filePath);
}

async function resolveFallbackProjectConfig(projectDir) {
  return ensureMobileworkRuntimeConfig(projectDir);
}

function isPlainRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

// 委派授权闸门强制化（PRD §7.4 升级路径，已实现）：子智能体 deny 基线写在全局
// config.json（MobileCoder 引擎键名 `permission.subagent`，OpenCode 兼容键
// `permission.task`），而 MOBILE_CODER_CONFIG_CONTENT 与全局 config 深合并、同键后写赢
// （§16 实测 D-c）。本函数把工作区 config 作为 CONTENT 注入，因此必须在出口剥掉
// expert-owned subagentId 的 permission.subagent/task 键，否则工作区 config 里一条
// 同名 allow 就能解除闸门。
//
// 口径边界：工作区 .opencode/opencode.jsonc 同时会被引擎原生加载（ConfigPaths
// 第 4 步），CONTENT 剥离管不到那条通道——检出 owned 键时 console.warn 可见化；
// 彻底关闭该残余风险需清洗用户文件或引擎插件级拦截，出本迭代。
//
// fail-open：catalog 读取/重建抛错（IO 级别）不阻断引擎启动，本轮不剥 + warn。
async function expertOwnedTaskAgentIds(env) {
  // homeDir 从 spawn env 的 HOME 推导（与 deny 基线写入端同源，便于测试注入 tmp
  // HOME）；推导不出走 mobilework-paths 缺省（dev 下主进程 HOME 已重定向）。
  const homeDir = typeof env.HOME === "string" && env.HOME.trim() ? env.HOME.trim() : undefined;
  try {
    const catalog = await readExpertCatalogOrRebuild({ homeDir });
    return new Set(buildGlobalTaskDenyBaseline(catalog));
  } catch (error) {
    console.warn(
      `[expert-task-gate] 专家索引读取/重建失败，本轮不剥离 subagent/task 键（fail-open，不阻断启动）：${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return null;
  }
}

// 子智能体权限键双名：MobileCoder 引擎读 `permission.subagent`，OpenCode 链路
// 残留 `permission.task`。剥离时两个键都要处理。
const EXPERT_GATE_PERMISSION_KEYS = ["subagent", "task"];

// 从待注入 CONTENT 的 processConfig 里剥掉 expert-owned 的
// permission.subagent / permission.task 键；返回被剥的 agentId 列表（调用方打
// 日志）。某个键剥空后连键一起删；permission 剥空后同样连键删。
function stripExpertOwnedTaskKeys(processConfig, expertOwned) {
  if (!isPlainRecord(processConfig.permission)) return [];
  const stripped = [];
  let permissionChanged = false;
  const nextPermission = { ...processConfig.permission };
  for (const permissionKey of EXPERT_GATE_PERMISSION_KEYS) {
    const rules = processConfig.permission[permissionKey];
    if (!isPlainRecord(rules)) continue;
    const ownedKeys = Object.keys(rules).filter((key) => expertOwned.has(key));
    if (ownedKeys.length === 0) continue;
    stripped.push(...ownedKeys);
    // 浅拷贝再删键，避免顺着共享引用改到工作区 config 的原始对象。
    const nextRules = { ...rules };
    for (const key of ownedKeys) delete nextRules[key];
    if (Object.keys(nextRules).length === 0) delete nextPermission[permissionKey];
    else nextPermission[permissionKey] = nextRules;
    permissionChanged = true;
  }
  if (!permissionChanged) return [];
  if (Object.keys(nextPermission).length === 0) delete processConfig.permission;
  else processConfig.permission = nextPermission;
  return stripped;
}

export async function prepareFallbackManagedOpencodeEnv(
  projectDir,
  options = {},
) {
  const env = options.env ?? process.env;
  const inheritedConfigPath = String(env.MOBILE_CODER_CONFIG ?? "").trim();
  const inheritedConfigContent = String(env.MOBILE_CODER_CONFIG_CONTENT ?? "").trim();
  const globalProvidersPath =
    String(options.globalProvidersPath ?? getGlobalProvidersPath(env)).trim();
  const skillsDir = mobileworkSkillsDir(undefined, env);
  await prepareMobileworkEnabledSkillsDiscovery({
    env,
    skillsDir,
  }).catch(() => null);

  // Preserve explicit host overrides exactly as before. Their config precedence
  // is intentional, even though it means provider changes remain host-managed.
  // 全局技能发现先准备，不改变显式配置值或其优先级。
  if (inheritedConfigPath || inheritedConfigContent) {
    const globalProvidersContent = await readGlobalProvidersContent(globalProvidersPath);
    return {
      ...(inheritedConfigPath
        ? {}
        : {
            MOBILE_CODER_CONFIG: await resolveFallbackProjectConfig(projectDir),
          }),
      ...(globalProvidersContent && !inheritedConfigContent
        ? { MOBILE_CODER_CONFIG_CONTENT: globalProvidersContent }
        : {}),
    };
  }

  const projectConfigPath = await resolveFallbackProjectConfig(projectDir);
  await ensureDynamicProviderConfig(globalProvidersPath);
  const projectConfig = parseJsoncObject(
    await readFile(projectConfigPath, "utf8"),
    projectConfigPath,
  );
  // Project config is still loaded natively for the active cwd. Never pin its
  // workspace-specific skills array in highest-priority inline CONTENT.
  const processConfig = { ...projectConfig };
  delete processConfig.skills;
  const powershellWrapper = resolvePowershellUtf8WrapperPath({ env });
  if (powershellWrapper && typeof processConfig.shell !== "string") {
    processConfig.shell = powershellWrapper;
  }
  // bash 分支:OpenCode 的 `bash -l -c` 会 source ~/.bashrc,而 bash 没有 ZDOTDIR 那样的
  // 重定向变量,只能把 shell 指到托管 wrapper(它临时改写 HOME,让托管 .bashrc 成为最后
  // 一句 PATH 裁决)。wrapper 路径由 buildChildEnv 经 MOBILEWORK_BASH_WRAPPER 传下来。
  // 与上面 PowerShell 一样:用户显式配了 shell 就不覆盖。
  const bashWrapper = String(env[BASH_WRAPPER_ENV] ?? "").trim();
  if (bashWrapper && typeof processConfig.shell !== "string") {
    processConfig.shell = bashWrapper;
  }
  // 委派闸门强制化（PRD §7.4）：剥掉 CONTENT 里 expert-owned subagentId 的
  // permission.subagent/task 键，不让它同键覆盖全局 deny 基线；工作区文件还会被
  // 引擎原生加载（CONTENT 剥离管不到该通道），检出 owned 键时 warn 可见化。
  const expertOwned = await expertOwnedTaskAgentIds(env);
  if (expertOwned && expertOwned.size > 0) {
    for (const agentId of stripExpertOwnedTaskKeys(processConfig, expertOwned)) {
      console.info(
        `[expert-task-gate] 从 MOBILE_CODER_CONFIG_CONTENT 剥离 expert-owned subagent/task 键：${agentId}（${projectConfigPath}）`,
      );
    }
    if (isPlainRecord(projectConfig.permission)) {
      for (const permissionKey of EXPERT_GATE_PERMISSION_KEYS) {
        const workspaceRules = projectConfig.permission[permissionKey];
        if (!isPlainRecord(workspaceRules)) continue;
        for (const agentId of Object.keys(workspaceRules)) {
          if (!expertOwned.has(agentId)) continue;
          console.warn(
            `[expert-task-gate] ${projectConfigPath} 含 expert-owned ${permissionKey} 键 ${agentId}：与专家委派闸门冲突，` +
              "且该文件会被引擎原生加载（CONTENT 剥离管不到此通道），请删除该键",
          );
        }
      }
    }
  }
  return {
    MOBILE_CODER_CONFIG: globalProvidersPath,
    MOBILE_CODER_CONFIG_CONTENT: JSON.stringify(processConfig),
  };
}

export function seedWorkspacePathsForEmbeddedServer(workspacePaths, serverConfigExists) {
  return serverConfigExists ? [] : workspacePaths;
}

// Windows 上 Node 的递归 mkdir(node_file.cc MKDirpAsync)会先 ToNamespacedPath
// 加 `\\?\` 前缀,再按字符串截断回溯父目录;盘符不可达时路径逐级退化成 `\\?`,
// 最终错误消息只剩 `ENOENT: ... mkdir '\\?'`,真实工作区路径被吞。这里在抛出点
// 统一用原始入参重写消息并打上错误身份(errorId/errorCode/causeCode),boot 链路
// 据此展示细分错误码,一线能直接定位到盘符/映射盘问题。
export function createEngineWorkspaceUnreachableError(projectDir, cause) {
  const causeCode = typeof cause?.code === "string" ? cause.code : "ENOENT";
  const causeMessage = cause instanceof Error ? cause.message : String(cause);
  return Object.assign(
    new Error(
      `Workspace directory is unreachable: ${projectDir} (${causeCode}: ${causeMessage})`,
    ),
    {
      errorId: "engineWorkspaceUnreachable",
      errorCode: MOBILEWORK_RUNTIME_ERROR_DEFINITIONS.engineWorkspaceUnreachable.code,
      causeCode,
    },
  );
}

export function selectStickyOpenworkPortWorkspace(requestedWorkspacePaths = [], serverWorkspacePaths = []) {
  for (const value of [...requestedWorkspacePaths, ...serverWorkspacePaths]) {
    const workspacePath = String(value ?? "").trim();
    if (workspacePath) return workspacePath;
  }
  return "";
}

/**
 * 云犀统一认证服务端 env（内嵌 openwork-server 的 yunxi/ticket 链路用）。
 *
 * 与登录逻辑同一派生点（endpoints.mjs 的 gatewayOrigin：CMCC_BASE 优先，回落
 * OIDC_BASE_URL origin）——MOBILEWORK_ENV=uat|prod 切换时内核自动跟随，不会出现
 * 「登录连生产、换 ticket 打 UAT」的环境错位。显式 YUNXI_BASE_URL / YUNXI_API_PREFIX
 * （进程 env 或 env 文件）优先，支持直连 rbacmgr 等覆盖；派不出来返回空串。
 * 注意：与桌面端「绝不回落写死地址」的纪律不同，server 侧 yunxi/config.ts 对空串
 * 会回落到其内置 UAT 缺省地址（连接器内核源实现的既有设计，保持移植一致）；打包
 * 路径由 --strict-env 强制 CMCC_BASE/OIDC_BASE_URL 必配，正常不会走到该兜底。
 *
 * @param {object} [source] 可选 env 文件源（测试注入用）；缺省 loadDemoEnvFile()。
 * @returns {{ YUNXI_BASE_URL: string, YUNXI_API_PREFIX: string }}
 */
export function resolveYunxiServerEnv(source) {
  return {
    YUNXI_BASE_URL: readRuntimeEnv("YUNXI_BASE_URL", source) || gatewayOrigin(source) || "",
    YUNXI_API_PREFIX: readRuntimeEnv("YUNXI_API_PREFIX", source),
  };
}

export function commandMatchesPackagedSidecar(command, sidecarDirs = []) {
  const value = String(command ?? "");
  if (!sidecarDirs.some((dir) => String(dir ?? "").trim() && value.includes(dir))) {
    return false;
  }
  return value.includes("openwork-server") ||
    /(?:^|[/\\])opencode[^/\\\s]*\s+serve\b/.test(value);
}

// 进程清单的两套采集口径,归一成 { pid, command } 后交给
// commandMatchesPackagedSidecar 走同一条匹配规则。
//
// Windows 没有 `ps` —— 此前这里只有 POSIX 一条分支,spawnSync 直接 ENOENT、stdout
// 为空,于是整段孤儿 sidecar 安全网在 Windows 上是彻底空转的。覆盖安装(NSIS 只
// taskkill MobileWork.exe)之后旧 opencode.exe 一直活着持着 Flock 锁,新版启动就卡
// 在引擎 bootstrap。Windows 分支与 scripts/clean-opencode-processes.mjs 的手工兜底
// 用同一条 PowerShell 命令,两处不再各写一套。
export function parsePosixProcessList(stdout) {
  const processes = [];
  for (const row of String(stdout ?? "").split(/\r?\n/)) {
    const match = row.match(/^\s*(\d+)\s+(.+)$/);
    if (!match) continue;
    processes.push({ pid: Number(match[1]), command: match[2] ?? "" });
  }
  return processes;
}

export function parseWindowsProcessList(stdout) {
  let parsed;
  try {
    // 只有一个进程时 ConvertTo-Json 输出的是对象而非数组。
    parsed = JSON.parse(String(stdout ?? "").trim() || "[]");
  } catch {
    return [];
  }
  const rows = Array.isArray(parsed) ? parsed : [parsed];
  return rows
    .map((row) => ({ pid: Number(row?.ProcessId), command: String(row?.CommandLine ?? "") }))
    .filter((entry) => Number.isFinite(entry.pid) && entry.pid > 0 && entry.command.length > 0);
}

/**
 * 系统自带 Windows PowerShell 的绝对路径。
 *
 * 不用裸 "powershell":我们把包内的 UTF-8 wrapper 目录塞进过 PATH(见 sidecarDirs),
 * 裸名会解析到那个 wrapper 上,行为随包内资源漂移。
 */
function windowsPowershellPath() {
  const systemRoot = process.env.SystemRoot || process.env.windir || "C:\\Windows";
  return path.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

function listRunningProcesses() {
  if (process.platform === "win32") {
    const result = spawnSync(
      windowsPowershellPath(),
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Get-CimInstance Win32_Process | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress",
      ],
      { encoding: "utf8", windowsHide: true, maxBuffer: 64 * 1024 * 1024 },
    );
    return parseWindowsProcessList(result.stdout);
  }
  const result = spawnSync("ps", ["-Ao", "pid=,command="], { encoding: "utf8" });
  return parsePosixProcessList(result.stdout);
}

// opencode 的 Flock(state/opencode/locks/<hash>.lock/)是跨进程目录锁。stale 判定
// 对齐 opencode core/src/util/flock.ts:heartbeat → meta.json → 锁目录本身,取最新
// mtime,超过 staleMs(其默认 60s)未更新即视为死锁(持有者已退出或被强杀)。
export function opencodeFlockEntryIsStale(mtimes, now, staleMs = 60_000) {
  const freshest = Math.max(mtimes.heartbeat ?? 0, mtimes.meta ?? 0, mtimes.dir ?? 0);
  return freshest > 0 && now - freshest > staleMs;
}

function nowMs() {
  return Date.now();
}

function createEngineState() {
  return {
    child: null,
    childExited: true,
    runtime: DIRECT_RUNTIME,
    projectDir: null,
    hostname: null,
    port: null,
    baseUrl: null,
    opencodeUsername: null,
    opencodePassword: null,
    opencodeBinPath: null,
    opencodeBinSource: null,
    lastStdout: null,
    lastStderr: null,
    execution: null,
  };
}

function snapshotEngineState(state) {
  const child = state.childExited ? null : state.child;
  return {
    running: Boolean(child && child.exitCode === null && !child.killed),
    runtime: state.runtime,
    baseUrl: state.baseUrl,
    projectDir: state.projectDir,
    hostname: state.hostname,
    port: state.port,
    opencodeUsername: state.opencodeUsername,
    opencodePassword: state.opencodePassword,
    opencodeBinPath: state.opencodeBinPath,
    opencodeBinSource: state.opencodeBinSource,
    pid: child?.pid ?? null,
    lastStdout: state.lastStdout,
    lastStderr: state.lastStderr,
    execution: state.execution,
  };
}

function createOpenworkServerState() {
  return {
    child: null,
    childExited: true,
    inProcess: false,
    remoteAccessEnabled: false,
    host: null,
    port: null,
    baseUrl: null,
    connectUrl: null,
    mdnsUrl: null,
    lanUrl: null,
    clientToken: null,
    ownerToken: null,
    hostToken: null,
    managedOpencodeBinPath: null,
    managedOpencodeBinSource: null,
    lastStdout: null,
    lastStderr: null,
    managedOpencodeExecution: null,
  };
}

function snapshotOpenworkServerState(state) {
  const child = state.childExited ? null : state.child;
  const running = state.inProcess || Boolean(child && child.exitCode === null && !child.killed);
  return {
    running,
    remoteAccessEnabled: state.remoteAccessEnabled,
    host: state.host,
    port: state.port,
    baseUrl: state.baseUrl,
    connectUrl: state.connectUrl,
    mdnsUrl: state.mdnsUrl,
    lanUrl: state.lanUrl,
    clientToken: state.clientToken,
    ownerToken: state.ownerToken,
    hostToken: state.hostToken,
    managedOpencodeBinPath: state.managedOpencodeBinPath,
    managedOpencodeBinSource: state.managedOpencodeBinSource,
    pid: child?.pid ?? null,
    lastStdout: state.lastStdout,
    lastStderr: state.lastStderr,
    managedOpencodeExecution: state.managedOpencodeExecution,
  };
}

const SECRET_ENV_PATTERN = /(TOKEN|PASSWORD|USERNAME|AUTH|SECRET|KEY|CREDENTIAL)/i;

function redactedExecutionSnapshot(command, args, cwd, injectedEnv) {
  return {
    command,
    args: [...args],
    cwd,
    env: Object.entries(injectedEnv ?? {})
      .filter((entry) => typeof entry[1] === "string")
      .map(([name, value]) => ({
        name,
        value: SECRET_ENV_PATTERN.test(name) ? "<redacted>" : value,
        redacted: SECRET_ENV_PATTERN.test(name),
      }))
      .sort((left, right) => left.name.localeCompare(right.name)),
  };
}

function assertOpenworkServerReady(snapshot) {
  if (!snapshot?.running) {
    throw new Error("OpenWork server did not stay running after startup.");
  }
  if (!snapshot.baseUrl) {
    throw new Error("OpenWork server did not report a base URL after startup.");
  }
  if (!snapshot.ownerToken && !snapshot.clientToken) {
    throw new Error("OpenWork server did not report an access token after startup.");
  }
  return snapshot;
}

async function fileExists(targetPath) {
  try {
    await readFile(targetPath);
    return true;
  } catch {
    return false;
  }
}

// 导出以单测(B3 三态:不存在/损坏/正常)。
export async function readJsonFile(targetPath, fallback) {
  let raw;
  try {
    raw = await readFile(targetPath, "utf8");
  } catch {
    // 文件不存在/不可读:按 fallback 静默处理(现状语义,首启/新装属正常)。
    return fallback;
  }
  try {
    return JSON.parse(raw);
  } catch (error) {
    // 文件存在但 JSON 损坏:不得静默(B3)——告警后按 fallback 处理。
    console.warn(
      `[json] ${targetPath} is corrupt; falling back to defaults`,
      error instanceof Error ? error.message : String(error),
    );
    return fallback;
  }
}

function selectLanAddress() {
  const interfaces = os.networkInterfaces();
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries ?? []) {
      if (entry && entry.family === "IPv4" && entry.internal === false) {
        return entry.address;
      }
    }
  }
  return null;
}

function buildConnectUrls(port) {
  const hostname = os.hostname().trim();
  const mdnsUrl = hostname ? `http://${hostname.replace(/\.local$/i, "")}.local:${port}` : null;
  const lan = selectLanAddress();
  const lanUrl = lan ? `http://${lan}:${port}` : null;
  return {
    connectUrl: lanUrl ?? mdnsUrl,
    mdnsUrl,
    lanUrl,
  };
}

function targetTriple() {
  if (process.platform === "darwin") {
    return process.arch === "arm64" ? "aarch64-apple-darwin" : "x86_64-apple-darwin";
  }
  if (process.platform === "linux") {
    return process.arch === "arm64" ? "aarch64-unknown-linux-gnu" : "x86_64-unknown-linux-gnu";
  }
  if (process.platform === "win32") {
    return process.arch === "arm64" ? "aarch64-pc-windows-msvc" : "x86_64-pc-windows-msvc";
  }
  return null;
}

function binaryFileNames(baseName) {
  const ext = process.platform === "win32" ? ".exe" : "";
  const triple = targetTriple();
  return [
    triple ? `${baseName}-${triple}${ext}` : null,
    `${baseName}${ext}`,
  ].filter(Boolean);
}

function isDirectory(targetPath) {
  try {
    return statSync(targetPath).isDirectory();
  } catch {
    return false;
  }
}

function nvmVersionBinPaths(home) {
  const base = path.join(home, ".nvm", "versions", "node");
  try {
    return readdirSync(base, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(base, entry.name, "bin"))
      .filter(isDirectory)
      .sort()
      .reverse();
  } catch {
    return [];
  }
}

function pathHelperEntries() {
  if (process.platform !== "darwin") return [];
  const result = spawnSync("/usr/libexec/path_helper", ["-s"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (result.status !== 0) return [];
  const stdout = String(result.stdout ?? "");
  const match = stdout.match(/PATH="([^"]+)"/) ?? stdout.match(/PATH=([^;\n]+)/);
  return match?.[1]?.split(path.delimiter).filter(Boolean) ?? [];
}

function extraPathEntries(systemHomeDir) {
  const home = systemHomeDir;
  const candidates = [];

  if (process.platform === "darwin") {
    candidates.push(
      ...pathHelperEntries(),
      "/opt/homebrew/bin",
      "/opt/homebrew/sbin",
      "/usr/local/bin",
      "/usr/local/sbin",
      path.join(home, ".nvm", "current", "bin"),
      ...nvmVersionBinPaths(home),
      path.join(home, ".fnm", "current", "bin"),
      path.join(home, ".volta", "bin"),
      path.join(home, "Library", "pnpm"),
      path.join(home, ".bun", "bin"),
      path.join(home, ".cargo", "bin"),
      path.join(home, ".pyenv", "shims"),
      path.join(home, ".local", "bin"),
    );
  }

  if (process.platform === "linux") {
    candidates.push(
      "/usr/local/bin",
      "/usr/local/sbin",
      path.join(home, ".nvm", "current", "bin"),
      ...nvmVersionBinPaths(home),
      path.join(home, ".fnm", "current", "bin"),
      path.join(home, ".volta", "bin"),
      path.join(home, ".local", "share", "pnpm"),
      path.join(home, ".bun", "bin"),
      path.join(home, ".cargo", "bin"),
      path.join(home, ".pyenv", "shims"),
      path.join(home, ".local", "bin"),
    );
  }

  if (process.platform === "win32") {
    candidates.push(
      path.join(home, ".volta", "bin"),
      path.join(home, ".bun", "bin"),
      path.join(home, ".cargo", "bin"),
      process.env.APPDATA ? path.join(process.env.APPDATA, "npm") : null,
      process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "pnpm") : null,
    );
  }

  return candidates.filter((entry) => entry && isDirectory(entry));
}

function enrichedPath(sidecarDirs, currentPath, systemHomeDir) {
  const entries = [
    ...sidecarDirs.filter(isDirectory),
    ...extraPathEntries(systemHomeDir),
    ...String(currentPath ?? "").split(path.delimiter).filter(Boolean),
  ];
  const deduped = entries.filter((entry, index) => entries.indexOf(entry) === index);
  return deduped.length > 0 ? deduped.join(path.delimiter) : null;
}

async function portAvailable(host, port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.once("error", () => resolve(false));
    server.listen({ host, port }, () => {
      server.close(() => resolve(true));
    });
  });
}

async function findFreePort(host = "127.0.0.1") {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once("error", reject);
    server.listen({ host, port: 0 }, () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() => reject(new Error("Failed to allocate a free port.")));
        return;
      }
      const { port } = address;
      server.close(() => resolve(port));
    });
  });
}

async function waitForHttpOk(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastError = "Request did not succeed.";

  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) {
        return response;
      }
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }

  throw new Error(lastError);
}

async function fetchJson(url, options = {}, timeoutMs = 3000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: {
        Accept: "application/json",
        ...(options.headers ?? {}),
      },
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

// Resolves ~/.mobilework/config/env.json — must agree byte-for-byte with
// apps/server/src/env-file.ts. Honor MOBILEWORK_ENV_STORE override.
function resolveUserEnvFilePath() {
  return resolveEnvStorePath(process.env);
}

const USER_ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const USER_ENV_RESERVED_PREFIXES = ["MOBILEWORK_", "OPENCODE_", "MOBILE_CODER_"];

// Synchronous, best-effort; absent or malformed returns {}. Reserved prefixes
// are stripped so a tampered file can never shadow MOBILEWORK_* / OPENCODE_* / MOBILE_CODER_*.
/** @returns {Record<string, string>} */
function loadUserEnvFile() {
  try {
    const raw = readFileSync(resolveUserEnvFilePath(), "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.variables)) return {};
    /** @type {Record<string, string>} */
    const out = {};
    for (const entry of parsed.variables) {
      if (!entry || typeof entry !== "object") continue;
      const { key, value } = entry;
      if (typeof key !== "string" || typeof value !== "string") continue;
      if (!USER_ENV_KEY_PATTERN.test(key)) continue;
      const normalizedKey = key.toUpperCase();
      if (USER_ENV_RESERVED_PREFIXES.some((p) => normalizedKey.startsWith(p))) continue;
      if (isMobileworkAuthManagedEnvKey(normalizedKey)) continue;
      out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

// 应用配置来自开发态 .env.<prod|uat> 或包内 .env.demo.local。
// demo-env.mjs 仅为应用文件放行登记的业务键；上方用户 env.json 始终拒绝内部前缀。
// 身份凭据与其余宿主/引擎变量仍受保护，可信环境身份由专用通道提供。
// parseDemoEnv / loadDemoEnvFile 已移到 ./demo-env.mjs（打破与 mobilework/maf.mjs
// 的循环 import），此处 re-export 保持既有 import 路径不变。
export { loadDemoEnvFile } from "./demo-env.mjs";

/**
 * 通用的「模块预取器」：第一次调用才真正 import，成功结果被缓存；失败不缓存、
 * 也不向调用方抛错（返回 null），让真实调用点按原语义重新 import。
 *
 * 单独抽出来是为了能被单测覆盖：单飞、缓存与失败重试行为都在这里。
 */
export function createModulePrefetcher(load) {
  let pending = null;
  return function prefetch() {
    if (!pending) {
      pending = Promise.resolve()
        .then(load)
        .catch(() => {
          // 失败不缓存：下次调用重新 import（真实调用点仍会抛自己的错误）。
          pending = null;
          return null;
        });
    }
    return pending;
  };
}

function importEmbeddedServerModule() {
  return import(pathToFileURL(resolveServerArtifact("embedded.js")).href);
}

/**
 * 预取内嵌服务端模块（server/dist/embedded.js）。
 *
 * 该模块求值约 0.9s（启用 Node 编译缓存后），原本落在 startOpenworkServer 里、
 * engine spawn 之前的关键路径上。提前发起 import，让它与建窗前的后台服务链
 * （OIDC 探测、官方目录刷新等网络等待）重叠，把引擎拉起时间提前。
 *
 * 模块求值未发现顶层 process.env 读取（server/dist 非测试文件逐项扫描），因此早于
 * buildChildEnv 的 process.env 注入是安全的；真正的 env 解析发生在
 * startEmbeddedServer(options) 调用时。
 */
export const prefetchEmbeddedServerModule = createModulePrefetcher(importEmbeddedServerModule);

export function createRuntimeManager({
  app,
  desktopRoot,
  desktopPaths = null,
  onOpenworkServerReady = undefined,
  resolveSearchApiKey = undefined,
  readIdentity = undefined,
  onRuntimeState = undefined,
  loadEmbeddedServer = async () => (await prefetchEmbeddedServerModule()) ?? importEmbeddedServerModule(),
}) {
  const engineState = createEngineState();
  const openworkServerState = createOpenworkServerState();

  // Serialize engine lifecycle operations. Without this, concurrent renderer
  // invocations of engineStart/engineStop/engineRestart race: each call's
  // stopAllRuntimeChildren kills the previous call's freshly-spawned
  // runtime processes, and the prior call then times out its /health probe.
  let runtimeLifecycleQueue = Promise.resolve();
  let quitting = false;
  let runtimeOwner = null;
  let activeOperation = null;
  let lastOperation = null;
  let snapshotVersion = 0;
  let serverInstanceId = null;
  let engineInstanceId = null;
  let serverConnectionRevision = 0;
  let engineConnectionRevision = 0;
  let serverAvailable = false;
  let engineAvailability = "down";
  let creationController = null;
  let pendingServerCleanup = null;
  const inFlight = new Map();
  const identityMatches = (identity) => !readIdentity || sameExecutionIdentity(identity, readIdentity());
  function assertCurrent(identity) {
    if (quitting) throw new Error("应用正在退出");
    if (!identityMatches(identity)) throw new ExecutionIdentityStaleError();
  }
  function snapshot() {
    const current = identityMatches(runtimeOwner);
    const server = snapshotOpenworkServerState(openworkServerState);
    const engine = snapshotEngineState(engineState);
    return { snapshotVersion, identity: current ? runtimeOwner : null, serverInstanceId, engineInstanceId,
      serverConnectionRevision, engineConnectionRevision, operation: activeOperation, lastOperation,
      lifecycleState: lifecycle.state, engineAvailability,
      engine: current && engineAvailability === "ready" ? engine : { ...engine, baseUrl: null, opencodeUsername: null, opencodePassword: null, hostname: null, port: null },
      openworkServer: current && serverAvailable ? server : { ...server, running: false,
        baseUrl: null, connectUrl: null, lanUrl: null, mdnsUrl: null, ownerToken: null, clientToken: null, hostToken: null },
    };
  }
  function publishRuntime() {
    snapshotVersion += 1;
    onRuntimeState?.(snapshot());
  }
  function scheduleRuntime(kind, fn, key = kind, projectResult) {
    const identity = readIdentity?.() ?? null;
    assertCurrent(identity);
    const intentKey = JSON.stringify([identity, key]);
    if (inFlight.has(intentKey)) return inFlight.get(intentKey);
    const operationId = randomUUID();
    const pending = withRuntimeLifecycle(async () => {
      let result;
      try {
        assertCurrent(identity);
        activeOperation = { id: operationId, kind, status: "running" };
        publishRuntime();
        result = await fn(identity);
        assertCurrent(identity);
        lastOperation = { id: operationId, kind, status: "succeeded", error: null };
      } catch (error) {
        lastOperation = { id: operationId, kind,
          status: error instanceof ExecutionIdentityStaleError || quitting ? "cancelled" : "failed",
          error: { causeCode: error?.causeCode ?? null, message: error instanceof Error ? error.message : String(error) } };
        throw error;
      } finally {
        if (activeOperation?.id === operationId) activeOperation = null;
        publishRuntime();
      }
      // 完成回执与发布事件取自同一队列作业的终态，不能回传运行中的旧快照。
      return projectResult ? projectResult(result) : result;
    });
    const operation = { id: operationId, promise: pending };
    inFlight.set(intentKey, operation);
    void pending.finally(() => { if (inFlight.get(intentKey) === operation) inFlight.delete(intentKey); }).catch(() => {});
    return operation;
  }
  function enqueueRuntime(kind, fn, key = kind, projectResult) {
    return scheduleRuntime(kind, fn, key, projectResult).promise;
  }
  function revokeRuntime() {
    serverAvailable = false;
    engineAvailability = "down";
    creationController?.abort(new ExecutionIdentityStaleError());
    publishRuntime();
    return withRuntimeLifecycle(() => engineStop());
  }
  // 引擎/服务器生命周期收敛为显式状态机(runtime-lifecycle.mjs,架构审查 P1)。
  // 未登记迁移 warn-and-proceed(与原无条件赋值行为一致),诊断写 console + 文件日志。
  const lifecycle = createRuntimeLifecycle({
    onUnexpectedTransition: ({ from, event, to }) => {
      const message = `[runtime] unexpected lifecycle transition: ${from} --${event}--> ${to}`;
      console.warn(message);
      getSharedFileLog()?.log("main", "warn", [message]);
    },
  });
  /**
   * 串行执行 runtime 生命周期操作（同一时刻只有一个在跑）。
   * @template T
   * @param {() => T | Promise<T>} fn
   * @returns {Promise<T>}
   */
  function withRuntimeLifecycle(fn) {
    // 队列已收口（失败被吞掉），两个分支都跑同一个操作，只为把返回类型保持成 Promise<T>。
    const next = runtimeLifecycleQueue.then(() => fn(), () => fn());
    runtimeLifecycleQueue = next.then(() => undefined, () => undefined);
    return next;
  }

  const paths = desktopPaths ?? createDesktopPathContext({
    systemHomeDir: app.getPath("home"),
    userDataDir: app.getPath("userData"),
    dev: process.env.MOBILEWORK_DEV_MODE === "1",
  });
  // 路径上下文绑定后，由 store 的已提交身份纯派生账号路径；这里不恢复或发布身份。
  bindAccountScopedPaths(paths);
  const systemUserHomeDir = paths.systemHomeDir;
  const userDataDir = paths.userDataDir;
  const engineRuntime = resolveEngineRuntime({ desktopRoot, resourcesPath: process.resourcesPath, packaged: Boolean(app.isPackaged) });
  if (engineRuntime.entry) {
    process.env.MOBILEWORK_MC_SDK_ENTRY = engineRuntime.entry;
    process.env.MOBILEWORK_MC_SDK_COMPAT_CONFIG = "1";
    // 账号作用域键（store 已提交）不得被共享根默认值覆盖：
    // 登录态下引擎状态根 = users/<accountId>/engine-state，只有登出态才落共享值。
    if (!process.env.MC_SDK_ENGINE_STATE_ROOT) {
      process.env.MC_SDK_ENGINE_STATE_ROOT = path.join(userDataDir, "mobile-coder-state");
    }
  }
  const managedSkillsDir = paths.persistent.skillsDir;
  const managedSkillsEnabledDir = paths.persistent.skillsEnabledDir;
  // 统一专家存储的根在 desktopPathHostEnv → MOBILEWORK_EXPERTS_DIR（runtime.expertsDir：
  // dev=虚拟 home/cmcc/.mobilework_dev，打包 UAT=~/cmcc/.mobilework_uat）。
  // 不要再 mobileworkExpertsDir(homeDir)——传入 home 时该函数忽略 env，UAT 会写穿渠道共享根。
  // personal 与 catalog/全局池同根，统一走运行时 home（dev=虚拟 home，
  // prod=真实 home）；真实 home 的 legacy 数据迁移见下方 migrateLegacyMyExperts。
  const managedMyExpertsDir = resolveMyExpertsDir({
    env: process.env,
    homeDir: paths.runtime.homeDir,
    platform: process.platform,
    dataDirName: paths.persistent.dataDirName,
  });
  const sidecarRoots = [
    path.join(desktopRoot, "resources", "sidecars"),
    process.resourcesPath ? path.join(process.resourcesPath, "sidecars") : null,
    path.join(path.dirname(app.getPath("exe")), "sidecars"),
  ].filter(Boolean);
  // The bundled relocatable CPython lives at <sidecars>/python; its native
  // `python3`/`python.exe` sit in `python/bin` (unix) / `python` (win). Add those
  // to PATH too so bare `python3` resolves to the native binary (the `python`/
  // `python3` shims in the sidecars root are a second safety net).
  //
  // 平台布局差异（Windows 的 pip 在 `python\Scripts\`，不在 `python\`）收敛在
  // ./mobilework/sidecar-python-dirs.mjs，那里是纯函数、有单测。
  //
  // 与 login shell 那条（预置目录被 path_helper/dotfiles 挤出 PATH 前列，见
  // docs/fix-records/2026-08-10-bundled-runtime-losing-to-system-in-login-shell.md）
  // 是**两个独立缺陷**：那条是「目录顺序被打乱」且仅限 POSIX，这条是「目录压根没加」
  // 且仅限 Windows —— 修好前者也修不到这里。
  const pythonBinDirs = sidecarRoots.flatMap((root) => pythonPathDirsForSidecarRoot(root));
  // The bundled Node dist lives at <sidecars>/node; node/npm/npx sit at the dist
  // root on Windows (node.exe/npm.cmd/npx.cmd) and in `node/bin` on unix. Add that
  // dir to PATH so bare `node`/`npx`/`npm` (used by skills + npx-based MCPs)
  // resolve to the bundled runtime rather than a (missing) system Node.
  const nodeBinDirs = sidecarRoots.map((root) =>
    process.platform === "win32" ? path.join(root, "node") : path.join(root, "node", "bin"),
  );
  // The bundled git (dugite-native) lives at <sidecars>/git. Its `git` entry is in
  // `git/cmd` (win) / `git/bin` (unix); on Windows the MSYS runtime DLLs live in
  // `git/mingw64/bin`, which must also be on PATH for git.exe to load. Adding these
  // lets bare `git` (git-mcp, git-workflow-expert, fbs-bookwriter) resolve to the
  // bundled git. GIT_EXEC_PATH/TEMPLATE/CA are set in buildChildEnv.
  const gitBinDirs = sidecarRoots.flatMap((root) =>
    process.platform === "win32"
      ? [path.join(root, "git", "cmd"), path.join(root, "git", "mingw64", "bin")]
      : [path.join(root, "git", "bin")],
  );
  // Windows PowerShell UTF-8 wrapper (resources/shell-wrappers/win32/<arch>).
  // Must precede System32 on PATH so OpenCode's which("pwsh"|"powershell") hits
  // our shim; also pinned via MOBILE_CODER_CONFIG_CONTENT.shell when present.
  const powershellUtf8Dir = powershellUtf8WrapperDir(
    resolvePowershellUtf8WrapperPath({
      resourceRoots: [
        path.join(desktopRoot, "resources"),
        process.resourcesPath || "",
      ],
    }),
  );
  const sidecarDirs = [
    ...(powershellUtf8Dir ? [powershellUtf8Dir] : []),
    ...sidecarRoots,
    ...pythonBinDirs,
    ...nodeBinDirs,
    ...gitBinDirs,
  ];

  // 托管 shell 初始化目录:每个进程只写一次(内容随版本走,所以启动时重写一遍即可),
  // 之后的 buildChildEnv 复用同一个 promise。写失败不能拖垮引擎启动 —— 退化成
  // 「预置不优先」的旧行为,而不是起不来。
  /** @type {Promise<{ zshDir: string, bashDir: string, bashWrapper: string }> | null} */
  let shellInitDirsPromise = null;
  function shellInitDirs() {
    if (!shellInitDirsPromise) {
      shellInitDirsPromise = ensureShellInitDir({ userDataDir }).catch((error) => {
        console.warn(`[shell-init] 托管 shell 初始化目录写入失败,预置组件将不保证优先: ${error}`);
        return null;
      });
    }
    return shellInitDirsPromise;
  }

  // Absolute path to the bundled CPython interpreter, if present. Used to point
  // uv at the pre-bundled Python (UV_PYTHON) so it never downloads one.
  function resolveBundledPython() {
    for (const root of sidecarRoots) {
      const candidate =
        process.platform === "win32"
          ? path.join(root, "python", "python.exe")
          : path.join(root, "python", "bin", "python3");
      if (existsSync(candidate)) return candidate;
    }
    return null;
  }

  // Absolute path to the bundled git (dugite-native) root, if present — detected by
  // the platform-specific git entry binary. Used to derive GIT_EXEC_PATH /
  // GIT_TEMPLATE_DIR / GIT_SSL_CAINFO.
  function resolveBundledGitRoot() {
    for (const root of sidecarRoots) {
      const gitRoot = path.join(root, "git");
      const entry = process.platform === "win32" ? path.join(gitRoot, "cmd", "git.exe") : path.join(gitRoot, "bin", "git");
      if (existsSync(entry)) return gitRoot;
    }
    return null;
  }

  function openworkServerTokenStorePath() {
    return path.join(userDataDir, "openwork-server-tokens.json");
  }

  function openworkServerStatePath() {
    return path.join(userDataDir, "openwork-server-state.json");
  }

  function managedOpencodeWorkdir() {
    return path.join(userDataDir, "managed-opencode-workdir");
  }

  async function loadTokenStore() {
    return readJsonFile(openworkServerTokenStorePath(), { version: 1, workspaces: {} });
  }

  async function saveTokenStore(store) {
    const filePath = openworkServerTokenStorePath();
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, `${JSON.stringify(store, null, 2)}\n`, "utf8");
  }

  async function loadPortState() {
    return readJsonFile(openworkServerStatePath(), {
      version: 3,
      workspacePorts: {},
      preferredPort: null,
    });
  }

  async function savePortState(state) {
    const filePath = openworkServerStatePath();
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  }

  async function loadOrCreateWorkspaceTokens(workspaceKey) {
    const store = await loadTokenStore();
    const normalized = normalizeWorkspaceKey(workspaceKey);
    if (store.workspaces?.[normalized]) {
      return store.workspaces[normalized];
    }
    const next = {
      clientToken: randomUUID(),
      hostToken: randomUUID(),
      ownerToken: null,
      updatedAt: nowMs(),
    };
    store.workspaces ??= {};
    store.workspaces[normalized] = next;
    await saveTokenStore(store);
    return next;
  }

  async function persistWorkspaceOwnerToken(workspaceKey, ownerToken) {
    const store = await loadTokenStore();
    const normalized = normalizeWorkspaceKey(workspaceKey);
    if (!store.workspaces?.[normalized]) return;
    store.workspaces[normalized].ownerToken = ownerToken;
    store.workspaces[normalized].updatedAt = nowMs();
    await saveTokenStore(store);
  }

  async function readPreferredOpenworkPort(workspaceKey) {
    const state = await loadPortState();
    const normalized = normalizeWorkspaceKey(workspaceKey);
    if (normalized && state.workspacePorts?.[normalized]) {
      return state.workspacePorts[normalized];
    }
    return state.preferredPort ?? null;
  }

  async function persistPreferredOpenworkPort(workspaceKey, port) {
    const state = await loadPortState();
    const normalized = normalizeWorkspaceKey(workspaceKey);
    state.version = 3;
    state.workspacePorts ??= {};
    if (normalized) {
      state.workspacePorts[normalized] = port;
      state.preferredPort = null;
    } else {
      state.preferredPort = port;
    }
    await savePortState(state);
  }

  async function waitForPortAvailable(host, port, timeoutMs = 2000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await portAvailable(host, port)) return true;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return portAvailable(host, port);
  }

  async function resolveOpenworkPort(host, workspaceKey, currentPort = null) {
    const preferredPort = await readPreferredOpenworkPort(workspaceKey);
    if (currentPort && (await waitForPortAvailable(host, currentPort))) {
      return { port: currentPort, preferredPort };
    }
    if (preferredPort && (await waitForPortAvailable(host, preferredPort))) {
      return { port: preferredPort, preferredPort };
    }
    return { port: await findFreePort(host), preferredPort };
  }

  async function ensureRuntimeDirectories(paths) {
    for (const dir of [
      paths.homeDir,
      // dev 虚拟 home 的标准 shell 子目录：Windows 已知文件夹与系统文件对话框
      // 按 `%USERPROFILE%\<名>` 展开，缺失会让「选择本地文件夹创建」等对话框报
      // 「位置不可用」。打包态该列表为空，不会在真实 home 里补建目录。
      ...paths.managedHomeShellDirs,
      // 运行时数据根（modelProxyPortPath / expertsDir / legacyMcpProxyRegistryPath
      // 的共同父目录）。打包态它恰好等于 ~/.mobilework、被别的模块建过，dev 态则
      // 无人创建——签名代理的端口文件因此永远写不下去，每次启动换端口。目录是可
      // 从既有路径事实派生的，不新增第二份路径字段。
      path.dirname(paths.modelProxyPortPath),
      paths.xdgConfigHome,
      paths.xdgDataHome,
      paths.xdgCacheHome,
      paths.xdgStateHome,
      paths.opencodeConfigDir,
    ].filter(Boolean)) {
      await mkdir(dir, { recursive: true });
    }
  }

  async function ensureDevModePaths() {
    await ensureRuntimeDirectories(paths.runtime);
    return paths.runtime;
  }

  async function migrateLegacyEngineConfigDirs() {
    const roots = new Set([
      paths.persistent.rootDir,
      path.dirname(paths.runtime.opencodeConfigDir),
    ]);
    for (const root of roots) {
      const migrated = await migrateLegacyEngineConfigDir(root).catch(() => null);
      if (migrated?.status === "moved") {
        console.info(`[engine-config] migrated ${migrated.from} -> ${migrated.to}`);
      }
      try {
        for (const entry of readdirSync(path.join(root, "users"), { withFileTypes: true })) {
          if (!entry.isDirectory()) continue;
          const accountMigrated = await migrateLegacyEngineConfigDir(path.join(root, "users", entry.name)).catch(() => null);
          if (accountMigrated?.status === "moved") {
            console.info(`[engine-config] migrated ${accountMigrated.from} -> ${accountMigrated.to}`);
          }
        }
      } catch {
        // users 目录不存在/不可读：没有账号根需要迁移
      }
    }
  }

  async function buildRuntimePathEnv() {
    // 已提交账号的纯路径快照覆盖共享默认值；此处不再发布主进程身份环境。
    // 登出态返回 {}，共享根行为与既有完全一致。
    const accountEnv = readAppliedAccountScopedEnv();
    const accountSkillsDir = accountEnv.MOBILEWORK_SKILLS_DIR || managedSkillsDir;
    const accountSkillsEnabledDir = accountEnv.MOBILEWORK_SKILLS_ENABLED_DIR || managedSkillsEnabledDir;
    // legacy 迁移的目标始终是真实用户 home 的旧数据（为 prod 服务，dev 下 noop），
    // 在任何引擎 spawn 之前做一次幂等迁移。personal 新址本身跟随运行时 home，
    // 见 managedMyExpertsDir。
    // 组件与资源归档都只在运行期解压：压缩包随包分发（安装包只落盘、不解开），
    // 首启由随包 7z 解到用户数据目录下的组件目录。这样 macOS（整体签名后不能再改
    // 包内结构）与 deb/rpm（包管理器逐文件校验）与 Windows 走同一条路径。
    // ⚠️ 这里只登记路径、启动/复用同一次解压，**不做同步解压**：解压是同步 spawnSync，
    // 放在这条建窗前的链上会把主进程事件循环占满（实测首窗被推迟 33–118s）。
    // 解压本体在 components-extraction.mjs 的独立 worker 进程里跑；引擎侧在 spawn 前
    // await waitForComponentExtraction()（见 buildChildEnv）。
    const componentRoot = path.join(paths.persistent.rootDir, "components");
    process.env.MOBILEWORK_COMPONENTS_ROOT = componentRoot;
    startComponentExtraction(componentRoot);
    // 组件搜索路径按已知的组件根登记（目录由 worker 解出来），不再依赖"解压返回的根"。
    appendExtractedSidecarRoots(
      componentRoot,
      sidecarRoots,
      sidecarDirs,
      pythonBinDirs,
      nodeBinDirs,
    );
    if (process.env.MOBILEWORK_DEV_MODE === "1") {
      const devPaths = await ensureDevModePaths();
      const discovery = await prepareMobileworkEnabledSkillsDiscovery({
        opencodeConfigDir: accountEnv.MOBILE_CODER_CONFIG_DIR || devPaths.opencodeConfigDir,
        skillsDir: accountSkillsDir,
        overlayDir: accountSkillsEnabledDir,
      });
      const discoveryError =
        "diagnostic" in discovery ? discovery.diagnostic : undefined;
      await ensureOpencodeInstallHardening(
        accountEnv.MOBILE_CODER_CONFIG_DIR || devPaths.opencodeConfigDir,
        resolveOpencodePluginSeedDir(desktopRoot),
      );
      return {
        MOBILEWORK_DEV_MODE: "1",
        HOME: devPaths.homeDir,
        USERPROFILE: devPaths.homeDir,
        XDG_CONFIG_HOME: devPaths.xdgConfigHome,
        XDG_DATA_HOME: devPaths.xdgDataHome,
        XDG_CACHE_HOME: devPaths.xdgCacheHome,
        XDG_STATE_HOME: devPaths.xdgStateHome,
        MOBILE_CODER_CONFIG_DIR: devPaths.opencodeConfigDir,
        MOBILE_CODER_TEST_HOME: devPaths.homeDir,
        ...(discoveryError
          ? { MOBILEWORK_GLOBAL_SKILLS_DISCOVERY_ERROR: discoveryError }
          : {}),
        ...accountEnv,
      };
    }

    const runtimePaths = paths.runtime;
    await ensureRuntimeDirectories(runtimePaths);
    const discovery = await prepareMobileworkEnabledSkillsDiscovery({
      opencodeConfigDir: accountEnv.MOBILE_CODER_CONFIG_DIR || runtimePaths.opencodeConfigDir,
      skillsDir: accountSkillsDir,
      overlayDir: accountSkillsEnabledDir,
    });
    const discoveryError =
      "diagnostic" in discovery ? discovery.diagnostic : undefined;
    // 全局 opencode 配置目录也会被 opencode 首启装依赖 —— 同样写镜像 .npmrc + 预置。
    await ensureOpencodeInstallHardening(
      accountEnv.MOBILE_CODER_CONFIG_DIR || runtimePaths.opencodeConfigDir,
      resolveOpencodePluginSeedDir(desktopRoot),
    );
    return {
      XDG_CONFIG_HOME: runtimePaths.xdgConfigHome,
      XDG_DATA_HOME: runtimePaths.xdgDataHome,
      XDG_CACHE_HOME: runtimePaths.xdgCacheHome,
      XDG_STATE_HOME: runtimePaths.xdgStateHome,
      MOBILE_CODER_CONFIG_DIR: runtimePaths.opencodeConfigDir,
      // Router data under the branded MobileWork root (not ~/.openwork).
      // Intentionally NOT setting MOBILEWORK_DATA_DIR here — that env is also the
      // server audit root (~/.mobilework/server when unset).
      ...(discoveryError
        ? { MOBILEWORK_GLOBAL_SKILLS_DISCOVERY_ERROR: discoveryError }
        : {}),
      ...accountEnv,
    };
  }

  async function prepareRuntimePaths() {
    const env = await buildRuntimePathEnv();
    const hostContract = {
      ...desktopPathHostEnv(paths),
      MOBILEWORK_EXPERT_MANAGER_HOST: "mobilework",
      MOBILEWORK_MY_EXPERTS_DIR: managedMyExpertsDir,
    };
    // MobileWork projects rely on their .opencode config for shared skill
    // discovery and expert projection. Never inherit a host-shell isolation
    // flag that disables the entire project config surface.
    delete process.env.MOBILE_CODER_DISABLE_PROJECT_CONFIG;
    Object.assign(process.env, env, hostContract);
    // host 契约的共享根不能覆盖已提交账号的路径；未登录沿用共享默认值。
    if (activeAccountId()) {
      Object.assign(process.env, readAppliedAccountScopedEnv());
    }
    try {
      // VenusGuard 单包双环境:地址由网关 origin(CMCC_BASE)派生,环境名只决定
      // 上报模块日志开关(prod 静默 / uat 开启,复刻厂商双包意图)。派生失败时
      // deployConfig 传 null——ensureVenusguard 会告警并保留包内出厂配置,
      // 绝不猜地址(防"配置缺失表现成连错环境")。
      const venusguardDeployConfig = (() => {
        const baseUrl = venusguardIngestBaseUrl();
        if (!baseUrl) return null;
        return { baseUrl, behaviorLogQuiet: loadDemoEnvironmentName() === "prod" };
      })();
      const venusguard = await ensureVenusguard({
        targetDir: paths.runtime.venusguardDir,
        desktopRoot,
        resourcesPath: process.resourcesPath ?? null,
        deployConfig: venusguardDeployConfig,
      });
      if (venusguard.status !== "current") {
        console.info(
          `[venusguard] ${venusguard.status} version=${venusguard.version} target=${venusguard.targetDir}`,
        );
      }
    } catch (error) {
      const message = `[venusguard] packaged plugin ensure failed; continuing without changing the current plugin: ${
        error instanceof Error ? error.message : String(error)
      }`;
      console.warn(message);
      getSharedFileLog()?.log("main", "warn", [message]);
    }
    return { ...env, ...hostContract };
  }

  // Main-process consumers and child-process auth use the same app-owned
  // environment. Never derive trusted targets from the merged child env.
  function readTrustedRuntimeEnvironment() {
    const trustedDemoEnv = readDemoEnvFile();
    const context = resolveTrustedMobileworkContext({
      desktopRoot,
      resourcesPath: process.resourcesPath,
      trustedDemoEnv,
      // The canonical name is intentionally filtered out of user env data;
      // in development, recover it only from the application-owned env file.
      environmentHint: process.env.MOBILEWORK_ENV || loadDemoEnvironmentName(),
      requireBuildInfo: Boolean(process.resourcesPath && process.env.MOBILEWORK_DEV_MODE !== "1"),
    });
    return { trustedDemoEnv, context };
  }

  function getTrustedMobileworkContext() {
    return readTrustedRuntimeEnvironment().context;
  }

  /**
   * 引擎启动前的解压等待：超时/失败都只降级不阻断（解压 promise 自己不 reject）。
   * 这里把 not-ready 明确写进启动日志，避免"引擎已起、python/node 却缺失"时没有任何线索。
   * @param {string} scope 等待发生的位置（引擎 spawn / soffice 解析），用于日志定位。
   */
  const componentExtractionNotReadyScopes = new Set();
  async function waitForComponentsBeforeStartup(scope) {
    const result = await waitForComponentExtraction();
    if (!result || result.ready !== false) return result;
    // 按调用点各记一条：引擎 spawn 与 soffice 解析是两条独立路径，缺的东西也可能不同。
    if (!componentExtractionNotReadyScopes.has(scope)) {
      componentExtractionNotReadyScopes.add(scope);
      const failures = Array.isArray(result.failures)
        ? result.failures.map((failure) => failure.name).filter(Boolean).join(", ")
        : "";
      console.warn(
        `[runtime] 组件解压未就绪（reason=${result.reason ?? "unknown"}），${scope}继续：`
          + `python/node 或 LibreOffice 可能缺失${failures ? `；失败项 ${failures}` : ""}`,
      );
    }
    return result;
  }

  /**
   * @param {NodeJS.ProcessEnv} [extra]
   * @returns {Promise<NodeJS.ProcessEnv>}
   */
  async function buildChildEnv(extra = {}) {
    // User env is layered first so process.env + any caller overrides always
    // win. See apps/server/src/env-file.ts and src-tauri/src/env_file.rs —
    // all three loaders must agree on path + reserved-keys policy.
    const { trustedDemoEnv, context: trustedContext } = readTrustedRuntimeEnvironment();
    const logRoot = getSharedFileLog()?.logDir;
    /** @type {NodeJS.ProcessEnv} */
    const env = {
      ...trustedDemoEnv,
      ...loadUserEnvFile(),
      ...process.env,
      BUN_CONFIG_DNS_RESULT_ORDER: "verbatim",
      CMIT_WEBVIEW_PORT: String(resolveRuntimeAppIdentity().browserAutomationPort),
      // models.json is persistent MobileWork configuration, not managed-engine
      // runtime data. In dev HOME points at mobilework-dev-data/home, so every
      // child must receive the stable system-user path captured before that
      // redirection. Packaged mode resolves to the same ~/.mobilework path.
      MAF_MODEL_POLICY_PATH: paths.persistent.modelsJsonPath,
      // 登录可能晚于引擎启动，插件按真实持久目录实时读取当前账号。
      MAF_USERNAME: resolveMafUsername(paths.persistent.rootDir) || process.env.MAF_USERNAME || "",
      MAF_CLIENT_IP: resolveClientIp() || process.env.MAF_CLIENT_IP || "",
      MAF_IDENTITY_DIR: paths.persistent.rootDir,
      // 引擎日志单独归档；应用数据根的沙箱权限由下方宿主目录契约统一登记。
      MAF_LOG_DIR: logRoot ? managedEngineLogDir(logRoot) : "",
      MAF_DEGRADE_JOURNAL: getMafSessionDegradeFilePath() ?? "",
      MOBILEWORK_CURRENT_ACCOUNT_PATH: paths.persistent.currentAccountJsonPath,
      MOBILEWORK_SESSION_PATH: paths.persistent.sessionJsonPath,
      MOBILEWORK_REPORT_TOKEN_PATH: paths.persistent.reportTokenPath,
      // moma 模型 trace id registry：主进程持有（启动时清空），二开 OTEL 插件按
      // 这个绝对路径读 registry 给 api_request / api_error 补 moma-trace-id 等属性。
      // 放在 buildChildEnv 基础层——内嵌 server 与其托管引擎、direct runtime 两条
      // 引擎路径都经这里拿 env；standalone server 没有桌面主进程，env 未注入，
      // 插件 fail-open 不启用该字段。空串 = 未启用，插件直接跳过（零开销）。
      MW_MODEL_TRACE_REGISTRY: getModelTraceRegistryPath() ?? "",
      // 引擎 run trace 上下文 registry：二开 OTEL 插件写（session span 创建后），
      // maf-shield 读并注入宿主桥请求，让主进程 MAF span 挂进该 run 的 trace。
      // 空串 = 未启用，插件/读方 fail-open（standalone server 场景）。
      MW_ENGINE_TRACE_REGISTRY: getEngineTraceRegistryPath() ?? "",
      ...extra,
    };
    Object.assign(env, readAppliedAccountScopedEnv());
    // 引擎写盘白名单：全部渠道数据根（当前为 prod / uat / dev 三套：
    // cmcc/.mobilework / cmcc/.mobilework_uat / cmcc/.mobilework_dev）整体作为
    // 运行目录——应用、引擎、插件与任务在这些目录下创建、修改、删除都不再逐条弹
    // 沙箱审批（行为守则 HITL-55；接入说明见 docs/designs/sandbox-runtime-dirs-and-whitelist.md）。
    // 目录名取自 app-identity.cjs 的全渠道枚举，不在这里写死字面量。
    // 登录态不再以账号根为沙箱写盘边界：这些根都包含 users/<accountId>，而沙箱只挡
    // 写、不挡读，跨账号风险与「同一系统用户下的任意代码执行」同级，由系统账户隔离
    // 负责（见 docs/designs/windows-multi-account-isolation.md）。
    // 其余条目覆盖可能落在渠道数据根之外的写点：自定义 userData / HOME 重定向时的
    // 持久根与运行根、telemetry（trace registry，机器级临时文件）、插件上报目录、
    // VenusGuard 数据目录（audit.db 与资产清单租约 inventory-lease.lock），以及
    // userData 下的工具链缓存（uv / Python 字节码 / npm；被用户 env 指到别处的不代为放行）。
    // 这份清单由 server 侧转成引擎启动参数 --sandbox-runtime-dir，引擎校验后并入
    // 提交给沙箱的 workDirs（回归：本文件的 runtime-sandbox-paths.test.mjs）。
    env.MOBILEWORK_ENGINE_WRITE_DIRS = JSON.stringify([...new Set([
      ...appIdentity.ALL_IDENTITIES.map((identity) => path.join(systemUserHomeDir, identity.dataDirName)),
      paths.persistent.rootDir, paths.runtime.rootDir,
      paths.runtime.telemetryDir, pluginReportingRoot(env),
      path.join(paths.runtime.venusguardDir, "data"),
      ...MANAGED_TOOL_CACHES
        .filter(({ envKey }) => env[envKey] === undefined)
        .map(({ dirName }) => path.join(userDataDir, dirName)),
    ])].filter(Boolean));
    // 4.4/4.5/4.6 范围内云端域名 + HTTPS：给内嵌 server / 引擎 / 技能 shell 注入
    // 随包内部根证书（数据上报插件在引擎进程内出网）。用户显式设置时不覆盖。
    applyCloudTlsEnv(env);
    const pathKey =
      Object.prototype.hasOwnProperty.call(env, "PATH") ||
      !Object.prototype.hasOwnProperty.call(env, "Path")
        ? "PATH"
        : "Path";
    const pathEnv = enrichedPath(sidecarDirs, env[pathKey], systemUserHomeDir);
    if (pathEnv) {
      env[pathKey] = pathEnv;
    }

    // 上面这个顺序(sidecar 在最前)会被 OpenCode 的 **login shell** 推翻:zsh/bash 分支跑
    // `-l`,重跑 /etc/zprofile(path_helper 把 /usr/bin 重排到最前)与用户 dotfiles(brew /
    // nvm / pyenv 都是 prepend)。托管初始化文件把我们的 prepend 变成 shell 初始化的最后
    // 一句,用户环境仍完整加载。见 ./mobilework/shell-init.mjs。
    // sidecarDirs 与 enrichedPath 共用同一份数组 ——「哪些目录算预置」只有一个事实来源。
    Object.assign(
      env,
      shellInitEnv({
        strategy: resolveShellStrategy({ shellPath: env.SHELL }),
        dirs: await shellInitDirs(),
        env,
        sidecarDirs,
      }),
    );

    // Python runtime env for uv / pip. The interpreter is pre-bundled offline, so
    // uv must NEVER download a Python (UV_PYTHON_DOWNLOADS=never) and should use
    // our bundled CPython (UV_PYTHON).
    //
    // 分两类,策略不同:
    // · **运行时指向**(用哪个解释器 / 允不允许下载)由 MobileWork 写死 —— 与 PATH 上
    //   「预置优先」保持一致,否则 pyenv 之类导出的 UV_PYTHON 会把预置解释器顶掉。
    // · **镜像源**(PyPI / npm / bun registry)仍然用户优先:那是网络偏好,不是「用哪个
    //   组件」,企业内网用户自定义的源必须能生效。
    const setIfAbsent = (key, value) => {
      if (value && env[key] === undefined) env[key] = value;
    };
    // Point the embedded server / OpenCode inline config at the UTF-8 PowerShell
    // wrapper so bash-tool CJK stdout is not mojibake on Chinese Windows.
    setIfAbsent(
      "MOBILEWORK_POWERSHELL_UTF8_WRAPPER",
      resolvePowershellUtf8WrapperPath({
        env,
        resourceRoots: [
          path.join(desktopRoot, "resources"),
          process.resourcesPath || "",
        ],
      }),
    );
    const bundledPython = resolveBundledPython();
    // 运行时指向:强制预置,不让用户 env 覆盖(见上方分类说明)。
    if (bundledPython) env.UV_PYTHON = bundledPython;
    env.UV_PYTHON_DOWNLOADS = "never";
    setIfAbsent("UV_PYTHON_INSTALL_MIRROR", "https://mirror.nju.edu.cn/github-release/astral-sh/python-build-standalone/");
    // 工具链缓存统一挪到 userData 下的可写位置（应用目录只读）：
    //   UV_CACHE_DIR        uv/pip 的下载缓存
    //   PYTHONPYCACHEPREFIX Python 字节码缓存（留在签名包里会在首次使用时打断 macOS 签名）
    //   npm_config_cache    npm/npx 缓存
    // 落点清单同时被沙箱申报复用（见下方 MOBILEWORK_ENGINE_WRITE_DIRS）：登录态下
    // 这些目录在账号根之外，漏登记一个、技能一跑工具链就逐条弹审批。
    for (const { envKey, dirName } of MANAGED_TOOL_CACHES) {
      setIfAbsent(envKey, path.join(userDataDir, dirName));
    }
    // Third-party package index → Tsinghua mirror. UV_DEFAULT_INDEX (newer uv) and
    // UV_INDEX_URL (older uv) are both set for version tolerance; PIP_INDEX_URL
    // covers `python -m pip install`.
    const pypiMirror = "https://pypi.tuna.tsinghua.edu.cn/simple";
    setIfAbsent("UV_DEFAULT_INDEX", pypiMirror);
    setIfAbsent("UV_INDEX_URL", pypiMirror);
    setIfAbsent("PIP_INDEX_URL", pypiMirror);

    // Node runtime env for npm / npx. The node/npm/npx binaries are on PATH (see
    // nodeBinDirs above). Third-party npm packages install online via the
    // npmmirror registry (the app dir is read-only; the cache default lives in
    // MANAGED_TOOL_CACHES). Only set the registry when the user hasn't
    // configured it.
    setIfAbsent("npm_config_registry", NPMMIRROR_REGISTRY);
    // opencode 的插件依赖安装走 bun(不认 npm_config_registry)。bun 认 .npmrc,也认
    // BUN_CONFIG_REGISTRY —— 两条都设,双保险指向国内镜像。
    setIfAbsent("BUN_CONFIG_REGISTRY", NPMMIRROR_REGISTRY);
    // 让服务端(创建工作区时)能找到打包的预置依赖,拷进各工作区 .opencode 跳过阻塞安装。
    const pluginSeedDir = resolveOpencodePluginSeedDir(desktopRoot);
    if (pluginSeedDir) setIfAbsent("MOBILEWORK_OPENCODE_PLUGIN_SEED_DIR", pluginSeedDir);
    // 模型目录只作为引擎内部模型元数据来源（产品页面不读它）：引擎自带
    // models-snapshot 兜底，这里统一禁用联网抓取与 60 分钟后台 refresh，避免内网
    // 环境反复请求 models.dev / 其镜像产生失败日志。用户显式设置时以用户为准。
    setIfAbsent("MOBILE_CODER_DISABLE_MODELS_FETCH", "1");
    // 引擎(opencode)对每次请求的输出上限按「模型 limit.output 与运行时上限取小」
    // 截断,运行时上限缺省硬编码 32000 —— 不注入该 env 时,云端目录/自定义模型配置
    // 的更大输出上限(如 64k)不生效,实际仍按 32000 发。注入值取 524288(512k),
    // 高于当前已知任何模型的输出上限,对正常配置不构成约束;仅作防误配兜底——
    // 云端把输出上限误配成 context 量级时,max_tokens 不至于跟着爆掉撞网关判窗。
    // 真实上限仍是各模型自己的 limit.output。用户显式设置时以用户为准(setIfAbsent
    // 语义)。
    setIfAbsent("MOBILE_CODER_EXPERIMENTAL_OUTPUT_TOKEN_MAX", "524288");

    // 内置文档解析脚本目录：知识中心 source_to_wiki 的 Python 解析器。打包
    // 运行时从 process.resourcesPath 读取；dev 从 desktopRoot/resources 读取。
    const documentParserDir = resolveDocumentParserDir(desktopRoot);
    if (documentParserDir) {
      setIfAbsent("MOBILEWORK_DOCUMENT_PARSER_DIR", documentParserDir);
      console.log(`[knowledge] document_parser 脚本目录: ${documentParserDir}`);
    }

    // Git runtime env for the bundled dugite-native. git is on PATH (gitBinDirs),
    // but git-core helpers, templates, and the CA bundle live at dist-relative
    // paths that git can only find via these env vars (dugite sets the same ones).
    // Layout differs win vs unix. Only set when bundled git exists and the user
    // hasn't configured them.
    const gitRoot = resolveBundledGitRoot();
    if (gitRoot) {
      const isWin = process.platform === "win32";
      setIfAbsent("GIT_EXEC_PATH", path.join(gitRoot, isWin ? "mingw64" : "", "libexec", "git-core"));
      setIfAbsent("GIT_TEMPLATE_DIR", path.join(gitRoot, isWin ? "mingw64" : "", "share", "git-core", "templates"));
      setIfAbsent(
        "GIT_SSL_CAINFO",
        isWin ? path.join(gitRoot, "mingw64", "etc", "ssl", "certs", "ca-bundle.crt") : path.join(gitRoot, "ssl", "cacert.pem"),
      );
    }

    // 引擎要用的 python/node 来自首启解压：这里异步等 worker 收尾（不占事件循环，
    // 也不在窗口出现前做任何阻塞动作）。dev / 未打包时 wait 立即返回。
    // 等待有上限（默认 10 分钟），超时按 not-ready 降级：引擎照常 spawn，日志写明缺什么。
    await waitForComponentsBeforeStartup("引擎 spawn ");
    Object.assign(env, await buildRuntimePathEnv());
    Object.assign(env, desktopPathHostEnv(paths));
    env.MOBILEWORK_EXPERT_MANAGER_HOST = "mobilework";
    env.MOBILEWORK_MY_EXPERTS_DIR = managedMyExpertsDir;
    env.MOBILEWORK_SKILLS_DIR = managedSkillsDir;
    // 共享根赋值之后重新应用账号作用域 env：登录态下子进程（内嵌服务端、
    // 受管引擎、direct runtime）必须拿到账号根，而不是上面的共享根默认值。
    Object.assign(env, readAppliedAccountScopedEnv());
    // bun 的全局目录（下载缓存 / shim / 全局安装）跟活跃账号的 XDG 缓存放一起：
    // 缺省的 ~/.bun 在账号根之外，装语言服务器依赖与 `bun x` 会逐条弹沙箱审批
    // （HITL-55）。引擎启动时会经 SandboxPaths.bun() 把它申报给沙箱，登录态下也就
    // 落在已登记的账号根内；用户显式设置 BUN_INSTALL 时不覆盖。必须放在账号作用域
    // env 之后——这里读的是子进程最终生效的 XDG_CACHE_HOME。
    setIfAbsent(
      "BUN_INSTALL",
      path.join(String(env.XDG_CACHE_HOME ?? "").trim() || paths.runtime.xdgCacheHome, ".bun"),
    );
    delete env.MOBILE_CODER_DISABLE_PROJECT_CONFIG;
    const sanitized = stripMafCloudEnv(stripSearchPrivateEnv(stripMobileworkAuthManagedEnv(env)));
    // Context is trusted application metadata, not a user-provided grant. It
    // is intentionally restored after the broad ambient scrub so Auth can
    // resolve the environment without relying on a gateway hostname allowlist.
    Object.assign(sanitized, trustedContext);
    return sanitized;
  }

  function resolveBinaryInfo(baseName, extraPaths = []) {
    for (const directory of [...sidecarDirs, ...extraPaths]) {
      for (const fileName of binaryFileNames(baseName)) {
        const candidate = path.join(directory, fileName);
        if (existsSync(candidate)) {
          return { path: candidate, source: "bundled" };
        }
      }
    }

    const pathEntries = (enrichedPath([], process.env.PATH, systemUserHomeDir) ?? "")
      .split(path.delimiter)
      .filter(Boolean);
    for (const entry of pathEntries) {
      for (const fileName of binaryFileNames(baseName)) {
        const candidate = path.join(entry, fileName);
        if (existsSync(candidate)) {
          return { path: candidate, source: "path" };
        }
      }
    }

    if (baseName === "opencode") {
      for (const candidate of [
        path.join(app.getPath("home"), ".opencode", "bin", process.platform === "win32" ? "opencode.exe" : "opencode"),
        path.join("/opt/homebrew/bin", process.platform === "win32" ? "opencode.exe" : "opencode"),
        path.join("/usr/local/bin", process.platform === "win32" ? "opencode.exe" : "opencode"),
        path.join("/usr/bin", process.platform === "win32" ? "opencode.exe" : "opencode"),
      ]) {
        if (existsSync(candidate)) {
          return { path: candidate, source: "known-location" };
        }
      }
    }

    return null;
  }

  function resolveBinary(baseName, extraPaths = []) {
    return resolveBinaryInfo(baseName, extraPaths)?.path ?? null;
  }

  function resolveOpencodeBinary(opencodeBinPath) {
    const sdkEntry = process.env.MOBILEWORK_MC_SDK_ENTRY?.trim();
    if (sdkEntry && isCompiledMobileCoderHost(sdkEntry)) return { path: sdkEntry, source: "mobile-coder-host" };
    if (sdkEntry) return resolveBinaryInfo("bun");
    const explicitPath = typeof opencodeBinPath === "string" ? opencodeBinPath.trim() : "";
    return explicitPath ? { path: explicitPath, source: "custom" } : resolveBinaryInfo("opencode");
  }

  function resolveDockerCandidates() {
    const candidates = [];
    const seen = new Set();

    for (const key of ["MOBILEWORK_DOCKER_BIN", "OPENWRK_DOCKER_BIN", "DOCKER_BIN"]) {
      const value = process.env[key]?.trim();
      if (value && !seen.has(value)) {
        seen.add(value);
        candidates.push(value);
      }
    }

    for (const entry of (process.env.PATH ?? "").split(path.delimiter).filter(Boolean)) {
      const candidate = path.join(entry, process.platform === "win32" ? "docker.exe" : "docker");
      if (!seen.has(candidate)) {
        seen.add(candidate);
        candidates.push(candidate);
      }
    }

    for (const candidate of [
      "/opt/homebrew/bin/docker",
      "/usr/local/bin/docker",
      "/Applications/Docker.app/Contents/Resources/bin/docker",
    ]) {
      if (!seen.has(candidate)) {
        seen.add(candidate);
        candidates.push(candidate);
      }
    }

    return candidates.filter((candidate) => existsSync(candidate));
  }

  // soffice (LibreOffice) 入口解析：供内嵌 openwork-server 把 ppt/pptx/pptm 转成
  // PDF 做保真预览(officeConverterBin)。优先级：env 覆盖(MOBILEWORK_SOFFICE_BIN,
  // 调试/企业自备) → 随包组件(<componentsRoot>/libreoffice,按平台入口) → 系统
  // 安装(PATH soffice/libreoffice + 各平台默认安装路径)。候选必须能跑
  // `soffice --version` 才算可用；全部落空返回 null——server 侧转换路由回 501,
  // 渲染层自动回退 pptx-preview,故 LibreOffice 不是硬依赖。
  //
  // 首启的随包组件由 components-extraction.mjs 的 worker 解压，解析早于解压完成时
  // 随包路径还不存在，会误判成"没有随包"而回落系统。所以解析前必须
  // await waitForComponentExtraction()；探测顺序、来源与日志在
  // mobilework/soffice-resolution.mjs（纯 Node、可注入 wait/probe，有单测）。
  /** @type {ReturnType<typeof resolveSofficeBinAsync> | null} */
  let sofficeResolutionPromise = null;

  /**
   * @param {{ refresh?: boolean }} [options] refresh=true 时丢弃进程内缓存重新解析
   *（外置组件刚下载完时用；不刷新的话仍会返回"没有 soffice"的旧结果）。
   */
  function resolveOfficeConverter({ refresh = false } = {}) {
    if (refresh) sofficeResolutionPromise = null;
    if (!sofficeResolutionPromise) {
      sofficeResolutionPromise = resolveSofficeBinAsync({
        // 等待同样有上限：超时后按"随包路径还不存在"继续探测并回落系统安装。
        waitForExtraction: () => waitForComponentsBeforeStartup("soffice 解析 "),
        env: process.env,
        // main.mjs 在打包态先设好（app.getPath("userData")/../components）；未设时
        // 按同一口径派生，避免两处各写一份路径。
        componentsRoot:
          process.env.MOBILEWORK_COMPONENTS_ROOT?.trim()
          || path.join(paths.persistent.rootDir, "components"),
        bundledRoots: sidecarRoots,
      }).catch((error) => {
        const message = error instanceof Error ? error.message : String(error);
        console.warn(
          `[runtime] LibreOffice 未安装（解析异常，文档转换回退 pptx-preview）：${message}`,
        );
        return { bin: null, source: "none", version: null };
      });
    }
    return sofficeResolutionPromise;
  }

  function runDockerCommandDetailed(args, timeoutMs = 8000) {
    const tried = [...resolveDockerCandidates(), process.platform === "win32" ? "docker.exe" : "docker"];
    const errors = [];

    for (const program of tried) {
      try {
        const result = spawnSync(program, args, {
          encoding: "utf8",
          timeout: timeoutMs,
          windowsHide: true,
        });
        return {
          program,
          status: typeof result.status === "number" ? result.status : -1,
          stdout: result.stdout ?? "",
          stderr: result.stderr ?? "",
        };
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }

    throw new Error(
      `Failed to run docker: ${errors.join("; ")} (Set MOBILEWORK_DOCKER_BIN to your docker binary if needed)`,
    );
  }

  function parseDockerClientVersion(stdout) {
    const line = String(stdout ?? "").split(/\r?\n/)[0]?.trim() ?? "";
    return line.toLowerCase().startsWith("docker version") ? line : null;
  }

  function parseDockerServerVersion(stdout) {
    for (const line of String(stdout ?? "").split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed.startsWith("Server Version:")) {
        return trimmed.slice("Server Version:".length).trim() || null;
      }
    }
    return null;
  }

  async function listOpenworkManagedContainers() {
    const result = runDockerCommandDetailed(["ps", "-a", "--format", "{{.Names}}"], 8000);
    if (result.status !== 0) {
      const combined = `${result.stdout.trim()}\n${result.stderr.trim()}`.trim();
      throw new Error(combined || `docker ps -a failed (status ${result.status})`);
    }
    return result.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((name) => name && (name.startsWith("openwork-dev-") || name.startsWith("openwrk-")))
      .sort();
  }

  function engineDoctor(options = {}) {
    const resolved = resolveOpencodeBinary(options?.opencodeBinPath);
    if (!resolved?.path) {
      return {
        found: false,
        inPath: false,
        resolvedPath: null,
        resolvedSource: null,
        version: null,
        supportsServe: false,
        notes: ["OpenCode binary not found in bundled sidecars or PATH."],
        serveHelpStatus: null,
        serveHelpStdout: null,
        serveHelpStderr: null,
      };
    }

    const entryArgs = engineRuntime.entry ? [engineRuntime.entry] : [];
    const versionResult = spawnSync(resolved.path, [...entryArgs, "--version"], { encoding: "utf8", windowsHide: true });
    const helpResult = spawnSync(resolved.path, [...entryArgs, "serve", "--help"], { encoding: "utf8", windowsHide: true });
    const notes = [`Using ${resolved.source}: ${resolved.path}`];
    if (versionResult.status !== 0) {
      notes.push("OpenCode version probe failed.");
    }
    if (helpResult.status !== 0) {
      notes.push("OpenCode serve --help probe failed.");
    }

    return {
      found: true,
      inPath: resolved.source === "path",
      resolvedPath: resolved.path,
      resolvedSource: resolved.source,
      version: versionResult.stdout?.trim() || versionResult.stderr?.trim() || null,
      supportsServe: helpResult.status === 0,
      notes,
      serveHelpStatus: typeof helpResult.status === "number" ? helpResult.status : null,
      serveHelpStdout: helpResult.stdout?.trim() || null,
      serveHelpStderr: helpResult.stderr?.trim() || null,
    };
  }

  function spawnManagedChild(state, program, args, options = {}) {
    const trustedContext = getTrustedMobileworkContext();
    const childEnv = stripMafCloudEnv(stripSearchPrivateEnv(stripMobileworkAuthManagedEnv({ ...(options.env ?? process.env) })));
    Object.assign(childEnv, trustedContext);
    applyOpencodeLoopbackNoProxyEnv(childEnv);
    const child = spawn(program, args, {
      cwd: options.cwd,
      // Enforce the auth boundary at the actual process edge as well as in
      // buildChildEnv, so a future caller cannot reintroduce managed values by
      // passing a hand-built env object.
      env: childEnv,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    state.child = child;
    state.childExited = false;
    state.lastStdout = null;
    state.lastStderr = null;

    // Tee the full output to services.log (packaged builds keep only the 8KB
    // in-memory tail otherwise). No-op until main.mjs initializes the logger.
    const servicesWriter = getSharedFileLog()?.writerFor("services", path.basename(String(program)));
    const tee = (stream) => (chunk) => servicesWriter?.write(`[${stream}] ${String(chunk)}`);

    child.stdout?.on("data", (chunk) => appendOutput(state, "lastStdout", chunk.toString()));
    child.stderr?.on("data", (chunk) => appendOutput(state, "lastStderr", chunk.toString()));
    child.stdout?.on("data", tee("stdout"));
    child.stderr?.on("data", tee("stderr"));
    child.on("exit", (code) => {
      if (state.child === child) state.childExited = true;
      servicesWriter?.write(`[exit] code=${code ?? "null"}`);
      if (code != null && code !== 0) {
        if (state.child === child) appendOutput(state, "lastStderr", `Process exited with code ${code}.\n`);
      }
      if (state.child === child) options.onExit?.(code);
    });
    child.on("error", (error) => {
      servicesWriter?.write(`[error] ${error instanceof Error ? error.message : String(error)}`);
      if (state.child === child) {
        if (!child.pid || child.exitCode != null || child.signalCode != null) state.childExited = true;
        appendOutput(state, "lastStderr", `${error instanceof Error ? error.message : String(error)}\n`);
      }
    });

    return child;
  }

  function processMatchesSidecar(command) {
    return commandMatchesPackagedSidecar(command, sidecarDirs);
  }

  function killProcessId(pid, signal = "SIGTERM") {
    if (!Number.isFinite(pid) || pid <= 0 || pid === process.pid) return;
    if (process.platform === "win32") {
      // Windows 没有信号语义:process.kill 走 TerminateProcess,只终结这一个 pid,
      // opencode.exe 派生的孙进程会留下继续持锁、继续占着安装目录里的文件。
      // taskkill /T 按进程树整体终结。既然没有优雅退出通道,SIGTERM 那一轮直接
      // 跳过,只在 SIGKILL 轮下手。
      if (signal !== "SIGKILL") return;
      spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
      return;
    }
    try {
      process.kill(pid, signal);
    } catch {
      // Process already exited or is not ours.
    }
  }

  // 清掉死掉的 opencode Flock 锁目录。残留锁会让后续每个引擎的插件依赖安装进入
  // 等锁 → 强抢 → token mismatch 的循环,instance bootstrap 永久卡死(表现为启动
  // 遮罩第 4 步转圈、模型列表「正在加载/正在尝试」)。此刻本进程尚未起任何引擎;
  // 心跳仍在 60s 窗口内的锁视为活跃(可能属于共享同一 userData 的在跑实例),不动。
  async function cleanupStaleOpencodeFlocks() {
    const stateHome = String(paths.runtime?.xdgStateHome ?? "").trim();
    if (!stateHome) return;
    const locksRoot = path.join(stateHome, "opencode", "locks");
    let names;
    try {
      names = readdirSync(locksRoot);
    } catch {
      return;
    }
    const now = Date.now();
    const mtimeOrNull = (file) => {
      try {
        return statSync(file).mtimeMs;
      } catch {
        return null;
      }
    };
    for (const name of names) {
      if (!name.endsWith(".lock") && !name.endsWith(".breaker")) continue;
      const dir = path.join(locksRoot, name);
      try {
        const stale = opencodeFlockEntryIsStale(
          {
            heartbeat: mtimeOrNull(path.join(dir, "heartbeat")),
            meta: mtimeOrNull(path.join(dir, "meta.json")),
            dir: mtimeOrNull(dir),
          },
          now,
        );
        if (!stale) continue;
        await rm(dir, { recursive: true, force: true });
      } catch {
        // best-effort:残留锁只影响性能路径,不阻断启动。
      }
    }
  }

  async function cleanupPackagedSidecars() {
    // dev 与打包都要清:不干净的退出(Ctrl+C 硬退、崩溃)会孤儿化 sidecar。残留
    // 进程共享同一 userData 的 XDG state,会跟新实例抢 opencode 插件安装锁。
    // 匹配范围仅限本 checkout/本包的 sidecar 目录,不会误杀其它安装。

    // Safety net: an unclean Electron quit can orphan sidecars. Packaged builds
    // should always own a fresh runtime per app launch, so remove any leftover
    // sidecars from this app bundle before choosing ports for the new runtime.
    const pids = listRunningProcesses()
      .filter((entry) => processMatchesSidecar(entry.command))
      .map((entry) => entry.pid);
    for (const pid of pids) killProcessId(pid, "SIGTERM");
    if (pids.length > 0) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      for (const pid of pids) killProcessId(pid, "SIGKILL");
    }

    await cleanupStaleOpencodeFlocks();
  }


  async function ensureOpencodeConfig(projectDir) {
    return resolveFallbackProjectConfig(projectDir);
  }

  function generateManagedCredentials() {
    return [randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, ""), randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, "")];
  }

  /**
   * 确认 openworkServerState.ownerToken 仍被服务端接受;失效则就地重签并落盘。
   *
   * 为什么需要:owner token 只在 startOpenworkServer 里校验过一次,而 engineStart 在
   * 服务已healthy 时会短路复用,不再校验。重装/迁移导致服务端 token 库重建后,状态里
   * 那份旧 token 会一直被当作有效 —— 渲染层又优先用它,结果全部请求 401,用户卡死在
   * 启动页(实测过一次)。这里用一次廉价探测兜住这个窗口。
   *
   * best-effort:探测本身失败(网络抖动等)不清空 token,避免把好 token 误判成坏的。
   */
  async function ensureValidOwnerToken(baseUrl) {
    const current = openworkServerState.ownerToken?.trim();
    if (!current || !baseUrl) return;
    try {
      await fetchJson(`${baseUrl}/workspaces`, { headers: { Authorization: `Bearer ${current}` } }, 5000);
      return; // 仍然有效
    } catch (error) {
      // 只有明确的鉴权失败才重签;其它错误(超时/连接失败)不动 token。
      if (!/HTTP 401|HTTP 403/.test(String(error?.message ?? error))) return;
    }
    try {
      const reissued = await issueOwnerToken(baseUrl, openworkServerState.hostToken);
      if (!reissued) return;
      if (openworkServerState.ownerToken !== reissued) {
        openworkServerState.ownerToken = reissued;
        serverConnectionRevision += 1;
        publishRuntime();
      }
      const activeWorkspace = engineState.projectDir;
      if (activeWorkspace) await persistWorkspaceOwnerToken(activeWorkspace, reissued);
    } catch {
      /* 重签失败:保持原样,后续完整重启仍会再试 */
    }
  }

  async function issueOwnerToken(baseUrl, hostToken) {
    const payload = await fetchJson(
      `${baseUrl.replace(/\/+$/, "")}/tokens`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-OpenWork-Host-Token": hostToken,
        },
        body: JSON.stringify({ scope: "owner", label: "OpenWork desktop owner token" }),
      },
      5000,
    );
    const token = typeof payload?.token === "string" ? payload.token.trim() : "";
    return token || null;
  }

  // In-process server handle. Kept alive across restarts so we can stop it.
  let inProcessServer = null;

  /**
   * 把托管引擎的当前连接信息写回 host 侧 engineState（首次启动与崩溃重拉共用）。
   * 引擎崩溃后 supervisor 可能换端口重拉，主进程只在 startOpenworkServer 里探一次
   * /workspaces，所以必须由这里保持 engineInfo() / runtimeStatus() 的地址为真；
   * 否则诊断弹窗与上报元数据会一直显示已死的旧地址。
   */
  function applyManagedEngineState(engine) {
    const baseUrl = String(engine?.baseUrl ?? "").trim();
    if (!baseUrl) return;
    let hostname = null;
    let port = null;
    try {
      const parsed = new URL(baseUrl);
      hostname = parsed.hostname || null;
      port = Number(parsed.port) || null;
    } catch {
      // baseUrl 形状异常时只写原值，host/port 保持旧值不影响代理路径。
    }
    engineState.runtime = DIRECT_RUNTIME;
    if (hostname) engineState.hostname = hostname;
    if (port) engineState.port = port;
    engineState.baseUrl = baseUrl;
    engineState.opencodeUsername = engine?.username ?? null;
    engineState.opencodePassword = engine?.password ?? null;
    engineState.execution = engine?.execution ?? null;
  }

  async function startOpenworkServer(options) {
    const owner = readIdentity?.() ?? null;
    assertCurrent(owner);
    serverAvailable = false;
    engineAvailability = "down";
    serverConnectionRevision += 1;
    engineConnectionRevision += 1;
    publishRuntime();
    const controller = new AbortController();
    creationController = controller;
    const instanceId = randomUUID();
    const assertOwner = () => { controller.signal.throwIfAborted(); assertCurrent(owner); };
    const currentPort = openworkServerState.port;
    // 创建失败的资源仍有属主；关闭成功之前不能覆盖其清理句柄。
    if (pendingServerCleanup) {
      await pendingServerCleanup();
      pendingServerCleanup = null;
    }
    // Stop any previously running in-process server
    if (inProcessServer) {
      setContextUsagePersistence(null);
      await inProcessServer.stop();
      inProcessServer = null;
    }
    await stopChild(openworkServerState);

    const host = options.remoteAccessEnabled ? "0.0.0.0" : "127.0.0.1";

    const managedOpencode = options.manageOpencode ? resolveOpencodeBinary(options.opencodeBinPath) : null;
    openworkServerState.managedOpencodeBinPath = managedOpencode?.path ?? null;
    openworkServerState.managedOpencodeBinSource = managedOpencode?.source ?? null;
    if (options.manageOpencode) {
      engineState.opencodeBinPath = managedOpencode?.path ?? null;
      engineState.opencodeBinSource = managedOpencode?.source ?? null;
    }

    // Inject user env vars so the server and managed OpenCode inherit them.
    // If the current session came from OIDC, prefer its identity
    // for CMCC reporting over the static env-file values.
    const reportingIdentity = await resolveReportingIdentityFromSession(paths.persistent.sessionJsonPath);
    const reportingConfigDir = paths.persistent.rootDir;
    const serverEnv = await buildChildEnv({
      // 云犀统一认证 base：跟随登录同一派生点（CMCC_BASE），MOBILEWORK_ENV
      // 切 uat|prod 时 ticket/业务系统链路自动跟随（见 resolveYunxiServerEnv）。
      ...resolveYunxiServerEnv(),
      MW_REPORT_USER_ID: reportingIdentity.userId || process.env.MW_REPORT_USER_ID || "",
      MW_REPORT_USER_NAME: reportingIdentity.userName || process.env.MW_REPORT_USER_NAME || "",
      // 产品对外版本号（MW-Vx.y.z）。server 侧两个消费方：上报插件 loadReportingConfig 的
      // appVersion（此前无人注入，恒为默认 "2.1.0"）与 mobilework-otel 插件的
      // service.version resource attribute。
      MW_REPORT_APP_VERSION: readProductVersionSync() || process.env.MW_REPORT_APP_VERSION || "",
    });
    Object.assign(process.env, serverEnv);

    // Once the embedded server has a persisted registry, it is the source of
    // truth. Do not pass Electron's legacy workspace list as CLI workspaces or
    // the server config loader will ignore server.json and lose server-created
    // workspaces after restart.
    const serverConfigPath = resolveOpenworkServerConfigPath(process.env);
    const globalProvidersPath = getGlobalProvidersPath(serverEnv);
    await prepareGlobalProvidersConfig(serverEnv, globalProvidersPath);
    setGlobalProvidersPath(globalProvidersPath);
    // MCP connector 全局注册表:路径权威在 mcp-servers.mjs(main.mjs 注入),
    // 这里取同一 getter 传给 server 注入端,写读天然同源。
    const globalMcpServersPath = mcpServersRegistryPath();
    const requestedWorkspacePaths = (options.workspacePaths ?? []).filter((value) => value.trim().length > 0);
    const workspacePaths = seedWorkspacePathsForEmbeddedServer(
      requestedWorkspacePaths,
      existsSync(serverConfigPath),
    );
    const activeWorkspace = selectStickyOpenworkPortWorkspace(requestedWorkspacePaths, workspacePaths);
    const portSelection = await resolveOpenworkPort(host, activeWorkspace, currentPort);
    const tokens = await loadOrCreateWorkspaceTokens(activeWorkspace);

    // One call: resolve config, spawn managed OpenCode, start HTTP server.
    // Dev must prefer apps/server/dist; build output also stages a packaged
    // copy under apps/desktop/server for electron-builder.
    // 优先复用建窗前发起的预取；预取失败（或未发起）时在此按原语义重新 import。
    const { startEmbeddedServer } = await loadEmbeddedServer();
    // pptx 预览用的 soffice 在起 server 之前解析一次：解析会先等首启组件解压结束，
    // 否则随包路径还没落盘会被判成缺失；日志直接给出用的是随包那份（source=bundled）
    // 还是系统预装那份及其 --version。
    const officeConverter = await resolveOfficeConverter();

    // startEmbeddedServer falls back to an OS-assigned port if `port` races
    // into EADDRINUSE (see apps/server/src/serve-node.ts), so the bound port
    // below is authoritative.
    assertOwner();
    runtimeOwner = owner;
    serverInstanceId = instanceId;
    const handle = await startEmbeddedServer({
      signal: controller.signal,
      registerCleanup: (close) => { pendingServerCleanup = close; },
      executionIdentity: owner ?? undefined,
      assertExecutionCurrent: assertOwner,
      acceptEngineRestart: (restart) => {
        assertOwner();
        if (serverInstanceId !== instanceId) throw new ExecutionIdentityStaleError();
        const operation = scheduleRuntime("restart-engine", async () => {
          assertOwner();
          if (serverInstanceId !== instanceId) throw new ExecutionIdentityStaleError();
          markEngineRestarting();
          await restart();
        }, JSON.stringify(["restart-engine", instanceId]));
        void operation.promise.catch((error) => { console.warn("[runtime] 引擎重启失败", error); });
        return operation.id;
      },
      onManagedEngineDown: () => {
        if (serverInstanceId !== instanceId || !identityMatches(owner)) return;
        engineAvailability = "down";
        engineConnectionRevision += 1;
        publishRuntime();
      },
      resolveKnowledgeVipModel: async () => {
        const { resolveKnowledgeVipModel } = await import("./mobilework/store.mjs");
        return resolveKnowledgeVipModel();
      },
      resolveSearchApiKey,
      host,
      port: portSelection.port,
      corsOrigins: ["*"],
      configPath: serverConfigPath,
      globalProvidersPath,
      globalMcpServersPath,
      workspaces: workspacePaths,
      token: tokens.clientToken,
      hostToken: tokens.hostToken,
      opencodeBaseUrl: options.opencodeBaseUrl ?? undefined,
      opencodeDirectory: activeWorkspace || undefined,
      manageOpencode: options.manageOpencode === true,
      opencodeBin: managedOpencode?.path ?? undefined,
      opencodeCwd: managedOpencodeWorkdir(),
      // ppt/pptx/pptm → PDF 预览转换用的 soffice 入口；为 null 时 server 转换路由
      // 回 501,渲染层回退 pptx-preview。解析规则见 mobilework/soffice-resolution.mjs。
      officeConverterBin: officeConverter.bin ?? null,
      // 本机桌面端可直接访问 Agent 已登记的源文件，因此不再创建 outbox 副本。
      // 独立/远程 server 未传该选项时仍默认 outbox，保留远程交付出口。
      resultFileDeliveryMode: "source",
      // 托管引擎每次拉起（首启 + 崩溃重拉）后回写引擎地址/凭据/执行快照。
      // 主进程只在下面探一次 /workspaces：不回写的话，引擎崩溃后换端口重拉会让
      // engineInfo() / runtimeStatus()（诊断弹窗、上报元数据）一直显示旧地址。
      onManagedEngineReady: (engine) => {
        if (controller.signal.aborted || serverInstanceId !== instanceId || !identityMatches(owner)) return;
        applyManagedEngineState(engine);
        engineInstanceId = randomUUID();
        engineAvailability = "ready";
        engineConnectionRevision += 1;
        publishRuntime();
      },
      // Cold-start the managed OpenCode generously. Windows serializes the first
      // launch of the ~140MB opencode.exe behind Defender's real-time scan, so
      // the default 15s would time out and the base-URL handoff would never
      // happen (opencode_unconfigured). Align with the managed runtime's 180s
      // wait there; keep other platforms at a roomy 120s. The /health fallback
      // in managed-opencode resolves as soon as OpenCode is actually serving, so
      // a healthy boot never waits the full budget.
      opencodeStartupTimeoutMs: process.platform === "win32" ? 180_000 : 120_000,
    });
    inProcessServer = handle;
    pendingServerCleanup = null;
    assertOwner();
    setContextUsagePersistence(handle.contextUsagePersistence);
    // 留住 in-process 句柄：外置组件下载完成后要就地改 config.officeConverterBin，
    // 避免重启 server（server 侧 officePdfConverterFor 每次请求读 config，见 apps/server/src/server.ts）。
    openworkServerState.inProcessHandle = handle;
    openworkServerState.managedOpencodeExecution = handle.managedOpencodeExecution ?? null;

    const boundPort = handle.port;
    const baseUrl = handle.url;

    openworkServerState.inProcess = true;
    openworkServerState.remoteAccessEnabled = options.remoteAccessEnabled;
    openworkServerState.host = host;
    openworkServerState.port = boundPort;
    openworkServerState.baseUrl = baseUrl;
    openworkServerState.clientToken = tokens.clientToken;
    openworkServerState.hostToken = tokens.hostToken;

    const connectUrls = options.remoteAccessEnabled ? buildConnectUrls(boundPort) : { connectUrl: null, mdnsUrl: null, lanUrl: null };
    openworkServerState.connectUrl = connectUrls.connectUrl;
    openworkServerState.mdnsUrl = connectUrls.mdnsUrl;
    openworkServerState.lanUrl = connectUrls.lanUrl;

    // No health check needed -- startServer() resolves only after the listener is bound.
    let workspaceList = null;
    let ownerToken = tokens.ownerToken?.trim() || null;
    if (ownerToken) {
      try {
        workspaceList = await fetchJson(`${baseUrl}/workspaces`, {
          headers: { Authorization: `Bearer ${ownerToken}` },
        }, 5000);
      } catch {
        ownerToken = null;
      }
    }
    ownerToken ||= await issueOwnerToken(baseUrl, tokens.hostToken);
    openworkServerState.ownerToken = ownerToken;
    if (ownerToken) {
      await persistWorkspaceOwnerToken(activeWorkspace, ownerToken);
    }
    if (ownerToken) {
      try {
        const list = workspaceList ?? await fetchJson(`${baseUrl}/workspaces`, {
          headers: { Authorization: `Bearer ${ownerToken}` },
        }, 5000);
        const first = Array.isArray(list?.items) ? list.items[0] : undefined;
        const opencode = first?.opencode;
        if (opencode?.baseUrl) {
          engineState.runtime = DIRECT_RUNTIME;
          engineState.projectDir = opencode.directory ?? activeWorkspace ?? null;
          engineState.hostname = new URL(opencode.baseUrl).hostname;
          engineState.port = Number(new URL(opencode.baseUrl).port) || null;
          engineState.baseUrl = opencode.baseUrl;
          engineState.opencodeUsername = opencode.username ?? null;
          engineState.opencodePassword = opencode.password ?? null;
          engineState.execution = handle.managedOpencodeExecution ?? null;
          engineState.child = null;
          engineState.childExited = false;
        }
      } catch (error) {
        appendOutput(openworkServerState, "lastStderr", `OpenWork server workspace probe: ${error instanceof Error ? error.message : String(error)}\n`);
      }
    }
    if (!portSelection.preferredPort || boundPort === portSelection.preferredPort) {
      await persistPreferredOpenworkPort(activeWorkspace, boundPort);
    }
    assertOwner();
    serverAvailable = true;
    serverConnectionRevision += 1;
    publishRuntime();
    const snapshot = snapshotOpenworkServerState(openworkServerState);
    // openwork server 就绪的单一信号（消费方 main.mjs 的 onOpenworkServerReady →
    // remote control 启动）：引擎预热、无本地工作区的 server 启动
    //（openworkServerRestart）、引擎重启、换工作区都经 startOpenworkServer，
    // 不再依赖某一条 boot 路径。回调由消费方保证不抛、不阻塞。
    try {
      onOpenworkServerReady?.(snapshot);
    } catch (error) {
      console.warn(
        "[runtime] onOpenworkServerReady hook failed",
        error instanceof Error ? error.message : String(error),
      );
    }
    return snapshot;
  }

  async function startDirectRuntime(projectDir, options = {}) {
    const opencodeBinary = resolveOpencodeBinary(options.opencodeBinPath);
    if (!opencodeBinary?.path) {
      throw new Error("Failed to locate opencode.");
    }

    const port = await findFreePort("127.0.0.1");
    const [username, password] = generateManagedCredentials();
    // direct runtime 与 managed server 使用同一动态 provider 文件；显式 host
    // MOBILE_CODER_CONFIG/CONTENT 仍由 helper 保持原有优先级。
    const managedConfigEnv = await prepareFallbackManagedOpencodeEnv(projectDir);
    const env = await buildChildEnv({
      MOBILE_CODER_SERVER_USERNAME: username,
      MOBILE_CODER_SERVER_PASSWORD: password,
      ...managedConfigEnv,
    });

    const args = ["serve", "--hostname", "127.0.0.1", "--port", String(port), "--cors", "*"];
    // MOBILE_CODER_CONFIG_CONTENT 内含模型 apiKey,而 redactedExecutionSnapshot 仅按 env
    // 名脱敏(CONTENT 不匹配 SECRET_ENV_PATTERN),故不写入诊断快照,避免密钥明文外泄。
    engineState.execution = redactedExecutionSnapshot(opencodeBinary.path, args, projectDir, {
      MOBILE_CODER_SERVER_USERNAME: username,
      MOBILE_CODER_SERVER_PASSWORD: password,
      ...(managedConfigEnv.MOBILE_CODER_CONFIG
        ? { MOBILE_CODER_CONFIG: managedConfigEnv.MOBILE_CODER_CONFIG }
        : {}),
    });

    spawnManagedChild(
      engineState,
      opencodeBinary.path,
      args,
      {
        cwd: projectDir,
        env,
      },
    );

    engineState.runtime = DIRECT_RUNTIME;
    engineState.projectDir = projectDir;
    engineState.hostname = "127.0.0.1";
    engineState.port = port;
    engineState.baseUrl = `http://127.0.0.1:${port}`;
    engineState.opencodeUsername = username;
    engineState.opencodePassword = password;
    engineState.opencodeBinPath = opencodeBinary.path;
    engineState.opencodeBinSource = opencodeBinary.source;

    await waitForHttpOk(`${engineState.baseUrl}/health`, 10_000).catch(() => undefined);
    return snapshotEngineState(engineState);
  }

  async function stopAllRuntimeChildren() {
    serverAvailable = false;
    engineAvailability = "down";
    publishRuntime();
    setContextUsagePersistence(null);
    const failures = [];
    const attempt = async (operation) => {
      try { await operation(); } catch (error) { failures.push(error); }
    };
    await attempt(async () => {
      if (!pendingServerCleanup) return;
      await pendingServerCleanup();
      pendingServerCleanup = null;
    });
    await attempt(async () => {
      if (!inProcessServer) return;
      await inProcessServer.stop();
      inProcessServer = null;
    });
    await attempt(() => stopChild(openworkServerState));
    await attempt(() => stopChild(engineState));
    if (failures.length) throw new AggregateError(failures, "运行资源清理未完成");

    Object.assign(engineState, createEngineState());
    Object.assign(openworkServerState, createOpenworkServerState());
  }

  async function prepareFreshRuntime() {
    lifecycle.transition("cleanup-begin");
    try {
      await stopAllRuntimeChildren();
      await cleanupPackagedSidecars();
    } catch (error) {
      // 中途抛错不再滞留 cleaning:迁 error,后续经 cleanup-begin(已登记)重试。
      lifecycle.transition("cleanup-failed");
      throw error;
    }
    lifecycle.transition("cleanup-done");
  }

  async function ensureOpenwork(options) {
    let openworkServer;
    try {
      openworkServer = await startOpenworkServer({
        workspacePaths: options.workspacePaths,
        opencodeBaseUrl: engineState.baseUrl,
        opencodeUsername: engineState.opencodeUsername,
        opencodePassword: engineState.opencodePassword,
        remoteAccessEnabled: options.remoteAccessEnabled,
        manageOpencode: options.manageOpencode === true,
        opencodeBinPath: options.opencodeBinPath,
      });
    } catch (error) {
      appendOutput(engineState, "lastStderr", `OpenWork server: ${error instanceof Error ? error.message : String(error)}\n`);
      throw error;
    }

    assertOpenworkServerReady(openworkServer);
  }

  async function engineStart(projectDir, options = {}) {
    const safeProjectDir = String(projectDir ?? "").trim();
    if (!safeProjectDir) {
      throw new Error("projectDir is required");
    }

    // 同身份已有受管服务时，普通 ensure 只有复用资格，不得暗中杀掉仍在运行的任务。
    // 新目录的沙箱候选根仍按既有规则等明确重启生效，普通实例准备保留审批回退。
    if (options.force !== true && identityMatches(runtimeOwner) && serverAvailable
      && inProcessServer?.hasManagedEngine) {
      try {
        if (engineAvailability !== "ready") {
          throw new RuntimeRetainedError("runtime_recovering", "服务正在恢复，请稍后重试；需要时可手动重启");
        }
        const requestedBinary = resolveOpencodeBinary(options.opencodeBinPath);
        const compatible = openworkServerState.remoteAccessEnabled === (options.openworkRemoteAccess === true)
          && requestedBinary.path === openworkServerState.managedOpencodeBinPath
          && await inProcessServer.canReuseManagedEngine(safeProjectDir);
        if (!compatible) {
          throw new RuntimeRetainedError("runtime_restart_required", "当前服务仍在运行，此工作区配置需要手动重启后生效");
        }
        await ensureValidOwnerToken(openworkServerState.baseUrl);
        return snapshotEngineState(engineState);
      } catch (error) {
        // 既有服务上的校验失败也不是冷启动失败，不能触发另一目录的候选回退。
        if (error && typeof error === "object") error.runtimeRetained = true;
        throw error;
      }
    }

    try {
      await mkdir(safeProjectDir, { recursive: true });
      await ensureOpencodeConfig(safeProjectDir);
    } catch (error) {
      throw createEngineWorkspaceUnreachableError(safeProjectDir, error);
    }
    await prepareFreshRuntime();

    const workspacePaths = [safeProjectDir, ...((options.workspacePaths ?? []).filter(Boolean))].filter(
      (value, index, list) => list.indexOf(value) === index,
    );
    const runtime = DIRECT_RUNTIME;

    try {
      lifecycle.transition("start-begin");
      engineState.runtime = runtime;
      engineState.projectDir = safeProjectDir;
      engineState.child = null;
      engineState.childExited = true;

      await ensureOpenwork({
        projectDir: safeProjectDir,
        workspacePaths,
        remoteAccessEnabled: options.openworkRemoteAccess === true,
        manageOpencode: true,
        opencodeBinPath: options.opencodeBinPath,
      });

      lifecycle.transition("start-succeeded");
      return snapshotEngineState(engineState);
    } catch (error) {
      lifecycle.transition("start-failed");
      throw error;
    }
  }

  function ensureRuntime(projectDir, options) {
    return enqueueRuntime("ensure", async (identity) => {
      await engineStart(projectDir, options);
      assertCurrent(identity);
    }, JSON.stringify([projectDir, options]), snapshot);
  }

  async function engineStop() {
    lifecycle.transition("stop-begin");
    try {
      await stopAllRuntimeChildren();
    } catch (error) {
      // 中途抛错不再滞留 stopping:迁 error(传播方式不变,调用方仍收到 rejection)。
      lifecycle.transition("stop-failed");
      throw error;
    }
    lifecycle.transition("stop-done");
    return snapshotEngineState(engineState);
  }

  function markEngineRestarting() {
    if (engineAvailability !== "restarting") {
      engineAvailability = "restarting";
      engineConnectionRevision += 1;
      publishRuntime();
    }
  }

  async function engineRestart(options = {}) {
    if (inProcessServer?.restartEngine) {
      markEngineRestarting();
      await inProcessServer.restartEngine();
      return snapshotEngineState(engineState);
    }
    const projectDir = engineState.projectDir;
    if (!projectDir) {
      throw new Error("OpenCode is not configured for a local workspace");
    }
    return engineStart(projectDir, {
      force: true,
      runtime: engineState.runtime,
      workspacePaths: [projectDir],
      openworkRemoteAccess: options.openworkRemoteAccess,
    });
  }

  async function engineInfo() {
    return { ...snapshot().engine, lifecycleState: lifecycle.state };
  }

  async function runtimeStatus() { return snapshot(); }

  async function openworkServerInfo() {
    const state = snapshot();
    return { ...state.openworkServer, identity: state.identity, snapshotVersion: state.snapshotVersion,
      serverInstanceId, engineInstanceId, serverConnectionRevision, engineConnectionRevision, engineAvailability };
  }

  /**
   * 外置组件刚装好后调用：重新解析 soffice 并原地更新 server 的 config.officeConverterBin。
   *
   * 为什么不重启 server：server 侧 officePdfConverterFor() 每次请求都读
   * config.officeConverterBin（apps/server/src/server.ts），而 in-process 模式下 config 就是
   * 这个活对象，改完下一个请求即生效 —— 用户点完下载就能直接预览，不用重启 app / server。
   * 只有在没有 in-process 句柄（例如进程外 server）时才需要调用方退回重启路径。
   *
   * @returns {Promise<{ updated: boolean, bin: string | null, source?: string, reason?: string }>}
   */
  async function refreshOfficeConverter() {
    const handle = openworkServerState.inProcessHandle;
    const officeConverter = await resolveOfficeConverter({ refresh: true });
    const bin = officeConverter.bin ?? null;
    if (!handle?.config) {
      return { updated: false, bin, source: officeConverter.source, reason: "no-in-process-server" };
    }
    handle.config.officeConverterBin = bin;
    return { updated: true, bin, source: officeConverter.source };
  }

  async function openworkServerRestart(options = {}) {
    // 换号后旧引擎目录、端口与 token 缓存都不能为新账号播种工作区。
    const entries = await readServerWorkspaceEntries();
    const workspacePaths = (entries ?? [])
      .filter((entry) => entry.workspaceType === "local" && entry.path)
      .map((entry) => entry.path);
    const shouldManageOpencode = Boolean(
      openworkServerState.managedOpencodeBinPath || engineState.opencodeBinPath || !engineState.baseUrl,
    );
    return startOpenworkServer({
      workspacePaths,
      opencodeBaseUrl: shouldManageOpencode ? null : engineState.baseUrl,
      opencodeUsername: shouldManageOpencode ? null : engineState.opencodeUsername,
      opencodePassword: shouldManageOpencode ? null : engineState.opencodePassword,
      remoteAccessEnabled: options.remoteAccessEnabled === true,
      manageOpencode: shouldManageOpencode,
      opencodeBinPath: engineState.opencodeBinPath ?? openworkServerState.managedOpencodeBinPath,
    }).catch((error) => {
      throw tagMobileWorkRuntimeError(error);
    });
  }

  async function sandboxDoctor() {
    const candidates = resolveDockerCandidates();
    const debug = {
      candidates,
      selectedBin: null,
      versionCommand: null,
      infoCommand: null,
    };

    let version;
    try {
      version = runDockerCommandDetailed(["--version"], 2000);
    } catch (error) {
      return {
        installed: false,
        daemonRunning: false,
        permissionOk: false,
        ready: false,
        clientVersion: null,
        serverVersion: null,
        error: error instanceof Error ? error.message : String(error),
        debug,
      };
    }

    debug.selectedBin = version.program;
    debug.versionCommand = {
      status: version.status,
      stdout: truncateOutput(version.stdout, 1200),
      stderr: truncateOutput(version.stderr, 1200),
    };

    const clientVersion = parseDockerClientVersion(version.stdout);
    if (version.status !== 0) {
      return {
        installed: false,
        daemonRunning: false,
        permissionOk: false,
        ready: false,
        clientVersion: null,
        serverVersion: null,
        error: `docker --version failed (status ${version.status}): ${version.stderr.trim()}`,
        debug,
      };
    }

    let info;
    try {
      info = runDockerCommandDetailed(["info"], 8000);
    } catch (error) {
      return {
        installed: true,
        daemonRunning: false,
        permissionOk: false,
        ready: false,
        clientVersion,
        serverVersion: null,
        error: error instanceof Error ? error.message : String(error),
        debug,
      };
    }

    debug.infoCommand = {
      status: info.status,
      stdout: truncateOutput(info.stdout, 1200),
      stderr: truncateOutput(info.stderr, 1200),
    };

    if (info.status === 0) {
      return {
        installed: true,
        daemonRunning: true,
        permissionOk: true,
        ready: true,
        clientVersion,
        serverVersion: parseDockerServerVersion(info.stdout),
        error: null,
        debug,
      };
    }

    const combined = `${info.stdout.trim()}\n${info.stderr.trim()}`.trim().toLowerCase();
    const permissionOk = !combined.includes("permission denied") && !combined.includes("access is denied");
    const daemonRunning = !combined.includes("cannot connect to the docker daemon") && !combined.includes("is the docker daemon running") && !combined.includes("connection refused") && !combined.includes("no such file or directory");

    return {
      installed: true,
      daemonRunning,
      permissionOk,
      ready: false,
      clientVersion,
      serverVersion: null,
      error: `${info.stdout.trim()}\n${info.stderr.trim()}`.trim() || `docker info failed (status ${info.status})`,
      debug,
    };
  }

  async function sandboxStop(containerName) {
    const name = String(containerName ?? "").trim();
    if (!name) {
      throw new Error("containerName is required");
    }
    if (!name.startsWith("openwork-")) {
      throw new Error("Refusing to stop container: expected name starting with 'openwork-'");
    }
    if (!/^[A-Za-z0-9_.-]+$/.test(name)) {
      throw new Error("containerName contains invalid characters");
    }
    const result = runDockerCommandDetailed(["stop", name], 15_000);
    return {
      ok: result.status === 0,
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
    };
  }

  async function sandboxCleanupOpenworkContainers() {
    const candidates = await listOpenworkManagedContainers().catch((error) => {
      throw error;
    });
    const removed = [];
    const errors = [];

    for (const name of candidates) {
      try {
        const result = runDockerCommandDetailed(["rm", "-f", name], 20_000);
        if (result.status === 0) {
          removed.push(name);
        } else {
          errors.push(`${name}: exit ${result.status}: ${(result.stdout + "\n" + result.stderr).trim()}`);
        }
      } catch (error) {
        errors.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    return { candidates, removed, errors };
  }

  return {
    engineStart: (projectDir, options) => ensureRuntime(projectDir, options).then((state) => state.engine),
    ensureRuntime,
    ensureService: () => enqueueRuntime("ensure-service", async () => {
      if (serverAvailable && identityMatches(runtimeOwner)) return openworkServerInfo();
      return openworkServerRestart({ remoteAccessEnabled: openworkServerState.remoteAccessEnabled });
    }, "ensure-service"),
    revokeIdentity: revokeRuntime,
    engineStop: () => enqueueRuntime("stop", () => engineStop()),
    engineRestart: (options) => {
      const instanceId = serverInstanceId;
      return enqueueRuntime("restart-engine", () => {
        if (serverInstanceId !== instanceId) throw new ExecutionIdentityStaleError();
        return engineRestart(options);
      }, JSON.stringify(["restart-engine", instanceId]));
    },
    prepareFreshRuntime: () => withRuntimeLifecycle(() => prepareFreshRuntime()),
    // quit 链 dispose:接入引擎生命周期(quit 不再停留 healthy)。失败只告警
    // 不阻断退出(沿用 disposeRuntimeBeforeQuit 的 .catch 容错语义),仍落
    // stop-done —— 进程随即退出,停止流程视为收口。
    dispose: () => {
      quitting = true;
      creationController?.abort(new Error("应用正在退出"));
      return withRuntimeLifecycle(async () => {
      lifecycle.transition("stop-begin");
      try {
        await stopAllRuntimeChildren();
      } catch (error) {
        console.warn(
          "[runtime] dispose during quit failed; continuing shutdown",
          error instanceof Error ? error.message : String(error),
        );
      }
      lifecycle.transition("stop-done");
      });
    },
    runtimeStatus,
    engineInfo,
    engineDoctor,
    openworkServerInfo,
    openworkServerRestart: (options) => enqueueRuntime("restart-server", () => openworkServerRestart(options), JSON.stringify(["restart-server", options])),
    refreshOfficeConverter: () => enqueueRuntime("refresh-office-converter", () => refreshOfficeConverter()),
    sandboxDoctor,
    sandboxStop,
    sandboxCleanupOpenworkContainers,
    // Generic sidecar helpers used across MobileWork main-process modules:
    // bundled binary resolution (finds sidecars on PATH) and the merged
    // child-process env (layers .env.demo.local).
    resolveBinary,
    resolveBinaryInfo,
    managedMyExpertsDir,
    getTrustedMobileworkContext,
    buildChildEnv,
    prepareRuntimePaths,
    // 运行时真实登记的本地工作空间路径（server.json + server-state + token store）。
    // 桌面端 openwork-workspaces.json 几乎恒空（工作空间走 server API 创建，不写它），
    // 专家源包同步/安装的登记校验必须以此为准。server API 会先原子写入 server.json
    // 再返回新工作空间，因此这里每次读取它，确保不重启应用也能立即识别新登记路径。
    // 注意：state/token 的键是折叠小写的登记键，并入只为「是否已登记」的比较；
    // 要拿可当文件路径用的工作区路径，用 listRegisteredLocalWorkspacePaths。
    listKnownWorkspacePaths: async () => {
      const paths = new Set();
      try {
        const config = await readJsonFile(resolveOpenworkServerConfigPath(process.env), null);
        if (config && typeof config === "object" && !Array.isArray(config) && Array.isArray(config.workspaces)) {
          for (const workspace of config.workspaces) {
            if (!workspace || typeof workspace !== "object" || Array.isArray(workspace)) continue;
            if (workspace.workspaceType !== undefined && workspace.workspaceType !== "local") continue;
            const workspacePath = typeof workspace.path === "string" ? workspace.path.trim() : "";
            if (workspacePath) paths.add(workspacePath);
          }
        }
      } catch {
        // 权威配置缺失或损坏时 fail-closed，不把 authorizedRoots 等更宽范围当作工作空间。
      }
      try {
        const state = await loadPortState();
        for (const key of Object.keys(state?.workspacePorts ?? {})) {
          if (key) paths.add(key);
        }
      } catch {
        // server-state 读失败时静默——调用方会与桌面登记表合并兜底。
      }
      try {
        const store = await loadTokenStore();
        for (const key of Object.keys(store?.workspaces ?? {})) {
          if (key) paths.add(key);
        }
      } catch {
        // token store 读失败同样静默。
      }
      return [...paths];
    },
  };
}
