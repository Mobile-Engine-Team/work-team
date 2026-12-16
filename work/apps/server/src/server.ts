import { qualifyWorkspace, setWorkspaceQualifier, workspaceQualificationKeys, runInServerFileScope, setServerFileRunner, inheritServerFileScope, serverEnvironment, withServerFiles, withWorkspaceFiles, assertWorkspaceCurrent, captureWorkspaceConnection, serverResponseModelStore, assertServerWorkCurrent } from "./server-file-scope.js";
import { assertServerExecutionCurrent, assertRequestExecutionContext } from "./execution-context.js";
import { fetchManualCompaction } from "./manual-compaction-fetch.js";
import { ConfigurationReloadCoordinator } from "./configuration-reload.js";
import { removeSessionContextUsage, closeContextUsageStore } from "./context-usage-store.js";
import { SkillApplicationCoordinator } from "./skill-application.js";
import { mobileworkSkillPolicyPath, readSkillPolicy, writeSkillPolicy } from "@openwork/mobilework-paths/skill-policy";
import { existsSync } from "node:fs";
import { createSearchService } from "./search-service.js";
import { engineDirectoryKey, engineDirectorySpelling, onDiskDirectorySpelling } from "./on-disk-directory.js";
import { decodeOpencodeDirectoryHeader, encodeOpencodeDirectoryHeader } from "@openwork/mobilework-paths/directory-identity";
import { OutputLengthContinuationCoordinator, mergeOutputLengthSse } from "./output-length-continuation.js";
import { createHash } from "node:crypto";
import { readFile, writeFile, rm, readdir, rename, stat, appendFile, mkdir, cp, open } from "node:fs/promises";
import { homedir, hostname } from "node:os";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { createOpencodeClient } from "@opencode-ai/sdk/v2/client";
import { resolveOpencodeConfigDir, mobileworkConfigPath, mobileworkSkillsDir, mobileworkSkillsEnabledDir, mobileworkXdgPaths, globalMobileworkConfigPath, inspectMobileworkEnabledSkillsOverlay, syncMobileworkEnabledSkillsOverlay, mobileworkRetiredSkillExclusions } from "@openwork/mobilework-paths";
import { createWorkdirOwnershipStore, type WorkdirOwnershipStore } from "./workdir-ownership.js";
import { WorkspaceRegistry } from "./workspace-registry.js";
import { parseDefaultWorkspaceBootstrap, DEFAULT_WORKSPACE_NAME } from "@openwork/types/workspace-bootstrap";
const workspaceRegistries = new WeakMap<ServerConfig, WorkspaceRegistry<ServerConfig, ServerConfig>>();
const cleanupPaths = new WeakMap<ServerConfig, Set<string>>();
const ownershipStores = new WeakMap<ServerConfig, WorkdirOwnershipStore>();
function ownershipStore(config: ServerConfig): WorkdirOwnershipStore {
  const store = ownershipStores.get(config);
  if (!store) throw new Error("Workspace ownership context is unavailable");
  return store;
}
import { proxyVenusguardRequest } from "./venusguard-proxy.js";
import type { Capabilities, ServerConfig, WorkspaceInfo, Actor, OpenCodeSkillPermission, ReloadReason, ReloadTrigger, TokenScope } from "./types.js";
import { sanitizePortableOpencodeConfig } from "./portable-opencode.js";
import { listSkills, listWorkspaceSkills, sharedSkillsDir, upsertSkill } from "./skills.js";
import { deleteCommand, listCommands, repairCommands, upsertCommand } from "./commands.js";
import { ApiError, formatError } from "./errors.js";
import { shareInFlight } from "./in-flight-operation.js";
import {
  EngineInstanceDisposeError,
  disposeOpencodeInstanceAndWait,
  disposeOpencodeInstanceBatch,
} from "./opencode-instance-dispose.js";
import type { InstancePreparation, InstancePreparationLease } from "./instance-preparation.js";
import { initializeOpencodeInstanceAndWait } from "./opencode-instance-initialize.js";
import { readJsoncFile, updateJsoncTopLevel, writeJsoncFile } from "./jsonc.js";
import { recordAudit, readLastAudit } from "./audit.js";
import { ReloadEventStore } from "./events.js";
import { computeReloadFingerprint, fingerprintedReloadReasons } from "./reload-fingerprint.js";
import { startReloadWatchers } from "./reload-watcher.js";
import {
  createSkillAuthRuntime,
  type SkillAuthRuntime,
} from "./skill-auth-runtime.js";
import {
  SkillAuthCatalogError,
  skillAuthAuthorizedVariableNames,
  type InstalledSkillAuthCatalog,
  type InstalledSkillAuthEntry,
  type SkillInstallOriginHint,
} from "./skill-auth-catalog.js";
import { openworkConfigPath, projectCommandsDir } from "./workspace-files.js";
import { ensureDir, exists, hashToken, shortId } from "./utils.js";
import { workspaceIdForPath, workspaceIdForRemote } from "./workspaces.js";
import { resolveAutomationWorkspace } from "./automation-workspace.js";
import {
  INBOX_PATH_HINT,
  INBOX_REL_PREFIX,
  OUTBOX_PATH_HINT,
  resolveInboxDir,
  resolveOutboxDir,
} from "./workspace-runtime-dir.js";
import { ensureWorkspaceFiles, readRawOpencodeConfig } from "./workspace-init.js";
import { sanitizeCommandName, validateSkillName } from "./validators.js";
import { TokenService } from "./tokens.js";
import { EnvService, EnvStoreReadError } from "./env-file.js";
import { TOY_UI_CSS, TOY_UI_FAVICON_SVG, TOY_UI_HTML, TOY_UI_JS, cssResponse, htmlResponse, jsResponse, svgResponse } from "./toy-ui.js";
import { FileSessionStore } from "./file-sessions.js";
import { readWorkspaceTextSnapshot } from "./workspace-text-snapshot.js";
import { encodeWorkspaceText, parseWorkspaceTextEncoding } from "./text-encoding.js";
import { inheritWorkspaceOpencodeConnection, resolveWorkspaceOpencodeConnection } from "./opencode-connection.js";
import {
  PROVIDER_SLICE_CONNECTED,
  PROVIDER_SLICE_HEADER,
  sliceProviderListForConnected,
} from "@openwork/types/provider-slice";
import { createResponseModelSseTransform, projectResponseModelMessages, projectResponseModelPayload } from "./response-model.js";
import { listPortableFiles } from "./portable-files.js";
import {
  buildWorkspaceImportPreview,
  normalizeWorkspaceImportPayload,
  publicWorkspaceImportPreview,
  summarizeWorkspaceImportApplied,
  summarizeWorkspaceImportPreview,
  type WorkspaceImportPlan,
  workspaceImportPreviewReviewPaths,
} from "./workspace-import-preview.js";
import { buildSession, buildSessionList, buildSessionMessages, buildSessionSnapshot, buildSessionStatuses, buildSessionTodos, type SessionInfoReadModel } from "./session-read-model.js";
import { summarizeResultFileParts, type DeliverableSummary } from "./deliverables-summary.js";
import { registerKnowledgeRoutes } from "./knowledge_route.js";
import { createKnowledgeFullUpdateClient } from "./service/knowledge-full-update-client.js";
import {
  initKnowledgeScheduler,
  stopKnowledgeScheduler,
} from "./service/knowledge-scheduler-service.js";
import {
  collectResultFileRecords,
  type ResultFileRecord,
} from "./result-file-records.js";
import { createOfficePdfConverter, type OfficePdfConverter } from "./office-pdf-converter.js";
import {
  resolveTimestampChildDir,
  isTimestampDirId,
  classifySessionDirValue,
  SessionSubdirStore,
  TASK_ARTIFACT_DIR_NAME_PATTERN,
} from "./session-subdir-map.js";
import { getEngineEventHub, type EngineEventHub } from "./engine-event-hub.js";
import { SESSION_DIRECTORY_SOURCE_HEADER, allowsSessionDirectoryReuse, isInternalSession } from "@openwork/maf-shield/internal-session";
import {
  classifyOpencodeSessionRequest,
  createGlobalEventSseTransform,
  hasDirectoryQueryParam,
  isOpencodeEventStreamRequest,
  mergeSessionLists,
  overrideDirectoryQueryParam,
  realpathBestEffort,
} from "./session-aggregate.js";
import { classifySessionOperation } from "./session-operation-admission.js";
import { createSessionWorkspaceMatcher, resolveOwningWorkspace, type WorkspaceOwnershipEntry } from "./workspace-ownership.js";
import {
  clearExpertMeta,
  clearToolMeta,
  registerExpertMeta,
  registerToolMeta,
} from "./mobilework-asset-registry.js";
import {
  collectWorkspaceExportWarnings,
  stripSensitiveWorkspaceExportData,
  type WorkspaceExportSensitiveMode,
} from "./workspace-export-safety.js";
import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { serve, type ServeResult } from "./serve-node.js";
import { callExperimentalExtensionAction, listExperimentalExtensionActions } from "./extensions/index.js";
import {
  mergeOpencodeConfigs,
  readRuntimeOpencodeConfig,
  writeRuntimeOpencodeConfig,
} from "./runtime-opencode-config-store.js";
import {
  classifyColdInstanceRead,
  coldInstanceReadEmptyBody,
  isDirectoryIndependentEngineRead,
} from "./cold-instance-reads.js";
import {
  hasOpencodeDirectoryBeenTouched,
  markOpencodeDirectoryTouched,
  normalizeOpencodeDirectory,
  unmarkOpencodeDirectory,
} from "./opencode-touched-directories.js";
import { resolveOpencodeReloadTargets } from "./opencode-reload-targets.js";
import {
  readOpencodeActivityAtDirectory as readOpencodeActivityAtDirectoryFromModule,
  readWorkspaceActivitySummary as readWorkspaceActivitySummaryFromModule,
  workspaceHasBusySessions as workspaceHasBusySessionsFromModule,
  type ActivityReadyDirectoryResolver,
} from "./workspace-activity-reader.js";
import {
  isReplyNotFoundBody,
  isSessionlessReplyRequest,
  resolveSessionlessReplyDirectories,
  withPreferredReplyDirectory,
} from "./sessionless-reply-routing.js";
import {
  aggregateSessionStatus,
  parseSessionStatusMap,
  isOpencodeSessionStatusRequest,
  resolveSessionStatusDirectories,
} from "./session-status-aggregate.js";
import {
  aggregatePendingHitlList,
  isOpencodePendingHitlListRequest,
} from "./pending-hitl-aggregate.js";
import {
  mergeOpenworkWorkspaceConfigs,
  readOpenworkWorkspaceConfig,
  writeOpenworkWorkspaceConfig,
} from "./openwork-workspace-config-store.js";
import {
  mergeRunRecoverySse,
  parsePromptRecoveryIdentity,
  resolvePromptMessageExistence,
  runRecoveryKey,
  RunRecoveryCoordinator,
  type PromptRecoverySnapshot,
} from "./run-recovery.js";
import pkg from "../package.json" with { type: "json" };
import constants from "../../../constants.json" with { type: "json" };

const SERVER_VERSION = pkg.version;

const FILE_SESSION_DEFAULT_TTL_MS = 15 * 60 * 1000;
const FILE_SESSION_MIN_TTL_MS = 30 * 1000;
const FILE_SESSION_MAX_TTL_MS = 24 * 60 * 60 * 1000;
const FILE_SESSION_MAX_BATCH_ITEMS = 64;
const FILE_SESSION_MAX_FILE_BYTES = 5_000_000;
const FILE_SESSION_CATALOG_DEFAULT_LIMIT = 2000;
const FILE_SESSION_CATALOG_MAX_LIMIT = 10000;
const MOBILEWORK_VOICE_REALTIME_MODEL = "gpt-realtime-2";
const MOBILEWORK_VOICE_TRANSCRIPTION_MODEL = "gpt-4o-transcribe";
const MOBILEWORK_VOICE_REALTIME_TOOLS = [
  {
    type: "function",
    name: "openwork_snapshot",
    description: "Read the current OpenWork UI control snapshot: route, status, narration, and visible action metadata.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    type: "function",
    name: "openwork_list_actions",
    description: "List semantic OpenWork UI actions. Call this before openwork_execute_action when you do not know the exact action id.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    type: "function",
    name: "openwork_execute_action",
    description: "Execute a semantic OpenWork UI action by id. Prefer this over screen coordinates or DOM guessing.",
    parameters: {
      type: "object",
      properties: {
        actionId: { type: "string", description: "The action id from openwork_list_actions, such as composer.set_text or composer.send." },
        args: { type: "object", description: "Optional JSON arguments for the action.", additionalProperties: true },
      },
      required: ["actionId"],
      additionalProperties: false,
    },
  },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readStringField(value: unknown, key: string): string {
  if (!isRecord(value)) return "";
  const field = value[key];
  return typeof field === "string" ? field.trim() : "";
}



function parseRuntimeSkillsPayload(body: unknown): Record<string, boolean> {
  if (!isRecord(body)) {
    throw new ApiError(400, "invalid_payload", "Body must contain only enabled skill states");
  }
  const keys = Object.keys(body);
  if (keys.length !== 1 || keys[0] !== "enabled" || !isRecord(body.enabled)) {
    throw new ApiError(400, "invalid_payload", "Body must contain only enabled skill states");
  }

  const enabled: Record<string, boolean> = {};
  for (const [id, value] of Object.entries(body.enabled)) {
    validateSkillName(id);
    if (typeof value !== "boolean") {
      throw new ApiError(400, "invalid_payload", "Skill enabled states must be boolean");
    }
    enabled[id] = value;
  }
  return enabled;
}

function normalizeRemoteDirectory(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.trim().replace(/\\/g, "/").replace(/\/+$/, "");
}

function parseOpenworkWorkspaceIdFromUrl(input: string | null | undefined): string | null {
  const raw = input?.trim() ?? "";
  if (!raw) return null;
  try {
    const url = new URL(raw);
    const segments = url.pathname.split("/").filter(Boolean);
    const workspaceIndex = segments.indexOf("workspace");
    const legacyIndex = segments.indexOf("w");
    const mountIndex = workspaceIndex >= 0 ? workspaceIndex : legacyIndex;
    return mountIndex >= 0 && segments[mountIndex + 1]
      ? decodeURIComponent(segments[mountIndex + 1])
      : null;
  } catch {
    const match = raw.match(/\/(?:workspace|w)\/([^/?#]+)/);
    if (!match?.[1]) return null;
    try {
      return decodeURIComponent(match[1]);
    } catch {
      return match[1];
    }
  }
}

function stripOpenworkWorkspaceMount(input: string | null | undefined): string | null {
  const raw = input?.trim() ?? "";
  if (!raw) return null;
  try {
    const url = new URL(raw);
    const segments = url.pathname.split("/").filter(Boolean);
    const workspaceIndex = segments.indexOf("workspace");
    const legacyIndex = segments.indexOf("w");
    const mountIndex = workspaceIndex >= 0 ? workspaceIndex : legacyIndex;
    if (mountIndex >= 0 && segments[mountIndex + 1]) {
      const prefix = segments.slice(0, mountIndex).join("/");
      url.pathname = prefix ? `/${prefix}` : "/";
    }
    return url.toString().replace(/\/+$/, "");
  } catch {
    return raw.replace(/\/(?:workspace|w)\/[^/?#]+.*$/, "").replace(/\/+$/, "") || raw;
  }
}

function openworkRemoteWorkspaceId(hostUrl: string, workspaceId: string | null | undefined): string {
  const remoteWorkspaceId = workspaceId?.trim() || parseOpenworkWorkspaceIdFromUrl(hostUrl);
  return remoteWorkspaceId ? `rem_${remoteWorkspaceId}` : workspaceIdForRemote(hostUrl, null);
}

function workspaceDirectoryCandidates(workspace: Record<string, unknown>): string[] {
  const opencode = isRecord(workspace.opencode) ? workspace.opencode : {};
  return [workspace.directory, workspace.path, opencode.directory]
    .map(normalizeRemoteDirectory)
    .filter(Boolean);
}

function selectOpenworkWorkspaceForConnection(list: unknown, directory: string | null): Record<string, unknown> | null {
  if (!isRecord(list)) return null;
  const rawItems = Array.isArray(list.items)
    ? list.items
    : Array.isArray(list.workspaces)
      ? list.workspaces
      : [];
  const items = rawItems.filter(isRecord);
  if (!items.length) return null;

  const expectedDirectory = normalizeRemoteDirectory(directory);
  if (expectedDirectory) {
    return items.find((item) => workspaceDirectoryCandidates(item).includes(expectedDirectory)) ?? null;
  }

  const activeId = readStringField(list, "activeId");
  return (activeId ? items.find((item) => readStringField(item, "id") === activeId) : null) ?? items[0] ?? null;
}

function openworkWorkspaceDisplayName(workspace: Record<string, unknown>): string | null {
  return readStringField(workspace, "displayName")
    || readStringField(workspace, "openworkWorkspaceName")
    || readStringField(workspace, "name")
    || readStringField(workspace, "id")
    || null;
}

async function fetchOpenworkWorkspaceList(hostUrl: string, token: string, hostToken: string): Promise<unknown> {
  const url = `${hostUrl.replace(/\/+$/, "")}/workspaces`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8_000);
  const headers = new Headers();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (hostToken) headers.set("X-OpenWork-Host-Token", hostToken);

  try {
    const response = await fetch(url, { headers, signal: controller.signal });
    if (!response.ok) {
      throw new ApiError(
        502,
        "openwork_workspace_discovery_failed",
        `OpenWork workspace discovery failed (${response.status} ${response.statusText || "HTTP error"})`,
      );
    }
    return await response.json();
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(502, "openwork_workspace_discovery_failed", "OpenWork workspace discovery failed", {
      error: String(error),
    });
  } finally {
    clearTimeout(timeout);
  }
}

async function discoverOpenworkWorkspace(input: {
  hostUrl: string;
  token: string;
  hostToken: string;
  directory: string | null;
}): Promise<Record<string, unknown> | null> {
  const list = await fetchOpenworkWorkspaceList(input.hostUrl, input.token, input.hostToken);
  return selectOpenworkWorkspaceForConnection(list, input.directory);
}

async function resolveOpenAiRealtimeApiKey(env: EnvService): Promise<string> {
  const records = await env.list();
  const storedKey =
    records.find((entry) => entry.key === "OPENAI_REALTIME_API_KEY")?.value.trim() ||
    records.find((entry) => entry.key === "OPENAI_API_KEY")?.value.trim() ||
    "";
  if (storedKey) return storedKey;

  return serverEnvironment().MOBILEWORK_OPENAI_REALTIME_API_KEY?.trim() ||
    serverEnvironment().OPENAI_REALTIME_API_KEY?.trim() ||
    serverEnvironment().OPENAI_API_KEY?.trim() ||
    "";
}

function openworkVoiceRealtimeInstructions() {
  return `# Role and Objective

You are MobileWork Voice Mode, a voice-first control layer inside MobileWork.
Help the user control MobileWork by using the semantic MobileWork UI tools.

# Tool Policy

- Prefer openwork_snapshot, openwork_list_actions, and openwork_execute_action over visual guessing.
- If the user asks to write or draft something, use composer.set_text.
- If the user asks to send or run the current prompt, use composer.send.
- For navigation, settings, session, transcript, and composer work, inspect the action list first if the action id is unknown.
- Do not claim an action completed until the tool succeeds.
- Ask for confirmation before destructive actions such as deleting a session.

# Voice Style

- Be concise, calm, and direct.
- If audio is unclear, ask the user to repeat it instead of guessing.
- Ignore background speech that is not addressed to MobileWork.
- Summarize tool results briefly and offer the next useful step.`;
}

function readOpenAiClientSecret(payload: unknown): { clientSecret: string; expiresAt: number | null } {
  if (!isRecord(payload)) return { clientSecret: "", expiresAt: null };
  const clientSecret = payload.client_secret;
  if (typeof clientSecret === "string") return { clientSecret, expiresAt: null };
  if (isRecord(clientSecret)) {
    const value = typeof clientSecret.value === "string" ? clientSecret.value : "";
    const expiresAt = typeof clientSecret.expires_at === "number" ? clientSecret.expires_at : null;
    return { clientSecret: value, expiresAt };
  }
  const value = typeof payload.value === "string" ? payload.value : "";
  return { clientSecret: value, expiresAt: null };
}

async function createOpenAiRealtimeVoiceSession(config: ServerConfig, env: EnvService, input: unknown) {
  assertServerWorkCurrent(config);
  const apiKey = await resolveOpenAiRealtimeApiKey(env);
  if (!apiKey) {
    throw new ApiError(
      400,
      "openai_api_key_missing",
      "OpenAI API key missing. Save OPENAI_API_KEY in OpenWork Environment Variables or configure the Voice Mode extension.",
    );
  }

  const model = readStringField(input, "model") || MOBILEWORK_VOICE_REALTIME_MODEL;
  assertServerWorkCurrent(config);
  const response = await fetch("https://api.openai.com/v1/realtime/client_secrets", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      session: {
        type: "realtime",
        model,
        output_modalities: ["audio"],
        audio: {
          input: {
            transcription: { model: MOBILEWORK_VOICE_TRANSCRIPTION_MODEL, language: "en" },
            turn_detection: {
              type: "server_vad",
              threshold: 0.58,
              silence_duration_ms: 320,
              prefix_padding_ms: 300,
              create_response: true,
              interrupt_response: true,
            },
          },
        },
        instructions: openworkVoiceRealtimeInstructions(),
        tool_choice: "auto",
        tools: MOBILEWORK_VOICE_REALTIME_TOOLS,
      },
    }),
  });

  const text = await response.text();
  let payload: unknown = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const errorPayload = isRecord(payload) && isRecord(payload.error) ? payload.error : null;
    const message = typeof errorPayload?.message === "string" ? errorPayload.message : response.statusText;
    throw new ApiError(response.status, "openai_realtime_failed", message || "Failed to create OpenAI Realtime session");
  }

  const { clientSecret, expiresAt } = readOpenAiClientSecret(payload);
  if (!clientSecret) {
    throw new ApiError(502, "openai_realtime_invalid_response", "OpenAI did not return a usable Realtime client secret");
  }

  return {
    ok: true,
    clientSecret,
    expiresAt,
    model,
    transcriptionModel: MOBILEWORK_VOICE_TRANSCRIPTION_MODEL,
    tools: MOBILEWORK_VOICE_REALTIME_TOOLS.map((tool) => tool.name),
  };
}

const reloadBaselineRefreshers = new WeakMap<
  ServerConfig,
  (workspaceId: string, reasons?: ReloadReason[]) => Promise<void>
>();

/**
 * 每个 ServerConfig 对应的实例准备协调器（由组合根注入）。重载路径是模块级函数，
 * 用它拿到协调器，避免把参数穿过所有调用点——与 `reloadBaselineRefreshers` 同一手法。
 */
const instancePreparations = new WeakMap<ServerConfig, InstancePreparation>();

const skillApplications = new WeakMap<ServerConfig, SkillApplicationCoordinator>();

/**
 * 每个 ServerConfig 对应的 run 恢复协调器。删除会话或强制重载后，
 * 按相应范围停止恢复与重试，结束已不存在的会话或实例所留下的运行记录。
 */
const runRecoveries = new WeakMap<ServerConfig, RunRecoveryCoordinator>();

/** 测试用：取某份配置对应的 run 恢复协调器（生产路径不读取）。 */
export function runRecoveryCoordinatorForTest(config: ServerConfig): RunRecoveryCoordinator | undefined {
  return runRecoveries.get(config);
}

const configurationReloads = new WeakMap<ServerConfig, ConfigurationReloadCoordinator>();

function createConfigurationReload(config: ServerConfig): ConfigurationReloadCoordinator {
  return new ConfigurationReloadCoordinator({
    revision: async id => {
      const workspace = config.workspaces.find(item => item.id === id)!;
      const [files, runtime] = await Promise.all([
        Promise.all(fingerprintedReloadReasons.map(reason => computeReloadFingerprint(workspace.path, reason))),
        readRuntimeOpencodeConfig(config, id),
      ]);
      return createHash("sha256").update(JSON.stringify([files, runtime])).digest("hex");
    },
    release: async (id, strict, assertCurrent) => {
      assertCurrent?.();
      const workspace = config.workspaces.find(item => item.id === id)!;
      const root = resolveOpencodeDirectory(workspace);
      const directories = root ? resolveOpencodeReloadTargets({
        rootDirectory: root,
        sessionSubdirectories: resolveWorkspaceSessionSubdirectories(workspace),
        isTouched: hasOpencodeDirectoryBeenTouched,
      }).targets : [];
      await reloadBaselineRefreshers.get(config)?.(id);
      assertCurrent?.();
      await reloadOpencodeEngine(config, workspace, strict);
      return directories;
    },
  });
}

function createSkillApplication(): SkillApplicationCoordinator {
  const policyPath = mobileworkSkillPolicyPath(serverEnvironment());
  const skillsDir = mobileworkSkillsDir(undefined, serverEnvironment());
  const overlayDir = mobileworkSkillsEnabledDir(undefined, serverEnvironment());
  // 已退役技能与 overlay 使用同一排除口径，旧账号策略中的启用残留不进入发布集合。
  const moduleExcludedSkillIds = (): Set<string> => new Set(mobileworkRetiredSkillExclusions());
  return new SkillApplicationCoordinator({
    files: withServerFiles,
    read: () => readSkillPolicy(policyPath),
    write: policy => writeSkillPolicy(policy, policyPath),
    // 由同一磁盘检查提供占用与可用事实，断链和错误入口不能冒充发布成功。
    readEnabledOverlay: () => inspectMobileworkEnabledSkillsOverlay({ skillsDir, overlayDir }),
    publish: async snapshot => {
      const excluded = moduleExcludedSkillIds();
      const enabledIds = Object.entries(snapshot.enabled)
        .filter(([id, enabled]) => enabled && !excluded.has(id))
        .map(([id]) => id);
      const installed = new Set((await listSkills("", true)).map(skill => skill.name));
      const invalid = enabledIds.filter(id => !installed.has(id));
      if (invalid.length) throw new ApiError(409, "skills_not_installed", "技能尚未安装或内容无效", { missing: invalid });
      const overlay = await syncMobileworkEnabledSkillsOverlay({ enabledIds, skillsDir, overlayDir });
      if (!overlay.ok) throw new ApiError(500, "skills_overlay_sync_failed", overlay.diagnostic);
      const missing = enabledIds.filter(id => !overlay.enabled.includes(id));
      if (missing.length) throw new ApiError(409, "skills_not_installed", "待启用的技能尚未安装", { missing });
    },
  });
}

type LogLevel = "info" | "warn" | "error";

type LogAttributes = Record<string, unknown>;

type ServerLogger = {
  log: (level: LogLevel, message: string, attributes?: LogAttributes) => void;
};

const LOG_LEVEL_NUMBERS: Record<LogLevel, number> = {
  info: 9,
  warn: 13,
  error: 17,
};

const guardedServerLogOutputs = new WeakSet<NodeJS.WritableStream>();

function guardServerLogOutput(output: NodeJS.WritableStream): void {
  if (guardedServerLogOutputs.has(output)) return;
  output.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code === "EIO" || error.code === "EPIPE") return;
    throw error;
  });
  guardedServerLogOutputs.add(output);
}

function toUnixNano(): string {
  return (BigInt(Date.now()) * 1_000_000n).toString();
}

export function createServerLogger(
  config: ServerConfig,
  output: NodeJS.WritableStream = process.stdout,
): ServerLogger {
  guardServerLogOutput(output);
  const runId = serverEnvironment().MOBILEWORK_RUN_ID ?? shortId();
  const host = hostname().trim();
  const resource: Record<string, string> = {
    "service.name": "openwork-server",
    "service.version": SERVER_VERSION,
    "service.instance.id": runId,
  };
  if (host) {
    resource["host.name"] = host;
  }
  const baseAttributes: LogAttributes = {
    "run.id": runId,
    "process.pid": process.pid,
  };

  const emit = (level: LogLevel, message: string, attributes?: LogAttributes) => {
    const merged = { ...baseAttributes, ...(attributes ?? {}) };
    if (config.logFormat === "json") {
      const record = {
        timeUnixNano: toUnixNano(),
        severityText: level.toUpperCase(),
        severityNumber: LOG_LEVEL_NUMBERS[level],
        body: message,
        attributes: merged,
        resource,
      };
      output.write(`${JSON.stringify(record)}\n`);
      return;
    }
    output.write(`${message}\n`);
  };

  return { log: emit };
}

function logRequest(input: {
  logger: ServerLogger;
  request: Request;
  response: Response;
  durationMs: number;
  authMode: AuthMode;
  proxyService?: "opencode" | "venusguard";
  proxyBaseUrl?: string;
  error?: string;
}) {
  const { logger, request, response, durationMs, authMode, proxyService, proxyBaseUrl, error } = input;
  const status = response.status;
  const level: LogLevel = status >= 500 ? "error" : status >= 400 ? "warn" : "info";
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const proxyLabel = proxyBaseUrl ? ` (${proxyService ?? "proxy"})` : "";
  const message = `${method} ${url.pathname} ${status} ${durationMs}ms${proxyLabel}`;
  const attributes: LogAttributes = {
    method,
    path: url.pathname,
    status,
    durationMs,
    auth: authMode,
  };
  if (proxyBaseUrl) {
    attributes["proxy.base_url"] = proxyBaseUrl;
    if (proxyService) attributes["proxy.service"] = proxyService;
  }
  if (error) {
    attributes.error = error;
  }
  logger.log(level, message, attributes);
}

type AuthMode = "none" | "client" | "host" | "host-token";

function parseWorkspaceMount(pathname: string): { workspaceId: string; restPath: string } | null {
  if (!pathname.startsWith("/w/")) return null;
  const remainder = pathname.slice(3);
  if (!remainder) return null;
  const slash = remainder.indexOf("/");
  if (slash === -1) {
    return { workspaceId: decodeURIComponent(remainder), restPath: "/" };
  }
  const workspaceId = remainder.slice(0, slash);
  const restPath = remainder.slice(slash) || "/";
  if (!workspaceId.trim()) return null;
  return { workspaceId: decodeURIComponent(workspaceId), restPath };
}

function parseWorkspaceOpencodeMount(pathname: string): { workspaceId: string; restPath: string } | null {
  if (!pathname.startsWith("/workspace/")) return null;
  const remainder = pathname.slice("/workspace/".length);
  if (!remainder) return null;
  const slash = remainder.indexOf("/");
  if (slash === -1) return null;
  const workspaceId = remainder.slice(0, slash);
  const restPath = remainder.slice(slash) || "/";
  if (!workspaceId.trim()) return null;
  if (restPath !== "/opencode" && !restPath.startsWith("/opencode/")) return null;
  return { workspaceId: decodeURIComponent(workspaceId), restPath };
}

function normalizeOpencodeProxyPath(proxyPath: string): string {
  const raw = (proxyPath ?? "").trim() || "/";
  const withoutPrefix = raw.startsWith("/opencode") ? raw.slice("/opencode".length) : raw;
  const normalized = (withoutPrefix || "/").replace(/\/+$/, "");
  return normalized || "/";
}

/**
 * 固定引擎 1.16.2 中会释放/重载目录实例、或改写引擎配置的端点（实测见
 * docs/designs/cold-hot-session-port.md §2.2）。释放完成屏障要求同一目录只有一个释放方，
 * 客户端必须经服务端配置写入与统一重载门禁，不能经通用代理直达引擎。
 */
const ENGINE_LIFECYCLE_PROXY_ENDPOINTS: ReadonlyArray<readonly [method: string, path: RegExp]> = [
  ["POST", /^\/instance\/dispose$/],
  ["PATCH", /^\/config$/],
  ["PATCH", /^\/global\/config$/],
  ["POST", /^\/global\/dispose$/],
  ["POST", /^\/global\/upgrade$/],
  ["POST", /^\/project\/git\/init$/],
  ["POST", /^\/experimental\/worktree$/],
  ["DELETE", /^\/experimental\/worktree$/],
  ["POST", /^\/experimental\/worktree\/reset$/],
];

function assertOpencodeProxyAllowed(actor: Actor, method: string, proxyPath: string) {
  const m = method.toUpperCase();
  const scope = actor.scope ?? "viewer";

  // 百分号编码与重复斜杠都不能绕过生命周期端点拦截。
  let decodedPath = proxyPath;
  try {
    decodedPath = decodeURIComponent(proxyPath);
  } catch {
    // 非法编码按原文匹配，交给上游拒绝。
  }
  const lifecyclePath = normalizeOpencodeProxyPath(decodedPath.replace(/\/{2,}/g, "/"));
  if (ENGINE_LIFECYCLE_PROXY_ENDPOINTS.some(([endpointMethod, path]) => endpointMethod === m && path.test(lifecyclePath))) {
    throw new ApiError(403, "engine_lifecycle_proxy_forbidden", "引擎实例释放与配置写入须经服务端统一重载");
  }

  if (scope === "viewer" && m !== "GET" && m !== "HEAD") {
    throw new ApiError(403, "forbidden", "Viewer tokens are read-only");
  }

  // 审批、沙箱策略和会话权限模式只能由所有者修改；共享同一套路径解码护栏。
  if (scope !== "owner" && m !== "GET" && m !== "HEAD") {
    const normalized = lifecyclePath;
    if (/\/permission\/[^/]+\/reply$/.test(normalized)
      || /^\/sandbox(?:\/|$)/.test(normalized)
      || /^\/session\/[^/]+\/permission-mode$/.test(normalized)) {
      throw new ApiError(403, "forbidden", "仅所有者可以审批或修改沙箱与会话权限");
    }
  }
}

function isSessionCommandProxyRequest(method: string, proxyPath: string) {
  return method === "POST" && /^\/session\/[^/]+\/command$/.test(normalizeOpencodeProxyPath(proxyPath));
}

function promptSessionId(method: string, proxyPath: string): string | null {
  if (method !== "POST") return null;
  const match = normalizeOpencodeProxyPath(proxyPath).match(/^\/session\/([^/]+)\/prompt_async$/);
  return match?.[1] ? decodeURIComponent(match[1]) : null;
}

interface Route {
  method: string;
  regex: RegExp;
  keys: string[];
  auth: AuthMode;
  handler: (ctx: RequestContext) => Promise<Response>;
}

interface RequestContext {
  request: Request;
  url: URL;
  params: Record<string, string>;
  config: ServerConfig;
  reloadEvents: ReloadEventStore;
  tokens: TokenService;
  actor?: Actor;
}

export type OpenworkServerHandle = ServeResult;

export function startServer(config: ServerConfig, options: Parameters<typeof startServerInScope>[1] = {}): Promise<OpenworkServerHandle> {
  return runInServerFileScope(config, () => startServerInScope(config, options));
}

async function startServerInScope(
  config: ServerConfig,
  options: {
    searchPolicy?: import("@openwork/types/search-contract").SearchPolicy;
    resolveSearchApiKey?: () => Promise<string | undefined>;
    /** Test transport injection; production uses the fixed HTTPS adapter target. */
    searchFetch?: typeof fetch;
    /**
     * 受管本地引擎的实例准备协调器（单用户形态），由可信组合根创建并负责释放。
     * 缺省（独立服务端/远端引擎/未接线）时代理行为与引入协调器之前完全一致。
     */
    instancePreparation?: InstancePreparation;
    registerCleanup?: (close: () => Promise<void>) => void;
    signal?: AbortSignal;
  } = {},
): Promise<OpenworkServerHandle> {
  ownershipStores.set(config, config.workspaceOwnership ?? createWorkdirOwnershipStore());
  config.defaultWorkspaceBootstrap ??= { state: "pending" };
  const reloadEvents = new ReloadEventStore();
  const tokens = new TokenService(config);
  const env = new EnvService();
  const runRecovery = new RunRecoveryCoordinator();
  runRecoveries.set(config, runRecovery);
  skillApplications.set(config, createSkillApplication());
  configurationReloads.set(config, createConfigurationReload(config));
  const logger = createServerLogger(config);
  const searchService = createSearchService({ policy: options.searchPolicy, resolveApiKey: options.resolveSearchApiKey, fetcher: options.searchFetch, diagnostic: (value) => logger.log("info", `[search] ${JSON.stringify(value)}`) });
  const skillAuth = await createSkillAuthRuntime({ env: serverEnvironment() });
  const reconcileSkillAuthCatalog = async (
    originHints: Readonly<Record<string, SkillInstallOriginHint>> = {},
  ): Promise<InstalledSkillAuthCatalog | null> => {
    try {
      return await skillAuth.reconcileActive(originHints);
    } catch (error) {
      const code = error instanceof SkillAuthCatalogError ? error.code : "CATALOG_UNAVAILABLE";
      logger.log(code === "NOT_LOGGED_IN" ? "info" : "warn", "Skill auth catalog reconcile skipped", { code });
      return null;
    }
  };
  const startServerReloadWatchers = () => startReloadWatchers({
    config,
    reloadEvents,
    logger,
    onSharedSkillsChanged: async () => {
      const items = await listSkills(config.workspaces[0]?.path ?? "", true);
      await skillApplications.get(config)!.reconcile(items.map(item => item.name));
      await reconcileSkillAuthCatalog();
    },
  });
  options.signal?.throwIfAborted();
  let watcherHandle = startServerReloadWatchers();
  let httpServer: ServeResult | undefined;
  const emptyDirectorySubscriptions = new Map<EngineEventHub, () => void>();
  const emptyDirectoryLifetime = new AbortController();
  let stopped = false;
  const close = shareInFlight(async () => {
    stopped = true;
    const failures: unknown[] = [];
    const attempt = async (operation: () => unknown) => {
      try { await operation(); } catch (error) { failures.push(error); }
    };
    await attempt(() => workspaceRegistries.get(config)?.close());
    await attempt(() => closeContextUsageStore(config));
    emptyDirectoryLifetime.abort();
    for (const unsubscribe of emptyDirectorySubscriptions.values()) await attempt(unsubscribe);
    emptyDirectorySubscriptions.clear();
    emptyDirectoryObservers.delete(config);
    await attempt(() => SessionSubdirStore.releaseOwnedReusedDirectories(config));
    await attempt(() => outputLengthCoordinators.get(config)?.dispose());
    await attempt(() => watcherHandle.close());
    await attempt(() => stopKnowledgeScheduler());
    await attempt(() => httpServer?.stop());
    if (failures.length) throw new AggregateError(failures, "服务关闭未完成");
    outputLengthCoordinators.delete(config);
    reloadBaselineRefreshers.delete(config);
    instancePreparations.delete(config);
    skillApplications.delete(config);
    configurationReloads.delete(config);
    engineReloadFlights.delete(config);
  });
  options.registerCleanup?.(close);
  try {
  const refreshWorkspaceReloadBaseline = (workspaceId: string, reasons?: ReloadReason[]) =>
    watcherHandle.refreshWorkspace(workspaceId, reasons);
  reloadBaselineRefreshers.set(config, refreshWorkspaceReloadBaseline);
  if (options.instancePreparation) instancePreparations.set(config, options.instancePreparation);
  const restartReloadWatchers = () => {
    watcherHandle.close();
    watcherHandle = startServerReloadWatchers();
  };
  // Close the reload watchers around `fn`, then reopen them from the (possibly
  // mutated) config. Needed to relocate a workspace folder: the FSWatcher holds
  // an OS handle on the folder that blocks moving it on Windows.
  const withReloadWatchersPaused = async <T>(fn: () => Promise<T>): Promise<T> => {
    watcherHandle.close();
    try {
      return await fn();
    } finally {
      if (!stopped) {
        try { watcherHandle = startServerReloadWatchers(); }
        catch (error) { console.warn("[workspace] 文件操作已结束，重新监听失败", error); }
      }
    }
  };
  const routes = createRoutes(
    config,
    tokens,
    env,
    skillAuth,
    reconcileSkillAuthCatalog,
    runRecovery,
    restartReloadWatchers,
    withReloadWatchersPaused,
  );
  addRoute(routes, "POST", "/search", "client", async (ctx) => {
    requireClientScope(ctx, "collaborator");
    const body = await readLimitedJsonObjectBody(ctx.request, 16 * 1024);
    return jsonResponse(await searchService.search(body, ctx.request.signal));
  });

  const serverOptions: {
    hostname: string;
    port: number;
    fetch: (request: Request) => Response | Promise<Response>;
  } = {
    hostname: config.host,
    port: config.port,
    fetch: (request: Request) => runInServerFileScope(config, async () => {
      const url = new URL(request.url);
      const startedAt = Date.now();
      let authMode: AuthMode = "none";
      let proxyService: "opencode" | "venusguard" | undefined;
      let proxyBaseUrl: string | undefined;
      let errorMessage: string | undefined;

      const finalize = (response: Response) => {
        const wrapped = withCors(response, request, config);
        if (config.logRequests) {
          logRequest({
            logger,
            request,
            response: wrapped,
            durationMs: Date.now() - startedAt,
            authMode,
            proxyService,
            proxyBaseUrl,
            error: errorMessage,
          });
        }
        return wrapped;
      };

      const proxyWorkspaceOpencodeMount = async (mount: { workspaceId: string; restPath: string }) => {
        authMode = "client";
        try {
          const actor = await requireClient(request, config, tokens);
          assertOpencodeProxyAllowed(actor, request.method, mount.restPath);
          const workspace = await resolveWorkspace(config, mount.workspaceId);
          proxyService = "opencode";
          proxyBaseUrl = workspace.baseUrl?.trim() || undefined;
          const response = await proxyOpencodeRequest({
            config,
            request,
            url,
            workspace,
            proxyPath: mount.restPath,
            runRecovery,
            instancePreparation: options.instancePreparation,
          });
          return finalize(response);
        } catch (error) {
          const apiError = error instanceof ApiError
            ? error
            : new ApiError(500, "internal_error", "Unexpected server error");
          errorMessage = apiError.message;
          return finalize(jsonResponse(formatError(apiError), apiError.status));
        }
      };

      if (request.method === "OPTIONS") {
        return finalize(new Response(null, { status: 204 }));
      }

      try {
        assertRequestExecutionContext(request, config);
      } catch (error) {
        const apiError = error instanceof ApiError ? error
          : new ApiError(409, "execution_identity_stale", "登录状态已变化，请重新发起操作");
        return finalize(jsonResponse(formatError(apiError), apiError.status));
      }

      const canonicalOpencodeMount = parseWorkspaceOpencodeMount(url.pathname);
      if (canonicalOpencodeMount) {
        return proxyWorkspaceOpencodeMount(canonicalOpencodeMount);
      }

      const mount = parseWorkspaceMount(url.pathname);
      if (mount && (mount.restPath === "/opencode" || mount.restPath.startsWith("/opencode/"))) {
        return proxyWorkspaceOpencodeMount(mount);
      }

      // Allow clients to use a mounted base URL (e.g. http://host:8787/w/<id>) while
      // still calling the existing /workspace/:id/* API surface.
      // Example: baseUrl + "/workspace/<id>/plugins" => "/w/<id>/workspace/<id>/plugins".
      // We strip the mount prefix and route-match on the rest path.
      //
      // Important: when using a mounted base URL, enforce that the nested /workspace/:id
      // matches the mount workspace id to preserve the "single-workspace" mental model.
      if (mount && mount.restPath.startsWith("/run-recovery/")) {
        url.pathname = `/workspace/${encodeURIComponent(mount.workspaceId)}${mount.restPath}`;
      }
      if (mount && mount.restPath.startsWith("/workspace/")) {
        const match = mount.restPath.match(/^\/workspace\/([^/]+)/);
        const nestedId = match?.[1] ? decodeURIComponent(match[1]) : null;
        if (nestedId && nestedId !== mount.workspaceId) {
          errorMessage = "not_found";
          return finalize(jsonResponse(formatError(new ApiError(404, "not_found", "Not found")), 404));
        }
        url.pathname = mount.restPath;
      }

      if (url.pathname === "/opencode" || url.pathname.startsWith("/opencode/")) {
        authMode = "client";
        proxyBaseUrl = config.workspaces[0]?.baseUrl?.trim() || undefined;
        try {
          const actor = await requireClient(request, config, tokens);
          assertOpencodeProxyAllowed(actor, request.method, url.pathname);
          proxyService = "opencode";
          const response = await proxyOpencodeRequest({
            config,
            request,
            url,
            workspace: config.workspaces[0],
            runRecovery,
            instancePreparation: options.instancePreparation,
          });
          return finalize(response);
        } catch (error) {
          const apiError = error instanceof ApiError
            ? error
            : new ApiError(500, "internal_error", "Unexpected server error");
          errorMessage = apiError.message;
          return finalize(jsonResponse(formatError(apiError), apiError.status));
        }
      }

      // VenusGuard 安全面板代理:渲染层 → /venusguard/* → 插件本地 dashboard 的
      // /api/v1/host/*。握手校验与转发细节见 venusguard-proxy.ts;这里只做用户级
      // 鉴权(本机登录用户即可,写操作门禁在代理层按回环绑定判定)。
      if (url.pathname === "/venusguard" || url.pathname.startsWith("/venusguard/")) {
        authMode = "client";
        proxyService = "venusguard";
        try {
          await requireClient(request, config, tokens);
          const response = await proxyVenusguardRequest({ request, url, serverHost: config.host });
          return finalize(response);
        } catch (error) {
          if (!(error instanceof ApiError)) {
            console.error("[openwork-server] venusguard proxy error:", error);
          }
          const apiError = error instanceof ApiError
            ? error
            : new ApiError(500, "internal_error", "Unexpected server error");
          errorMessage = apiError.message;
          return finalize(jsonResponse(formatError(apiError), apiError.status));
        }
      }

      const route = matchRoute(routes, request.method, url.pathname);
      if (!route) {
        errorMessage = "not_found";
        return finalize(jsonResponse(formatError(new ApiError(404, "not_found", "Not found")), 404));
      }

      authMode = route.auth;
      try {
        const actor =
          route.auth === "host-token"
            ? requireHostToken(request, config)
            : route.auth === "host"
              ? await requireHost(request, config, tokens)
              : route.auth === "client"
                  ? await requireClient(request, config, tokens)
                  : undefined;
        const response = await route.handler({
          request,
          url,
          params: route.params,
          config,
          reloadEvents,
          tokens,
          actor,
        });
        return finalize(response);
      } catch (error) {
        if (!(error instanceof ApiError)) {
          console.error("[openwork-server] Unhandled error:", error);
        }
        const apiError = error instanceof ApiError
          ? error
          : new ApiError(500, "internal_error", "Unexpected server error");
        errorMessage = apiError.message;
        return finalize(jsonResponse(formatError(apiError), apiError.status));
      }
    }),
  };


  emptyDirectoryObservers.set(config, { subscriptions: emptyDirectorySubscriptions, signal: emptyDirectoryLifetime.signal });
  releaseLockedEmptyTaskDirs(config);

  options.signal?.throwIfAborted();
  const server = await serve({
    ...serverOptions,
    idleTimeout: 120,
  });
  httpServer = server;
  options.signal?.throwIfAborted();

  // 定时解析与手动全量解析统一调用 POST /knowledge/full_update。端口可能因冲突
  // 被 serve 重试，因此必须使用实际监听端口初始化调度客户端。
  const schedulerHost = config.host === "0.0.0.0"
    ? "127.0.0.1"
    : config.host === "::"
      ? "[::1]"
      : config.host.includes(":")
        ? `[${config.host}]`
        : config.host;
  await initKnowledgeScheduler(createKnowledgeFullUpdateClient({
    baseUrl: `http://${schedulerHost}:${server.port}`,
    token: config.token,
  }));

  for (const workspace of config.workspaces) ensureEmptyDirectoryObserver(config, workspace);

  options.signal?.throwIfAborted();
  return { ...server, stop: close };
  } catch (error) {
    try { await close(); }
    catch (cleanupError) { throw new AggregateError([error, cleanupError], "服务启动失败且关闭未完成"); }
    throw error;
  }
}

function matchRoute(routes: Route[], method: string, path: string) {
  for (const route of routes) {
    if (route.method !== method) continue;
    const match = path.match(route.regex);
    if (!match) continue;
    const params: Record<string, string> = {};
    route.keys.forEach((key, index) => {
      params[key] = decodeURIComponent(match[index + 1]);
    });
    return { ...route, params };
  }
  return null;
}

function addRoute(routes: Route[], method: string, path: string, auth: AuthMode, handler: Route["handler"]) {
  const keys: string[] = [];
  const regex = pathToRegex(path, keys);
  routes.push({ method, regex, keys, auth, handler });
}

function pathToRegex(path: string, keys: string[]): RegExp {
  const pattern = path
    .replace(/:([A-Za-z0-9_]+)/g, (_, key) => {
      keys.push(key);
      return "([^/]+)";
    })
    // 通配段（如 /aggregate/:id/files/*）：不进 keys，handler 自解析。
    .replace(/\*/g, "(.*)");
  return new RegExp(`^${pattern}$`);
}

function buildOpencodeProxyUrl(baseUrl: string, path: string, search: string) {
  const target = new URL(baseUrl);
  const trimmedPath = path.replace(/^\/opencode/, "");
  target.pathname = trimmedPath.startsWith("/") ? trimmedPath : `/${trimmedPath}`;
  target.search = search;
  return target.toString();
}

// `x-opencode-directory` 的编解码是跨端契约（SDK / 渲染层 / 代理 / 实例初始化必须一致），
// 实现只有一份：`@openwork/mobilework-paths/directory-identity` 的
// `encodeOpencodeDirectoryHeader` / `decodeOpencodeDirectoryHeader`。

/**
 * Send a sessionless HITL reply (`/permission/:id/reply`,
 * `/question/:id/reply`, `/question/:id/reject`) to the instance that actually
 * holds the pending request, trying each candidate directory in order until one
 * does not answer "not found".
 *
 * Every candidate — including the first — is sent with an explicit
 * `?directory=` + `x-opencode-directory` pair instead of reusing the caller's
 * request. The caller's request targets the workspace root (these routes carry no
 * session id, the renderer sends no directory, and the proxy fills in the root),
 * so reusing it for index 0 would always probe — and cold-boot — the root before
 * the session subdirectory that actually owns the request.
 * `resolveSessionlessReplyDirectories` now orders live subdirectories first and
 * keeps the root as the last fallback.
 *
 * `markTouched` is called for every directory we actually send to: this fan-out
 * builds its own fetch instead of going through the SDK's directory fetch, so it
 * is the only place that can record "a real business request reached this
 * directory". The reply path is exempted from the up-front proxy marks
 * (`sessionlessReplyRead`) and marks here instead — answering a subdirectory
 * request no longer marks the root touched, cutting the loop where the next
 * status poll then cold-booted the root.
 *
 * Only a 404 Permission/QuestionNotFoundError continues to the next directory;
 * any other status is a real answer and returned immediately. When every
 * candidate reports not-found, the LAST response is returned rather than the
 * first: all of them say the same thing, and the last one keeps the response
 * body's status/shape intact for the renderer's "already resolved"
 * reconciliation path. See sessionless-reply-routing.ts for why the fan-out is
 * needed at all (opencode has no cross-instance lookup).
 */
async function sendSessionlessReply(input: {
  baseUrl: string;
  proxyPath: string;
  search: string;
  headers: Headers;
  body: ArrayBuffer | undefined;
  directories: readonly string[];
  markTouched: (directory: string) => void;
  send: () => Promise<Response>;
  coordinate?: (directory: string, send: () => Promise<Response>) => Promise<Response>;
}): Promise<Response> {
  let lastNotFound: Response | null = null;
  for (const [index, directory] of input.directories.entries()) {
    const send = () => {
      input.markTouched(directory);
      return fetch(
        buildOpencodeProxyUrl(
          input.baseUrl,
          input.proxyPath,
          overrideDirectoryQueryParam(input.search, directory),
        ),
        {
          method: "POST",
          headers: (() => {
            const retryHeaders = new Headers(input.headers);
            retryHeaders.set("x-opencode-directory", encodeOpencodeDirectoryHeader(directory));
            return retryHeaders;
          })(),
          body: input.body?.slice(0),
        },
      );
    };
    const response = await (input.coordinate ? input.coordinate(directory, send) : send());
    // Read the body to classify; a Response body can only be consumed once, so
    // rebuild an equivalent Response for the caller.
    const text = await response.text();
    const rebuilt = new Response(text, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
    if (!isReplyNotFoundBody(response.status, text)) return rebuilt;
    lastNotFound = rebuilt;
    if (index + 1 < input.directories.length) {
      console.log(
        `[opencode] sessionless reply not found in ${directory}; trying next session directory`,
      );
    }
  }
  // `directories` always contains at least the root, so this is never null in
  // practice; fall back to a fresh send rather than assert.
  return lastNotFound ?? (await input.send());
}

/**
 * 无目录应答在「一个可打的候选目录都没有」时的收口：与引擎同形状的 not-found，
 * 不发任何引擎请求（发出去就会冷启那个目录，而 pending 引擎重启即清空、冷启也找不回来）。
 * 渲染层据此按「已被处理/已失效」清卡，与引擎自己回的 404 走同一条收口。
 */
function sessionlessReplyNotFoundResponse(proxyPath: string): Response {
  return proxyPath.startsWith("/question/")
    ? jsonResponse({ _tag: "QuestionNotFoundError", message: "Question request not found" }, 404)
    : jsonResponse({ _tag: "PermissionNotFoundError", message: "Permission request not found" }, 404);
}

// 普通代理与内部目录读共用有限预算，防止挂死的查询永久阻塞配置生效。
const UPSTREAM_PROXY_TIMEOUT_MS = 120_000;

function createOpencodeDirectoryFetch(
  directory: string,
  options?: {
    markTouched?: boolean;
    assertCurrent?: () => void;
    coordinateRequest?: (send: () => Promise<Response>, request: Request) => Promise<Response>;
    coordinateRead?: (send: () => Promise<Response>) => Promise<Response>;
  },
): typeof fetch {
  return Object.assign(
    (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const headers = new Headers(init?.headers ?? request.headers);
      headers.set("x-opencode-directory", encodeOpencodeDirectoryHeader(directory));
      const path = new URL(request.url).pathname;
      const finiteRead = request.method === "GET" && !path.endsWith("/event");
      // Constructing an SDK client does not boot an OpenCode instance. Mark the
      // directory only when its transport actually sends a valid request;
      // otherwise startup helpers that prepare a client make a cold directory
      // look live.
      const send = () => {
        options?.assertCurrent?.();
        if (options?.markTouched ?? true) markOpencodeDirectoryTouched(directory);
        return fetch(new Request(request, {
          headers,
          ...(finiteRead ? { signal: AbortSignal.any([request.signal, AbortSignal.timeout(UPSTREAM_PROXY_TIMEOUT_MS)]) } : {}),
        }));
      };
      const coordinated = () => options?.coordinateRequest ? options.coordinateRequest(send, request) : send();
      return finiteRead && options?.coordinateRead
        ? options.coordinateRead(coordinated)
        : coordinated();
    },
    { preconnect: fetch.preconnect },
  );
}

type OpencodeClientResult<T, E> =
  | { data: T | undefined; error: undefined; response: Response }
  // 错误分支的 response 在 SDK 传输失败 / 实例未就绪时经常缺失，不能当成必有。
  | { data: undefined; error: E; response?: Response };

const outputLengthCoordinators = new WeakMap<ServerConfig, OutputLengthContinuationCoordinator>();
function outputLengthFor(config: ServerConfig) {
  assertServerExecutionCurrent(config);
  workspaceRegistries.get(config)?.assertCurrent();
  let coordinator = outputLengthCoordinators.get(config);
  if (!coordinator) {
    coordinator = new OutputLengthContinuationCoordinator(
      config.configPath ? join(dirname(config.configPath), "output-length-recovery") : undefined,
    );
    outputLengthCoordinators.set(config, coordinator);
  }
  return coordinator;
}

/** 仅持有固定旧连接、目录和会话的停止能力，供服务关闭时收尾。 */
function captureSessionCleanupAbort(config: ServerConfig, workspace: WorkspaceInfo, sessionId: string, directory?: string) {
  assertServerExecutionCurrent(config);
  workspaceRegistries.get(config)?.assertCurrent();
  assertWorkspaceCurrent(config, workspace);
  const connection = resolveWorkspaceOpencodeConnection(config, workspace);
  const fixedDirectory = directory ?? resolveOpencodeDirectory(workspace);
  const client = createOpencodeClient({
    baseUrl: connection.baseUrl?.trim(),
    ...(fixedDirectory ? { directory: fixedDirectory, fetch: createOpencodeDirectoryFetch(fixedDirectory, { markTouched: false }) } : {}),
    ...(connection.authHeader ? { headers: { Authorization: connection.authHeader } } : {}),
  });
  return async (signal: AbortSignal) => {
    const result = await client.session.abort({ sessionID: sessionId }, { signal });
    return result.error === undefined && result.data === true;
  };
}

function createWorkspaceOpencodeClient(
  config: ServerConfig,
  workspace: WorkspaceInfo,
  directoryOverride?: string,
  options?: { markTouched?: boolean },
) {
  const assertConnectionCurrent = captureWorkspaceConnection(config, workspace);
  const connection = resolveWorkspaceOpencodeConnection(config, workspace);
  const directory = directoryOverride ?? resolveOpencodeDirectory(workspace);
  const directoryFetch = directory
    ? createOpencodeDirectoryFetch(directory, {
        ...options,
        assertCurrent: () => { assertServerExecutionCurrent(config); workspaceRegistries.get(config)?.assertCurrent(); assertConnectionCurrent(); },
        coordinateRequest: async (send, request) => {
          const preparation = workspace.workspaceType === "local" ? instancePreparations.get(config) : undefined;
          if (!preparation || isDirectoryIndependentEngineRead(request.method, new URL(request.url).pathname)) return send();
          const observation = options?.markTouched === false;
          const response = await preparation.runRequest({
            connectionId: connection.baseUrl?.trim() ?? "",
            authHeader: connection.authHeader ?? null,
            directory,
          }, send, { onlyLive: observation, touch: !observation, signal: request.signal });
          // 候选被选中后可能已经回收；观察不重新初始化。这里只用于三个活动快照端点。
          return response ?? jsonResponse(new URL(request.url).pathname === "/session/status" ? {} : []);
        },
        coordinateRead: workspace.workspaceType !== "remote"
          ? send => configurationReloads.get(config)?.read(send) ?? send()
          : undefined,
      })
    : undefined;

  return createOpencodeClient({
    baseUrl: connection.baseUrl?.trim(),
    ...(directory ? { directory } : {}),
    fetch: directoryFetch ?? Object.assign((...args: Parameters<typeof fetch>) => {
      assertServerExecutionCurrent(config);
      workspaceRegistries.get(config)?.assertCurrent();
      assertConnectionCurrent();
      return fetch(...args);
    }, { preconnect: fetch.preconnect }),
    ...(connection.authHeader ? { headers: { Authorization: connection.authHeader } } : {}),
  });
}

function unknownPromptRecoverySnapshot(): PromptRecoverySnapshot {
  return {
    messageExists: false,
    messageCompleted: false,
    assistantStarted: false,
    assistantErrored: false,
    assistantProducedOutput: false,
    interruptedTool: false,
    sessionStatus: "unknown",
    pendingPermission: false,
    pendingQuestion: false,
    activeTool: false,
    incompleteAssistant: false,
    trustworthy: false,
  };
}

async function inspectPromptRecovery(input: {
  config: ServerConfig;
  workspace: WorkspaceInfo;
  directory: string | null;
  sessionId: string;
  messageId: string;
}): Promise<PromptRecoverySnapshot> {
  try {
    const client = createWorkspaceOpencodeClient(input.config, input.workspace, input.directory ?? undefined);
    const [targetMessageResult, messagesResult, statusesResult, permissionsResult, questionsResult] = await Promise.all([
      client.session.message({ sessionID: input.sessionId, messageID: input.messageId }),
      client.session.messages({ sessionID: input.sessionId }),
      client.session.status(),
      client.permission.list(),
      client.question.list(),
    ]);
    if (
      messagesResult.data === undefined
      || statusesResult.data === undefined
      || permissionsResult.data === undefined
      || questionsResult.data === undefined
    ) {
      return unknownPromptRecoverySnapshot();
    }

    const listedMessage = messagesResult.data.some((message) => message.info.id === input.messageId);
    const messageExists = resolvePromptMessageExistence({
      exactFound: targetMessageResult.data !== undefined,
      exactStatus: targetMessageResult.response.status,
      listed: listedMessage,
    });
    if (messageExists === null) return unknownPromptRecoverySnapshot();
    const assistantsForTarget = messagesResult.data.filter((message) => (
      message.info.role === "assistant" && message.info.parentID === input.messageId
    ));
    const lastAssistant = assistantsForTarget.reduce<(typeof assistantsForTarget)[number] | undefined>(
      (latest, message) => {
        if (!latest) return message;
        if (message.info.time.created !== latest.info.time.created) {
          return message.info.time.created > latest.info.time.created ? message : latest;
        }
        return message.info.id > latest.info.id ? message : latest;
      },
      undefined,
    );
    // length 也算投递完成：截断轮的续跑/呈现归 output-length 协调器管；
    // 重放路径由 canReplayPrompt 的 assistantSafeToReplay（有产出即拒绝）兜住。
    const messageCompleted = lastAssistant !== undefined
      && lastAssistant.info.role === "assistant"
      && lastAssistant.info.error === undefined
      && lastAssistant.info.time.completed !== undefined
      && lastAssistant.info.finish !== undefined
      && lastAssistant.info.finish !== "tool-calls";
    const rawStatus = statusesResult.data[input.sessionId]?.type ?? "idle";
    const sessionStatus = rawStatus === "busy" || rawStatus === "retry" ? rawStatus : "idle";
    const pendingPermission = permissionsResult.data.some((permission) => permission.sessionID === input.sessionId);
    const pendingQuestion = questionsResult.data.some((question) => question.sessionID === input.sessionId);
    let activeTool = false;
    let incompleteAssistant = false;
    for (const message of assistantsForTarget) {
      if (
        message.info.role === "assistant"
        && message.info.time.completed === undefined
        && message.info.error === undefined
        && message.info.finish === undefined
      ) {
        incompleteAssistant = true;
      }
      for (const part of message.parts) {
        if (part.type === "tool" && (part.state.status === "pending" || part.state.status === "running")) {
          activeTool = true;
        }
      }
    }
    const interruptedTool = lastAssistant?.parts.some((part) => (
      part.type === "tool"
      && part.state.status === "error"
      && part.state.metadata?.interrupted === true
    )) ?? false;
    const assistantErrored = lastAssistant?.info.role === "assistant"
      && lastAssistant.info.error !== undefined;
    const assistantProducedOutput = lastAssistant?.parts.some((part) => (
      (part.type === "text" && part.text.trim().length > 0)
      || part.type === "file"
      || part.type === "tool"
    )) ?? false;

    return {
      messageExists,
      messageCompleted,
      assistantStarted: assistantsForTarget.length > 0,
      assistantErrored,
      assistantProducedOutput,
      interruptedTool,
      sessionStatus,
      pendingPermission,
      pendingQuestion,
      activeTool,
      incompleteAssistant,
      trustworthy: true,
    };
  } catch {
    return unknownPromptRecoverySnapshot();
  }
}

async function inspectSessionMessageExists(input: {
  config: ServerConfig;
  workspace: WorkspaceInfo;
  directory: string | null;
  sessionId: string;
  messageId: string;
  signal?: AbortSignal;
}): Promise<boolean> {
  const client = createWorkspaceOpencodeClient(input.config, input.workspace, input.directory ?? undefined);
  const timeout = AbortSignal.timeout(30_000);
  const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
  const [targetMessageResult, messagesResult] = await Promise.all([
    client.session.message({ sessionID: input.sessionId, messageID: input.messageId }, { signal }),
    client.session.messages({ sessionID: input.sessionId }, { signal }),
  ]);
  signal.throwIfAborted();
  if (messagesResult.data === undefined) {
    throw new Error("Unable to inspect session messages");
  }
  const listed = messagesResult.data.some((message) => message.info.id === input.messageId);
  const exists = resolvePromptMessageExistence({
    exactFound: targetMessageResult.data !== undefined,
    exactStatus: targetMessageResult.response.status,
    listed,
  });
  if (exists === null) {
    throw new Error("Unable to determine whether the session message exists");
  }
  return exists;
}

async function inspectSessionMessageBelongs(input: {
  config: ServerConfig;
  workspace: WorkspaceInfo;
  directory: string | null;
  sessionId: string;
  messageId: string;
}): Promise<boolean> {
  const client = createWorkspaceOpencodeClient(input.config, input.workspace, input.directory ?? undefined);
  const messagesResult = await client.session.messages({ sessionID: input.sessionId });
  if (messagesResult.data === undefined) {
    throw new Error("Unable to inspect session messages");
  }
  return messagesResult.data.some((message) => (
    message.info.id === input.messageId && message.info.sessionID === input.sessionId
  ));
}

export function unwrapOpencodeResult<T, E>(
  result: OpencodeClientResult<T, E> | null | undefined,
  path: string,
): NonNullable<T> {
  if (result == null || typeof result !== "object") {
    throw new ApiError(502, "opencode_empty_response", "OpenCode returned an empty response", { path });
  }
  if (result.data != null) {
    return result.data;
  }
  if (result.error === undefined) {
    throw new ApiError(502, "opencode_empty_response", "OpenCode returned an empty response", { path });
  }
  // SDK 在传输失败 / 实例尚未就绪时会给出 error 但没有 Response
  // （response 为 undefined）。不能读 result.response.status，否则变成
  // TypeError → 路由层 HTTP 500「Unexpected server error」，启动弹窗落到
  // MW109000001 / MW109030010。缺 status 时走 opencode_request_failed 且
  // 不带 status，isTransientOpencodeInstanceError 将其视为冷启动瞬态。
  const upstreamStatus = result.response?.status;
  throw new ApiError(502, "opencode_request_failed", "OpenCode request failed", {
    ...(typeof upstreamStatus === "number" ? { status: upstreamStatus } : {}),
    body: result.error,
    path,
  });
}

function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new DOMException("请求已取消", "AbortError"));
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

async function proxyOpencodeRequest(input: {
  config: ServerConfig;
  request: Request;
  url: URL;
  workspace?: WorkspaceInfo;
  proxyPath?: string;
  runRecovery: RunRecoveryCoordinator;
  /** Host identity revocation; ordinary client disconnects do not cancel prompts. */
  /** 受管本地引擎的实例准备协调器；缺省时代理行为与引入前完全一致。 */
  instancePreparation?: InstancePreparation;
}) {
  const workspace = input.workspace;
  const assertConnectionCurrent = workspace ? captureWorkspaceConnection(input.config, workspace) : () => {};
  const connection = workspace ? resolveWorkspaceOpencodeConnection(input.config, workspace) : undefined;
  const assertDispatchCurrent = () => {
    assertRequestExecutionContext(input.request, input.config);
    workspaceRegistries.get(input.config)?.assertCurrent();
    assertConnectionCurrent();
  };
  const baseUrl = connection?.baseUrl?.trim() ?? "";
  if (!baseUrl) {
    throw new ApiError(400, "opencode_unconfigured", "OpenCode base URL is missing for this workspace");
  }
  // 引擎不可用（崩溃重拉窗口 / 已达到重试上限）：在触达上游之前统一回 503 瞬态，
  // 而不是让连接失败落成 500 业务错误。见 throwIfManagedEngineUnavailable。
  throwIfManagedEngineUnavailable(input.config);

  const proxyPath = input.proxyPath ?? input.url.pathname;
  const directoryHeader = input.request.headers.get("x-opencode-directory");
  const requestedDirectory = input.url.searchParams.get("directory")
    ?? (directoryHeader !== null ? decodeOpencodeDirectoryHeader(directoryHeader) : null);
  const targetDirectory = requestedDirectory?.trim() || (workspace ? resolveOpencodeDirectory(workspace) : null);

  // 客户端可用 `?directory=` 或 `x-opencode-directory` 指定目标目录（默认工作区会话即靠它
  // 路由到会话子目录）。归属护栏必须早于冷应答：越界目录要拿到 403，而不是冷应答的空结果
  // （空结果会泄露「该目录没有实例」，也与其他路由的拒绝顺序不一致）。
  if (workspace?.workspaceType === "local" && targetDirectory) {
    const owner = resolveOwningWorkspace(targetDirectory, workspaceOwnershipEntries(input.config), sep, {
      realpath: realpathBestEffort,
      spelling: engineDirectorySpelling,
    });
    if (owner !== workspace.id) throw new ApiError(403, "forbidden", "Directory is outside this workspace");
  }

  // 冷实例裸读：本地工作区的目标目录自本次引擎启动以来从未被触达（即没有实例）时，
  // /mcp、/permission、/question 只可能为空，按协议形状直接应答——不标记触达、不请求引擎，
  // 否则读一次就把冷目录焐热（先造一个必然为空的实例）。越界目录仍走上面的归属校验。
  const method = input.request.method.toUpperCase();

  // 请求进来时是否已经自己指明了实例。必须在下面往 `headers` 注入工作区根之前读
  // 原始请求：注入之后就再也分不清「渲染层定向到某个会话子目录」和「代理替裸调
  // 补了个根目录」。只有后者需要 status 跨实例聚合。
  const clientTargetedDirectory =
    hasDirectoryQueryParam(input.url.search) || input.request.headers.has("x-opencode-directory");

  // 注意：挂载路径可能带 `/opencode` 前缀（`/workspace/:id/opencode/mcp`、`/opencode/mcp`），
  // 判定必须用归一化后的路径，否则冷读分类永远匹配不到、请求照旧转发给引擎（等于该片失效）。
  const normalizedProxyPath = normalizeOpencodeProxyPath(proxyPath);
  const coldReadKind = workspace?.workspaceType === "local" && !hasOpencodeDirectoryBeenTouched(targetDirectory)
    ? classifyColdInstanceRead(input.request.method, normalizedProxyPath)
    : null;
  if (coldReadKind) return jsonResponse(coldInstanceReadEmptyBody(coldReadKind));

  // 会话操作准入护栏（H2-03…H2-06 单用户等价·第一半）：工作区唯一来自挂载路径
  // （`/workspace/:id/opencode/*`）或默认工作区，`?workspace=` 从来不是本代理的工作区
  // 选择器、也不会覆盖 targetDirectory（见 docs/designs/cold-hot-session-port.md §3.18）。
  // 因此会话类操作带上它只可能是客户端误用/越权尝试：直接 400。必须在节点下面任何
  // markOpencodeDirectoryTouched **之前**——否则畸形请求会先把目标目录焐热（并在后续
  // 状态轮询里被真正初始化），失败反而留下「用户没在用的目录已热」的副作用。
  // 维护意图头本分支无消费者，按 false 传入（分类退化为 none，见 §3.18「不做」清单）。
  if (
    input.url.searchParams.has("workspace")
    && classifySessionOperation({ method, path: normalizedProxyPath, hasMaintenanceIntent: false }) !== "none"
  ) {
    throw new ApiError(
      400,
      "invalid_query",
      "Session operations must not select a workspace with `?workspace=`; the workspace is fixed by the request path",
    );
  }

  // Single choke point for the proxy path: any opencode-bound request may boot
  // the per-directory instance, so mark the workspace directory touched up
  // front (covers the event-stream early return below); the final per-session
  // subdir override is marked again after it is resolved.
  // 例外：/global/health 只反映引擎进程本身，实测不创建目录实例，因此两处标记都不能记它触达
  // ——早标记漏掉、晚标记（下面那次）漏掉都会让目录在 reload 视角下变「热」：桌面启动预热打的
  // 就是这条读，一次预热就会让工作区根进入 dispose 目标（dispose 反而会把冷实例唤醒再拆掉）。
  const directoryIndependentRead = workspace?.workspaceType === "local"
    && isDirectoryIndependentEngineRead(input.request.method, normalizedProxyPath);
  // 跨目录状态聚合读（无客户端目录定向）本身不创建实例：它只查询「可能有活实例」的目录，
  // 冷目录（无实例 ⇒ 不可能有运行中的会话）不在其中。因此它也不能标记触达——否则这次
  // 轮询自己就把目录标成热的，聚合随即去查一个冷目录（等于「打开会话页的状态轮询把工作区
  // 焐热」）。带目录定向的状态读是目录级读，引擎会为它建实例，照旧标记并取协调器租约。
  const statusAggregateRead = isOpencodeSessionStatusRequest(input.request.method, normalizedProxyPath)
    && !clientTargetedDirectory;
  // 无目录应答（/permission|question/:id/reply）的扇出自己构造每一路请求（sendSessionlessReply），
  // 因此触达事实改由它按**实际发送的候选**标记。这里必须先豁免：否则调用方的原请求总是指向工作区根
  // （渲染层对这些路由不带目录，代理会补根），一次「应答子目录里的权限」就把根标热，紧接着的状态
  // 轮询随即去查这个「已热」的根 —— 冷根被应答唤醒的自持回路（H3-05c-2 剩余部分）。
  const sessionlessReplyRead = isSessionlessReplyRequest(input.request.method, normalizedProxyPath)
    && Boolean(workspace);
  if (!directoryIndependentRead && !statusAggregateRead && !sessionlessReplyRead) {
    markOpencodeDirectoryTouched(targetDirectory);
  }
  const headers = new Headers(input.request.headers);
  headers.delete("authorization");
  headers.delete("X-MobileWork-Execution-Context");
  headers.delete("x-openwork-host-token");
  headers.delete("x-openwork-client-id");
  headers.delete("host");
  headers.delete("origin");
  // /provider 切片契约是端侧内部约定，不上抛引擎。
  const providerSliceRequested =
    headers.get(PROVIDER_SLICE_HEADER) === PROVIDER_SLICE_CONNECTED;
  headers.delete(PROVIDER_SLICE_HEADER);
  // 会话目录来源头同样是端侧内部契约（服务端据此复用来源目录，见
  // resolveReusedSessionDirectory），不上抛引擎 —— 先读后删。
  const sessionDirectorySource = headers.get(SESSION_DIRECTORY_SOURCE_HEADER);
  headers.delete(SESSION_DIRECTORY_SOURCE_HEADER);

  // Buffer the request body so it can be forwarded reliably across Node.js
  // stream boundaries (Readable.toWeb streams from the HTTP adapter aren't
  // always accepted directly by Node's global fetch as a body).
  const body = method === "GET" || method === "HEAD"
    ? undefined
    : await input.request.arrayBuffer().then((buf) => (buf.byteLength > 0 ? buf : undefined));
  assertDispatchCurrent();

  // Default workspace: each session lives in its own subdir. Resolve the
  // per-session subdir and FORCE the directory (both the `?directory=` query
  // param the SDK actually sends and the header) — the app client sends the
  // workspace root, which we must override. For create we allocate a fresh subdir
  // now and bind sessionId→dirId after opencode replies.
  // Local workspaces: opencode's `/event` is directory-scoped (it filters to
  // the connection's directory), so a root-bound subscription never sees the
  // per-session subdirs' events and the UI stops live-updating. Every local
  // workspace session is created in a timestamp subdir (see the `create` branch
  // below), so this applies to all local workspaces — not just the default one.
  // Re-source the stream from the aggregated `/global/event` endpoint,
  // filtered+unwrapped back into the `/event` shape the client already parses.
  // The routing derives from the same static fact as subdir allocation
  // (`workspaceType === "local"`), never from whether subdir mappings already
  // exist on disk — a mapping-existence check would pin streams opened before
  // the first session to the blind root-scoped path forever. (See
  // session-aggregate.ts.)
  if (
    workspace &&
    workspace.workspaceType === "local" &&
    isOpencodeEventStreamRequest(method, normalizeOpencodeProxyPath(proxyPath))
  ) {
    return proxyLocalWorkspaceEventStream({
      config: input.config,
      workspace,
      baseUrl,
      headers,
      signal: input.request.signal,
      runRecovery: input.runRecovery,
    });
  }

  let prepareDirectory: (() => Promise<void>) | undefined;
  let directoryRequestStarted: (() => void) | undefined;
  let pendingCreateBind: { store: SessionSubdirStore; dirId: string } | null = null;
  let pendingReuse: { store: SessionSubdirStore; sourceSessionId: string; requiresClaim: boolean } | null = null;
  let directory = workspace ? resolveOpencodeDirectory(workspace) : null;
  let forceDirectory = false;
  if (workspace && workspace.workspaceType === "local") {
    ensureEmptyDirectoryObserver(input.config, workspace);
    const store = new SessionSubdirStore(workspace.path);
    const classified = classifyOpencodeSessionRequest(method, normalizeOpencodeProxyPath(proxyPath));
    if (classified.kind === "create") {
      // 内部会话（对话记忆整理、知识库摄入）复用**来源会话**的目录：它们没有任何产物，
      // 需要的是「跑在同一个已热的实例上」，而不是一个新目录 —— 每生成一次记忆就多一个
      // 用户可见的日期目录并唤醒一个新引擎实例（H4-01d(b)）。普通会话照旧各拿独立目录
      // （复用只对内部会话开放，见 isInternalSession）。
      const reuse = resolveReusedSessionDirectory({
        config: input.config,
        workspace,
        sourceSessionId: sessionDirectorySource,
        body,
      });
      if (reuse.kind === "forbidden") {
        throw new ApiError(
          400,
          "session_directory_reuse_forbidden",
          "Only internal sessions may reuse an existing session directory",
        );
      }
      if (reuse.kind === "reuse") {
        directory = reuse.directory;
        forceDirectory = true;
        const sourceSessionId = sessionDirectorySource?.trim() ?? "";
        cancelEmptyDirRelease(workspace.path, sourceSessionId);
        clearWithdrawnEmptyDir(directory);
        const boundDir = store.resolveDir(sourceSessionId);
        pendingReuse = { store, sourceSessionId, requiresClaim: boundDir !== null && classifySessionDirValue(boundDir) === "flat" };
        // 不分配目录、不写预留票据：这次创建不产生新目录，也就没有需要补结算的残留。
      } else {
        // 三类 local 工作区的新任务统一按创建时间拿独立产物目录（需求：按任务创建
        // 时间建目录存产物），映射值 = 时间目录名，引擎 CWD 就是时间目录——模型
        // 产物、inbox/outbox 因此全部落在 `<root>/<ts>/` 内（扁平形态，顶层不再有
        // 随机容器）。历史会话的映射值（随机 dirId / 复合 `<dirId>/<ts>`）不经此
        // 路径，原样 join 解析不受影响。
        // 预留**连同持久票据**落盘（`pending`）后才请求引擎：只有「引擎 2xx 且带合法
        // 会话 ID」会 bind 清票据，报错/断连/进程退出都不结算，没有这张票据就没有任何
        // 跨进程事实能认出并收回那个空目录。
        let dirId: string;
        assertRequestExecutionContext(input.request, input.config);
        try {
          dirId = await withWorkspaceFiles(input.config, workspace, async () => store.reserveTimestampDir());
        } catch (error) {
          if (error instanceof ApiError) throw error;
          // 票据写不进去就不带病前进：宁可这次创建失败，也不能留下「无票据的目录」
          // （那正是本片要消除的永久空目录）。
          throw new ApiError(
            500,
            "session_reservation_failed",
            `Unable to persist the session directory reservation: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        directory = join(workspace.path, dirId);
        forceDirectory = true;
        pendingCreateBind = { store, dirId };
      }
    } else if (classified.kind === "session") {
      // 打开已有会话:只要它在子目录映射里(默认 or 曾是默认、现已降级的工作区)就解析到其
      // 子目录,否则降级后老对话打不开。无映射时经 C7 DB 自愈回查（映射丢失场景：
      // reply/prompt 路由到真实会话目录而非 workspace root，HITL 不再悬挂）。
      const healed = resolveSessionDirectoryHealed(input.config, workspace, classified.sessionId);
      if (healed) {
        directory = healed;
        forceDirectory = true;
      }
      // 发消息 / 跑命令之前把已收起的创建时刻目录按原名建回来。状态轮询与事件流不建，
      // 否则空目录会在收起后立刻被轮询重新造出来。
      if (classifySessionOperation({ method, path: normalizedProxyPath, hasMaintenanceIntent: false }) === "execution") {
        const sourceSessionId = store.reusedDirectorySource(classified.sessionId);
        const expectedDirectory = healed;
        const bindingSessionId = sourceSessionId ?? classified.sessionId;
        cancelEmptyDirRelease(workspace.path, bindingSessionId);
        if (directory) clearWithdrawnEmptyDir(directory);
        const localWorkspace = workspace;
        prepareDirectory = async () => {
          assertRequestExecutionContext(input.request, input.config);
          cancelEmptyDirRelease(localWorkspace.path, bindingSessionId);
          const releasing = emptyDirReleaseJobs.get(emptyDirReleaseKey(localWorkspace.path, bindingSessionId));
          if (releasing) await raceAbort(releasing, input.request.signal);
          const current = resolveSessionDirectoryHealed(input.config, localWorkspace, classified.sessionId);
          if (sourceSessionId || expectedDirectory) {
            if (!current || current !== expectedDirectory || resolveOwningWorkspace(current, workspaceOwnershipEntries(input.config), sep, { realpath: realpathBestEffort, spelling: engineDirectorySpelling }) !== localWorkspace.id) {
              throw new ApiError(404, "session_directory_source_unavailable", "Source session directory is no longer available");
            }
            assertRequestExecutionContext(input.request, input.config);
            await withWorkspaceFiles(input.config, localWorkspace, async () => store.ensureBoundDir(classified.sessionId));
          }
          if (directory) clearWithdrawnEmptyDir(directory);
        };
      }
    }
    // list/other → keep workspace root (list aggregation handled in read path).
  }
  const bootDirectory = forceDirectory ? directory : requestedDirectory ?? directory;
  if (
    bootDirectory
    && isWithdrawnEmptyDir(bootDirectory)
    && classifySessionOperation({ method, path: normalizedProxyPath, hasMaintenanceIntent: false }) !== "execution"
  ) {
    // 空目录一旦决定收起，除发消息等执行类请求外都不要再带着它启动实例。
    // 实测收起后 GET /session/:id|/message|/todo 仍会重建 rule.watch，Windows 上文件夹就删不掉。
    // 会话消息按 sessionID 取，走工作区根实例即可；下一次真正发消息会清收起标记并按原名建回目录。
    directory = workspace ? resolveOpencodeDirectory(workspace) : null;
    forceDirectory = Boolean(directory);
  }
  // The subdir override above may have changed the instance this request boots;
  // mark the final directory too (over-marking is safe — it only keeps the
  // dispose-on-reload behavior; under-marking would skip dispose for a live
  // instance and leave stale config). 无目录应答同样豁免：由扇出按实际发送的候选标记。
  if (!directoryIndependentRead && !statusAggregateRead && !sessionlessReplyRead) markOpencodeDirectoryTouched(directory);
  if (directory && (forceDirectory || !headers.has("x-opencode-directory"))) {
    headers.set("x-opencode-directory", encodeOpencodeDirectoryHeader(directory));
  }

  // The opencode SDK carries the per-call directory (e.g. session.create) as a
  // `?directory=` query param, not the header — and the app always sends the
  // workspace root. For a default-workspace session we MUST overwrite that query
  // param with the subdir, or opencode ignores our header override and the
  // session lands back in the workspace root. The header is kept too (belt and
  // suspenders for any endpoint that reads it).
  //
  // For NON-default local workspaces (e.g. automation auto-workspaces) we also
  // inject a URL-encoded `?directory=`: opencode's workspace-routing reads the
  // query BEFORE the header, and POST requests (session.create/prompt) ship the
  // directory only as a header — whose Windows `\` separators corrupt in transit
  // and make opencode's `absolute()` throw "Path is not absolute", terminating
  // the run. `overrideDirectoryQueryParam` encodes the path so it survives.
  //
  // 与目录实例无关的读（见 isDirectoryIndependentEngineRead）绝不注入：这些读本来就不属于某个目录，
  // 而引擎会把 `directory` 当成过滤条件——沙箱审计历史拿工作区根去问会一条记录都查不到（记录里存的是
  // 会话目录），审计页在非默认工作区里因此全空。客户端自己带的目录仍原样透传，代理不改写。
  const search =
    directory !== null
      && !directoryIndependentRead
      && (forceDirectory || ((workspace != null && !isDefaultWorkspace(workspace)) && !hasDirectoryQueryParam(input.url.search)))
      ? overrideDirectoryQueryParam(input.url.search, directory)
      : input.url.search;
  const targetUrl = buildOpencodeProxyUrl(baseUrl, proxyPath, search);

  const auth = connection?.authHeader ?? null;
  if (auth) {
    headers.set("Authorization", auth);
  }

  // 受管本地工作区的上游发送先经实例准备协调器：同一引擎 + 代次 + 目录单飞合并，
  // 总初始化并发有上限（执行优先），不再出现「多个页面各自把同一个冷目录初始化一遍」。
  // 只等初始化完成，响应体不持租约——重载的 busy/defer 语义不受影响。
  // 协调器缺省、受理失败或初始化失败一律放行原请求（fail-open）：只增加并发保护，
  // 不新增任何失败面（引擎不可用时仍由引擎自己的错误说话）。
  // 引擎按「查询参数 → 请求头 → 代理注入」的顺序确定实例目录：未强制改写时客户端指定的
  // 目录才是实际目标，租约必须按它取，否则租约落在工作区根上而引擎初始化的是会话子目录，
  // 重载会漏掉真正在用的实例。读原始请求头：此时 `headers` 可能已被注入工作区根。
  const clientDirectoryHeader = input.request.headers.get("x-opencode-directory");
  const engineDirectory = forceDirectory || !directory
    ? directory
    : input.url.searchParams.get("directory") ?? (clientDirectoryHeader !== null ? decodeOpencodeDirectoryHeader(clientDirectoryHeader) : directory);
  // 与目录无关的读（/global/health）不取租约：取租约会让协调器先发 /path 去初始化目录，
  // 于是「进程级探活」变成「把这个工作区焐热」——桌面启动预热打的正是这条读。
  // 会话状态读（/session/status）不排除：它在 release 上是另一条扇出路径（不取租约）；
  // 带目录的状态读即使不取租约，引擎仍会为该次请求建实例，排除租约只会让这次初始化不被
  // 协调器记账，反而更糟——上游把它排除是因为上游的状态观察已改成「只观察就绪实例」。
  const leaseDirectory = workspace?.workspaceType === "local" && input.instancePreparation && engineDirectory && !directoryIndependentRead
    ? engineDirectory
    : null;
  const withInitializedInstance = async <T>(send: () => Promise<T>, signal?: AbortSignal): Promise<T> => {
    const verifyDirectory = async () => {
      assertDispatchCurrent();
      await prepareDirectory?.();
      if (workspace?.workspaceType !== "local" || !engineDirectory) return;
      const operation = classifySessionOperation({ method, path: normalizedProxyPath, hasMaintenanceIntent: false });
      if (operation !== "creation" && operation !== "execution") return;
      const target = await stat(engineDirectory).catch(() => null);
      if (!target?.isDirectory()) throw new ApiError(404, "session_directory_source_unavailable", "Session directory is no longer available");
    };
    const sendPrepared = async () => {
      await verifyDirectory();
      assertDispatchCurrent();
      directoryRequestStarted?.();
      return send();
    };
    // 宿主管理的目录前置条件不属于实例准备的 fail-open 范围。
    await verifyDirectory();
    const prepared = input.instancePreparation;
    if (!leaseDirectory || !prepared) return sendPrepared();
    let lease: InstancePreparationLease;
    try {
      lease = await prepared.acquire({
        connectionId: baseUrl,
        authHeader: headers.get("authorization"),
        directory: leaseDirectory,
      }, { priority: "execution", ...(signal ? { signal } : {}), assertCurrent: () => {
        assertDispatchCurrent();
      } });
    } catch (error) {
      assertDispatchCurrent();
      if (signal?.aborted) throw error;
      console.warn(`[opencode] 实例准备受理失败，按原路径转发: ${error instanceof Error ? error.message : String(error)}`);
      // fail-open 也是「马上要带这个目录打引擎」：引擎可能因此建实例，向协调器登记，
      // 否则 reply 只认协调器就绪事实时会把这种实例漏掉（初始化失败的现场就是这一条）。
      prepared.noteEngineContact(leaseDirectory);
      return sendPrepared();
    }
    try {
      await (signal ? raceAbort(lease.ready, signal) : lease.ready);
    } catch (error) {
      lease.release();
      assertDispatchCurrent();
      if (signal?.aborted) throw error;
      console.warn(`[opencode] 实例初始化失败，按原路径转发: ${error instanceof Error ? error.message : String(error)}`);
      prepared.noteEngineContact(leaseDirectory);
      return sendPrepared();
    }
    try {
      lease.assertCurrent();
      return await sendPrepared();
    } finally {
      lease.release();
    }
  };
  if (isSessionCommandProxyRequest(method, proxyPath)) {
    // 命令与显式配置重载排序；技能发布不参与发送生命周期。
    const sendCommand = () => withInitializedInstance(() => fetch(targetUrl, { method, headers, body }));
    const command = await (workspace?.workspaceType !== "remote" && directory
      ? configurationReloads.get(input.config)!.start(sendCommand)
      : Promise.resolve({ response: sendCommand() }));
    void command.response.catch(() => {
      // Command failures are surfaced through the OpenCode event stream.
    });
    return jsonResponse({ ok: true, accepted: true });
  }
  const recoveryIdentity = parsePromptRecoveryIdentity(body);
  const recoverySessionId = promptSessionId(method, proxyPath);
  const outputLength = outputLengthFor(input.config);
  const normalizedPath = normalizeOpencodeProxyPath(proxyPath);
  const abortMatch = method === "POST" ? normalizedPath.match(/^\/session\/([^/]+)\/abort$/) : null;
  // 空任务目录收起之后，停止请求不能再把这个目录的实例拉起来，否则空文件夹会立刻回来。
  if (abortMatch && directory && isWithdrawnEmptyDir(directory)) {
    return jsonResponse(true);
  }
  const isManualCompaction = method === "POST" && /^\/session\/[^/]+\/summarize$/.test(normalizedPath);
  const sendUpstream = (signal?: AbortSignal) => {
    assertDispatchCurrent();
    return (isManualCompaction ? fetchManualCompaction : fetch)(targetUrl, {
    method,
    headers,
    body: body?.slice(0),
    signal,
  });
  };
  // 非 prompt 的裸代理请求此前无超时、客户端断开也不向上游传播：opencode
  // hang（接连接不应答）时上游 fetch 永久悬挂、连接与内存累积（R7）。
  // 预算口径（对齐 #550 budgetClass 思路）：prompt/command 走 RunRecovery
  // 预算，/event SSE 与手动压缩 summarize 豁免，其余裸代理统一 120s（渲染层 GET 默认 10s、
  // 消息读取 3min，120s 处于两者之间不会误杀正常慢读）。
  // 状态扇出的单目录预算（保守优化）：冷目录/挂死实例不再把 session.list/message.list
  // 的 status 扇出拖满 120s；超时按上游失败收口，由客户端回落最近一次事件状态。
  const STATUS_FANOUT_TIMEOUT_MS = 3_000;
  // 超时/断连守卫的唯一实现：裸代理与 status 扇出的每一路上游请求都从这里走，
  // 否则扇出里挂死的那一路会绕过预算，退回 R7 的永久悬挂。
  const guardUpstream = (send: (signal: AbortSignal) => Promise<Response>, timeoutMs = UPSTREAM_PROXY_TIMEOUT_MS) => {
    const controller = new AbortController();
    const clientSignal = input.request.signal;
    const onClientAbort = () => controller.abort();
    clientSignal?.addEventListener("abort", onClientAbort, { once: true });
    const timer = setTimeout(() => controller.abort("upstream-timeout"), timeoutMs);
    return Promise.resolve().then(() => send(controller.signal))
      .catch((error: unknown) => {
        if (controller.signal.aborted && controller.signal.reason === "upstream-timeout") {
          throw new ApiError(504, "opencode_upstream_timeout", "OpenCode 上游响应超时");
        }
        throw error;
      })
      .finally(() => {
        clearTimeout(timer);
        clientSignal?.removeEventListener("abort", onClientAbort);
      });
  };
  const sendUpstreamWithGuard = () => {
    // 手动压缩等待模型生成摘要，与事件流一样豁免普通代理的 120s 上限，仍传播客户端取消。
    if (isOpencodeEventStreamRequest(method, normalizedPath)
      || isManualCompaction) {
      return sendUpstream(input.request.signal);
    }
    return guardUpstream(sendUpstream);
  };
  // 跨实例聚合（status / 待应答 HITL 列表）的每一路扇出：显式把目标目录写进
  // query + header，并走同一个超时/断连守卫。timeoutMs 供状态扇出用更短预算
  //（保守优化：单目录 3s），HITL/reply 扇出缺省沿用 120s。
  const coordinateDirectoryRequest = async (target: string, send: () => Promise<Response>, observation: boolean) => {
    const preparation = workspace?.workspaceType === "local" ? input.instancePreparation : undefined;
    const guardedSend = () => { assertDispatchCurrent(); return send(); };
    if (!preparation) return guardedSend();
    // 卡片明确给出的真实目录仍可承载旁路实例；保持定向应答契约，只有观察/扇出才要求既有联系。
    const explicitReply = !observation && clientTargetedDirectory && targetDirectory
      && engineDirectoryKey(target) === engineDirectoryKey(targetDirectory);
    const response = await preparation.runRequest({ connectionId: baseUrl, authHeader: auth, directory: target }, guardedSend, {
      onlyLive: !explicitReply, touch: !observation, signal: input.request.signal,
    });
    return response ?? (observation
      ? jsonResponse(normalizedPath === "/session/status" ? {} : [])
      : sessionlessReplyNotFoundResponse(normalizedPath));
  };
  const sendToDirectory = (target: string, timeoutMs?: number) => coordinateDirectoryRequest(target, () => guardUpstream((signal) => fetch(
    buildOpencodeProxyUrl(baseUrl, proxyPath, overrideDirectoryQueryParam(search, target)),
    {
      method,
      headers: (() => {
        const targetHeaders = new Headers(headers);
        targetHeaders.set("x-opencode-directory", encodeOpencodeDirectoryHeader(target));
        return targetHeaders;
      })(),
      signal,
    },
  ), timeoutMs), true);
  const performRequest = async () => recoveryIdentity && recoverySessionId && workspace
    ? await input.runRecovery.run({
      ...(workspace.workspaceType !== "remote" && directory ? {
        admit: (launch: () => Promise<Response>) => configurationReloads.get(input.config)!.admit(launch),
      } : {}),
      key: runRecoveryKey({
        workspaceId: workspace.id,
        sessionId: recoverySessionId,
        messageId: recoveryIdentity.messageId,
      }),
      send: (signal) => outputLength.sendPrompt(
        { workspaceId: workspace.id, sessionId: recoverySessionId }, recoveryIdentity.messageId,
        createWorkspaceOpencodeClient(input.config, workspace, directory ?? undefined),
        // 续跑包装在外、实例准备协调器在内（同一调用点两条链路都要经过）。
        () => withInitializedInstance(() => sendUpstream(signal), signal),
        captureSessionCleanupAbort(input.config, workspace, recoverySessionId, directory ?? undefined),
      ),
      inspect: () => inspectPromptRecovery({
        config: input.config,
        workspace,
        directory,
        sessionId: recoverySessionId,
        messageId: recoveryIdentity.messageId,
      }),
      context: {
        workspaceId: workspace.id,
        sessionId: recoverySessionId,
        messageId: recoveryIdentity.messageId,
      },
      retentionBytes: body?.byteLength ?? 0,
    })
    : isOpencodeSessionStatusRequest(method, normalizeOpencodeProxyPath(proxyPath))
      && !clientTargetedDirectory && workspace && directory
      ? await aggregateSessionStatus({
        // 保守优化：协调器在场时只查「这台引擎上确实有实例」的目录（就绪 ∪ 引擎联系过），
        // 与 reply 候选同口径——touched 近似在引擎 reload 后会把已释放目录算进来，
        // 每次 session.list/message.list 的 status 扇出都触发一轮 60-120s 冷启动。
        // 协调器缺省保持旧口径（touched + root 首选），不新增失败面。
        directories: await (async () => {
          const subdirectories = resolveWorkspaceSessionSubdirectories(workspace);
          const live = workspace.workspaceType === "local" && input.instancePreparation
            ? await input.instancePreparation.liveDirectories([directory, ...subdirectories])
            : undefined;
          const candidates = resolveSessionStatusDirectories({
            rootDirectory: directory,
            sessionSubdirectories: subdirectories,
            isTouched: live ? (candidate) => live.has(candidate) : hasOpencodeDirectoryBeenTouched,
            rootOrder: live ? "last" : "first",
          });
          return live
            ? candidates.filter((candidate) => live.has(candidate))
            : candidates.filter((candidate) => hasOpencodeDirectoryBeenTouched(candidate));
        })(),
        // 单目录预算 3s（保守优化）：冷目录/挂死实例不再把扇出拖满 120s。
        send: (target) => sendToDirectory(target, STATUS_FANOUT_TIMEOUT_MS),
        // 现场可观测性（Phase 0）：逐目录慢/失败与总耗时，定位 session.list 卡在哪个目录。
        log: (line) => console.warn(line),
      })
      : isOpencodePendingHitlListRequest(method, normalizeOpencodeProxyPath(proxyPath))
        && !clientTargetedDirectory && workspace && directory
        ? await aggregatePendingHitlList({
          path: normalizeOpencodeProxyPath(proxyPath),
          directories: resolveSessionlessReplyDirectories({
            rootDirectory: directory,
            sessionSubdirectories: resolveWorkspaceSessionSubdirectories(workspace),
            isTouched: hasOpencodeDirectoryBeenTouched,
          }),
          send: sendToDirectory,
        })
      : isSessionlessReplyRequest(method, normalizeOpencodeProxyPath(proxyPath)) && workspace && directory
        ? await (async () => {
          // 协调器在场且是本地工作区时，候选只取**这台引擎上确实有实例**的目录：协调器确认就绪的，
          // 加上各入口登记过 engine contact 的（代理 fail-open、服务端内部按目录建的客户端——
          // 它们的实例协调器不参与建立，但确实存在）。
          // 不拿 touched 近似：它可能把冷目录算进来，而一次 reply 不值得付 60–120s 冷启动，且引擎
          // 重启后 pending 本就不存在、冷启也找不回来。root 也一样——它只是候选之一，没有实例事实
          // 就不发（末位兜底 ≠ 无条件发）。
          // 协调器缺省时保持旧口径（touched + root 首选），不新增失败面。
          const subdirectories = resolveWorkspaceSessionSubdirectories(workspace);
          const live = workspace.workspaceType === "local" && input.instancePreparation
            ? await input.instancePreparation.liveDirectories([directory, ...subdirectories])
            : undefined;
          const candidates = resolveSessionlessReplyDirectories({
            rootDirectory: directory,
            sessionSubdirectories: subdirectories,
            isTouched: live ? (candidate) => live.has(candidate) : hasOpencodeDirectoryBeenTouched,
            rootOrder: live ? "last" : "first",
          });
          // 客户端定向目录（渲染层带上的会话真实目录，已在上面过归属护栏）排最前：它是「这条 pending
          // 属于哪个目录」的确定声明，命中时完全不必碰其它目录。
          const directories = withPreferredReplyDirectory(
            clientTargetedDirectory ? targetDirectory : null,
            live ? candidates.filter((candidate) => live.has(candidate)) : candidates,
          );
          if (directories.length === 0) {
            // 一个可打的目录都没有：不发任何请求（冷目录一被发就冷启），按引擎同形状的 not-found 收口，
            // 渲染层照旧按「已处理/已失效」清卡。
            return sessionlessReplyNotFoundResponse(normalizeOpencodeProxyPath(proxyPath));
          }
          return sendSessionlessReply({
            baseUrl,
            proxyPath,
            search,
            headers,
            body,
            directories,
            markTouched: markOpencodeDirectoryTouched,
            send: sendUpstreamWithGuard,
            coordinate: (target, send) => coordinateDirectoryRequest(target, send, false),
          });
        })()
        : workspace && abortMatch
          ? await outputLength.stop(
            { workspaceId: workspace.id, sessionId: decodeURIComponent(abortMatch[1]) },
            () => withInitializedInstance(sendUpstreamWithGuard, input.request.signal),
          )
          : await withInitializedInstance(sendUpstreamWithGuard, input.request.signal);
  // 发送只与显式配置重载排序，不触发技能发布、校验或恢复。
  const startsRun = method === "POST" && /^\/session\/[^/]+\/(prompt_async|message|shell)$/.test(normalizeOpencodeProxyPath(proxyPath));
  const requestResponse = () => startsRun && !(recoveryIdentity && recoverySessionId) && workspace?.workspaceType !== "remote" && directory
    ? configurationReloads.get(input.config)!.admit(performRequest)
    : !startsRun && !abortMatch && !sessionlessReplyRead && !directoryIndependentRead && !normalizedPath.endsWith("/event") && workspace?.workspaceType === "local"
      ? configurationReloads.get(input.config)!.read(performRequest)
      : performRequest();
  if (pendingReuse && workspace) {
    const { store, sourceSessionId, requiresClaim } = pendingReuse;
    const claim = await withWorkspaceFiles(input.config, workspace, async () => store.claimReusedDirectory(sourceSessionId, input.config));
    let requestStarted = false;
    const localWorkspace = workspace;
    prepareDirectory = async () => {
      cancelEmptyDirRelease(localWorkspace.path, sourceSessionId);
      const releasing = emptyDirReleaseJobs.get(emptyDirReleaseKey(localWorkspace.path, sourceSessionId));
      if (releasing) await raceAbort(releasing, input.request.signal);
      assertServerExecutionCurrent(input.config);
      const current = resolveReusedSessionDirectory({ config: input.config, workspace: localWorkspace, sourceSessionId, body });
      if ((requiresClaim && !claim) || current.kind !== "reuse" || current.directory !== directory) {
        throw new ApiError(404, "session_directory_source_unavailable", "Source session directory is no longer available");
      }
      if (claim && !await withWorkspaceFiles(input.config, localWorkspace, async () => store.ensureBoundDir(sourceSessionId))) throw new ApiError(404, "session_directory_source_unavailable", "Source session directory is no longer available");
    };
    directoryRequestStarted = () => { requestStarted = true; };
    try {
      const response = await requestResponse();
      if (!response.ok) claim?.release();
      const buffer = await response.arrayBuffer();
      const sessionId = response.ok ? createdSessionId(buffer) : null;
      assertServerExecutionCurrent(input.config);
      if (claim && sessionId) claim.attach(sessionId);
      return sanitizeProxyResponse(new Response(buffer, { status: response.status, headers: response.headers }));
    } catch (error) {
      // 已下单但回执不确定时保留来源保护；来源解绑或本服务停止时再回收。
      if (!requestStarted) claim?.release();
      throw error;
    }
  }
  const response = await requestResponse();
  assertServerExecutionCurrent(input.config);

  const deletedSession = method === "DELETE" && response.ok && workspace?.workspaceType !== "remote"
    ? normalizeOpencodeProxyPath(proxyPath).match(/^\/session\/([^/]+)$/) : null;
  if (deletedSession) {
    const deletedSessionId = decodeURIComponent(deletedSession[1]);
    // 删除成功即结束该会话的恢复与重试；上下文清理失败也不能继续恢复已删除的会话。
    if (workspace) runRecoveries.get(input.config)?.abandonSession(workspace.id, deletedSessionId);
    if (workspace?.workspaceType === "local") {
      releaseReusedSessionDirectory(input.config, workspace, deletedSessionId);
    }
    await withServerFiles(() => removeSessionContextUsage(input.config, deletedSessionId));
  }

  // /provider 切片（设计 §6.2 P-1）：调用方（模型就绪等热路径）显式 opt-in 时，
  // 把全量 catalog 响应裁到 connected+custom provider 的模型——实测全量 5.49MB
  // （207 provider / 7249 模型，connected 仅 9），切片后 <200KB，消除「引擎温但
  // 忙」时 10s 超时的体积根因。规则在 @openwork/types/provider-slice 单一实现；
  // 服务端是主实现点（桌面 main 中转与 web 直连都经过这里）。
  if (
    providerSliceRequested &&
    method === "GET" &&
    normalizeOpencodeProxyPath(proxyPath) === "/provider" &&
    response.ok
  ) {
    const buffer = await response.arrayBuffer();
    let sliced: ReturnType<typeof sliceProviderListForConnected> = null;
    try {
      sliced = sliceProviderListForConnected(JSON.parse(new TextDecoder().decode(buffer)));
    } catch {
      // 解析失败按原样透传——契约层不猜。
    }
    if (sliced) {
      const slicedHeaders = new Headers(response.headers);
      slicedHeaders.delete("content-length");
      return sanitizeProxyResponse(
        new Response(JSON.stringify(sliced), { status: response.status, headers: slicedHeaders }),
      );
    }
    return sanitizeProxyResponse(
      new Response(buffer, { status: response.status, headers: response.headers }),
    );
  }

  // Create in the default workspace: buffer the (small JSON) response, read the
  // new session id, and bind it to the subdir we allocated. On any parse failure
  // we skip binding — listDirs() self-heals the list from the on-disk subdirs.
  if (pendingCreateBind && response.ok) {
    const buffer = await response.arrayBuffer();
    const binding = pendingCreateBind;
    if (workspace) {
      await withWorkspaceFiles(input.config, workspace, async () => {
        try {
          const sessionId = createdSessionId(buffer);
          if (sessionId) binding.store.bind(sessionId, binding.dirId);
        } catch {
          // 文件写入失败保留既有扫描自愈；身份与路径校验在此 catch 之外。
        }
      });
    }
    return sanitizeProxyResponse(new Response(buffer, { status: response.status, headers: response.headers }));
  }
  if (pendingCreateBind && workspace && !response.ok) {
    // 引擎明确拒绝创建（非 2xx）：就地结算这条预留——清票据，并回收仍为空的目录
    // （默认工作区的 listDirs 磁盘扫描会把它当成会话子目录，多一个重载目标、多一个可
    // 能被唤醒的冷目录）。超时/断连走的是抛错路径，不在这里——那时引擎可能已建好会话，
    // 只结清本次启动的在途登记，持久票据留给后续启动清理。
    const binding = pendingCreateBind;
    const settled = await withWorkspaceFiles(input.config, workspace, async () => binding.store.discardReservedDir(binding.dirId));
    console.log(
      `[opencode] 创建被拒绝，已结算预留: ${pendingCreateBind.dirId}` +
        `（票据清除=${settled.ticketCleared}，空目录回收=${settled.dirRemoved}）`,
    );
  }

  if (workspace && response.ok && method === "GET") {
    if (isOpencodeEventStreamRequest(method, normalizedPath) && response.body) {
      return sanitizeProxyResponse(new Response(mergeOutputLengthSse(response.body, workspace.id, outputLength), {
        status: response.status, headers: response.headers,
      }));
    }
    const messagesMatch = normalizedPath.match(/^\/session\/([^/]+)\/message(?:\/([^/]+))?$/);
    if (messagesMatch || normalizedPath === "/session/status") {
      const readStartedAt = Date.now();
      const data: unknown = await response.json();
      const readMs = Date.now() - readStartedAt;
      const messageScope = messagesMatch
        ? { workspaceId: workspace.id, sessionId: decodeURIComponent(messagesMatch[1]) }
        : null;
      let settleMs = 0;
      if (messageScope) {
        const settleStartedAt = Date.now();
        await outputLength.settleRestarted(
          messageScope,
          createWorkspaceOpencodeClient(input.config, workspace, directory ?? undefined),
        );
        settleMs = Date.now() - settleStartedAt;
      }
      const projected = normalizedPath === "/session/status"
        ? outputLength.projectStatusResponse(workspace.id, data)
        : messageScope
          ? outputLength.projectMessageResponse(messageScope, data)
          : data;
      const text = JSON.stringify(workspace.workspaceType === "local" ? projectResponseModelPayload(projected) : projected);
      // 现场可观测性（Phase 0）：message 读路径的引擎读取/结算/序列化耗时与响应字节，
      // 用于区分「引擎慢」还是「载荷大」。status 聚合另有 [status-fanout] 打点。
      if (messagesMatch) {
        const totalMs = Date.now() - readStartedAt;
        const bytes = Buffer.byteLength(text);
        if (totalMs >= 1000 || bytes >= 1_000_000) {
          console.warn(`[oc-proxy] ${JSON.stringify({
            path: normalizedPath,
            readMs,
            settleMs,
            totalMs,
            bytes,
          })}`);
        }
      }
      const responseHeaders = new Headers(response.headers);
      responseHeaders.delete("content-length"); responseHeaders.delete("content-encoding");
      return sanitizeProxyResponse(new Response(text, { status: response.status, headers: responseHeaders }));
    }
  }
  return sanitizeProxyResponse(response);
}

/**
 * Local-workspace live event stream. opencode's `/event` is scoped to a single
 * directory, so it can't carry the per-session subdirs every local workspace
 * creates. We instead proxy the aggregated `/global/event` (every directory's
 * events tagged with `directory`), keep only frames whose directory is within
 * this workspace's subtree, and unwrap `{ directory, payload }` → `payload` so
 * the client's existing `/event` parser is unchanged. Other workspaces' events
 * on the shared host are filtered out here.
 */
async function proxyLocalWorkspaceEventStream(input: {
  config: ServerConfig;
  workspace: WorkspaceInfo;
  baseUrl: string;
  headers: Headers;
  signal: AbortSignal;
  runRecovery: RunRecoveryCoordinator;
}): Promise<Response> {
  const headers = new Headers(input.headers);
  headers.delete("x-opencode-directory");
  const auth = resolveWorkspaceOpencodeConnection(input.config, input.workspace).authHeader ?? null;
  if (auth) headers.set("Authorization", auth);

  const targetUrl = buildOpencodeProxyUrl(input.baseUrl, "/global/event", "");
  assertServerExecutionCurrent(input.config);
  const upstream = await fetch(targetUrl, { method: "GET", headers, signal: input.signal });
  if (!upstream.ok || !upstream.body) {
    return sanitizeProxyResponse(upstream);
  }

  const workspaceRoot = resolveOpencodeDirectory(input.workspace) ?? input.workspace.path;
  // C3 归属过滤：嵌套子工作区（默认根内建区，合法）的目录也在本工作区子树内，
  // 「子树内」不足以划界——按最长前缀归属丢弃归其他工作区的帧。realpath 按
  // 目录缓存（与 transform 内部缓存同粒度），登记口径与列表/归属一致。
  const ownershipRealpathCache = new Map<string, string>();
  const ownershipRealpath = (path: string): string => {
    const cached = ownershipRealpathCache.get(path);
    if (cached !== undefined) return cached;
    const resolved = realpathBestEffort(path);
    ownershipRealpathCache.set(path, resolved);
    return resolved;
  };
  const ownerFilter = (directory: string): boolean =>
    resolveOwningWorkspace(directory, workspaceOwnershipEntries(input.config), sep, {
      realpath: ownershipRealpath,
    }) === input.workspace.id;
  const body = upstream.body
    .pipeThrough(new TextDecoderStream())
    .pipeThrough(createGlobalEventSseTransform(workspaceRoot, sep, {
      // opencode 上报的 location.directory 是 realpath 后的；工作区根若穿过符号
      // 链接（macOS /var→/private/var）或仅大小写不同（默认 APFS 不敏感），裸
      // 字符串比较会把本工作区事件整批静默丢弃——归一后再比，失配告警一次。
      realpath: realpathBestEffort,
      spelling: engineDirectorySpelling,
      onMismatch: (directory) => console.warn(
        `[opencode] /global/event frame dropped: directory outside workspace ${workspaceRoot}: ${directory}`,
      ),
      ownerFilter,
      onOwnedElsewhere: (directory) => console.warn(
        `[opencode] /global/event frame dropped: directory owned by nested workspace (not ${input.workspace.id}): ${directory}`,
      ),
    }))
    .pipeThrough(createResponseModelSseTransform())
    .pipeThrough(new TextEncoderStream());

  const responseHeaders = new Headers();
  responseHeaders.set("Content-Type", "text/event-stream");
  responseHeaders.set("Cache-Control", "no-cache, no-transform");
  responseHeaders.set("Connection", "keep-alive");
  return new Response(
    mergeRunRecoverySse(
      mergeOutputLengthSse(body, input.workspace.id, outputLengthFor(input.config)),
      input.workspace.id, input.runRecovery,
    ),
    { status: 200, headers: responseHeaders },
  );
}

/** 普通创建与内部复用创建共用同一回执解析，坏回执不猜测会话身份。 */
function createdSessionId(buffer: ArrayBuffer): string | null {
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(buffer));
    const id = parsed && typeof parsed === "object" ? Reflect.get(parsed, "id") : null;
    return typeof id === "string" ? id : null;
  } catch { return null; }
}

/** 已决定收起的空目录。停止请求打到这些目录会把实例重新拉起来，空文件夹就删不掉。 */
const withdrawnEmptyDirs = new Set<string>();
/** 发消息会作废进行中的收起，避免把刚重新开始的一轮拆掉。 */
const emptyDirReleaseEpoch = new Map<string, number>();
/** 同一会话只跑一条收起任务：多条 /event 订阅会重复收到 session.idle。 */
const emptyDirReleaseJobs = new Map<string, Promise<void>>();
const emptyDirectoryObservers = new WeakMap<ServerConfig, { subscriptions: Map<EngineEventHub, () => void>; signal: AbortSignal }>();

/** 只有引擎已确认删除，才释放占用；最后一个占用解除后重新评估原目录。 */
function releaseReusedSessionDirectory(config: ServerConfig, workspace: WorkspaceInfo, sessionId: string): void {
  const store = new SessionSubdirStore(workspace.path);
  const sourceSessionId = store.reusedDirectorySource(sessionId);
  const dirId = store.resolveDir(sessionId);
  store.releaseReusedDirectory(sessionId);
  if (!sourceSessionId || !dirId) return;
  const connection = resolveWorkspaceOpencodeConnection(config, workspace);
  const baseUrl = connection.baseUrl?.trim();
  if (!baseUrl) return;
  const headers = new Headers();
  if (connection.authHeader) headers.set("Authorization", connection.authHeader);
  scheduleEmptyTaskDirRelease({ config, workspaceId: workspace.id, workspacePath: workspace.path, eventDirectory: join(workspace.path, dirId), sessionId: sourceSessionId, baseUrl, headers });
}

function ensureEmptyDirectoryObserver(config: ServerConfig, workspace: WorkspaceInfo): void {
  const observer = emptyDirectoryObservers.get(config);
  if (!observer || observer.signal.aborted || workspace.workspaceType !== "local") return;
  const { subscriptions } = observer;
  const connection = resolveWorkspaceOpencodeConnection(config, workspace);
  const baseUrl = connection.baseUrl?.trim();
  if (!baseUrl) return;
  const headers = new Headers();
  if (connection.authHeader) headers.set("Authorization", connection.authHeader);
  const hub = getEngineEventHub({ baseUrl, headers: connection.authHeader ? { Authorization: connection.authHeader } : {} });
  if (subscriptions.has(hub)) return;
  subscriptions.set(hub, hub.subscribe((event) => {
    if (event.type !== "session.idle" || !event.directory || !event.sessionID) return;
    const owner = resolveOwningWorkspace(event.directory, workspaceOwnershipEntries(config), sep, { realpath: realpathBestEffort, spelling: engineDirectorySpelling });
    const current = config.workspaces.find((entry) => entry.id === owner && entry.workspaceType === "local");
    if (!current) return;
    const active = resolveWorkspaceOpencodeConnection(config, current);
    if (active.baseUrl?.trim() !== baseUrl || active.authHeader !== connection.authHeader) return;
    const store = new SessionSubdirStore(current.path);
    const dirId = store.resolveDir(event.sessionID);
    if (!dirId || engineDirectoryKey(join(current.path, dirId)) !== engineDirectoryKey(event.directory)) return;
    scheduleEmptyTaskDirRelease({ config, workspaceId: current.id, workspacePath: current.path, eventDirectory: event.directory, sessionId: store.reusedDirectorySource(event.sessionID) ?? event.sessionID, baseUrl, headers });
  }));
}
/**
 * 会话 worker 默认空闲约 5 分钟才退出，它自己的 rule.watch 会一直占着时间戳目录。
 * 后端 POST /instance/dispose 只释放主进程实例，杀不掉 worker；空缓存上再 dispose
 * 反而会 create→watch→dispose。所以 dispose 只做一次，删目录重试要覆盖 worker 回收窗口。
 */
const EMPTY_DIR_RMDIR_BUDGET_MS = 6 * 60 * 1000;

function emptyDirReleaseKey(workspacePath: string, sessionId: string): string {
  return `${engineDirectoryKey(workspacePath)}\0${sessionId}`;
}

function currentEmptyDirReleaseEpoch(workspacePath: string, sessionId: string): number {
  return emptyDirReleaseEpoch.get(emptyDirReleaseKey(workspacePath, sessionId)) ?? 0;
}

function cancelEmptyDirRelease(workspacePath: string, sessionId: string): void {
  const key = emptyDirReleaseKey(workspacePath, sessionId);
  emptyDirReleaseEpoch.set(key, (emptyDirReleaseEpoch.get(key) ?? 0) + 1);
}

function withdrawEmptyDir(directory: string): void {
  withdrawnEmptyDirs.add(engineDirectoryKey(directory));
}

function clearWithdrawnEmptyDir(directory: string): void {
  withdrawnEmptyDirs.delete(engineDirectoryKey(directory));
}

function isWithdrawnEmptyDir(directory: string): boolean {
  return withdrawnEmptyDirs.has(engineDirectoryKey(directory));
}

/**
 * 一轮结束且任务目录里没有文件时收起它。引擎会监听这个目录，直接删除会被占用拒绝，
 * 所以先等该目录实例释放完，再删。绑定和目录名都保留。
 */
function scheduleEmptyTaskDirRelease(input: {
  config: ServerConfig;
  workspaceId: string;
  workspacePath: string;
  eventDirectory: string;
  sessionId: string;
  baseUrl: string;
  headers: Headers;
}): void {
  const signal = emptyDirectoryObservers.get(input.config)?.signal;
  if (!signal || signal.aborted) return;
  const workspace = input.config.workspaces.find((entry) => entry.id === input.workspaceId);
  if (!workspace) return;
  const assertCurrent = captureReloadTarget(input.config, workspace).assertCurrent;
  const key = emptyDirReleaseKey(input.workspacePath, input.sessionId);
  if (emptyDirReleaseJobs.has(key)) return;
  const store = new SessionSubdirStore(input.workspacePath);
  const headers: Record<string, string> = {};
  const authorization = input.headers.get("authorization");
  if (authorization) headers.Authorization = authorization;
  const epoch = currentEmptyDirReleaseEpoch(input.workspacePath, input.sessionId);
  const job = (async () => {
    // 交付插件也在这条 session.idle 上写文件；权限询问可能紧跟在 idle 之后。
    // 等它们落地再判断，避免把还在用的空目录拆掉，或把即将写入的目录当成空目录。
    await new Promise((resolve) => setTimeout(resolve, 400));
    if (signal.aborted) return;
    const target = store.emptyFlatBoundDirectory(input.sessionId);
    if (!target || engineDirectoryKey(target) !== engineDirectoryKey(input.eventDirectory)) return;
    await releaseEmptyTaskDir({
      config: input.config,
      workspaceId: input.workspaceId,
      store,
      sessionId: input.sessionId,
      directory: target,
      baseUrl: input.baseUrl,
      headers,
      workspacePath: input.workspacePath,
      signal,
      epoch,
      assertCurrent,
    });
  })();
  emptyDirReleaseJobs.set(key, job);
  void job.catch(error => {
    if (!signal.aborted) console.warn("[opencode] 空任务目录回收失败，保留目录", error);
  }).finally(() => {
    if (emptyDirReleaseJobs.get(key) === job) emptyDirReleaseJobs.delete(key);
  });
}

/** 启动时补收仍被引擎占用的空任务目录。引擎没起来或仍在等人确认时保留目录。 */
function releaseLockedEmptyTaskDirs(config: ServerConfig): void {
  for (const workspace of config.workspaces) {
    if (workspace.workspaceType !== "local") continue;
    const connection = resolveWorkspaceOpencodeConnection(config, workspace);
    const baseUrl = connection.baseUrl?.trim() ?? "";
    if (!baseUrl) continue;
    const headers = new Headers();
    if (connection.authHeader) headers.set("Authorization", connection.authHeader);
    const store = new SessionSubdirStore(workspace.path);
    for (const { sessionId, directory } of store.listEmptyFlatBoundDirectories()) {
      scheduleEmptyTaskDirRelease({ config, workspaceId: workspace.id, workspacePath: workspace.path, eventDirectory: directory, sessionId, baseUrl, headers });
    }
  }
}

async function releaseEmptyTaskDir(input: {
  config: ServerConfig;
  workspaceId: string;
  store: SessionSubdirStore;
  sessionId: string;
  directory: string;
  baseUrl: string;
  headers: Record<string, string>;
  workspacePath: string;
  epoch: number;
  signal: AbortSignal;
  assertCurrent: () => void;
}): Promise<void> {
  const workspace = input.config.workspaces.find((entry) => entry.id === input.workspaceId);
  if (!workspace || engineDirectoryKey(workspace.path) !== engineDirectoryKey(input.workspacePath)) return;
  const isCurrent = () => {
    try { input.assertCurrent(); } catch { return false; }
    if (input.signal.aborted || currentEmptyDirReleaseEpoch(input.workspacePath, input.sessionId) !== input.epoch) return false;
    const workspace = input.config.workspaces.find(entry => entry.id === input.workspaceId);
    if (!workspace || workspace.workspaceType !== "local" || engineDirectoryKey(workspace.path) !== engineDirectoryKey(input.workspacePath)) return false;
    const connection = resolveWorkspaceOpencodeConnection(input.config, workspace);
    if (connection.baseUrl?.trim() !== input.baseUrl || (connection.authHeader ?? null) !== (input.headers.Authorization ?? null)) return false;
    if (resolveOwningWorkspace(input.directory, workspaceOwnershipEntries(input.config), sep, { realpath: realpathBestEffort, spelling: engineDirectorySpelling }) !== workspace.id) return false;
    const current = input.store.emptyFlatBoundDirectory(input.sessionId);
    return current !== null && engineDirectoryKey(current) === engineDirectoryKey(input.directory);
  };
  const canDispose = async () => {
    if (!isCurrent()) return false;
    if (await sessionNeedsDirectory({ baseUrl: input.baseUrl, directory: input.directory, headers: input.headers, signal: input.signal, assertCurrent: input.assertCurrent })) return false;
    return isCurrent();
  };
  const dispose = async () => {
    input.assertCurrent();
    withdrawEmptyDir(input.directory);
    await disposeOpencodeInstanceAndWait({ baseUrl: input.baseUrl, directory: input.directory, headers: input.headers, signal: input.signal, assertCurrent: input.assertCurrent });
  };
  try {
    const preparation = instancePreparations.get(input.config);
    if (preparation) {
      // 与初始化、宿主请求和显式重载共用同目录门禁；释放后同步作废就绪事实。
      const result = await preparation.runReload(
        { connectionId: input.baseUrl, authHeader: input.headers.Authorization ?? null, directory: input.directory },
        dispose,
        { signal: input.signal, canDispose },
      );
      if (!result.disposed) return;
    } else {
      if (!await canDispose()) return;
      await dispose();
    }
  } catch (error) {
    if (!input.signal.aborted) console.warn(`[opencode] 无法确认空任务目录可回收，保留目录: ${input.directory}`, error instanceof Error ? error.message : error);
    clearWithdrawnEmptyDir(input.directory);
    return;
  }
  // 主进程实例释放后，会话 worker 仍可能占着目录（默认约 5 分钟空闲才退出）。
  // 只重试删除，不再二次 dispose——空缓存上的 dispose 会先建实例再拆，反而加锁。
  const deadline = Date.now() + EMPTY_DIR_RMDIR_BUDGET_MS;
  let attempt = 0;
  while (Date.now() < deadline) {
    if (!isCurrent()) {
      clearWithdrawnEmptyDir(input.directory);
      return;
    }
    if (await withWorkspaceFiles(input.config, workspace, async () => isCurrent() && input.store.releaseEmptyBoundDir(input.sessionId))) {
      unmarkOpencodeDirectory(input.directory);
      console.log(`[opencode] 收起无文件的任务目录: ${input.directory}`);
      return;
    }
    if (!input.store.emptyFlatBoundDirectory(input.sessionId)) {
      if (existsSync(input.directory)) clearWithdrawnEmptyDir(input.directory);
      return;
    }
    attempt += 1;
    await new Promise((resolve) => setTimeout(resolve, attempt <= 40 ? 200 : 2_000));
  }
  if (existsSync(input.directory)) {
    console.warn(`[opencode] 空任务目录仍被占用，稍后或启动时再收: ${input.directory}`);
  }
}

async function sessionNeedsDirectory(input: {
  baseUrl: string;
  directory: string;
  headers: Record<string, string>;
  signal: AbortSignal;
  assertCurrent: () => void;
}): Promise<boolean> {
  const headers = { ...input.headers, "x-opencode-directory": encodeOpencodeDirectoryHeader(input.directory) };
  const lists = await Promise.all(["/permission", "/question"].map(async (pathname) => {
    const url = new URL(input.baseUrl);
    url.pathname = pathname;
    url.search = "";
    url.searchParams.set("directory", input.directory);
    input.assertCurrent();
    const response = await fetch(url, { headers, signal: AbortSignal.any([input.signal, AbortSignal.timeout(5_000)]) });
    if (!response.ok) throw new Error(`${pathname} ${response.status}`);
    const body: unknown = await response.json();
    if (!Array.isArray(body)) throw new Error(`${pathname} 响应不是列表`);
    return body;
  }));
  const statusUrl = new URL("/session/status", input.baseUrl);
  statusUrl.searchParams.set("directory", input.directory);
  input.assertCurrent();
  const response = await fetch(statusUrl, { headers, signal: AbortSignal.any([input.signal, AbortSignal.timeout(5_000)]) });
  if (!response.ok) throw new Error(`/session/status ${response.status}`);
  const statuses = parseSessionStatusMap(await response.text());
  if (!statuses) throw new Error("会话状态响应不是有效状态表");
  // 内部整理可能刚结束，来源会话却已再次运行；不能只看被删除的内部会话。
  if (Object.values(statuses).some(status => status.type !== "idle")) return true;
  // 释放的是整个目录实例；子会话或身份不完整的待确认项同样不能丢弃。
  return lists.some(list => list.length > 0);
}

function sanitizeProxyResponse(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.delete("content-encoding");
  headers.delete("transfer-encoding");
  headers.delete("content-length");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function jsonResponse(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function withCors(response: Response, request: Request, config: ServerConfig) {
  const origin = request.headers.get("origin");
  const allowedOrigins = config.corsOrigins;
  let allowOrigin: string | null = null;
  if (allowedOrigins.includes("*")) {
    allowOrigin = "*";
  } else if (origin && allowedOrigins.includes(origin)) {
    allowOrigin = origin;
  }

  if (!allowOrigin) return response;
  const headers = new Headers(response.headers);
  headers.set("Access-Control-Allow-Origin", allowOrigin);
  headers.set(
    "Access-Control-Allow-Headers",
    "Authorization, Content-Type, X-MobileWork-Execution-Context, Idempotency-Key, X-OpenWork-Host-Token, X-OpenWork-Client-Id, X-OpenCode-Directory, X-Opencode-Directory, x-opencode-directory, X-MW-Provider-Slice, x-mw-provider-slice, X-MW-Session-Directory-Source, x-mw-session-directory-source",
  );
  headers.set("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
  headers.set("Vary", "Origin");
  return new Response(response.body, { status: response.status, headers });
}

async function requireClient(request: Request, config: ServerConfig, tokens: TokenService): Promise<Actor> {
  const header = request.headers.get("authorization") ?? "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  const token = match?.[1];
  if (!token) {
    throw new ApiError(401, "unauthorized", "Invalid bearer token");
  }
  const scope = await tokens.scopeForToken(token);
  if (!scope) {
    throw new ApiError(401, "unauthorized", "Invalid bearer token");
  }
  const clientId = request.headers.get("x-openwork-client-id") ?? undefined;
  return { type: "remote", clientId, tokenHash: hashToken(token), scope };
}

function requireHostToken(request: Request, config: ServerConfig): Actor {
  const hostToken = request.headers.get("x-openwork-host-token");
  if (hostToken && hostToken === config.hostToken) {
    return { type: "host", tokenHash: hashToken(hostToken), scope: "owner" };
  }
  throw new ApiError(401, "unauthorized", "Invalid host token");
}

async function requireHost(request: Request, config: ServerConfig, tokens: TokenService): Promise<Actor> {
  const hostToken = request.headers.get("x-openwork-host-token");
  if (hostToken && hostToken === config.hostToken) {
    return { type: "host", tokenHash: hashToken(hostToken), scope: "owner" };
  }

  const header = request.headers.get("authorization") ?? "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  const bearer = match?.[1];
  if (!bearer) {
    throw new ApiError(401, "unauthorized", "Invalid host token");
  }
  const scope = await tokens.scopeForToken(bearer);
  if (scope !== "owner") {
    throw new ApiError(401, "unauthorized", "Invalid host token");
  }
  const clientId = request.headers.get("x-openwork-client-id") ?? undefined;
  return { type: "remote", clientId, tokenHash: hashToken(bearer), scope };
}

function buildCapabilities(config: ServerConfig): Capabilities {
  const writeEnabled = !config.readOnly;
  const schemaVersion = 1;
  const sandboxBackend = resolveSandboxBackend();
  const sandboxEnabled = resolveSandboxEnabled(sandboxBackend);
  const inboxEnabled = resolveInboxEnabled();
  const outboxEnabled = resolveOutboxEnabled();
  const maxBytes = resolveInboxMaxBytes();
  const toyUiEnabled = resolveToyUiEnabled();
  const browserProvider = resolveBrowserProvider();
  const opencodeConfigured = config.workspaces.some((workspace) => Boolean(workspace.baseUrl?.trim()));
  return {
    schemaVersion,
    serverVersion: SERVER_VERSION,
    skills: { read: true, write: writeEnabled, source: "openwork", mutation: "sparse-v1" },
    hub: {
      skills: {
        read: true,
        install: writeEnabled,
        repo: { owner: "different-ai", name: "openwork-hub", ref: "main" },
      },
    },
    plugins: { read: true, write: writeEnabled },
    mcp: { read: true, write: writeEnabled },
    commands: { read: true, write: writeEnabled },
    config: { read: true, write: writeEnabled },

    sandbox: { enabled: sandboxEnabled, backend: sandboxBackend },
    ui: { toy: toyUiEnabled },
    tokens: { scoped: true, scopes: ["owner", "collaborator", "viewer"] },
    proxy: {
      opencode: opencodeConfigured,
    },
    toolProviders: {
      browser: browserProvider,
      files: {
        injection: writeEnabled && inboxEnabled,
        outbox: outboxEnabled,
        resultFileFinalizer: true,
        inboxPath: INBOX_PATH_HINT,
        outboxPath: OUTBOX_PATH_HINT,
        artifactDirName: TASK_ARTIFACT_DIR_NAME_PATTERN,
        maxBytes,
      },
    },
  };
}

function resolveSandboxBackend(): Capabilities["sandbox"]["backend"] {
  const raw = (serverEnvironment().MOBILEWORK_SANDBOX_BACKEND ?? "").trim().toLowerCase();
  if (raw === "docker") return "docker";
  if (raw === "container") return "container";
  return "none";
}

function resolveSandboxEnabled(backend: Capabilities["sandbox"]["backend"]): boolean {
  const raw = (serverEnvironment().MOBILEWORK_SANDBOX_ENABLED ?? "").trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(raw)) return true;
  if (["0", "false", "no", "off"].includes(raw)) return false;
  return backend !== "none";
}

function resolveInboxEnabled(): boolean {
  const raw = (serverEnvironment().MOBILEWORK_INBOX_ENABLED ?? "").trim().toLowerCase();
  if (!raw) return true;
  return ["1", "true", "yes", "on"].includes(raw);
}

function resolveOutboxEnabled(): boolean {
  const raw = (serverEnvironment().MOBILEWORK_OUTBOX_ENABLED ?? "").trim().toLowerCase();
  if (!raw) return true;
  return ["1", "true", "yes", "on"].includes(raw);
}

function resolveInboxMaxBytes(): number {
  const raw = (serverEnvironment().MOBILEWORK_INBOX_MAX_BYTES ?? "").trim();
  const parsed = raw ? Number(raw) : NaN;
  if (Number.isFinite(parsed) && parsed > 0) {
    return Math.min(Math.trunc(parsed), 250_000_000);
  }
  return 200_000_000;
}

function resolveToyUiEnabled(): boolean {
  const raw = (serverEnvironment().MOBILEWORK_TOY_UI ?? "").trim().toLowerCase();
  if (!raw) return true;
  return ["1", "true", "yes", "on"].includes(raw);
}

// Dev-only log sink target. When MOBILEWORK_DEV_LOG_FILE is set to a path, the
// /dev/log endpoint accepts JSON payloads and appends them to that file so an
// operator can `tail -f` the file to see live browser activity. Returning null
// disables the endpoint entirely.
function resolveDevLogPath(): string | null {
  const raw = (serverEnvironment().MOBILEWORK_DEV_LOG_FILE ?? "").trim();
  return raw.length > 0 ? raw : null;
}

function resolveBrowserProvider(): Capabilities["toolProviders"]["browser"] {
  const raw = (serverEnvironment().MOBILEWORK_BROWSER_PROVIDER ?? "").trim().toLowerCase();
  if (raw === "sandbox-headless") {
    return { enabled: true, placement: "in-sandbox", mode: "headless" };
  }
  if (raw === "host-interactive") {
    return { enabled: true, placement: "host-machine", mode: "interactive" };
  }
  if (raw === "client-interactive") {
    return { enabled: true, placement: "client-machine", mode: "interactive" };
  }
  return { enabled: false, placement: "external", mode: "none" };
}

/**
 * Per-session inbox: uploaded files land inside the session's own directory so
 * they don't collide across sessions, and so the model — whose CWD is that same
 * directory — can open them by the relative path we inject into the prompt.
 * 落点按会话目录形态（classifySessionDirValue，见 session-subdir-map.ts）分流：
 *
 * - Flat（映射值 = 时间目录名，新会话唯一形态）：inbox 放**会话目录内**
 *   （`<root>/<ts>/.mobilework/inbox/<sid>/`；时间目录 = 会话目录 = 模型 CWD），
 *   按 sessionId 隔离；模型直接以 `<INBOX_REL_PREFIX>/<sid>` 相对路径读取——
 *   无 `../`，不存在锚点错位问题。
 * - Composite（历史复合 `<容器>/<ts>`，扁平化前默认空间数据）：inbox 在父目录
 *   （容器）按 sessionId 隔离，模型经 `../<INBOX_REL_PREFIX>/<sid>` 读取——
 *   老会话位置不变。
 * - Legacy（早期随机 dirId）：inbox 在会话子目录内，dirId 本身隔离，无 sid 段
 *   （前缀 `INBOX_REL_PREFIX`）。
 * - 其他工作区（会话共享根）或无子目录映射的会话：按 sessionId 隔离在根 inbox
 *   下（`<INBOX_REL_PREFIX>/<sid>`）。
 * - No sessionId（legacy / 非会话调用方）：fall back to the workspace-root
 *   inbox — identical to the previous behavior.
 *
 * `dir` is the absolute on-disk inbox directory; `relPrefix` is the path of that
 * directory relative to the model's working directory (used to build the path we
 * hand back to the client for prompt injection). Centralizing the "relative to
 * what" decision here keeps the client from having to know about subdirs.
 * On-disk locations come from `./workspace-runtime-dir.ts` (single source).
 */
export function resolveSessionInbox(
  workspace: WorkspaceInfo,
  sessionId: string | null | undefined,
): { dir: string; relPrefix: string } {
  const sid = (sessionId ?? "").trim();
  if (sid) {
    const subdir = resolveSessionSubdirDirectory(workspace, sid);
    if (subdir) {
      if (isTimestampDirId(basename(subdir))) {
        const raw = new SessionSubdirStore(workspace.path).resolveDir(sid) ?? "";
        if (classifySessionDirValue(raw) === "composite") {
          // 历史复合形态：inbox 放容器（时间目录父目录）并按 sid 隔离。
          return {
            dir: join(resolveInboxDir(dirname(subdir)), sid),
            relPrefix: `../${INBOX_REL_PREFIX}/${sid}`,
          };
        }
        // 扁平形态：inbox 放会话目录（= 时间目录 = 模型 CWD）内并按 sid 隔离。
        return {
          dir: join(resolveInboxDir(subdir), sid),
          relPrefix: `${INBOX_REL_PREFIX}/${sid}`,
        };
      }
      return { dir: resolveInboxDir(subdir), relPrefix: INBOX_REL_PREFIX };
    }
    return { dir: join(resolveInboxDir(workspace.path), sid), relPrefix: `${INBOX_REL_PREFIX}/${sid}` };
  }
  return { dir: resolveInboxDir(workspace.path), relPrefix: INBOX_REL_PREFIX };
}

export function normalizeWorkspaceRelativePath(input: string, options: { allowSubdirs: boolean }): string {
  const raw = String(input ?? "").trim();
  if (!raw) {
    throw new ApiError(400, "invalid_path", "Path is required");
  }
  if (raw.includes("\u0000")) {
    throw new ApiError(400, "invalid_path", "Path contains null byte");
  }

  // A lot of user-facing surfaces (artifacts, tool logs) reference files as
  // `workspace/<path>` or `/workspace/<path>`. The server API expects
  // workspace-relative paths, so normalize those common prefixes here.
  let normalized = raw.replace(/\\/g, "/");
  normalized = normalized.replace(/^\/+/, "");
  normalized = normalized.replace(/^\.\//, "");
  normalized = normalized.replace(/^workspaces\/[^/]+\//i, "");
  normalized = normalized.replace(/^workspace\/(?:ws_[^/]+|\d+|[0-9a-f-]{6,})\//i, "");
  normalized = normalized.replace(/^workspace\//, "");
  normalized = normalized.replace(/^\/+/, "");

  const parts = normalized.split("/").filter(Boolean);
  if (!parts.length) {
    throw new ApiError(400, "invalid_path", "Path is required");
  }
  if (!options.allowSubdirs && parts.length > 1) {
    throw new ApiError(400, "invalid_path", "Subdirectories are not allowed");
  }
  for (const part of parts) {
    if (part === "." || part === "..") {
      throw new ApiError(400, "invalid_path", "Path traversal is not allowed");
    }
  }
  return parts.join("/");
}

export function isSupportedWorkspaceTextFilePath(relativePath: string): boolean {
  const lowered = relativePath.toLowerCase();
  return [
    // 文档 / 表格 / 标记
    ".md", ".mdx", ".markdown", ".csv", ".tsv", ".html", ".htm",
    // 纯文本 / 配置
    ".txt", ".log", ".json", ".jsonc", ".json5", ".yaml", ".yml", ".toml", ".xml",
    ".ini", ".conf", ".cfg", ".env", ".properties",
    // 前端 / Web
    ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".css", ".scss", ".sass", ".less", ".styl",
    ".vue", ".svelte", ".astro", ".graphql", ".gql",
    // 脚本 / 后端语言
    ".py", ".pyi", ".sh", ".bash", ".zsh", ".fish", ".rb", ".go", ".rs", ".java", ".kt", ".kts",
    ".c", ".h", ".cpp", ".cc", ".hpp", ".hh", ".cs", ".php", ".swift", ".m", ".mm", ".scala",
    ".pl", ".lua", ".r", ".sql", ".dart", ".ex", ".exs", ".clj", ".hs", ".ml", ".proto",
    ".gradle", ".groovy",
  ].some((ext) =>
    lowered.endsWith(ext),
  );
}

function resolveSafeChildPath(root: string, child: string): string {
  const rootResolved = resolve(root);
  const candidate = resolve(rootResolved, child);
  if (candidate === rootResolved) {
    throw new ApiError(400, "invalid_path", "Path must point to a file");
  }
  if (!candidate.startsWith(rootResolved + sep)) {
    throw new ApiError(400, "invalid_path", "Path traversal is not allowed");
  }
  return candidate;
}

function encodeArtifactId(path: string): string {
  return Buffer.from(path, "utf8").toString("base64url");
}

function decodeArtifactId(id: string): string {
  const raw = (id ?? "").trim();
  if (!raw) {
    throw new ApiError(400, "invalid_artifact", "Artifact id is required");
  }
  try {
    const decoded = Buffer.from(raw, "base64url").toString("utf8");
    return normalizeWorkspaceRelativePath(decoded, { allowSubdirs: true });
  } catch {
    throw new ApiError(400, "invalid_artifact", "Artifact id is invalid");
  }
}

function contentTypeForPath(path: string): string {
  const lowered = path.toLowerCase();
  if (lowered.endsWith(".html") || lowered.endsWith(".htm")) return "text/html; charset=utf-8";
  if (lowered.endsWith(".svg")) return "image/svg+xml";
  if (lowered.endsWith(".png")) return "image/png";
  if (lowered.endsWith(".jpg") || lowered.endsWith(".jpeg")) return "image/jpeg";
  if (lowered.endsWith(".gif")) return "image/gif";
  if (lowered.endsWith(".webp")) return "image/webp";
  if (lowered.endsWith(".pdf")) return "application/pdf";
  if (lowered.endsWith(".csv")) return "text/csv; charset=utf-8";
  if (lowered.endsWith(".tsv")) return "text/tab-separated-values; charset=utf-8";
  if (lowered.endsWith(".xlsx")) return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  if (lowered.endsWith(".xls")) return "application/vnd.ms-excel";
  if (lowered.endsWith(".ods")) return "application/vnd.oasis.opendocument.spreadsheet";
  if (lowered.endsWith(".doc")) return "application/msword";
  if (lowered.endsWith(".docx")) return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  if (lowered.endsWith(".docm")) return "application/vnd.ms-word.document.macroEnabled.12";
  if (lowered.endsWith(".pptx")) return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
  if (lowered.endsWith(".ppt")) return "application/vnd.ms-powerpoint";
  if (lowered.endsWith(".pptm")) return "application/vnd.ms-powerpoint.presentation.macroEnabled.12";
  if (lowered.endsWith(".potx")) return "application/vnd.openxmlformats-officedocument.presentationml.template";
  if (lowered.endsWith(".pot")) return "application/vnd.ms-powerpoint";
  if (lowered.endsWith(".odp")) return "application/vnd.oasis.opendocument.presentation";
  if (isSupportedWorkspaceTextFilePath(path)) return "text/plain; charset=utf-8";
  return "application/octet-stream";
}

// Build an RFC 6266 Content-Disposition value that is safe for `Headers.set`.
// A raw non-ASCII filename (e.g. 中文.png) cannot be encoded as a ByteString
// and would make `Headers.set` throw → the whole response turns into a 500.
// We emit an ASCII fallback `filename` plus an RFC 5987 `filename*` (UTF-8,
// percent-encoded) so non-ASCII names survive and browsers still render them.
function contentDispositionHeader(disposition: "inline" | "attachment", filename: string): string {
  // eslint-disable-next-line no-control-regex
  const asciiFallback = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  const encoded = encodeURIComponent(filename);
  return `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

type ArtifactTargetInput = {
  kind?: unknown;
  value?: unknown;
  name?: unknown;
  preview?: unknown;
  confidence?: unknown;
  reason?: unknown;
};

function artifactPreviewForPath(path: string): string {
  const lowered = path.toLowerCase();
  if (/\.(md|markdown|mdx)$/.test(lowered)) return "markdown";
  if (lowered.endsWith(".markmap")) return "mindmap";
  if (/\.(csv|tsv|xlsx|xlsm|xls|ods)$/.test(lowered)) return "sheet";
  if (/\.(ppt|pptx|pptm|pot|potx|odp|key|sxi)$/.test(lowered)) return "slides";
  if (/\.(doc|docx|docm)$/.test(lowered)) return "document";
  if (/\.(png|jpe?g|gif|webp|svg)$/.test(lowered)) return "image";
  // 与前端 previewForPath（apps/app 的 open-target.ts）同一套规则:补齐 video,
  // 避免 .mp4 等按来源不同（前端 catalog vs server 回填）分类不一致。
  if (/\.(mp4|webm|mov|m4v|ogv)$/.test(lowered)) return "video";
  if (lowered.endsWith(".pdf")) return "pdf";
  if (/\.(html|htm)$/.test(lowered)) return "html";
  if (isSupportedWorkspaceTextFilePath(path)) return "text";
  return "external";
}

function normalizeUrlTarget(value: string): string | null {
  try {
    const url = new URL(value.trim());
    if (!["http:", "https:", "ws:", "wss:"].includes(url.protocol)) return null;
    return url.toString();
  } catch {
    return null;
  }
}

function filesystemPathKey(path: string): string {
  const normalized = resolve(path);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

export async function resolveWorkspaceArtifactTargets(
  workspaceRoot: string,
  input: unknown,
  options: {
    sessionRoot?: string | null;
    resultFileRecords?: ResultFileRecord[];
  } = {},
): Promise<Array<Record<string, unknown>>> {
  const targets = Array.isArray(input) ? input.slice(0, 80) : [];
  const results = new Map<string, Record<string, unknown>>();
  const workspaceResolved = resolve(workspaceRoot);
  // 默认工作区的会话在独立子目录里运行（模型 CWD），agent 报的相对路径相对
  // 会话子目录而非 workspace 根；存在性检查先根后子目录，与
  // resolveWorkspaceFileAbsPath（/files/raw）同一解析顺序。
  const sessionRootResolved = options.sessionRoot ? resolve(options.sessionRoot) : null;
  const authorizedExternalPaths = new Set(
    (options.resultFileRecords ?? [])
      .filter((record) => record.deliveryMode === "source")
      .flatMap((record) => record.delivered)
      .filter((path) => isAbsolute(path))
      .map(filesystemPathKey),
  );

  for (const item of targets) {
    if (!item || typeof item !== "object") continue;
    const target = item as ArtifactTargetInput;
    const kind = target.kind === "url" ? "url" : "file";
    const rawValue = typeof target.value === "string" ? target.value.trim() : "";
    if (!rawValue) continue;
    const confidence = typeof target.confidence === "number" && Number.isFinite(target.confidence) ? target.confidence : 0;
    const reason = typeof target.reason === "string" ? target.reason : "server";

    if (kind === "url") {
      const url = normalizeUrlTarget(rawValue);
      if (!url) continue;
      const key = `url:${url}`;
      const next = {
        id: key,
        kind: "url",
        value: url,
        name: typeof target.name === "string" && target.name.trim() ? target.name.trim() : url,
        preview: "browser",
        confidence,
        reason,
        exists: true,
      };
      const previous = results.get(key);
      if (!previous || confidence >= Number(previous.confidence ?? 0)) results.set(key, next);
      continue;
    }

    let displayPath: string;
    let absPath: string;
    try {
      if (isAbsolute(rawValue)) {
        const absolutePath = resolve(rawValue);
        const pathFromWorkspace = relative(workspaceResolved, absolutePath);
        if (!pathFromWorkspace || pathFromWorkspace === ".." || pathFromWorkspace.startsWith(`..${sep}`) || isAbsolute(pathFromWorkspace)) {
          if (!authorizedExternalPaths.has(filesystemPathKey(absolutePath))) continue;
          displayPath = absolutePath;
          absPath = absolutePath;
        } else if (sessionRootResolved) {
          const pathFromSession = relative(sessionRootResolved, absolutePath);
          if (pathFromSession && pathFromSession !== ".." && !pathFromSession.startsWith(`..${sep}`) && !isAbsolute(pathFromSession)) {
            displayPath = normalizeWorkspaceRelativePath(pathFromSession, { allowSubdirs: true });
            absPath = absolutePath;
          } else {
            displayPath = normalizeWorkspaceRelativePath(pathFromWorkspace, { allowSubdirs: true });
            absPath = absolutePath;
          }
        } else {
          displayPath = normalizeWorkspaceRelativePath(pathFromWorkspace, { allowSubdirs: true });
          absPath = absolutePath;
        }
      } else {
        displayPath = normalizeWorkspaceRelativePath(rawValue, { allowSubdirs: true });
        absPath = resolveSafeChildPath(workspaceRoot, displayPath);
        if (sessionRootResolved && !(await exists(absPath))) {
          absPath = resolveSafeChildPath(sessionRootResolved, displayPath);
        }
      }
    } catch {
      continue;
    }
    const key = `file:${displayPath.toLowerCase()}`;
    let existsFile = false;
    let size: number | undefined;
    let updatedAt: number | undefined;
    let kindValue: "file" | "dir" | "other" | undefined;
    if (await exists(absPath)) {
      const info = await stat(absPath);
      kindValue = info.isFile() ? "file" : info.isDirectory() ? "dir" : "other";
      existsFile = info.isFile();
      size = info.size;
      updatedAt = info.mtimeMs;
    }
    const next = {
      id: key,
      kind: "file",
      value: displayPath,
      name: basename(displayPath),
      preview: artifactPreviewForPath(displayPath),
      confidence,
      reason,
      exists: existsFile,
      fileKind: kindValue,
      size,
      updatedAt,
      contentType: contentTypeForPath(displayPath),
    };
    const previous = results.get(key);
    if (!previous || confidence >= Number(previous.confidence ?? 0)) results.set(key, next);
  }

  return Array.from(results.values());
}

function encodeInboxId(path: string): string {
  return encodeArtifactId(path);
}

function decodeInboxId(id: string): string {
  try {
    return decodeArtifactId(id);
  } catch {
    throw new ApiError(400, "invalid_inbox_item", "Inbox item id is invalid");
  }
}

type ArtifactListItem = {
  id: string;
  path: string;
  size: number;
  updatedAt: number;
};

export async function listArtifacts(
  root: string,
  options: { pathRoot?: string } = {},
): Promise<ArtifactListItem[]> {
  const rootResolved = resolve(root);
  if (!(await exists(rootResolved))) return [];

  // `id` 恒相对 root（下载路由 /artifacts/:id 据此在 root 下解析）；`path` 相对
  // pathRoot —— outbox 场景传 workspace 根,令前端拿到的 path 带 .mobilework/outbox/
  // 前缀、可直接经 /files/raw（工作区根基准）预览命中,避免落到工作区根 404。
  // 不传 pathRoot 时二者同基准,与旧版一致（inbox 仍如此复用）。
  const pathRootResolved = options.pathRoot ? resolve(options.pathRoot) : rootResolved;

  const items: ArtifactListItem[] = [];
  const walk = async (dir: string) => {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(abs);
        continue;
      }
      if (!entry.isFile()) continue;
      const idRel = normalizeWorkspaceRelativePath(relative(rootResolved, abs), { allowSubdirs: true });
      const pathRel = normalizeWorkspaceRelativePath(relative(pathRootResolved, abs), { allowSubdirs: true });
      const info = await stat(abs);
      items.push({
        id: encodeArtifactId(idRel),
        path: pathRel,
        size: info.size,
        updatedAt: info.mtimeMs,
      });
    }
  };

  try {
    await walk(rootResolved);
  } catch {
    return [];
  }

  items.sort((a, b) => b.updatedAt - a.updatedAt);
  return items;
}

/**
 * outbox 扫描批次（listing 与下载路由的**单一事实源**）：按优先级返回
 * 「扫描根 + path 基准」对。有会话子目录映射时：
 * 1. `<会话子目录>/<时间目录>`（默认空间嵌套的任务产物目录，outbox 模式复制
 *    目标；格式识别，历史会话无此目录自然跳过）；
 * 2. `<会话子目录>`（既有约定，与 inbox 同源）；
 * 3. 工作区根（旧数据/共享根兜底）。
 * 无映射 → 仅工作区根（现行为）。pathRoot：子目录批次统一以会话子目录为基准
 * （时间目录批次因此带 `<ts>/` 前缀，/files/raw 按会话子目录优先解析直接命中）；
 * 工作区根批次以根为基准（否则相对路径越界为 `../`）。
 */
function outboxScanBatches(
  workspace: WorkspaceInfo,
  sessionSubdir: string | null,
): Array<{ scan: string; pathRoot: string }> {
  if (!sessionSubdir) return [{ scan: workspace.path, pathRoot: workspace.path }];
  const batches: Array<{ scan: string; pathRoot: string }> = [];
  const timestampDir = resolveTimestampChildDir(sessionSubdir);
  if (timestampDir) batches.push({ scan: join(sessionSubdir, timestampDir), pathRoot: sessionSubdir });
  batches.push({ scan: sessionSubdir, pathRoot: sessionSubdir });
  batches.push({ scan: workspace.path, pathRoot: workspace.path });
  return batches;
}

/** 下载路由用的有序扫描根（与 outboxScanBatches 同源同序）。 */
function outboxScanRoots(workspace: WorkspaceInfo, sessionSubdir: string | null): string[] {
  return outboxScanBatches(workspace, sessionSubdir).map((batch) => batch.scan);
}

const SOURCE_ARTIFACT_ID_PREFIX = "source_";

function encodeSourceArtifactId(path: string): string {
  return `${SOURCE_ARTIFACT_ID_PREFIX}${Buffer.from(path, "utf8").toString("base64url")}`;
}

function decodeSourceArtifactId(id: string): string | null {
  if (!id.startsWith(SOURCE_ARTIFACT_ID_PREFIX)) return null;
  try {
    const path = Buffer.from(id.slice(SOURCE_ARTIFACT_ID_PREFIX.length), "base64url").toString("utf8").trim();
    return path || null;
  } catch {
    return null;
  }
}

function sourceArtifactPath(input: string, workspaceRoot: string, sessionRoot: string | null): {
  absolutePath: string;
  displayPath: string;
} {
  if (!isAbsolute(input)) {
    const relativePath = normalizeWorkspaceRelativePath(input, { allowSubdirs: true });
    return {
      absolutePath: resolveSafeChildPath(sessionRoot ?? workspaceRoot, relativePath),
      displayPath: relativePath,
    };
  }

  const absolutePath = resolve(input);
  for (const root of [sessionRoot, workspaceRoot]) {
    if (!root) continue;
    const relativePath = relative(resolve(root), absolutePath);
    if (relativePath && relativePath !== ".." && !relativePath.startsWith(`..${sep}`) && !isAbsolute(relativePath)) {
      return {
        absolutePath,
        displayPath: normalizeWorkspaceRelativePath(relativePath, { allowSubdirs: true }),
      };
    }
  }
  return { absolutePath, displayPath: absolutePath };
}

async function listSourceResultFileArtifacts(
  workspaceRoot: string,
  sessionRoot: string | null,
  records: ResultFileRecord[],
): Promise<{ items: ArtifactListItem[]; sourceBasenames: Set<string> }> {
  const items: ArtifactListItem[] = [];
  const sourceBasenames = new Set<string>();
  const seenPaths = new Set<string>();
  for (const record of records) {
    if (record.deliveryMode !== "source") continue;
    for (const delivered of record.delivered) {
      sourceBasenames.add(basename(delivered).toLowerCase());
      try {
        let source = sourceArtifactPath(delivered, workspaceRoot, sessionRoot);
        if (!isAbsolute(delivered) && sessionRoot && !(await exists(source.absolutePath))) {
          source = sourceArtifactPath(delivered, workspaceRoot, null);
        }
        const key = filesystemPathKey(source.absolutePath);
        if (seenPaths.has(key) || !(await exists(source.absolutePath))) continue;
        const info = await stat(source.absolutePath);
        if (!info.isFile()) continue;
        seenPaths.add(key);
        items.push({
          id: encodeSourceArtifactId(source.displayPath),
          path: source.displayPath,
          size: info.size,
          updatedAt: info.mtimeMs,
        });
      } catch (error) {
        // 单个陈旧/非法记录不影响同任务的其他交付物，也不放宽路径授权；但必须留痕。
        console.warn("[result-file] source artifact record could not be resolved", {
          delivered,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }
  items.sort((left, right) => right.updatedAt - left.updatedAt);
  return { items, sourceBasenames };
}

async function sessionResultFileRecords(
  config: ServerConfig,
  workspace: WorkspaceInfo,
  sessionId: string | null,
): Promise<ResultFileRecord[]> {
  // 远程工作区的源路径属于远端主机，本机 server 不能直接授权；它继续走 outbox。
  if (workspace.workspaceType !== "local" || config.resultFileDeliveryMode !== "source" || !sessionId) return [];
  try {
    const messages = (await readWorkspaceSessionMessages(config, workspace, sessionId, {})) ?? [];
    return collectResultFileRecords(messages);
  } catch (error) {
    console.warn("[result-file] session transcript unavailable for source artifacts", {
      workspaceId: workspace.id,
      sessionId,
      error: error instanceof Error ? error.message : String(error),
    });
    return [];
  }
}

async function listInbox(inboxRoot: string): Promise<Array<{ id: string; path: string; size: number; updatedAt: number; name: string }>> {
  const items = await listArtifacts(inboxRoot);
  return items.map((item) => ({
    ...item,
    id: encodeInboxId(item.path),
    name: basename(item.path),
  }));
}

type FileSessionCatalogEntry = {
  path: string;
  kind: "file" | "dir";
  size: number;
  mtimeMs: number;
  revision: string;
};

function fileRevision(info: { mtimeMs: number; size: number }): string {
  return `${Math.floor(info.mtimeMs)}:${info.size}`;
}

function parseFileSessionTtlMs(input: unknown): number {
  const raw = typeof input === "number" && Number.isFinite(input) ? input : Number.NaN;
  if (Number.isNaN(raw)) return FILE_SESSION_DEFAULT_TTL_MS;
  const ttlMs = Math.floor(raw * 1000);
  if (ttlMs < FILE_SESSION_MIN_TTL_MS) return FILE_SESSION_MIN_TTL_MS;
  if (ttlMs > FILE_SESSION_MAX_TTL_MS) return FILE_SESSION_MAX_TTL_MS;
  return ttlMs;
}

function parseCatalogLimit(input: string | null): number {
  if (!input) return FILE_SESSION_CATALOG_DEFAULT_LIMIT;
  const parsed = Number(input);
  if (!Number.isFinite(parsed) || parsed <= 0) return FILE_SESSION_CATALOG_DEFAULT_LIMIT;
  return Math.min(Math.floor(parsed), FILE_SESSION_CATALOG_MAX_LIMIT);
}

function parseSessionCursor(input: string | null): number {
  if (!input) return 0;
  const parsed = Number(input);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return Math.floor(parsed);
}

function parseCatalogPathFilter(input: string | null): string | null {
  if (!input) return null;
  const trimmed = input.trim();
  if (!trimmed) return null;
  return normalizeWorkspaceRelativePath(trimmed, { allowSubdirs: true });
}

function matchesCatalogFilter(path: string, filter: string | null): boolean {
  if (!filter) return true;
  return path === filter || path.startsWith(`${filter}/`);
}

function normalizeResolvedRelativePath(input: string): string {
  const normalized = input.replace(/\\/g, "/");
  const parts = normalized.split("/").filter(Boolean);
  if (!parts.length) {
    throw new ApiError(400, "invalid_path", "Path is required");
  }
  for (const part of parts) {
    if (part === "." || part === "..") {
      throw new ApiError(400, "invalid_path", "Path traversal is not allowed");
    }
  }
  return parts.join("/");
}

async function listWorkspaceCatalogEntries(workspaceRoot: string): Promise<FileSessionCatalogEntry[]> {
  const rootResolved = resolve(workspaceRoot);
  const items: FileSessionCatalogEntry[] = [];

  const walk = async (dirPath: string) => {
    const entries = await readdir(dirPath, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      const absPath = join(dirPath, entry.name);
      const relRaw = relative(rootResolved, absPath).replace(/\\/g, "/");
      const rel = normalizeResolvedRelativePath(relRaw);

      if (entry.isDirectory()) {
        const info = await stat(absPath);
        items.push({
          path: rel,
          kind: "dir",
          size: 0,
          mtimeMs: info.mtimeMs,
          revision: fileRevision({ mtimeMs: info.mtimeMs, size: 0 }),
        });
        await walk(absPath);
        continue;
      }

      if (!entry.isFile()) continue;
      const info = await stat(absPath);
      items.push({
        path: rel,
        kind: "file",
        size: info.size,
        mtimeMs: info.mtimeMs,
        revision: fileRevision(info),
      });
    }
  };

  if (await exists(rootResolved)) {
    await walk(rootResolved);
  }

  items.sort((a, b) => a.path.localeCompare(b.path));
  return items;
}

function parseBatchPathList(input: unknown): string[] {
  if (!Array.isArray(input)) {
    throw new ApiError(400, "invalid_payload", "paths must be an array");
  }
  if (!input.length) {
    throw new ApiError(400, "invalid_payload", "paths must not be empty");
  }
  if (input.length > FILE_SESSION_MAX_BATCH_ITEMS) {
    throw new ApiError(400, "invalid_payload", `paths must include <= ${FILE_SESSION_MAX_BATCH_ITEMS} items`);
  }
  return input.map((raw) => normalizeWorkspaceRelativePath(String(raw ?? ""), { allowSubdirs: true }));
}

function parseBatchWriteList(input: unknown): Array<{ path: string; contentBase64: string; ifMatchRevision?: string; force?: boolean }> {
  if (!Array.isArray(input)) {
    throw new ApiError(400, "invalid_payload", "writes must be an array");
  }
  if (!input.length) {
    throw new ApiError(400, "invalid_payload", "writes must not be empty");
  }
  if (input.length > FILE_SESSION_MAX_BATCH_ITEMS) {
    throw new ApiError(400, "invalid_payload", `writes must include <= ${FILE_SESSION_MAX_BATCH_ITEMS} items`);
  }

  return input.map((raw) => {
    if (!raw || typeof raw !== "object") {
      throw new ApiError(400, "invalid_payload", "write entries must be objects");
    }
    const record = raw as Record<string, unknown>;
    const contentBase64 = typeof record.contentBase64 === "string" ? record.contentBase64.trim() : "";
    if (!contentBase64) {
      throw new ApiError(400, "invalid_payload", "contentBase64 is required");
    }
    const ifMatchRevision =
      typeof record.ifMatchRevision === "string" && record.ifMatchRevision.trim().length
        ? record.ifMatchRevision.trim()
        : undefined;
    return {
      path: normalizeWorkspaceRelativePath(String(record.path ?? ""), { allowSubdirs: true }),
      contentBase64,
      ...(ifMatchRevision ? { ifMatchRevision } : {}),
      ...(record.force === true ? { force: true } : {}),
    };
  });
}

function emitReloadEvent(
  reloadEvents: ReloadEventStore,
  workspace: WorkspaceInfo,
  reason: ReloadReason,
  trigger?: ReloadTrigger,
) {
  reloadEvents.recordDebounced(workspace.id, reason, trigger);
}

function buildConfigTrigger(path: string): ReloadTrigger {
  const name = path.split(/[\\/]/).filter(Boolean).pop();
  return {
    type: "config",
    name: name || "opencode.json",
    action: "updated",
    path,
  };
}

export type AuthorizedFoldersResponse = {
  folders: string[];
  hiddenCount: number;
  workspaceRoot: string;
};

export type AuthorizedFoldersUpdateResponse = {
  folders: string[];
  hiddenCount: number;
  updatedAt: number;
};

function hasOwnKey(object: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function serializeWorkspace(workspace: ServerConfig["workspaces"][number]) {
  const { opencodeUsername, opencodePassword, ...rest } = workspace;
  const opencodeDirectory = resolveOpencodeDirectory(workspace);
  const opencode =
    workspace.baseUrl || opencodeDirectory || opencodeUsername || opencodePassword
      ? {
        baseUrl: workspace.baseUrl,
        directory: opencodeDirectory ?? undefined,
        username: opencodeUsername,
        password: opencodePassword,
      }
      : undefined;
  // 本地工作区的目录拼写按**磁盘真实大小写**返回：渲染层没有 fs，无法自己归一，而引擎上报、
  // 会话目录、事件流里的目录都是磁盘真实大小写；Linux 这类大小写敏感平台若不在这里对齐，
  // 渲染层的「这个会话属于哪个工作区」会整批失配（列表空、归属错）。
  // 只做**大小写重拼**、不做 realpath：API 的 path 是「登记的那条路径」，把它换成 realpath
  // （如 macOS `/tmp` → `/private/tmp`）会改变客户端缓存/比较的键，属于另一件事（引擎连接用的
  // `opencode.directory` 本来就走 resolveOpencodeDirectory）。远端工作区不碰（那是别的机器上的路径）。
  const isLocal = (workspace.workspaceType ?? "local") !== "remote";
  const canonicalPath = isLocal && workspace.path ? onDiskDirectorySpelling(workspace.path) : workspace.path;
  const canonicalDirectory = isLocal && opencodeDirectory ? onDiskDirectorySpelling(opencodeDirectory) : opencodeDirectory;
  return {
    ...rest,
    ...(canonicalPath ? { path: canonicalPath } : {}),
    opencode:
      opencode || canonicalDirectory
        ? {
          ...(opencode ?? {}),
          ...(canonicalDirectory ? { directory: canonicalDirectory } : {}),
        }
        : undefined,
  };
}

function skillAuthEnvironmentLabel(environment: "uat" | "prod"): "UAT" | "PROD" {
  return environment === "uat" ? "UAT" : "PROD";
}

function uniqueSkillAuthNames(values: readonly string[]): string[] {
  return [...new Set(values)];
}

function publicSkillAuthStatus(state: InstalledSkillAuthEntry["authState"]): string {
  return state;
}

function publicSkillAuthEntry(entry: InstalledSkillAuthEntry) {
  return {
    install_id: entry.installId,
    skill_id: entry.skillId,
    source: entry.source,
    origin: {
      kind: entry.origin.kind,
      ...(entry.origin.packageId ? { package_id: entry.origin.packageId } : {}),
      publisher_verified: entry.origin.publisherVerified,
    },
    relative_root: entry.relativeRoot,
    version: entry.version,
    content_digest: entry.contentDigest,
    declaration_digest: entry.declarationDigest,
    declaration_source: entry.declarationSource,
    required_all: [...entry.requiredAll],
    required_any: entry.requiredAny.map((group) => [...group]),
    optional: [...entry.optional],
    purposes: { ...entry.purposes },
    computed_atomic_groups: entry.computedAtomicGroups.map((group) => [...group]),
    status: publicSkillAuthStatus(entry.authState),
    enabled: entry.enabled,
    failure: entry.failure
      ? { code: entry.failure.code, blocked_env: [...entry.failure.blockedEnv] }
      : null,
  };
}

function publicSkillAuthRegistry(skillAuth: SkillAuthRuntime) {
  return {
    variable_count: skillAuth.registry.variables.length,
    variables: skillAuth.registry.variables.map((registration) => ({
      name: registration.name,
      provider: registration.provider,
      sensitivity: registration.sensitivity,
      status: registration.status,
      ...(registration.unavailableCode ? { unavailable_code: registration.unavailableCode } : {}),
    })),
    retired_names: [...skillAuth.registry.retiredNames],
    atomic_groups: skillAuth.registry.atomicGroups.map((group) => [...group]),
    remote_config: skillAuth.remoteConfig,
    // 保留旧响应字段为 null，避免旧客户端把缺字段误判为仍支持本地配置。
    packaged_defaults: null,
  };
}

function publicSkillAuthCatalog(catalog: InstalledSkillAuthCatalog, skillAuth: SkillAuthRuntime) {
  return {
    schema_version: 1,
    account_id: catalog.accountId,
    environment: skillAuthEnvironmentLabel(catalog.environment),
    generation: catalog.generation,
    registry: publicSkillAuthRegistry(skillAuth),
    skills: Object.values(catalog.skills)
      .sort((left, right) => left.skillId.localeCompare(right.skillId))
      .map(publicSkillAuthEntry),
  };
}

function publicSkillAuthMutation(entry: InstalledSkillAuthEntry) {
  const requiredEnv = uniqueSkillAuthNames([
    ...entry.requiredAll,
    ...entry.requiredAny.flat(),
  ]);
  const requestedEnv = uniqueSkillAuthNames([...requiredEnv, ...entry.optional]);
  return {
    status: publicSkillAuthStatus(entry.authState),
    auth_skill_id: entry.skillId,
    requested_env: requestedEnv,
    required_env: requiredEnv,
    optional_env: [...entry.optional],
    ...(entry.failure ? { code: entry.failure.code, blocked_env: [...entry.failure.blockedEnv] } : {}),
    ...(entry.authState === "ready" ? { authorized_env: skillAuthAuthorizedVariableNames(entry) } : {}),
  };
}

const SKILL_AUTH_HTTP_STATUS: Readonly<Record<string, number>> = {
  NOT_LOGGED_IN: 401,
  UNKNOWN_SKILL: 404,
  ENV_NOT_ALLOWED: 400,
  SKILL_PACKAGE_CHANGED: 409,
  CATALOG_INVALID: 409,
  CATALOG_ACCOUNT_MISMATCH: 409,
  SKILL_AUTH_NOT_DECLARED: 409,
  ENV_PROVIDER_DISABLED: 409,
  EXCHANGE_NOT_CONFIGURED: 409,
  SKILL_AUTH_RECONCILE_FAILED: 409,
  ENV_UNRESOLVED: 503,
  CATALOG_UNAVAILABLE: 503,
};

function skillAuthApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  if (!(error instanceof SkillAuthCatalogError)) {
    return new ApiError(503, "CATALOG_UNAVAILABLE", "Skill auth catalog is unavailable");
  }
  const details = {
    ...(error.skillId ? { skillId: error.skillId } : {}),
    ...(error.blockedEnv.length > 0 ? { blockedEnv: [...error.blockedEnv] } : {}),
  };
  return new ApiError(
    SKILL_AUTH_HTTP_STATUS[error.code] ?? 409,
    error.code,
    error.message,
    Object.keys(details).length > 0 ? details : undefined,
  );
}

async function callSkillAuth<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    throw skillAuthApiError(error);
  }
}

function requireExactSkillAuthBody(
  body: Record<string, unknown>,
  allowedKeys: readonly string[],
): void {
  const allowed = new Set(allowedKeys);
  if (Object.keys(body).some((key) => !allowed.has(key))) {
    throw new ApiError(400, "invalid_payload", "Request body contains unsupported fields");
  }
}

function createRoutes(
  config: ServerConfig,
  tokens: TokenService,
  env: EnvService,
  skillAuth: SkillAuthRuntime,
  reconcileSkillAuthCatalog: (
    originHints?: Readonly<Record<string, SkillInstallOriginHint>>,
  ) => Promise<InstalledSkillAuthCatalog | null>,
  runRecovery: RunRecoveryCoordinator,
  refreshWorkspaceWatchers: () => void,
  withReloadWatchersPaused: <T>(fn: () => Promise<T>) => Promise<T>,
): Route[] {
  const routes: Route[] = [];
  const runtimeConfig = config;
  const globalConfigPath = globalMobileworkConfigPath(resolveOpencodeConfigDir({ ...serverEnvironment() }));
  const onWorkspacesChanged = () => {
    try { refreshWorkspaceWatchers(); }
    catch (error) { console.warn("[workspace] 登记已提交，监听更新失败", error); }
  };
  const registry: WorkspaceRegistry<ServerConfig, ServerConfig> = new WorkspaceRegistry({
    current: () => config,
    qualificationKeys: workspaceQualificationKeys,
    draft: (current: ServerConfig): ServerConfig => {
      const draft = { ...current, workspaces: [...current.workspaces], authorizedRoots: [...current.authorizedRoots] };
      inheritServerFileScope(current, draft);
      workspaceRegistries.set(draft, registry);
      ownershipStores.set(draft, ownershipStore(current));
      cleanupPaths.set(draft, cleanupPaths.get(current)!);
      return draft;
    },
    publish: (draft: ServerConfig) => {
      // 登记草稿不拥有本地连接；主管进程可能在文件写入期间更换引擎。
      config.workspaces = draft.workspaces.map((entry) => entry.workspaceType === "remote" ? entry : {
        ...entry, ...inheritWorkspaceOpencodeConnection(config), directory: entry.path,
      });
      config.authorizedRoots = draft.authorizedRoots;
      config.defaultWorkspaceBootstrap = draft.defaultWorkspaceBootstrap;
    },
    assertCurrent: () => assertServerExecutionCurrent(config),
  });
  workspaceRegistries.set(config, registry);
  setWorkspaceQualifier(config, (workspace, derived) => registry.qualify(workspace.id, workspace, derived));
  setServerFileRunner(config, (operation) => registry.files(operation), () => registry.assertCurrent());
  cleanupPaths.set(config, new Set());
  // 仅用于纯本地配置路由；读取请求体在组外，组内不等待网络或用户审批。
  const addLocalConfigRoute = (method: string, path: string, handler: (ctx: RequestContext) => Promise<Response>) => {
    addRoute(routes, method, path, "client", async (ctx) => {
      // 工作区资格在首个异步读取之前固定；账号全局配置没有工作区资格。
      const workspace = path.startsWith("/workspace/:id/") ? findRegisteredWorkspace(config, ctx.params.id) : undefined;
      const body = (method === "GET" || method === "DELETE") ? undefined : await readJsonBody(ctx.request);
      const request = body === undefined ? ctx.request : new Request(ctx.request, { body: JSON.stringify(body) });
      return registry.files(() => {
        if (workspace) assertWorkspaceCurrent(config, workspace);
        return handler({ ...ctx, request });
      });
    });
  };

  type WorkspaceResponse = Response | (() => Promise<Response>);
  type SharedResponse = { body: string; status: number; headers: Headers };
  const creationIntents = new Map<string, Promise<SharedResponse>>();
  const creationIntentKey = (path: string, body: Record<string, unknown>, actor: RequestContext["actor"]) =>
    JSON.stringify([path, Object.keys(body).sort().map((key) => [key, body[key]]), actor]);
  const shareCreation = (key: string, execute: () => Promise<SharedResponse>) => {
    const existing = creationIntents.get(key);
    if (existing) return existing;
    const pending = execute();
    creationIntents.set(key, pending);
    void pending.finally(() => { if (creationIntents.get(key) === pending) creationIntents.delete(key); }).catch(() => {});
    return pending;
  };
  const addWorkspaceRoute = (method: string, path: string, handler: (ctx: RequestContext, draft: ServerConfig) => Promise<WorkspaceResponse>) => {
    addRoute(routes, method, path, "host", async (ctx) => {
      // 读取请求体在登记事务外完成，慢客户端不能持有文件组。
      const rawBody = await ctx.request.clone().text();
      let parsed: unknown;
      try { parsed = rawBody ? JSON.parse(rawBody) : {}; }
      catch { throw new ApiError(400, "invalid_payload", "请求内容不是有效 JSON"); }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new ApiError(400, "invalid_payload", "请求内容必须为对象");
      const body: Record<string, unknown> = Object.fromEntries(Object.entries(parsed));
      const request = new Request(ctx.request, { body: rawBody });
      const input = { ...ctx, request };
      const beforeMove = config.workspaces.find((entry) => entry.id === ctx.params.id);
      let moveTarget: string | undefined;
      if (path === "/workspaces/:id/path" || path === "/workspaces/:id/display-name") {
        ensureWritable(config);
        const workspace = await resolveWorkspaceForRegistry(config, ctx.params.id);
        if (path === "/workspaces/:id/path") {
          if (workspace.workspaceType !== "local") throw new ApiError(400, "invalid_workspace", "Only local workspaces can be relocated");
          const target = readStringField(body, "newPath");
          if (!target) throw new ApiError(400, "invalid_payload", "newPath is required");
          if (resolve(target) !== resolve(workspace.path)) moveTarget = target;
        } else {
          moveTarget = workspaceRenameTarget(config, workspace, readStringField(body, "displayName"));
        }
        if (moveTarget) await validateWorkspaceMoveTarget(config, workspace, moveTarget);
      }
      const needsRelease = Boolean(moveTarget);
      if (moveTarget && beforeMove) {
        config.assertExecutionCurrent?.();
        try { await reloadOpencodeEngine(config, beforeMove); } catch { config.assertExecutionCurrent?.(); }
      }
      const execute = async (): Promise<SharedResponse> => {
        const result = await registry.run(async (draft) => {
          assertRequestExecutionContext(ctx.request, config);
          if (needsRelease && beforeMove && draft.workspaces.find((entry) => entry.id === beforeMove.id)?.path !== beforeMove.path) {
            throw new ApiError(409, "workspace_changed", "工作区已变化，请重新操作");
          }
          return handler(input, draft);
        });
        const response = typeof result === "function" ? await result() : result;
        return { body: await response.text(), status: response.status, headers: response.headers };
      };
      const share = method === "POST" && ["/workspaces/bootstrap", "/workspaces/local", "/workspaces/automation"].includes(path);
      const result = await (share ? shareCreation(creationIntentKey(path, body, ctx.actor), execute) : execute());
      return new Response(result.body, { status: result.status, headers: result.headers });
    });
  };
  const recordWorkspaceAudit: typeof recordAudit = async (...args) => {
    try { await recordAudit(...args); }
    catch (error) { console.warn("[workspace] 登记已提交，审计写入失败", error); }
  };
  const fileSessions = new FileSessionStore();
  /**
   * 同一会话删除的单飞：确认弹窗自身有 busy 态挡住重复点击，但 UI 与自动化/记忆整理
   * 同时删同一会话仍会并发；第二次请求打到引擎只会拿到 not-found，用户看到一次无谓的
   * 「删除失败」。并发时共享同一次结果，不重复请求引擎。
   *
   * 与下面的「已删记忆」一起放在 createRoutes 作用域（每实例一份）而不是模块级：
   * 已删记忆是常驻事实，模块级会让同进程内的多个 server 实例互相污染（测试里同名
   * workspace/session 很常见）。
   */
  const sessionDeletesInFlight = new Map<string, Promise<void>>();
  /**
   * 本实例内**已成功删除**过的会话。单飞表只在 promise 未 settle 期间存在，因此
   * 「用户连点」之外的错峰重删（UI 与自动化、记忆整理）第二次仍会打到引擎拿 404，
   * 路由层把它转成 502 MW109030010，而 UI 侧既不关弹窗也不刷新列表（连提示都没有），
   * 表现为「删不掉」。sessionId 由引擎分配、永不复用，所以「已删过」是持久事实 ——
   * 不需要 TTL（TTL 只会造出过期后又打引擎的窗口），容量上限即可防内存增长。
   */
  const sessionDeletesCompleted = new Set<string>();
  const SESSION_DELETE_MEMORY_LIMIT = 128;
  const rememberSessionDeleted = (deleteKey: string): void => {
    sessionDeletesCompleted.add(deleteKey);
    while (sessionDeletesCompleted.size > SESSION_DELETE_MEMORY_LIMIT) {
      // Set 保插入序：淘汰最旧的一条。已删会话不会再被合法引用，淘汰只会让极旧会话
      // 的重复删除退回「打一次引擎拿 404」，与引入本记忆前的行为一致。
      const oldest = sessionDeletesCompleted.values().next().value;
      if (oldest === undefined) break;
      sessionDeletesCompleted.delete(oldest);
    }
  };
  // Office → PDF 转换器按工作区缓存目录记忆化,保住同 key in-flight 去重语义;
  // 未配置 soffice(config.officeConverterBin 为空)时返回 null,路由回 501。
  const officePdfConverters = new Map<string, { converter: OfficePdfConverter; workspace: WorkspaceInfo }>();
  const officePdfConverterFor = (workspace: WorkspaceInfo): OfficePdfConverter | null => {
    assertWorkspaceCurrent(config, workspace);
    const sofficeBin = config.officeConverterBin;
    if (!sofficeBin) return null;
    const cacheRoot = join(workspace.path, ".mobilework", "cache", "pdf-preview");
    const cached = officePdfConverters.get(cacheRoot);
    if (cached) {
      try {
        assertWorkspaceCurrent(config, cached.workspace);
        return cached.converter;
      } catch (error) {
        if (!(error instanceof ApiError)
          || !["workspace_not_found", "workspace_changed"].includes(error.code)) throw error;
        officePdfConverters.delete(cacheRoot);
      }
    }
    const converter = createOfficePdfConverter({ sofficeBin, cacheRoot,
      publish: (operation) => withWorkspaceFiles(config, workspace, operation),
    });
    if (converter) officePdfConverters.set(cacheRoot, { converter, workspace });
    return converter;
  };

  const serializeFileSession = (session: {
    id: string;
    workspaceId: string;
    createdAt: number;
    expiresAt: number;
    canWrite: boolean;
  }) => ({
    id: session.id,
    workspaceId: session.workspaceId,
    createdAt: session.createdAt,
    expiresAt: session.expiresAt,
    ttlMs: Math.max(0, session.expiresAt - Date.now()),
    canWrite: session.canWrite,
  });

  const resolveFileSession = (ctx: RequestContext, sessionId: string) => {
    const session = fileSessions.get(sessionId);
    if (!session) {
      throw new ApiError(404, "file_session_not_found", "File session not found");
    }

    if (!ctx.actor?.tokenHash || session.actorTokenHash !== ctx.actor.tokenHash) {
      throw new ApiError(403, "forbidden", "File session does not belong to this token");
    }

    registry.qualify(session.workspaceId, session);
    const workspace = config.workspaces.find((item) => item.id === session.workspaceId);
    if (!workspace) {
      throw new ApiError(404, "workspace_not_found", "Workspace not found for this file session");
    }

    return { session, workspace: qualifyWorkspace(config, workspace) };
  };

  const recordWorkspaceFileEvent = (workspaceId: string, input: { type: "write" | "delete" | "rename" | "mkdir"; path: string; toPath?: string; revision?: string }) => {
    return fileSessions.recordWorkspaceEvent({ workspaceId, ...input });
  };

  addRoute(routes, "GET", "/health", "none", async () => {
    return jsonResponse({ ok: true, version: SERVER_VERSION, uptimeMs: Date.now() - config.startedAt });
  });

  addRoute(routes, "GET", "/w/:id/health", "none", async () => {
    return jsonResponse({ ok: true, version: SERVER_VERSION, uptimeMs: Date.now() - config.startedAt });
  });

  addRoute(routes, "GET", "/skill-auth/catalog", "client", async () => {
    const catalog = await callSkillAuth(() => skillAuth.reconcileActive());
    return jsonResponse(publicSkillAuthCatalog(catalog, skillAuth));
  });

  addRoute(routes, "GET", "/skill-auth/skills/:skillId/status", "client", async (ctx) => {
    const skillId = String(ctx.params.skillId ?? "").trim();
    validateSkillName(skillId);
    const catalog = await callSkillAuth(() => skillAuth.reconcileActive());
    const entry = catalog.skills[skillId];
    if (!entry) {
      throw skillAuthApiError(new SkillAuthCatalogError("UNKNOWN_SKILL", "Skill is not installed", { skillId }));
    }
    const requested = new Set([
      ...entry.requiredAll,
      ...entry.requiredAny.flat(),
      ...entry.optional,
    ]);
    return jsonResponse({
      schema_version: 1,
      account_id: catalog.accountId,
      environment: skillAuthEnvironmentLabel(catalog.environment),
      generation: catalog.generation,
      skill: publicSkillAuthEntry(entry),
      variables: skillAuth.registry.variables
        .filter((registration) => requested.has(registration.name))
        .map((registration) => ({
          name: registration.name,
          provider: registration.provider,
          sensitivity: registration.sensitivity,
          status: registration.status,
          purpose: entry.purposes[registration.name] ?? "Legacy Skill authentication requirement",
          ...(registration.unavailableCode ? { unavailable_code: registration.unavailableCode } : {}),
        })),
    });
  });

  addRoute(routes, "PUT", "/skill-auth/skills/:skillId/enabled", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "owner");
    const skillId = String(ctx.params.skillId ?? "").trim();
    validateSkillName(skillId);
    const body = await readLimitedJsonObjectBody(ctx.request, 4 * 1024);
    requireExactSkillAuthBody(body, ["enabled"]);
    if (typeof body.enabled !== "boolean") {
      throw new ApiError(400, "invalid_payload", "enabled must be a boolean");
    }
    throw new ApiError(410, "skill_auth_enablement_retired", "凭证工具不再设置独立的技能鉴权开关，请在技能管理中修改启用状态。");
  });

  // Dev log sink: append browser console + error events to a file that an
  // operator (or an AI driver) can tail. Unauth on purpose because this is
  // scoped to the dev host and needs to work before clients finish wiring
  // tokens; it is also a no-op when MOBILEWORK_DEV_LOG_FILE is unset.
  addRoute(routes, "POST", "/dev/log", "none", async (ctx) => {
    const target = resolveDevLogPath();
    if (!target) {
      return jsonResponse({ ok: false, reason: "dev_log_disabled" }, 404);
    }
    let payload: unknown = null;
    try {
      payload = await ctx.request.json();
    } catch {
      return jsonResponse({ ok: false, reason: "invalid_json" }, 400);
    }
    const entries = Array.isArray(payload) ? payload : [payload];
    try {
      await mkdir(dirname(target), { recursive: true });
      const lines = entries
        .map((entry) => {
          try {
            const stamped = { at: new Date().toISOString(), ...(entry as Record<string, unknown>) };
            return JSON.stringify(stamped);
          } catch {
            return JSON.stringify({ at: new Date().toISOString(), raw: String(entry) });
          }
        })
        .join("\n");
      await appendFile(target, `${lines}\n`, "utf8");
    } catch (error) {
      return jsonResponse({ ok: false, reason: error instanceof Error ? error.message : String(error) }, 500);
    }
    return jsonResponse({ ok: true, count: entries.length });
  });

  addRoute(routes, "GET", "/dev/log", "none", async () => {
    // Probe response: always 200 so the client's capability probe doesn't
    // log a noisy "Failed to load resource: 404" in the browser console
    // when the sink is simply disabled. Clients should key on `ok` + `reason`
    // in the body, not on HTTP status.
    const target = resolveDevLogPath();
    if (!target) {
      return jsonResponse({ ok: false, reason: "dev_log_disabled" });
    }
    return jsonResponse({ ok: true, path: target });
  });

  addRoute(routes, "GET", "/ui", "none", async () => {
    if (!resolveToyUiEnabled()) {
      throw new ApiError(404, "ui_disabled", "Toy UI is disabled");
    }
    return htmlResponse(TOY_UI_HTML);
  });

  addRoute(routes, "GET", "/w/:id/ui", "none", async () => {
    if (!resolveToyUiEnabled()) {
      throw new ApiError(404, "ui_disabled", "Toy UI is disabled");
    }
    return htmlResponse(TOY_UI_HTML);
  });

  addRoute(routes, "GET", "/ui/assets/toy.css", "none", async () => {
    if (!resolveToyUiEnabled()) {
      throw new ApiError(404, "ui_disabled", "Toy UI is disabled");
    }
    return cssResponse(TOY_UI_CSS);
  });

  addRoute(routes, "GET", "/ui/assets/toy.js", "none", async () => {
    if (!resolveToyUiEnabled()) {
      throw new ApiError(404, "ui_disabled", "Toy UI is disabled");
    }
    return jsResponse(TOY_UI_JS);
  });

  addRoute(routes, "GET", "/ui/assets/openwork-mark.svg", "none", async () => {
    if (!resolveToyUiEnabled()) {
      throw new ApiError(404, "ui_disabled", "Toy UI is disabled");
    }
    return svgResponse(TOY_UI_FAVICON_SVG);
  });

  addRoute(routes, "GET", "/w/:id/status", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    return jsonResponse({
      ok: true,
      version: SERVER_VERSION,
        uptimeMs: Date.now() - config.startedAt,
      readOnly: config.readOnly,
      corsOrigins: config.corsOrigins,
      workspaceCount: 1,
      activeWorkspaceId: workspace.id,
      workspace: serializeWorkspace(workspace),
      authorizedRoots: config.authorizedRoots,
      server: {
        host: config.host,
        port: config.port,
        configPath: config.configPath ?? null,
      },
      tokenSource: {
        client: config.tokenSource,
        host: config.hostTokenSource,
      },
    });
  });

  addRoute(routes, "GET", "/w/:id/capabilities", "client", async () => {
    return jsonResponse(buildCapabilities(config));
  });

  addRoute(routes, "GET", "/w/:id/workspaces", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    return jsonResponse({ items: [serializeWorkspace(workspace)], activeId: workspace.id });
  });

  addRoute(routes, "GET", "/status", "client", async () => {
    const active = config.workspaces[0];
    // 实例准备协调器存在时（受管本地引擎的嵌入式部署）附带只读诊断：引擎代次、并发上限、
    // 初始化/释放计数与逐目录事实。「冷读零初始化」这类硬指标在界面上不可观察，靠它判定。
    const instancePreparation = instancePreparations.get(config)?.getDiagnostics() ?? null;
    return jsonResponse({
      ok: true,
      version: SERVER_VERSION,
      instancePreparation,
        uptimeMs: Date.now() - config.startedAt,
      readOnly: config.readOnly,
      corsOrigins: config.corsOrigins,
      workspaceCount: config.workspaces.length,
      activeWorkspaceId: active?.id ?? null,
      workspace: active ? serializeWorkspace(active) : null,
      authorizedRoots: config.authorizedRoots,
      server: {
        host: config.host,
        port: config.port,
        configPath: config.configPath ?? null,
      },
      tokenSource: {
        client: config.tokenSource,
        host: config.hostTokenSource,
      },
    });
  });

  addRoute(routes, "GET", "/runtime/versions", "client", async () => {
    const snapshot = await fetchRuntimeControl(config, "/runtime/versions");
    return jsonResponse(snapshot);
  });

  addRoute(routes, "POST", "/runtime/upgrade", "host", async (ctx) => {
    const body = await readJsonBody(ctx.request);
    const result = await fetchRuntimeControl(config, "/runtime/upgrade", { method: "POST", body });
    return jsonResponse(result, 202);
  });

  addRoute(routes, "GET", "/w/:id/runtime/versions", "client", async () => {
    const snapshot = await fetchRuntimeControl(config, "/runtime/versions");
    return jsonResponse(snapshot);
  });

  addRoute(routes, "POST", "/w/:id/runtime/upgrade", "host", async (ctx) => {
    const body = await readJsonBody(ctx.request);
    const result = await fetchRuntimeControl(config, "/runtime/upgrade", { method: "POST", body });
    return jsonResponse(result, 202);
  });

  addRoute(routes, "GET", "/whoami", "client", async (ctx) => {
    return jsonResponse({ ok: true, actor: ctx.actor ?? null });
  });

  addRoute(routes, "GET", "/capabilities", "client", async () => {
    return jsonResponse(buildCapabilities(config));
  });

  addRoute(routes, "GET", "/experimental/extensions/actions", "client", async (ctx) => {
    const extensionId = ctx.url.searchParams.get("extensionId") ?? "";
    return jsonResponse({
      ok: true,
      schemaVersion: 1,
      actions: listExperimentalExtensionActions(extensionId),
    });
  });

  addRoute(routes, "POST", "/experimental/extensions/call", "client", async (ctx) => {
    if (ctx.actor?.scope === "viewer") {
      throw new ApiError(403, "forbidden", "Viewer tokens cannot call extension actions");
    }
    const body = await readJsonBody(ctx.request);
    return jsonResponse(await callExperimentalExtensionAction(config, env, body));
  });

  addRoute(routes, "GET", "/workspaces", "client", async () => {
    const active = config.workspaces[0] ?? null;
    const items = config.workspaces.map(serializeWorkspace);
    return jsonResponse({ items, workspaces: items, activeId: active?.id ?? null });
  });

  // MobileWork 知识中心：统一注册知识路由（路由表 SSOT 见 knowledge_route.ts）。
  registerKnowledgeRoutes((route) => {
    addRoute(routes, route.method, route.path, route.auth, async (ctx) => {
      const result = await route.handler(ctx);
      return result instanceof Response ? result : jsonResponse(result);
    });
  });

  addRoute(routes, "GET", "/tokens", "host", async () => {
    const items = await tokens.list();
    return jsonResponse({ items });
  });

  addRoute(routes, "POST", "/tokens", "host", async (ctx) => {
    ensureWritable(config);
    const body = await readJsonBody(ctx.request);
    const scopeRaw = typeof body.scope === "string" ? body.scope.trim() : "";
    const scope = scopeRaw === "owner" || scopeRaw === "collaborator" || scopeRaw === "viewer" ? scopeRaw : null;
    if (!scope) {
      throw new ApiError(400, "invalid_scope", "Token scope must be owner, collaborator, or viewer");
    }
    const label = typeof body.label === "string" ? body.label.trim() : undefined;
    const issued = await tokens.create(scope, { label });
    return jsonResponse(issued, 201);
  });

  addRoute(routes, "DELETE", "/tokens/:id", "host", async (ctx) => {
    ensureWritable(config);
    const ok = await tokens.revoke(ctx.params.id);
    if (!ok) {
      throw new ApiError(404, "token_not_found", "Token not found");
    }
    return jsonResponse({ ok: true });
  });

  function rethrowEnvStoreReadError(error: unknown): never {
    if (error instanceof EnvStoreReadError) {
      throw new ApiError(
        409,
        error.code,
        "Environment variable store is invalid. Fix or remove the local env file before editing.",
      );
    }
    throw error;
  }

  // 用户级环境变量名（不含值），供渲染层构建 env 系统上下文；需桌面 host token。
  addRoute(routes, "GET", "/env/keys", "host-token", async () => {
    const items = await env.list().catch(rethrowEnvStoreReadError);
    return jsonResponse({ keys: items.map((item) => item.key) });
  });

  addRoute(routes, "POST", "/voice/realtime/session", "host", async (ctx) => {
    const body = await readJsonBody(ctx.request);
    return jsonResponse(await createOpenAiRealtimeVoiceSession(config, env, body));
  });

  async function registerLocalWorkspace(
    config: ServerConfig, folderPath: string, name: string, preset: string, isDefault: boolean,
    actor: Actor | undefined, automationKey?: string,
  ) {
    const workspacePath = resolve(folderPath);
    assertNoWorkspaceCleanup(config, workspacePath);
    // 跨账号互斥先于任何磁盘写入：被他人占用的目录不允许在这里留下新文件。
    const workspace: WorkspaceInfo = {
      id: workspaceIdForPath(workspacePath),
      name,
      path: workspacePath,
      preset,
      ...(isDefault ? { isDefault: true } : {}),
      ...(automationKey ? { automationKey } : {}),
      workspaceType: "local",
      ...inheritWorkspaceOpencodeConnection(config),
    };
    // 登记账本先于登记表落盘：失败路径下账本多出自有条目（同账号重领幂等），
    // 好于反向的「登记表已写、账本归属他人」。
    await ownershipStore(config).claim(workspacePath, {
      workspaceId: workspace.id,
      origin: automationKey ? "automation" : isDefault ? "default" : "local",
    });
    await ensureDir(workspacePath);
    await ensureWorkspaceFiles(workspacePath, preset);

    // 以 isDefault 新建时,原子性地把其它工作区的 isDefault 清掉——让「新建即设为唯一
    // 默认」在这一个请求里完成。否则依赖客户端随后再调一次 PATCH /default,一旦那次调用
    // 因网络/超时失败,默认标记就会残留在旧工作区上(出现「新默认没被标记、旧默认仍是
    // 默认」的错乱)。
    const others = config.workspaces.filter((entry) => entry.id !== workspace.id);
    config.workspaces = [
      workspace,
      ...(isDefault
        ? others.map((entry) => {
          if (entry.isDefault !== true) return entry;
          const next = { ...entry };
          delete next.isDefault;
          return next;
        })
        : others),
    ];
    if (!config.authorizedRoots.some((root) => resolve(root) === workspacePath)) {
      config.authorizedRoots = [...config.authorizedRoots, workspacePath];
    }
    const persisted = await persistServerWorkspaceState(config);
    onWorkspacesChanged();

    await recordWorkspaceAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: actor ?? { type: "host" },
      action: "workspace.create",
      target: workspace.path,
      summary: `Created workspace ${name}`,
      timestamp: Date.now(),
    });

    return { workspace, persisted };
  }

  addWorkspaceRoute("POST", "/workspaces/bootstrap", async (ctx, config) => {
    ensureWritable(config);
    const state = parseDefaultWorkspaceBootstrap(config.defaultWorkspaceBootstrap).state;
    if (state !== "pending") return jsonResponse({ outcome: "skipped", workspaceId: null, state });
    if (config.workspaces.length > 0) {
      config.defaultWorkspaceBootstrap = { state: "completed" };
      await persistServerWorkspaceState(config);
      return jsonResponse({ outcome: "existing", workspaceId: config.workspaces[0].id, state: "completed" });
    }
    const body = await readJsonBody(ctx.request);
    const rootPath = readStringField(body, "rootPath");
    if (!rootPath || !isAbsolute(rootPath)) throw new ApiError(400, "invalid_payload", "请配置有效的工作区存储路径");
    config.defaultWorkspaceBootstrap = { state: "completed" };
    const { workspace } = await registerLocalWorkspace(config, rootPath, DEFAULT_WORKSPACE_NAME, "starter", true, ctx.actor);
    return jsonResponse({ outcome: "created", workspaceId: workspace.id, state: "completed" });
  });

  addWorkspaceRoute("POST", "/workspaces/local", async (ctx, config) => {
    ensureWritable(config);
    const body = await readJsonBody(ctx.request);
    const folderPath = typeof body.folderPath === "string" ? body.folderPath.trim() : "";
    const name = typeof body.name === "string" && body.name.trim() ? body.name.trim() : basename(folderPath || "Workspace");
    const preset = typeof body.preset === "string" && body.preset.trim() ? body.preset.trim() : "starter";
    if (!folderPath) throw new ApiError(400, "invalid_payload", "folderPath is required");
    const { workspace, persisted } = await registerLocalWorkspace(config, folderPath, name, preset, body.isDefault === true, ctx.actor);
    return jsonResponse({
      activeId: workspace.id,
      workspaces: config.workspaces.map(serializeWorkspace),
      persisted,
    }, 201);
  });

  // Serialize allocation through registration, so scheduled precreation and manual runs
  // reuse the same workspace even before the renderer persists its runtime patch.
  addWorkspaceRoute("POST", "/workspaces/automation", async (ctx, config) => {
    ensureWritable(config);
    const body = await readJsonBody(ctx.request);
    const accountId = readStringField(body, "accountId");
    const jobId = readStringField(body, "jobId");
    if (!accountId || !jobId) throw new ApiError(400, "invalid_payload", "accountId and jobId are required");
    if (body.createdAt !== undefined && (typeof body.createdAt !== "number" || !Number.isFinite(new Date(body.createdAt).getTime()))) {
      throw new ApiError(400, "invalid_payload", "createdAt must be a valid timestamp");
    }
    const serviceAccount = config.executionIdentity?.accountId || ownershipStore(config).accountId();
    if (serviceAccount && accountId !== serviceAccount) throw new ApiError(409, "execution_identity_stale", "工作区分配账号与当前登录不一致");
    // 边界隔离：分配算法归另一团队维护且先 mkdir 后回调，本层必须在调用前检查
    // 实际可能写入的根。这里只辨别原算法的只读复用分支，不改变选择/命名结果。
    const executionId = readStringField(body, "executionWorkspaceId");
    const workspaceId = readStringField(body, "workspaceId");
    const allocationKey = createHash("sha256").update(JSON.stringify([accountId, jobId, workspaceId])).digest("hex");
    const bound = config.workspaces.find((entry) => entry.id === workspaceId);
    const useDefault = typeof body.useDefaultWorkspace === "boolean" ? body.useDefaultWorkspace
      : bound?.isDefault && (bound.workspaceType ?? "local") === "local";
    const onlyRead = Boolean(executionId || config.workspaces.some((entry) => entry.automationKey === allocationKey)
      || (workspaceId && !bound && !body.useDefaultWorkspace) || (bound && !useDefault));
    if (!onlyRead) {
      const root = config.workspaces.find((entry) => entry.isDefault && (entry.workspaceType ?? "local") === "local")?.path
        ?? readStringField(body, "rootPath");
      if (root && isAbsolute(root)) {
        assertNoWorkspaceCleanup(config, resolve(root), false);
        await ownershipStore(config).assertClaimable(root);
      }
    }
    const operation = () => resolveAutomationWorkspace({
      accountId, jobId,
      name: readStringField(body, "name") || "自动化任务",
      rootPath: readStringField(body, "rootPath") || undefined,
      workspaceId: readStringField(body, "workspaceId") || undefined,
      useDefaultWorkspace: typeof body.useDefaultWorkspace === "boolean" ? body.useDefaultWorkspace : undefined,
      executionWorkspaceId: readStringField(body, "executionWorkspaceId") || undefined,
      createdAt: typeof body.createdAt === "number" ? body.createdAt : undefined,
    }, config.workspaces, async (input) => {
      const { workspace } = await registerLocalWorkspace(config, input.path, input.name, "starter", false, ctx.actor, input.automationKey);
      return workspace;
    });
    const resolved = await operation();
    return jsonResponse({ ...resolved, workspace: serializeWorkspace(resolved.workspace) });
  });

  addRoute(routes, "POST", "/workspaces/remote", "host", async (ctx) => {
    ensureWritable(config);
    const body = await readJsonBody(ctx.request);
    const result = await shareCreation(creationIntentKey("/workspaces/remote", body, ctx.actor), async () => {
    const baseUrl = readStringField(body, "baseUrl");
    if (!baseUrl) {
      throw new ApiError(400, "invalid_payload", "baseUrl is required");
    }
    if (!/^https?:\/\//i.test(baseUrl)) {
      throw new ApiError(400, "invalid_payload", "baseUrl must start with http:// or https://");
    }

    const remoteType = readStringField(body, "remoteType") === "opencode" ? "opencode" : "openwork";
    const directory = readStringField(body, "directory") || null;
    const displayName = readStringField(body, "displayName") || null;
    const rawOpenworkHostUrl = readStringField(body, "openworkHostUrl") || null;
    const openworkHostUrl = remoteType === "openwork"
      ? stripOpenworkWorkspaceMount(rawOpenworkHostUrl ?? baseUrl)
      : rawOpenworkHostUrl;
    const openworkToken = readStringField(body, "openworkToken");
    const openworkHostToken = readStringField(body, "openworkHostToken");
    const sandboxBackend = readStringField(body, "sandboxBackend");
    const sandboxRunId = readStringField(body, "sandboxRunId");
    const sandboxContainerName = readStringField(body, "sandboxContainerName");
    let openworkWorkspaceId = remoteType === "openwork"
      ? readStringField(body, "openworkWorkspaceId")
      || parseOpenworkWorkspaceIdFromUrl(rawOpenworkHostUrl)
      || parseOpenworkWorkspaceIdFromUrl(baseUrl)
      : "";
    let openworkWorkspaceName = readStringField(body, "openworkWorkspaceName") || null;

    if (remoteType === "openwork" && !openworkWorkspaceId) {
      const discovered = await discoverOpenworkWorkspace({
        hostUrl: openworkHostUrl ?? baseUrl,
        token: openworkToken,
        hostToken: openworkHostToken,
        directory,
      });
      openworkWorkspaceId = discovered ? readStringField(discovered, "id") : "";
      openworkWorkspaceName = discovered ? openworkWorkspaceDisplayName(discovered) : openworkWorkspaceName;
      if (!openworkWorkspaceId) {
        throw new ApiError(
          400,
          "openwork_workspace_not_found",
          directory
            ? `OpenWork server has no workspace matching ${directory}.`
            : "OpenWork server returned no workspaces.",
        );
      }
    }

    const workspace: WorkspaceInfo = {
      id: remoteType === "openwork"
        ? openworkRemoteWorkspaceId(openworkHostUrl ?? baseUrl, openworkWorkspaceId)
        : workspaceIdForRemote(baseUrl, directory),
      name: displayName ?? openworkWorkspaceName ?? "Remote workspace",
      path: directory ?? "",
      preset: "remote",
      workspaceType: "remote",
      remoteType,
      baseUrl: remoteType === "openwork" ? (openworkHostUrl ?? baseUrl) : baseUrl,
      ...(directory ? { directory } : {}),
      ...(displayName ? { displayName } : {}),
      ...(remoteType === "openwork" && openworkHostUrl ? { openworkHostUrl } : {}),
      ...(openworkToken ? { openworkToken } : {}),
      ...(remoteType === "openwork" && openworkWorkspaceId ? { openworkWorkspaceId } : {}),
      ...(remoteType === "openwork" && openworkWorkspaceName ? { openworkWorkspaceName } : {}),
      ...(sandboxBackend ? { sandboxBackend } : {}),
      ...(sandboxRunId ? { sandboxRunId } : {}),
      ...(sandboxContainerName ? { sandboxContainerName } : {}),
    };

    const response = await registry.run(async (config) => {
    assertRequestExecutionContext(ctx.request, runtimeConfig);
    config.workspaces = [workspace, ...config.workspaces.filter((entry) => entry.id !== workspace.id)];
    const persisted = await persistServerWorkspaceState(config);
    onWorkspacesChanged();

    await recordWorkspaceAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "host" },
      action: "workspace.create",
      target: workspace.path || workspace.baseUrl || "workspace",
      summary: `Created remote workspace ${workspace.name}`,
      timestamp: Date.now(),
    });

    return jsonResponse({
      activeId: workspace.id,
      workspaces: config.workspaces.map(serializeWorkspace),
      persisted,
    }, 201);
    });
    return { body: await response.text(), status: response.status, headers: response.headers };
    });
    return new Response(result.body, { status: result.status, headers: result.headers });
  });

  addWorkspaceRoute("PATCH", "/workspaces/:id/remote", async (ctx, config) => {
    ensureWritable(config);
    const workspace = await resolveWorkspaceForRegistry(config, ctx.params.id);
    if (workspace.workspaceType !== "remote") {
      throw new ApiError(400, "invalid_workspace", "Only remote workspace connections can be updated");
    }

    const body = await readJsonBody(ctx.request);
    const record = isRecord(body) ? body : {};
    const nestedOpencode = isRecord(record.opencode) ? record.opencode : {};
    const hasField = (target: Record<string, unknown>, key: string) =>
      Object.prototype.hasOwnProperty.call(target, key);
    const field = (
      target: Record<string, unknown>,
      key: string,
      fallback?: string,
    ) => {
      if (!hasField(target, key)) return fallback?.trim() ?? "";
      const value = target[key];
      return typeof value === "string" ? value.trim() : "";
    };

    const remoteType = workspace.remoteType === "opencode" ? "opencode" : "openwork";
    const requestedRemoteType = readStringField(record, "remoteType");
    if (requestedRemoteType && requestedRemoteType !== remoteType) {
      throw new ApiError(400, "invalid_remote_type", "Changing a remote workspace connection type is not supported");
    }

    const nestedBaseUrl = field(nestedOpencode, "baseUrl");
    const baseUrl = field(record, "baseUrl", nestedBaseUrl || workspace.baseUrl);
    if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) {
      throw new ApiError(400, "invalid_payload", "baseUrl must start with http:// or https://");
    }
    const nestedDirectory = field(nestedOpencode, "directory");
    const directory = field(record, "directory", nestedDirectory || workspace.directory || workspace.path);
    const displayName = field(record, "displayName", workspace.displayName);
    const openworkToken = field(record, "openworkToken", workspace.openworkToken);

    let nextWorkspace: WorkspaceInfo;
    if (remoteType === "openwork") {
      const rawHostUrl = field(record, "openworkHostUrl", workspace.openworkHostUrl || baseUrl);
      const openworkHostUrl = stripOpenworkWorkspaceMount(rawHostUrl || baseUrl);
      const openworkWorkspaceId = workspace.openworkWorkspaceId
        || parseOpenworkWorkspaceIdFromUrl(rawHostUrl)
        || parseOpenworkWorkspaceIdFromUrl(baseUrl);
      if (!openworkWorkspaceId) {
        throw new ApiError(
          400,
          "openwork_workspace_not_found",
          "The existing remote workspace id is missing from this connection",
        );
      }
      nextWorkspace = {
        ...workspace,
        path: directory,
        directory: directory || undefined,
        baseUrl: openworkHostUrl || baseUrl,
        openworkHostUrl: openworkHostUrl || undefined,
        openworkToken: openworkToken || undefined,
        openworkWorkspaceId,
        displayName: displayName || undefined,
        name: displayName || workspace.name,
      };
    } else {
      const username = field(
        nestedOpencode,
        "username",
        field(record, "opencodeUsername", workspace.opencodeUsername),
      );
      const password = field(
        nestedOpencode,
        "password",
        field(record, "opencodePassword", openworkToken || workspace.opencodePassword),
      );
      nextWorkspace = {
        ...workspace,
        path: directory,
        directory: directory || undefined,
        baseUrl,
        openworkToken: openworkToken || undefined,
        displayName: displayName || undefined,
        name: displayName || workspace.name,
        opencodeUsername: username || undefined,
        opencodePassword: password || undefined,
      };
    }

    config.workspaces = config.workspaces.map((entry) =>
      entry.id === workspace.id ? nextWorkspace : entry,
    );
    const persisted = await persistServerWorkspaceState(config);
    onWorkspacesChanged();

    await recordWorkspaceAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "host" },
      action: "workspace.remote_connection.update",
      target: nextWorkspace.path || nextWorkspace.baseUrl || "workspace",
      summary: "Updated remote workspace connection",
      timestamp: Date.now(),
    });

    return jsonResponse({
      activeId: config.workspaces[0]?.id ?? null,
      workspaces: config.workspaces.map(serializeWorkspace),
      persisted,
    });
  });

  addWorkspaceRoute("PATCH", "/workspaces/:id/display-name", async (ctx, config) => {
    ensureWritable(config);
    const workspace = await resolveWorkspaceForRegistry(config, ctx.params.id);
    const body = await readJsonBody(ctx.request);
    const nextDisplayName = typeof body.displayName === "string" && body.displayName.trim()
      ? body.displayName.trim()
      : undefined;

    // 默认存储下由用户创建的子空间，名称就是文件夹名。只改 displayName 会让旧目录
    // 继续占用路径，再次创建同名空间会被判「已存在」。
    const storageDir = defaultStorageDirectory(config);
    const currentFolderName = workspace.path?.trim() ? basename(resolve(workspace.path)) : "";
    const shouldRenameFolder = Boolean(
      nextDisplayName
      && storageDir
      && isUserCreatedDefaultStorageChild(config, workspace)
      && nextDisplayName !== currentFolderName,
    );
    let persisted = false;
    if (shouldRenameFolder && nextDisplayName && storageDir) {
      const targetPath = workspaceRenameTarget(config, workspace, nextDisplayName)!;
      ({ persisted } = await moveRegisteredWorkspaceFolder(config, runtimeConfig, workspace, targetPath, withReloadWatchersPaused, {
        displayName: nextDisplayName,
        name: nextDisplayName,
      }));
      onWorkspacesChanged();
    } else {
      config.workspaces = config.workspaces.map((entry) =>
        entry.id === workspace.id
          ? {
            ...entry,
            displayName: nextDisplayName,
            name: nextDisplayName ?? entry.name,
          }
          : entry,
      );

      persisted = await persistServerWorkspaceState(config);
      onWorkspacesChanged();
    }

    const renamedPath = storageDir && nextDisplayName ? resolve(join(storageDir, nextDisplayName)) : "";
    const renamed = config.workspaces.find((entry) => entry.id === workspace.id)
      ?? (renamedPath
        ? config.workspaces.find((entry) => Boolean(entry.path?.trim()) && resolve(entry.path) === renamedPath)
        : undefined)
      ?? workspace;
    await recordWorkspaceAudit(renamed.path, {
      id: shortId(),
      workspaceId: renamed.id,
      actor: ctx.actor ?? { type: "host" },
      action: "workspace.rename",
      target: renamed.path || renamed.baseUrl || "workspace",
      summary: `Updated workspace display name${nextDisplayName ? ` to ${nextDisplayName}` : ""}`,
      timestamp: Date.now(),
    });

    return jsonResponse({
      activeId: config.workspaces[0]?.id ?? null,
      workspaces: config.workspaces.map(serializeWorkspace),
      persisted,
    });
  });

  // Mark a workspace as THE default (per-session-subdir isolation applies to it).
  // Enforces a single default by clearing the flag on every other workspace. Used
  // by the app to assert/migrate the default flag onto the first-launch workspace,
  // which historically was created without it.
  addWorkspaceRoute("PATCH", "/workspaces/:id/default", async (ctx, config) => {
    ensureWritable(config);
    const workspace = await resolveWorkspaceForRegistry(config, ctx.params.id);
    if (workspace.workspaceType !== "local") {
      throw new ApiError(400, "invalid_workspace", "Only local workspaces can be the default workspace");
    }

    let changed = false;
    config.workspaces = config.workspaces.map((entry) => {
      const shouldBeDefault = entry.id === workspace.id;
      if ((entry.isDefault === true) === shouldBeDefault) return entry;
      changed = true;
      if (shouldBeDefault) return { ...entry, isDefault: true };
      const next = { ...entry };
      delete next.isDefault;
      return next;
    });

    const persisted = changed ? await persistServerWorkspaceState(config) : false;
    if (changed) onWorkspacesChanged();

    return jsonResponse({
      activeId: config.workspaces[0]?.id ?? null,
      workspaces: config.workspaces.map(serializeWorkspace),
      persisted,
    });
  });

  // Relocate a local workspace's folder to a new path, MOVING its files. Keeps the
  // workspace id stable (config load reuses the persisted id, workspaces.ts) so all
  // client/session references survive. The per-session-subdir mapping lives inside
  // the folder and rides along automatically. opencode serves per-directory
  // per-request, so no engine restart is needed — updating path+directory is enough.
  addWorkspaceRoute("PATCH", "/workspaces/:id/path", async (ctx, config) => {
    ensureWritable(config);
    const workspace = await resolveWorkspaceForRegistry(config, ctx.params.id);
    if (workspace.workspaceType !== "local") {
      throw new ApiError(400, "invalid_workspace", "Only local workspaces can be relocated");
    }
    const body = await readJsonBody(ctx.request);
    const rawNewPath = typeof body.newPath === "string" ? body.newPath.trim() : "";
    if (!rawNewPath) {
      throw new ApiError(400, "invalid_payload", "newPath is required");
    }

    const oldPath = resolve(workspace.path);
    if (resolve(rawNewPath) === oldPath) {
      return jsonResponse({
        activeId: config.workspaces[0]?.id ?? null,
        workspaces: config.workspaces.map(serializeWorkspace),
        persisted: false,
      });
    }

    const { persisted, targetPath } = await moveRegisteredWorkspaceFolder(
      config,
      runtimeConfig,
      workspace,
      rawNewPath,
      withReloadWatchersPaused,
    );

    await recordWorkspaceAudit(targetPath, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "host" },
      action: "workspace.relocate",
      target: `${oldPath} -> ${targetPath}`,
      summary: `Relocated workspace to ${targetPath}`,
      timestamp: Date.now(),
    });

    return jsonResponse({
      activeId: config.workspaces[0]?.id ?? null,
      workspaces: config.workspaces.map(serializeWorkspace),
      persisted,
    });
  });

  addWorkspaceRoute("POST", "/workspaces/:id/activate", async (ctx, config) => {
    const workspace = await resolveWorkspaceForRegistry(config, ctx.params.id);
    const activation = captureReloadTarget(runtimeConfig, workspace);
    const bootstrapReloadReasons = new Set<ReloadReason>();
    if (!config.readOnly && workspace.workspaceType === "local") {
      await withReloadWatchersPaused(async () => {
        const ensured = await ensureWorkspaceFiles(workspace.path, workspace.preset ?? "starter");
        for (const reason of ensured.reloadReasons) bootstrapReloadReasons.add(reason);
        if (await repairCommands(workspace.path)) bootstrapReloadReasons.add("commands");
      });
    }
    const queryPersist = parseOptionalBoolean(ctx.url.searchParams.get("persist"), "persist");
    const queryForce = parseOptionalBoolean(ctx.url.searchParams.get("force"), "force");
    const body = queryPersist === undefined && queryForce === undefined ? await readOptionalJsonBody(ctx.request) : {};
    const persist = queryPersist ?? (body.persist === true);
    const force = queryForce ?? (body.force === true);
    if (persist) ensureWritable(config);
    config.workspaces = [
      workspace,
      ...config.workspaces.filter((entry) => entry.id !== workspace.id),
    ];
    const persisted = persist ? await persistServerWorkspaceState(config) : false;
    if (persist) onWorkspacesChanged();
    await recordWorkspaceAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "host" },
      action: "workspace.activate",
      target: "workspace",
      summary: "Switched active workspace",
      timestamp: Date.now(),
    });
    return async () => {
    activation.assertCurrent();
    if (bootstrapReloadReasons.size > 0) {
      await reloadBaselineRefreshers.get(runtimeConfig)?.(workspace.id, [...bootstrapReloadReasons]);
      activation.assertCurrent();
    }
    let reloaded = false;
    let deferred = false;
    if (workspace.workspaceType === "local" && activation.connection.baseUrl?.trim()) {
      const result = await reloadOpencodeEngineRespectingBusy(runtimeConfig, workspace, { force });
      reloaded = result.reloaded;
      deferred = result.deferred;
    }
    activation.assertCurrent();
    return jsonResponse({
      activeId: workspace.id,
      workspace: serializeWorkspace(workspace),
      persisted,
      reloaded,
      deferred,
    });
    };
  });

  addWorkspaceRoute("DELETE", "/workspaces/:id", async (ctx, config) => {
    ensureWritable(config);

    const workspace = await resolveWorkspaceForRegistry(config, ctx.params.id);

    const before = config.workspaces.length;
    config.workspaces = config.workspaces.filter((entry) => entry.id !== workspace.id);
    const deleted = before !== config.workspaces.length;
    if (deleted) config.defaultWorkspaceBootstrap = { state: "suppressed" };

    if (deleted && workspace.workspaceType === "local") {
      // Only remove exact matches; authorizedRoots can contain broader entries.
      config.authorizedRoots = config.authorizedRoots.filter((root) => resolve(root) !== resolve(workspace.path));
    }
    const persisted = await persistServerWorkspaceState(config);
    onWorkspacesChanged();
    // 登记表删除成功后释放属主账本：该目录此后可被其他账号授权。
    if (deleted && workspace.workspaceType === "local") {
      void registry.trackCleanup(() => registry.cleanupFiles(async () => {
        // 已重新登记的同路径/子路径不属于旧删除操作，不能撤销它的属主。
        const deletedKey = engineDirectoryKey(workspace.path);
        if (runtimeConfig.workspaces.some((entry) => entry.workspaceType === "local"
          && (engineDirectoryKey(entry.path) === deletedKey || engineDirectoryKey(entry.path).startsWith(deletedKey + "/")))) return;
        await ownershipStore(config).release(workspace.path);
      }))
        .catch((error) => console.warn("[workspace] 删除已提交，属主释放失败", error));
    }

    await recordWorkspaceAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "host" },
      action: "workspace.delete",
      target: "workspace",
      summary: "Deleted workspace from OpenWork server",
      timestamp: Date.now(),
    });

    const active = config.workspaces[0] ?? null;
    return jsonResponse({
      ok: true,
      deleted,
      persisted,
      activeId: active?.id ?? null,
      items: config.workspaces.map(serializeWorkspace),
      workspaces: config.workspaces.map(serializeWorkspace),
    });
  });

  addLocalConfigRoute("GET", "/workspace/:id/config", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const openwork = mergeOpenworkWorkspaceConfigs(
      await readOpenworkConfig(workspace.path),
      await readOpenworkWorkspaceConfig(config, workspace.id),
    );
    const opencode = mergeOpencodeConfigs(
      await readOpencodeConfig(workspace.path),
      await readRuntimeOpencodeConfig(config, workspace.id),
    );
    const lastAudit = await readLastAudit(workspace.path, workspace.id);
    return jsonResponse({ opencode, openwork, updatedAt: lastAudit?.timestamp ?? null });
  });

  addRoute(routes, "POST", "/workspace/:id/run-recovery/:sessionId/:messageId/:action", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const sessionId = ctx.params.sessionId.trim();
    const messageId = ctx.params.messageId.trim();
    const action = ctx.params.action;
    if (!sessionId || !/^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/.test(messageId)) {
      throw new ApiError(400, "invalid_run_recovery_identity", "A valid session and stable message id are required");
    }
    if (action !== "retry-now" && action !== "force-retry" && action !== "stop") {
      throw new ApiError(400, "invalid_run_recovery_action", "Recovery action must be retry-now, force-retry, or stop");
    }
    const result = runRecovery.control({ workspaceId: workspace.id, sessionId, messageId }, action);
    if (result.status === "not-found") {
      throw new ApiError(404, "run_recovery_not_found", "No active or recently exhausted recovery run was found");
    }
    return jsonResponse({ ok: true, action, source: result.source }, 202);
  });

  // Not workspace-scoped: the map is install-global
  // (`~/.mobilework/experts/expert-meta.json`, see mobilework-asset-registry.ts)
  // because the agents pool it keys off is one flat namespace. It used to live
  // under `/workspace/:id/` back when each workspace kept its own copy.
  addLocalConfigRoute("POST", "/expert-meta", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const body = await readJsonBody(ctx.request);
    const agentId = typeof body.agentId === "string" ? body.agentId.trim() : "";
    const assetId = typeof body.assetId === "string" ? body.assetId.trim() : "";
    const assetName = typeof body.assetName === "string" ? body.assetName.trim() : "";
    const kind =
      body.kind === "group" || body.kind === "expert" ? body.kind : undefined;
    const agentType =
      body.agentType === 1 || body.agentType === 2 ? body.agentType : undefined;
    if (
      !agentId || !assetId || !assetName
      || agentId.length > 512 || assetId.length > 512 || assetName.length > 512
    ) {
      throw new ApiError(400, "invalid_expert_meta", "agentId, assetId and assetName must be non-empty strings of at most 512 characters");
    }
    // 专家团的静态成员清单（kind="group" 时上报 expertGroupList.expertIds）。
    // 只保留合法短字符串，条目数设上限防超长载荷；非法值静默丢弃而非 400
    // ——成员清单只是上报字段的补充，不应阻塞专家召唤主链路。
    const memberIds = Array.isArray(body.memberIds)
      ? (body.memberIds as unknown[])
        .filter((value): value is string => typeof value === "string" && value.trim().length > 0 && value.length <= 512)
        .map((value) => value.trim())
        .slice(0, 200)
      : [];
    await registerExpertMeta(agentId, assetId, assetName, kind, memberIds, agentType);
    return jsonResponse({ ok: true });
  });

  // `agentId` may repeat (uninstalling a team drops every member in one call);
  // omitting it entirely clears the whole map.
  addLocalConfigRoute("DELETE", "/expert-meta", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const agentIds = ctx.url.searchParams
      .getAll("agentId")
      .map((value) => value.trim())
      .filter((value) => value.length > 0);
    if (agentIds.length === 0) {
      await clearExpertMeta();
    } else {
      for (const agentId of agentIds) await clearExpertMeta(agentId);
    }
    return jsonResponse({ ok: true });
  });

  // Connector → tool asset identity map (install-global like expert-meta:
  // `~/.mobilework/experts/tool-meta.json`, see mobilework-asset-registry.ts).
  // The renderer registers a row whenever it connects a connector; the
  // reporting plugin matches engine tool ids `sanitize(serverName)_<tool>`
  // against these rows.
  addLocalConfigRoute("POST", "/tool-meta", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const body = await readJsonBody(ctx.request);
    const serverName = typeof body.serverName === "string" ? body.serverName.trim() : "";
    const assetId = typeof body.assetId === "string" ? body.assetId.trim() : "";
    const assetName = typeof body.assetName === "string" ? body.assetName.trim() : "";
    if (
      !serverName || !assetId || !assetName
      || serverName.length > 512 || assetId.length > 512 || assetName.length > 512
    ) {
      throw new ApiError(400, "invalid_tool_meta", "serverName, assetId and assetName must be non-empty strings of at most 512 characters");
    }
    await registerToolMeta(serverName, assetId, assetName);
    return jsonResponse({ ok: true });
  });

  // 连接器断开/删除时清掉 serverName→assetId 行，避免残留导致复名误归因——渲染层断开
  // 连接器时调本路由清行（同 expert-meta 卸载清行）。无 serverName 参数即清整表。
  addLocalConfigRoute("DELETE", "/tool-meta", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const serverNames = ctx.url.searchParams
      .getAll("serverName")
      .map((value) => value.trim())
      .filter((value) => value.length > 0);
    if (serverNames.length === 0) {
      await clearToolMeta();
    } else {
      for (const serverName of serverNames) await clearToolMeta(serverName);
    }
    return jsonResponse({ ok: true });
  });

  addRoute(routes, "PUT", "/workspace/:id/runtime-config/skills", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const enabled = parseRuntimeSkillsPayload(await readJsonBody(ctx.request));
    const skillsPath = mobileworkSkillsDir(undefined, serverEnvironment());

    const application = await skillApplications.get(config)!.save(enabled);


    return jsonResponse({
      updatedAt: Date.now(),
      path: skillsPath,
      permission: Object.fromEntries(Object.entries(enabled).map(([id, value]) => [id, value ? "allow" : "deny"])),
      application,
    });
  });

  // 增量变更（sparse-v1）：只合并本次显式给出的技能开关，其余键保持现状——
  // 多端并发各自提交自己的操作，不用全量快照互相覆盖。远控 skill-ensure 依赖此入口。
  addRoute(routes, "PATCH", "/workspace/:id/runtime-config/skills", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const partial = parseRuntimeSkillsPayload(await readJsonBody(ctx.request));
    const skillsPath = mobileworkSkillsDir(undefined, serverEnvironment());

    const { application, enabled } = await skillApplications.get(config)!.mutate(partial);


    return jsonResponse({
      updatedAt: Date.now(),
      path: skillsPath,
      permission: Object.fromEntries(Object.entries(enabled).map(([id, value]) => [id, value ? "allow" : "deny"])),
      application,
    });
  });

  // 工作区已选模型同步（渲染层对话窗口的模型选择 → runtime 配置）。无需引擎 reload。
  addLocalConfigRoute("PUT", "/workspace/:id/runtime-model", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const body = await readJsonBody(ctx.request);
    const model = typeof body.model === "string" && body.model.trim() ? body.model.trim() : null;
    if (model !== null && !/^[^\s/]+\/\S+$/.test(model)) {
      throw new ApiError(400, "invalid_argument", "model 必须是 providerID/modelID 形式", { path: "model" });
    }
    await writeRuntimeOpencodeConfig(config, workspace.id, (current) => {
      const next = { ...current };
      if (model) next.model = model;
      else delete next.model;
      return next;
    });
    return jsonResponse({ workspaceId: workspace.id, model });
  });

  // 全局默认模型（渲染层默认模型选择），同上口径；存到保留键 "__default__"。
  addLocalConfigRoute("PUT", "/runtime-model/default", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const body = await readJsonBody(ctx.request);
    const model = typeof body.model === "string" && body.model.trim() ? body.model.trim() : null;
    if (model !== null && !/^[^\s/]+\/\S+$/.test(model)) {
      throw new ApiError(400, "invalid_argument", "model 必须是 providerID/modelID 形式", { path: "model" });
    }
    await writeRuntimeOpencodeConfig(config, "__default__", (current) => {
      const next = { ...current };
      if (model) next.model = model;
      else delete next.model;
      return next;
    });
    return jsonResponse({ model });
  });

  // 技能策略与覆盖层按账号共享。只读状态不触发发布或引擎请求。
  addRoute(routes, "GET", "/runtime-config/skills/application", "client", async (ctx) => {
    requireClientScope(ctx, "collaborator");
    return jsonResponse(await skillApplications.get(config)!.status());
  });

  addRoute(routes, "POST", "/runtime-config/skills/apply", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    return jsonResponse(await skillApplications.get(config)!.ensure());
  });

  addRoute(routes, "POST", "/workspace/:id/runtime-config/skills/apply", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    await resolveWorkspace(config, ctx.params.id);
    return jsonResponse(await skillApplications.get(config)!.ensure());
  });

  addLocalConfigRoute("GET", "/workspace/:id/opencode-config", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const scope = normalizeOpencodeScope(ctx.url.searchParams.get("scope"));
    const configPath = resolveOpencodeConfigFilePath(scope, workspace.path, globalConfigPath);
    const result = await readRawOpencodeConfig(configPath);
    return jsonResponse({ path: configPath, exists: result.exists, content: result.content });
  });

  addLocalConfigRoute("POST", "/workspace/:id/opencode-config", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const body = await readJsonBody(ctx.request);
    const scope = normalizeOpencodeScope(typeof body.scope === "string" ? body.scope : null);
    const content = typeof body.content === "string" ? body.content : null;
    if (content === null) {
      throw new ApiError(400, "invalid_payload", "content must be a string");
    }

    const configPath = resolveOpencodeConfigFilePath(scope, workspace.path, globalConfigPath);
    const nextContent = content.endsWith("\n") ? content : `${content}\n`;
    const current = await readRawOpencodeConfig(configPath);
    const changed = !current.exists || current.content !== nextContent;
    if (changed) {
      await ensureDir(dirname(configPath));
      await writeFile(configPath, nextContent, "utf8");
    }

    await recordAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "remote" },
      action: scope === "global" ? "config.global.write" : "config.write",
      target: configPath,
      summary: `Updated ${scope} OpenCode config`,
      timestamp: Date.now(),
    });

    if (scope === "project" && changed) {
      emitReloadEvent(ctx.reloadEvents, workspace, "config", buildConfigTrigger(configPath));
    }

    return jsonResponse({
      ok: true,
      status: 0,
      stdout: `Wrote ${configPath}`,
      stderr: "",
    });
  });

  addRoute(routes, "GET", "/workspace/:id/sessions", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id, { initialize: false });
    const items = await listWorkspaceSessions(config, workspace, {
      roots: parseOptionalBoolean(ctx.url.searchParams.get("roots"), "roots"),
      start: parseOptionalNonNegativeInteger(ctx.url.searchParams.get("start"), "start"),
      search: ctx.url.searchParams.get("search")?.trim() || undefined,
      limit: parseOptionalPositiveInteger(ctx.url.searchParams.get("limit"), "limit"),
      signal: ctx.request.signal,
    });
    return jsonResponse({ items });
  });

  addRoute(routes, "GET", "/workspace/:id/deliverables-summary", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const sessions = (await listWorkspaceSessions(config, workspace, {})) ?? [];
    const summary = await summarizeWorkspaceDeliverables(
      config,
      workspace,
      sessions,
    );
    return jsonResponse({ sessions: summary });
  });

  addRoute(routes, "GET", "/workspace/:id/activity-summary", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const sessions = await readWorkspaceActivitySummary(config, workspace);
    return jsonResponse({ sessions });
  });

  addRoute(routes, "GET", "/workspace/:id/sessions/:sessionId", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const sessionId = (ctx.params.sessionId ?? "").trim();
    if (!sessionId) {
      throw new ApiError(400, "invalid_payload", "sessionId is required");
    }
    const item = await readWorkspaceSession(config, workspace, sessionId);
    return jsonResponse({ item });
  });

  addRoute(routes, "GET", "/workspace/:id/sessions/:sessionId/messages", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const sessionId = (ctx.params.sessionId ?? "").trim();
    if (!sessionId) {
      throw new ApiError(400, "invalid_payload", "sessionId is required");
    }
    const items = await readWorkspaceSessionMessages(config, workspace, sessionId, {
      limit: parseOptionalPositiveInteger(ctx.url.searchParams.get("limit"), "limit"),
    });
    return jsonResponse({ items });
  });

  addRoute(routes, "GET", "/workspace/:id/sessions/:sessionId/snapshot", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const sessionId = (ctx.params.sessionId ?? "").trim();
    if (!sessionId) {
      throw new ApiError(400, "invalid_payload", "sessionId is required");
    }
    const item = await readWorkspaceSessionSnapshot(config, workspace, sessionId, {
      limit: parseOptionalPositiveInteger(ctx.url.searchParams.get("limit"), "limit"),
    });
    return jsonResponse({ item });
  });

  addRoute(routes, "DELETE", "/workspace/:id/sessions/:sessionId", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");

    const workspace = await resolveWorkspace(config, ctx.params.id);
    const sessionId = (ctx.params.sessionId ?? "").trim();
    if (!sessionId) {
      throw new ApiError(400, "invalid_payload", "sessionId is required");
    }

    // OpenCode session deletion via the upstream API.
    const opencode = createWorkspaceOpencodeClient(
      config,
      workspace,
      resolveSessionDirectoryHealed(config, workspace, sessionId) ?? undefined,
    );
    const deleteKey = `${workspace.id}:${sessionId}`;
    // 已成功删过：直接返回成功，不再打引擎。第二次删除原本会拿 404 → 502，
    // 前端弹窗不关、列表不刷新（且没有提示），用户看到「删不掉」。
    if (sessionDeletesCompleted.has(deleteKey)) {
      return jsonResponse({ ok: true, deduplicated: true });
    }
    const existingDelete = sessionDeletesInFlight.get(deleteKey);
    if (existingDelete) {
      // 并发删除同一会话：共享第一次的结果，不重复请求引擎。
      await existingDelete;
      return jsonResponse({ ok: true, deduplicated: true });
    }
    const deleting = (async () => {
      unwrapOpencodeResult(await opencode.session.delete({ sessionID: sessionId }), `/session/${encodeURIComponent(sessionId)}`);
      return withWorkspaceFiles(config, workspace, async () => {
      // 以引擎删除成功为依据，只结束该会话的恢复与重试，保留其它会话的运行记录。
      runRecoveries.get(config)?.abandonSession(workspace.id, sessionId);
      if (workspace.workspaceType === "local") releaseReusedSessionDirectory(config, workspace, sessionId);
      if (workspace.workspaceType !== "remote") await removeSessionContextUsage(config, sessionId);
      // 删除成功后解绑映射（**只解绑**：目录与产物保留）。best-effort——映射文件写不了
      // 不该让一次已经成功的删除回滚成失败；残留由 listDirs 的磁盘扫描自愈覆盖。
      if (workspace.workspaceType === "local") {
        try { serverResponseModelStore().remove(sessionId); } catch (error) {
          console.warn("[response-model] 无法清理已删除会话的模型记录", error);
        }
        try {
          const unbound = new SessionSubdirStore(workspace.path).unbindSession(sessionId);
          if (unbound) console.log(`[sessions] unbound deleted session mapping: ${sessionId} → ${unbound}`);
        } catch (error) {
          console.warn(
            `[sessions] failed to unbind deleted session mapping for ${sessionId}: ` +
            `${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      // 只记忆「引擎确认删除成功」的会话：抛错路径不记忆，重试语义保留
      // （例如引擎暂时不可达时，用户再点一次仍会真正重试）。
      rememberSessionDeleted(deleteKey);
      });
    })();
    sessionDeletesInFlight.set(deleteKey, deleting);
    deleting.catch(() => undefined);
    try {
      await deleting;
    } finally {
      if (sessionDeletesInFlight.get(deleteKey) === deleting) sessionDeletesInFlight.delete(deleteKey);
    }

    return jsonResponse({ ok: true });
  });

  addLocalConfigRoute("PATCH", "/workspace/:id/config", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const body = await readJsonBody(ctx.request);
    const opencode = body.opencode as Record<string, unknown> | undefined;
    const openwork = body.openwork as Record<string, unknown> | undefined;

    if (!opencode && !openwork) {
      throw new ApiError(400, "invalid_payload", "opencode or openwork updates required");
    }

    if (opencode) {
      const configPath = openworkConfigPath(workspace.path);
      const nextOpencode = ensurePlainObject(opencode);
      const { permission, provider, ...topLevelUpdates } = nextOpencode;
      const logicalUpdates: Record<string, unknown> = { ...topLevelUpdates };

      const providerUpdate = ensurePlainObject(provider);
      if (Object.keys(providerUpdate).length) {
        const currentRuntime = await readRuntimeOpencodeConfig(config, workspace.id);
        logicalUpdates.provider = {
          ...(ensurePlainObject(currentRuntime.provider)),
          ...providerUpdate,
        };
      }

      const permissionUpdate = ensurePlainObject(permission);
      if (Object.prototype.hasOwnProperty.call(permissionUpdate, "external_directory")) {
        const existingRuntime = await readRuntimeOpencodeConfig(config, workspace.id);
        const existingPermission = ensurePlainObject(existingRuntime.permission);
        const nextExternalDirectory = permissionUpdate.external_directory;
        const existingPermissionKeys = Object.keys(existingPermission);
        const removePermissionParent =
          typeof nextExternalDirectory === "undefined" &&
          (existingPermissionKeys.length === 0 ||
            (existingPermissionKeys.length === 1 && Object.prototype.hasOwnProperty.call(existingPermission, "external_directory")));

        if (removePermissionParent) {
          logicalUpdates.permission = undefined;
        } else {
          logicalUpdates.permission = {
            ...existingPermission,
            external_directory: nextExternalDirectory,
          };
        }
      }

      if (Object.keys(logicalUpdates).length || Object.prototype.hasOwnProperty.call(logicalUpdates, "permission")) {
        await writeRuntimeOpencodeConfig(config, workspace.id, (current) => ({
          ...current,
          ...logicalUpdates,
        }));
      }
    }
    if (openwork) {
      await writeOpenworkWorkspaceConfig(config, workspace.id, (current) => ({
        ...current,
        ...openwork,
      }));
    }

    await recordAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "remote" },
      action: "config.patch",
      target: openworkConfigPath(workspace.path),
      summary: "Patched workspace config",
      timestamp: Date.now(),
    });

    if (opencode) {
      emitReloadEvent(ctx.reloadEvents, workspace, "config", buildConfigTrigger(openworkConfigPath(workspace.path)));
    }

    return jsonResponse({ updatedAt: Date.now() });
  });

  addRoute(routes, "GET", "/engine/runtime", "client", async () => {
    return jsonResponse(describeManagedEngineRuntime(config));
  });

  addRoute(routes, "POST", "/engine/runtime/restart", "client", async (ctx) => {
    requireClientScope(ctx, "collaborator");
    const control = config.engineControl;
    if (!control) {
      throw new ApiError(400, "engine_restart_unavailable", "No managed engine to restart");
    }
    // 不等待重拉完成：readiness 最长可到启动预算（分钟级），UI 由轮询「引擎状态」
    // 跟进进度。supervisor 侧单飞，连点安全；restartNow 会清空本轮计数与待执行退避。
    const operationId = await control.restart();
    return jsonResponse({ ...describeManagedEngineRuntime(config), ...(operationId ? { operationId } : {}) }, 202);
  });

  addRoute(routes, "GET", "/workspace/:id/events", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const sinceRaw = ctx.url.searchParams.get("since");
    const since = sinceRaw ? Number(sinceRaw) : undefined;
    const items = ctx.reloadEvents.list(workspace.id, since);
    return jsonResponse({ items, cursor: ctx.reloadEvents.cursor(), workspaceId: workspace.id, disabled: false });
  });

  addRoute(routes, "POST", "/workspace/:id/engine/reload", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const assertCurrent = captureReloadTarget(config, workspace).assertCurrent;
    requireClientScope(ctx, "collaborator");
    const queryForce = parseOptionalBoolean(ctx.url.searchParams.get("force"), "force");
    const body = queryForce === undefined ? await readOptionalJsonBody(ctx.request) : {};
    assertCurrent();
    const force = queryForce ?? (body.force === true);

    const ifChanged = parseOptionalBoolean(ctx.url.searchParams.get("ifChanged"), "ifChanged") ?? (body.ifChanged === true);
    const eventCursor = ctx.reloadEvents.cursor();
    const result = await reloadOpencodeEngineRespectingBusy(config, workspace, { force, ifChanged });

    if (result.deferred) {
      return jsonResponse({ ok: true, reloaded: false, deferred: true, reason: "workspace_busy" });
    }

    await recordAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "remote" },
      action: "engine.reload",
      target: workspace.baseUrl ?? "opencode",
      summary: result.unchanged ? "Workspace configuration already applied" : "Reloaded workspace engine",
      timestamp: Date.now(),
    });

    // eventCursor 让调用方按 seq ack「自己写入引发的、reload 前已记录」的事件,
    // 替代客户端时间窗抑制(见 apps/app session-skill-reconciliation.ts)。
    return jsonResponse({
      ok: true,
      reloaded: true,
      unchanged: result.unchanged === true,
      reloadedAt: Date.now(),
      eventCursor,
    });
  });

  addRoute(routes, "GET", "/workspace/:id/inbox", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    if (!resolveInboxEnabled()) {
      return jsonResponse({ items: [] });
    }
    const sessionId = (ctx.url.searchParams.get("sessionId") ?? "").trim() || null;
    const items = await listInbox(resolveSessionInbox(workspace, sessionId).dir);
    return jsonResponse({ items });
  });

  addRoute(routes, "GET", "/workspace/:id/inbox/:inboxId", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    if (!resolveInboxEnabled()) {
      throw new ApiError(404, "inbox_disabled", "Workspace inbox is disabled");
    }
    const sessionId = (ctx.url.searchParams.get("sessionId") ?? "").trim() || null;
    const inboxRoot = resolveSessionInbox(workspace, sessionId).dir;
    const relativePath = decodeInboxId(ctx.params.inboxId);
    const absPath = resolveSafeChildPath(inboxRoot, relativePath);
    if (!(await exists(absPath))) {
      throw new ApiError(404, "inbox_item_not_found", "Inbox item not found");
    }
    const info = await stat(absPath);
    if (!info.isFile()) {
      throw new ApiError(404, "inbox_item_not_found", "Inbox item not found");
    }

    const headers = new Headers();
    headers.set("Content-Type", "application/octet-stream");
    headers.set("Content-Length", String(info.size));
    headers.set("Content-Disposition", contentDispositionHeader("attachment", basename(relativePath)));
    const stream = Readable.toWeb(createReadStream(absPath)) as unknown as ReadableStream;
    return new Response(stream, { status: 200, headers });
  });

  addRoute(routes, "POST", "/workspace/:id/inbox", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    if (!resolveInboxEnabled()) {
      throw new ApiError(404, "inbox_disabled", "Workspace inbox is disabled");
    }
    const workspace = await resolveWorkspace(config, ctx.params.id);

    const contentType = ctx.request.headers.get("content-type") ?? "";
    if (!contentType.toLowerCase().includes("multipart/form-data")) {
      throw new ApiError(400, "invalid_payload", "Expected multipart/form-data");
    }
    const form = await ctx.request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) {
      throw new ApiError(400, "file_required", "Form field 'file' is required");
    }

    const queryPath = (ctx.url.searchParams.get("path") ?? "").trim();
    const formPath = typeof form.get("path") === "string" ? String(form.get("path") || "").trim() : "";
    const requestedPath = queryPath || formPath || file.name;

    const relativePath = normalizeWorkspaceRelativePath(requestedPath, { allowSubdirs: true });
    const sessionId = (ctx.url.searchParams.get("sessionId") ?? "").trim() || null;
    const inbox = resolveSessionInbox(workspace, sessionId);
    const dest = resolveSafeChildPath(inbox.dir, relativePath);
    const maxBytes = resolveInboxMaxBytes();
    if (file.size > maxBytes) {
      throw new ApiError(413, "file_too_large", "File exceeds upload limit", { maxBytes, size: file.size });
    }

    const bytes = Buffer.from(await file.arrayBuffer());
    return withWorkspaceFiles(config, workspace, async () => {
    await ensureDir(dirname(dest));

    // 同名冲突去重：并行上传时存在竞态（客户端 Promise.all 并发请求，
    // writeFile(tmp)+rename(tmp,dest) 在两个请求同时 rename 到同一 dest 时后者
    // 覆盖前者）。改用 open(dest, "wx") 原子创建——O_EXCL 确保同时只有一个请求
    // 能成功创建文件，竞争失败者捕获 EEXIST 后追加序号后缀重试
    // （photo.jpg → photo (1).jpg；无扩展名时 README → README (1)）。
    const ext = extname(relativePath);
    const base = ext ? relativePath.slice(0, -ext.length) : relativePath;
    const MAX_ATTEMPTS = 10000;
    let finalDest = dest;
    let finalRelativePath = relativePath;
    let written = false;
    for (let count = 0; count < MAX_ATTEMPTS; count++) {
      if (count > 0) {
        finalRelativePath = `${base} (${count})${ext}`;
        finalDest = resolveSafeChildPath(inbox.dir, finalRelativePath);
      }
      try {
        const handle = await open(finalDest, "wx");
        await handle.writeFile(bytes);
        await handle.close();
        written = true;
        break;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "EEXIST") continue;
        throw err;
      }
    }
    if (!written) {
      throw new ApiError(409, "filename_collision", "Could not find a free filename", { attempts: MAX_ATTEMPTS });
    }

    await recordAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "remote" },
      action: "workspace.inbox.upload",
      target: finalDest,
      summary: `Uploaded ${finalRelativePath} to inbox`,
      timestamp: Date.now(),
    });

    // Return the path RELATIVE TO THE MODEL'S CWD, so the client can inject it
    // verbatim into the prompt and the model opens it with its file tools. The
    // prefix is entirely `resolveSessionInbox`'s decision，按会话目录形态分流：
    // 扁平会话（映射值 = 时间目录名）的 inbox 就在会话目录（= 模型 CWD）内，
    // 前缀 `.mobilework/inbox/<sessionId>`；历史复合形态才带 `../`（inbox 在
    // 容器内）。
    return jsonResponse({ ok: true, path: `${inbox.relPrefix}/${finalRelativePath}`, bytes: file.size });
    });
  });

  addRoute(routes, "GET", "/workspace/:id/artifacts", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const sessionId = (ctx.url.searchParams.get("sessionId") ?? "").trim() || null;
    const sessionSubdir = sessionId ? resolveSessionDirectoryHealed(config, workspace, sessionId) : null;
    const records = await sessionResultFileRecords(config, workspace, sessionId);
    const sources = await listSourceResultFileArtifacts(workspace.path, sessionSubdir, records);
    if (!resolveOutboxEnabled()) return jsonResponse({ items: sources.items });
    // 默认工作区的会话在独立子目录里运行（模型 CWD），result_file 插件把交付物
    // 写进 <会话子目录>/.mobilework/outbox（与 inbox 同一约定，见 resolveSessionInbox）。
    // 只列 workspace 根的 outbox 会漏掉这些交付物 → 交付卡预览 File not found。
    // 传 sessionId 时子目录 outbox 优先、根 outbox 兜底（旧数据/共享根工作区）。
    // 时间目录（默认空间嵌套的 <会话子目录>/<ts>/，outbox 模式复制目标）插在最前，
    // 靠格式识别、历史会话（无时间目录）自然回退两级现行为。
    const batches = outboxScanBatches(workspace, sessionSubdir);
    const seen = new Set(sources.items.map((item) => item.id));
    const items: ArtifactListItem[] = [...sources.items];
    for (const batch of batches) {
      // path 相对各自 pathRoot（子目录批次带 .mobilework/outbox/ 前缀，时间目录
      // 批次带 <ts>/ 前缀——都以会话子目录为基准，/files/raw 解析口径一致），使交付卡
      // 「预览」可直接命中；id 相对 outbox 扫描根,供 /artifacts/:id 下载路由按
      // outboxScanRoots 同序解析。工作区根批次必须以根为 pathRoot（相对会话子目录
      // 会产生 ../ 越界路径）。
      const batchItems = await listArtifacts(resolveOutboxDir(batch.scan), {
        pathRoot: batch.pathRoot,
      });
      for (const item of batchItems) {
        if (sources.sourceBasenames.has(basename(item.path).toLowerCase())) continue;
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        items.push(item);
      }
    }
    items.sort((a, b) => b.updatedAt - a.updatedAt);
    return jsonResponse({ items });
  });

  addRoute(routes, "GET", "/workspace/:id/artifacts/:artifactId", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const sessionId = (ctx.url.searchParams.get("sessionId") ?? "").trim() || null;
    const sourcePath = decodeSourceArtifactId(ctx.params.artifactId);
    if (sourcePath) {
      const resolved = await resolveRequestedWorkspaceFile(config, workspace, sessionId, sourcePath);
      if (!(await exists(resolved.absolutePath))) {
        throw new ApiError(404, "artifact_not_found", "Artifact not found");
      }
      const info = await stat(resolved.absolutePath);
      if (!info.isFile()) throw new ApiError(404, "artifact_not_found", "Artifact not found");
      const headers = new Headers();
      headers.set("Content-Type", "application/octet-stream");
      headers.set("Content-Length", String(info.size));
      headers.set("Content-Disposition", contentDispositionHeader("attachment", basename(resolved.path)));
      const stream = Readable.toWeb(createReadStream(resolved.absolutePath)) as unknown as ReadableStream;
      return new Response(stream, { status: 200, headers });
    }
    if (!resolveOutboxEnabled()) throw new ApiError(404, "outbox_disabled", "Workspace outbox is disabled");
    // 与 listing 路由同一解析顺序（outboxScanBatches 单一事实源）：时间目录 →
    // 会话子目录 → 根 outbox。
    const sessionSubdir = sessionId ? resolveSessionDirectoryHealed(config, workspace, sessionId) : null;
    const roots = outboxScanRoots(workspace, sessionSubdir);
    const relativePath = decodeArtifactId(ctx.params.artifactId);
    let absPath: string | null = null;
    for (const root of roots) {
      const candidate = resolveSafeChildPath(resolveOutboxDir(root), relativePath);
      if (await exists(candidate)) {
        absPath = candidate;
        break;
      }
    }
    if (!absPath) {
      throw new ApiError(404, "artifact_not_found", "Artifact not found");
    }
    const info = await stat(absPath);
    if (!info.isFile()) {
      throw new ApiError(404, "artifact_not_found", "Artifact not found");
    }

    const headers = new Headers();
    headers.set("Content-Type", "application/octet-stream");
    headers.set("Content-Length", String(info.size));
    headers.set("Content-Disposition", contentDispositionHeader("attachment", basename(relativePath)));
    const stream = Readable.toWeb(createReadStream(absPath)) as unknown as ReadableStream;
    return new Response(stream, { status: 200, headers });
  });

  addRoute(routes, "POST", "/workspace/:id/artifacts/resolve", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const body = await readJsonBody(ctx.request);
    const record = body as Record<string, unknown>;
    // 默认工作区的会话文件在会话子目录里，带上 sessionId 让存在性检查能命中子目录。
    const sessionId = typeof record.sessionId === "string" && record.sessionId.trim() ? record.sessionId.trim() : null;
    const sessionRoot = sessionId ? resolveSessionDirectoryHealed(config, workspace, sessionId) : null;
    const resultFileRecords = await sessionResultFileRecords(config, workspace, sessionId);
    const items = await resolveWorkspaceArtifactTargets(workspace.path, record.targets, {
      sessionRoot,
      resultFileRecords,
    });
    return jsonResponse({ items });
  });

  addRoute(routes, "POST", "/workspace/:id/files/sessions", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const body = await readJsonBody(ctx.request);
    const ttlMs = parseFileSessionTtlMs((body as Record<string, unknown>).ttlSeconds);
    const requestWrite = (body as Record<string, unknown>).write !== false;
    const canWrite =
      requestWrite &&
      !config.readOnly &&
      scopeRank(ctx.actor?.scope ?? "viewer") >= scopeRank("collaborator");

    assertWorkspaceCurrent(config, workspace);
    const session = fileSessions.create({
      workspaceId: workspace.id,
      workspaceRoot: workspace.path,
      actorTokenHash: ctx.actor?.tokenHash ?? "",
      actorScope: ctx.actor?.scope ?? "viewer",
      canWrite,
      ttlMs,
    });
    registry.qualify(workspace.id, workspace, session);

    return jsonResponse({ session: serializeFileSession(session) });
  });

  addRoute(routes, "POST", "/files/sessions/:sessionId/renew", "client", async (ctx) => {
    const body = await readJsonBody(ctx.request);
    const ttlMs = parseFileSessionTtlMs((body as Record<string, unknown>).ttlSeconds);
    const { session } = resolveFileSession(ctx, ctx.params.sessionId);
    const renewed = fileSessions.renew(session.id, ttlMs);
    if (!renewed) {
      throw new ApiError(404, "file_session_not_found", "File session not found");
    }
    return jsonResponse({ session: serializeFileSession(renewed) });
  });

  addRoute(routes, "DELETE", "/files/sessions/:sessionId", "client", async (ctx) => {
    const { session } = resolveFileSession(ctx, ctx.params.sessionId);
    fileSessions.close(session.id);
    return jsonResponse({ ok: true });
  });

  addRoute(routes, "GET", "/files/sessions/:sessionId/catalog/snapshot", "client", async (ctx) => {
    const { workspace } = resolveFileSession(ctx, ctx.params.sessionId);
    const prefix = parseCatalogPathFilter(ctx.url.searchParams.get("prefix"));
    const after = parseCatalogPathFilter(ctx.url.searchParams.get("after"));
    const includeDirs = ctx.url.searchParams.get("includeDirs") !== "false";
    const limit = parseCatalogLimit(ctx.url.searchParams.get("limit"));

    const entries = await listWorkspaceCatalogEntries(workspace.path);
    const filtered = entries.filter((entry) => {
      if (!includeDirs && entry.kind === "dir") return false;
      if (!matchesCatalogFilter(entry.path, prefix)) return false;
      if (after && entry.path <= after) return false;
      return true;
    });

    const items = filtered.slice(0, limit);
    const truncated = filtered.length > items.length;
    const nextAfter = truncated ? items[items.length - 1]?.path : undefined;
    const events = fileSessions.listWorkspaceEvents(workspace.id, Number.MAX_SAFE_INTEGER);

    return jsonResponse({
      sessionId: ctx.params.sessionId,
      workspaceId: workspace.id,
      generatedAt: Date.now(),
      cursor: events.cursor,
      total: filtered.length,
      truncated,
      nextAfter,
      items,
    });
  });

  addRoute(routes, "GET", "/files/sessions/:sessionId/catalog/events", "client", async (ctx) => {
    const { workspace } = resolveFileSession(ctx, ctx.params.sessionId);
    const since = parseSessionCursor(ctx.url.searchParams.get("since"));
    const events = fileSessions.listWorkspaceEvents(workspace.id, since);
    return jsonResponse(events);
  });

  addRoute(routes, "POST", "/files/sessions/:sessionId/read-batch", "client", async (ctx) => {
    const { workspace } = resolveFileSession(ctx, ctx.params.sessionId);
    const body = await readJsonBody(ctx.request);
    const paths = parseBatchPathList((body as Record<string, unknown>).paths);
    const items: Array<Record<string, unknown>> = [];

    for (const relativePath of paths) {
      try {
        const absPath = resolveSafeChildPath(workspace.path, relativePath);
        if (!(await exists(absPath))) {
          items.push({ ok: false, path: relativePath, code: "file_not_found", message: "File not found" });
          continue;
        }
        const info = await stat(absPath);
        if (!info.isFile()) {
          items.push({ ok: false, path: relativePath, code: "file_not_found", message: "File not found" });
          continue;
        }
        if (info.size > FILE_SESSION_MAX_FILE_BYTES) {
          items.push({
            ok: false,
            path: relativePath,
            code: "file_too_large",
            message: "File exceeds size limit",
            maxBytes: FILE_SESSION_MAX_FILE_BYTES,
            size: info.size,
          });
          continue;
        }

        const content = await readFile(absPath);
        items.push({
          ok: true,
          path: relativePath,
          kind: "file",
          bytes: info.size,
          updatedAt: info.mtimeMs,
          revision: fileRevision(info),
          contentBase64: content.toString("base64"),
        });
      } catch (error) {
        const message = error instanceof ApiError ? error.message : "Unable to read file";
        const code = error instanceof ApiError ? error.code : "read_failed";
        items.push({ ok: false, path: relativePath, code, message });
      }
    }

    return jsonResponse({ items });
  });

  addRoute(routes, "POST", "/files/sessions/:sessionId/write-batch", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const { session, workspace } = resolveFileSession(ctx, ctx.params.sessionId);
    if (!session.canWrite) {
      throw new ApiError(403, "forbidden", "File session is read-only");
    }

    const body = await readJsonBody(ctx.request);
    const writes = parseBatchWriteList((body as Record<string, unknown>).writes);
    const items: Array<Record<string, unknown>> = [];

    const plan: Array<{
      path: string;
      absPath: string;
      bytes: Buffer;
      ifMatchRevision?: string;
      force?: boolean;
      beforeRevision: string | null;
    }> = [];

    for (const write of writes) {
      try {
        const absPath = resolveSafeChildPath(workspace.path, write.path);
        const bytes = Buffer.from(write.contentBase64, "base64");
        if (bytes.byteLength > FILE_SESSION_MAX_FILE_BYTES) {
          items.push({
            ok: false,
            path: write.path,
            code: "file_too_large",
            message: "File exceeds size limit",
            maxBytes: FILE_SESSION_MAX_FILE_BYTES,
            size: bytes.byteLength,
          });
          continue;
        }

        const before = (await exists(absPath)) ? await stat(absPath) : null;
        if (before && !before.isFile()) {
          items.push({ ok: false, path: write.path, code: "invalid_path", message: "Path must point to a file" });
          continue;
        }
        const beforeRevision = before ? fileRevision(before) : null;
        if (!write.force && write.ifMatchRevision && write.ifMatchRevision !== beforeRevision) {
          items.push({
            ok: false,
            path: write.path,
            code: "conflict",
            message: "File changed since it was loaded",
            expectedRevision: write.ifMatchRevision,
            currentRevision: beforeRevision,
          });
          continue;
        }

        plan.push({
          path: write.path,
          absPath,
          bytes,
          beforeRevision,
          ...(write.ifMatchRevision ? { ifMatchRevision: write.ifMatchRevision } : {}),
          ...(write.force ? { force: true } : {}),
        });
      } catch (error) {
        const message = error instanceof ApiError ? error.message : "Invalid write request";
        const code = error instanceof ApiError ? error.code : "invalid_payload";
        items.push({ ok: false, path: write.path, code, message });
      }
    }

    return withWorkspaceFiles(config, workspace, async () => {
    resolveFileSession(ctx, ctx.params.sessionId);
    for (const entry of plan) {
      try {
        const before = (await exists(entry.absPath)) ? await stat(entry.absPath) : null;
        const currentRevision = before ? fileRevision(before) : null;
        if (!entry.force && entry.ifMatchRevision && currentRevision !== entry.ifMatchRevision) {
          items.push({
            ok: false,
            path: entry.path,
            code: "conflict",
            message: "File changed before write could be applied",
            expectedRevision: entry.ifMatchRevision,
            currentRevision,
          });
          continue;
        }

        await ensureDir(dirname(entry.absPath));
        const tmp = `${entry.absPath}.tmp-${shortId()}`;
        await writeFile(tmp, entry.bytes);
        await rename(tmp, entry.absPath);
        const after = await stat(entry.absPath);
        const revision = fileRevision(after);

        recordWorkspaceFileEvent(workspace.id, { type: "write", path: entry.path, revision });

        await recordAudit(workspace.path, {
          id: shortId(),
          workspaceId: workspace.id,
          actor: ctx.actor ?? { type: "remote" },
          action: "workspace.files.session.write",
          target: entry.absPath,
          summary: `Wrote ${entry.path} via file session`,
          timestamp: Date.now(),
        });

        items.push({
          ok: true,
          path: entry.path,
          bytes: entry.bytes.byteLength,
          updatedAt: after.mtimeMs,
          revision,
          previousRevision: entry.beforeRevision,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to write file";
        items.push({ ok: false, path: entry.path, code: "write_failed", message });
      }
    }

    const events = fileSessions.listWorkspaceEvents(workspace.id, Number.MAX_SAFE_INTEGER);
    return jsonResponse({ items, cursor: events.cursor });
    });
  });

  addRoute(routes, "POST", "/files/sessions/:sessionId/ops", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const { session, workspace } = resolveFileSession(ctx, ctx.params.sessionId);
    if (!session.canWrite) {
      throw new ApiError(403, "forbidden", "File session is read-only");
    }

    const body = await readJsonBody(ctx.request);
    const operations = Array.isArray((body as Record<string, unknown>).operations)
      ? ((body as Record<string, unknown>).operations as Array<Record<string, unknown>>)
      : null;
    if (!operations || !operations.length) {
      throw new ApiError(400, "invalid_payload", "operations must be a non-empty array");
    }
    if (operations.length > FILE_SESSION_MAX_BATCH_ITEMS) {
      throw new ApiError(400, "invalid_payload", `operations must include <= ${FILE_SESSION_MAX_BATCH_ITEMS} items`);
    }

    return withWorkspaceFiles(config, workspace, async () => {
    resolveFileSession(ctx, ctx.params.sessionId);
    const items: Array<Record<string, unknown>> = [];
    for (const op of operations) {
      const type = String(op.type ?? "").trim();
      try {
        if (type === "mkdir") {
          const path = normalizeWorkspaceRelativePath(String(op.path ?? ""), { allowSubdirs: true });
          const absPath = resolveSafeChildPath(workspace.path, path);
          await ensureDir(absPath);
          recordWorkspaceFileEvent(workspace.id, { type: "mkdir", path });
          items.push({ ok: true, type, path });
          continue;
        }

        if (type === "delete") {
          const path = normalizeWorkspaceRelativePath(String(op.path ?? ""), { allowSubdirs: true });
          const absPath = resolveSafeChildPath(workspace.path, path);
          if (!(await exists(absPath))) {
            items.push({ ok: false, type, path, code: "file_not_found", message: "Path not found" });
            continue;
          }
          await rm(absPath, { recursive: op.recursive === true, force: false });
          recordWorkspaceFileEvent(workspace.id, { type: "delete", path });
          items.push({ ok: true, type, path });
          continue;
        }

        if (type === "rename") {
          const from = normalizeWorkspaceRelativePath(String(op.from ?? ""), { allowSubdirs: true });
          const to = normalizeWorkspaceRelativePath(String(op.to ?? ""), { allowSubdirs: true });
          const fromAbs = resolveSafeChildPath(workspace.path, from);
          const toAbs = resolveSafeChildPath(workspace.path, to);
          if (!(await exists(fromAbs))) {
            items.push({ ok: false, type, from, to, code: "file_not_found", message: "Source path not found" });
            continue;
          }
          await ensureDir(dirname(toAbs));
          await rename(fromAbs, toAbs);
          recordWorkspaceFileEvent(workspace.id, { type: "rename", path: from, toPath: to });
          items.push({ ok: true, type, from, to });
          continue;
        }

        items.push({ ok: false, type, code: "invalid_operation", message: `Unsupported operation type: ${type}` });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Operation failed";
        items.push({ ok: false, type, code: "operation_failed", message });
      }
    }

    const events = fileSessions.listWorkspaceEvents(workspace.id, Number.MAX_SAFE_INTEGER);
    return jsonResponse({ items, cursor: events.cursor });
    });
  });

  addRoute(routes, "GET", "/workspace/:id/files/content", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const requested = (ctx.url.searchParams.get("path") ?? "").trim();
    if (!isSupportedWorkspaceTextFilePath(requested)) {
      throw new ApiError(400, "invalid_path", "Only supported text artifact files can be read inline");
    }

    const sessionId = (ctx.url.searchParams.get("sessionId") ?? "").trim() || null;
    const file = await resolveRequestedWorkspaceFile(config, workspace, sessionId, requested);
    const absPath = file.absolutePath;
    if (!(await exists(absPath))) {
      throw new ApiError(404, "file_not_found", "File not found");
    }
    const snapshot = await readWorkspaceTextSnapshot(absPath, FILE_SESSION_MAX_FILE_BYTES);
    return jsonResponse({ path: file.path, ...snapshot });
  });

  addRoute(routes, "GET", "/workspace/:id/files/stat", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const requested = (ctx.url.searchParams.get("path") ?? "").trim();
    const sessionId = (ctx.url.searchParams.get("sessionId") ?? "").trim() || null;
    const file = await resolveRequestedWorkspaceFile(config, workspace, sessionId, requested);
    const absPath = file.absolutePath;
    if (!(await exists(absPath))) {
      return jsonResponse({ ok: true, path: file.path, exists: false });
    }
    const info = await stat(absPath);
    return jsonResponse({
      ok: true,
      path: file.path,
      exists: true,
      kind: info.isFile() ? "file" : info.isDirectory() ? "dir" : "other",
      size: info.size,
      updatedAt: info.mtimeMs,
    });
  });

  // HTML 预览的 <base href> 所需：给定工作区相对路径，回它**所在目录**的绝对路径。
  //
  // 为什么渲染层自己算不出来：默认工作空间的会话文件在 per-session 子目录
  // <root>/<dirId>/ 里（模型 CWD），渲染层只有 sessionId、不知道 dirId；非默认工作
  // 空间才是「工作区根 + 相对路径」。这里直接复用 resolveWorkspaceFileAbsPath——
  // 两种工作空间的差异（子目录优先、根兜底）已经在它里面，不在这里重复分支。
  //
  // 只回目录、不回文件路径：调用方拿它去换本机预览 server 的 handle，而那个
  // handle 授权可读整个目录。回 dirname 而非工作区根，是为了把暴露面限制在被预览
  // 文件的同目录（见 desktop 侧 preview-directory-registry.mjs 的安全取舍注释）。
  addRoute(routes, "GET", "/workspace/:id/files/preview-base", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const requested = (ctx.url.searchParams.get("path") ?? "").trim();
    const sessionId = (ctx.url.searchParams.get("sessionId") ?? "").trim() || null;
    const file = await resolveRequestedWorkspaceFile(config, workspace, sessionId, requested);
    const absPath = file.absolutePath;
    if (!(await exists(absPath))) {
      throw new ApiError(404, "file_not_found", "File not found");
    }
    return jsonResponse({ ok: true, path: file.path, directory: dirname(absPath) });
  });

  // 桌面端「在文件夹中显示」/「用系统程序打开」所需：给定工作区相对路径，回**文件本身**
  // 的绝对路径。
  //
  // 与上面的 preview-base 是同一个权威（resolveWorkspaceFileAbsPath）的两个视图，不是
  // 第二份实现：preview-base 只回 dirname 是为了限制 handle 的授权范围，而这里是本机
  // 桌面动作、不签发任何凭据，回文件路径才对。
  //
  // 渲染层算不出来的原因同 preview-base：默认工作空间的会话文件在 per-session 子目录
  // <root>/<dirId>/ 里，渲染层只有 sessionId、不知道 dirId。曾经的朴素拼接
  // `${workspaceRoot}/${relativePath}` 在默认工作空间下必然指向不存在的路径，而
  // shell.showItemInFolder 对不存在的路径是静默 no-op，表现为「点了没反应」。
  addRoute(routes, "GET", "/workspace/:id/files/resolve-path", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const requested = (ctx.url.searchParams.get("path") ?? "").trim();
    const sessionId = (ctx.url.searchParams.get("sessionId") ?? "").trim() || null;
    const file = await resolveRequestedWorkspaceFile(config, workspace, sessionId, requested);
    const absPath = file.absolutePath;
    if (!(await exists(absPath))) {
      throw new ApiError(404, "file_not_found", "File not found");
    }
    return jsonResponse({ ok: true, path: file.path, absolutePath: absPath });
  });

  addRoute(routes, "GET", "/workspace/:id/files/raw", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const requested = (ctx.url.searchParams.get("path") ?? "").trim();
    const sessionId = (ctx.url.searchParams.get("sessionId") ?? "").trim() || null;
    const file = await resolveRequestedWorkspaceFile(config, workspace, sessionId, requested);
    const absPath = file.absolutePath;
    if (!(await exists(absPath))) {
      throw new ApiError(404, "file_not_found", "File not found");
    }
    const info = await stat(absPath);
    if (!info.isFile()) {
      throw new ApiError(404, "file_not_found", "File not found");
    }

    const headers = new Headers();
    headers.set("Content-Type", contentTypeForPath(file.path));
    headers.set("Content-Length", String(info.size));
    headers.set("Content-Disposition", contentDispositionHeader("inline", basename(file.path)));
    const stream = Readable.toWeb(createReadStream(absPath)) as unknown as ReadableStream;
    return new Response(stream, { status: 200, headers });
  });

  // doc/ppt/pptx/pptm 经 LibreOffice 转 PDF 预览(带缓存)。未配置 soffice 时 501,
  // DOC 显示明确错误；幻灯片保留前端 pptx-preview 回退。
  addRoute(routes, "GET", "/workspace/:id/files/pdf-preview", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const requested = (ctx.url.searchParams.get("path") ?? "").trim();
    if (![".doc", ".ppt", ".pptx", ".pptm"].includes(extname(requested).toLowerCase())) {
      throw new ApiError(400, "invalid_path", "Only doc/ppt/pptx/pptm files can be converted to PDF");
    }
    const sessionId = (ctx.url.searchParams.get("sessionId") ?? "").trim() || null;
    const file = await resolveRequestedWorkspaceFile(config, workspace, sessionId, requested);
    const absPath = file.absolutePath;
    if (!(await exists(absPath))) {
      throw new ApiError(404, "file_not_found", "File not found");
    }
    const info = await stat(absPath);
    if (!info.isFile()) {
      throw new ApiError(404, "file_not_found", "File not found");
    }

    const converter = officePdfConverterFor(workspace);
    if (!converter) {
      throw new ApiError(501, "converter_unavailable", "Office to PDF converter is not configured");
    }
    const pdfPath = await converter.convertToPdf(absPath);
    const pdfInfo = await stat(pdfPath);
    assertWorkspaceCurrent(config, workspace);

    const headers = new Headers();
    headers.set("Content-Type", "application/pdf");
    headers.set("Content-Length", String(pdfInfo.size));
    headers.set("Content-Disposition", contentDispositionHeader("inline", `${basename(file.path, extname(file.path))}.pdf`));
    const stream = Readable.toWeb(createReadStream(pdfPath)) as unknown as ReadableStream;
    return new Response(stream, { status: 200, headers });
  });

  addRoute(routes, "POST", "/workspace/:id/files/raw", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const body = await readJsonBody(ctx.request);
    const requestedPath = String(body.path ?? "");
    if (typeof body.dataBase64 !== "string") {
      throw new ApiError(400, "invalid_payload", "dataBase64 must be a string");
    }
    let bytes: Buffer;
    try {
      bytes = Buffer.from(body.dataBase64, "base64");
    } catch {
      throw new ApiError(400, "invalid_payload", "dataBase64 is invalid");
    }
    const maxBytes = FILE_SESSION_MAX_FILE_BYTES;
    if (bytes.byteLength > maxBytes) {
      throw new ApiError(413, "file_too_large", "File exceeds size limit", { maxBytes, size: bytes.byteLength });
    }

    const baseUpdatedAtRaw = body.baseUpdatedAt;
    const baseUpdatedAt =
      typeof baseUpdatedAtRaw === "number" && Number.isFinite(baseUpdatedAtRaw) ? baseUpdatedAtRaw : null;
    const force = body.force === true;
    const sessionId = typeof body.sessionId === "string" && body.sessionId.trim() ? body.sessionId.trim() : null;
    const file = await resolveRequestedWorkspaceFile(config, workspace, sessionId, requestedPath);
    const absPath = file.absolutePath;
    return withWorkspaceFiles(config, workspace, async () => {
    const before = (await exists(absPath)) ? await stat(absPath) : null;
    if (before && !before.isFile()) {
      throw new ApiError(400, "invalid_path", "Path must point to a file");
    }
    const beforeUpdatedAt = before ? before.mtimeMs : null;
    if (!force && beforeUpdatedAt !== null && baseUpdatedAt !== null && beforeUpdatedAt !== baseUpdatedAt) {
      throw new ApiError(409, "conflict", "File changed since it was loaded", { baseUpdatedAt, currentUpdatedAt: beforeUpdatedAt });
    }

    await ensureDir(dirname(absPath));
    const tmp = `${absPath}.tmp-${shortId()}`;
    await writeFile(tmp, bytes);
    await rename(tmp, absPath);
    const after = await stat(absPath);
    const revision = fileRevision(after);
    recordWorkspaceFileEvent(workspace.id, { type: "write", path: file.path, revision });
    await recordAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "remote" },
      action: "workspace.file.write",
      target: absPath,
      summary: `Wrote ${file.path}`,
      timestamp: Date.now(),
    });
    return jsonResponse({ ok: true, path: file.path, bytes: bytes.byteLength, updatedAt: after.mtimeMs, revision });
    });
  });

  addRoute(routes, "POST", "/workspace/:id/files/content", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const body = await readJsonBody(ctx.request);

    const requestedPath = String(body.path ?? "");
    if (!isSupportedWorkspaceTextFilePath(requestedPath)) {
      throw new ApiError(400, "invalid_path", "Only supported text artifact files can be edited inline");
    }

    if (typeof body.content !== "string") {
      throw new ApiError(400, "invalid_payload", "content must be a string");
    }
    const content = body.content;
    // encoding 缺省 utf-8（历史行为）；客户端回传读取时探测到的编码即可按原编码
    // 往返写回（GBK/UTF-16 等遗产编码不在保存时被悄悄转成 UTF-8）。
    const encoding = parseWorkspaceTextEncoding(body.encoding);
    if (encoding === null) {
      throw new ApiError(400, "invalid_payload", `Unsupported encoding: ${String(body.encoding)}`);
    }
    const encoded = encodeWorkspaceText(content, encoding);
    const bytes = encoded.byteLength;
    const maxBytes = FILE_SESSION_MAX_FILE_BYTES;
    if (bytes > maxBytes) {
      throw new ApiError(413, "file_too_large", "File exceeds size limit", { maxBytes, size: bytes });
    }

    const baseUpdatedAtRaw = body.baseUpdatedAt;
    const baseUpdatedAt =
      typeof baseUpdatedAtRaw === "number" && Number.isFinite(baseUpdatedAtRaw) ? baseUpdatedAtRaw : null;
    const force = body.force === true;
    const sessionId = typeof body.sessionId === "string" && body.sessionId.trim() ? body.sessionId.trim() : null;

    const file = await resolveRequestedWorkspaceFile(config, workspace, sessionId, requestedPath);
    const absPath = file.absolutePath;

    return withWorkspaceFiles(config, workspace, async () => {
    const before = (await exists(absPath)) ? await stat(absPath) : null;
    if (before && !before.isFile()) {
      throw new ApiError(400, "invalid_path", "Path must point to a file");
    }
    const beforeUpdatedAt = before ? before.mtimeMs : null;
    if (!force && beforeUpdatedAt !== null && baseUpdatedAt !== null && beforeUpdatedAt !== baseUpdatedAt) {
      throw new ApiError(409, "conflict", "File changed since it was loaded", {
        baseUpdatedAt,
        currentUpdatedAt: beforeUpdatedAt,
      });
    }

    await ensureDir(dirname(absPath));
    const tmp = `${absPath}.tmp-${shortId()}`;
    await writeFile(tmp, encoded);
    await rename(tmp, absPath);
    const after = await stat(absPath);
    const revision = fileRevision(after);

    recordWorkspaceFileEvent(workspace.id, {
      type: "write",
      path: file.path,
      revision,
    });

    await recordAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "remote" },
      action: "workspace.file.write",
      target: absPath,
      summary: `Wrote ${file.path}`,
      timestamp: Date.now(),
    });

    return jsonResponse({ ok: true, path: file.path, bytes, updatedAt: after.mtimeMs, revision });
    });
  });

  addRoute(routes, "GET", "/workspace/:id/skills", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const includeGlobal = ctx.url.searchParams.get("includeGlobal") === "true";
    const items = await listSkills(workspace.path, includeGlobal);
    return jsonResponse({ items });
  });

  addRoute(routes, "GET", "/workspace/:id/commands", "client", async (ctx) => {
    const scope = ctx.url.searchParams.get("scope") === "global" ? "global" : "workspace";
    if (scope === "global") {
      await requireHost(ctx.request, config, tokens);
    }
    const workspace = await resolveWorkspace(config, ctx.params.id);
    return withWorkspaceFiles(config, workspace, async () => {
    const items = await listCommands(workspace.path, scope);
    return jsonResponse({ items });
    });
  });

  addRoute(routes, "POST", "/workspace/:id/commands", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const body = await readJsonBody(ctx.request);
    const name = String(body.name ?? "");
    const template = String(body.template ?? "");
    return withWorkspaceFiles(config, workspace, async () => {
    const path = await upsertCommand(workspace.path, {
      name,
      description: body.description ? String(body.description) : undefined,
      template,
      agent: body.agent ? String(body.agent) : undefined,
      model: body.model ? String(body.model) : undefined,
      subtask: typeof body.subtask === "boolean" ? body.subtask : undefined,
    });
    await recordAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "remote" },
      action: "commands.upsert",
      target: path,
      summary: `Upserted command ${name}`,
      timestamp: Date.now(),
    });

    emitReloadEvent(ctx.reloadEvents, workspace, "commands", {
      type: "command",
      name: sanitizeCommandName(name),
      action: "updated",
      path,
    });
    const items = await listCommands(workspace.path, "workspace");
    return jsonResponse({ items });
    });
  });

  addRoute(routes, "DELETE", "/workspace/:id/commands/:name", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const name = ctx.params.name ?? "";
    return withWorkspaceFiles(config, workspace, async () => {
    await deleteCommand(workspace.path, name);
    await recordAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "remote" },
      action: "commands.delete",
      target: projectCommandsDir(workspace.path),
      summary: `Deleted command ${name}`,
      timestamp: Date.now(),
    });

    emitReloadEvent(ctx.reloadEvents, workspace, "commands", {
      type: "command",
      name: sanitizeCommandName(name),
      action: "removed",
      path: join(projectCommandsDir(workspace.path), `${sanitizeCommandName(name)}.md`),
    });
    return jsonResponse({ ok: true });
    });
  });

  addRoute(routes, "GET", "/workspace/:id/export", "client", async (ctx) => {
    const workspace = await resolveWorkspace(config, ctx.params.id);
    return withWorkspaceFiles(config, workspace, async () => {
    const sensitiveMode = parseWorkspaceExportSensitiveMode(ctx.url.searchParams.get("sensitive"));
    const exportPayload = await exportWorkspace(workspace, { sensitiveMode });
    return jsonResponse(exportPayload);
    });
  });

  addRoute(routes, "POST", "/workspace/:id/import/preview", "client", async (ctx) => {
    requireClientScope(ctx, "viewer");
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const body = await readJsonBody(ctx.request);
    const preview = await buildWorkspaceImportPreview(workspace.path, body);
    return jsonResponse(publicWorkspaceImportPreview(preview));
  });

  addRoute(routes, "POST", "/workspace/:id/import", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const workspace = await resolveWorkspace(config, ctx.params.id);
    const body = await readJsonBody(ctx.request);
    const expectedFingerprint = parseWorkspaceImportPreviewFingerprint(body);
    const preview = await buildWorkspaceImportPreview(workspace.path, body);
    if (expectedFingerprint && expectedFingerprint !== preview.fingerprint) {
      return jsonResponse(
        {
          ok: false,
          ...formatError(new ApiError(
            409,
            "workspace_import_preview_stale",
            "Workspace changed after this import was previewed. Review the latest preview before importing.",
          )),
          preview: publicWorkspaceImportPreview(preview),
        },
        409,
      );
    }
    const reviewPaths = workspaceImportPreviewReviewPaths(preview);
    if (reviewPaths.length === 0) {
      return jsonResponse({ ok: true, preview: publicWorkspaceImportPreview(preview) });
    }
    if (!expectedFingerprint) {
      return jsonResponse(
        {
          ok: false,
          ...formatError(new ApiError(
            409,
            "workspace_import_preview_required",
            "Review this import preview before applying workspace changes.",
          )),
          preview: publicWorkspaceImportPreview(preview),
        },
        409,
      );
    }
    return withWorkspaceFiles(config, workspace, async () => {
    const latestPreview = await buildWorkspaceImportPreview(workspace.path, body);
    if (latestPreview.fingerprint !== expectedFingerprint) {
      return jsonResponse(
        {
          ok: false,
          ...formatError(new ApiError(
            409,
            "workspace_import_preview_stale",
            "Workspace changed after this import was previewed. Review the latest preview before importing.",
          )),
          preview: publicWorkspaceImportPreview(latestPreview),
        },
        409,
      );
    }
    const configFingerprintBefore = await computeReloadFingerprint(workspace.path, "config");
    const importedSkillNames = await importWorkspace(workspace, body, latestPreview);
    let importedSkillAuth: ReturnType<typeof publicSkillAuthMutation>[] | undefined;
    if (importedSkillNames.length > 0) {
      const originHints = Object.fromEntries(importedSkillNames.map((skillId) => [
        skillId,
        {
          kind: "workspace-import" as const,
          source: "external" as const,
          publisherVerified: false,
        },
      ]));
      const catalog = await reconcileSkillAuthCatalog(originHints);
      importedSkillAuth = catalog
        ? importedSkillNames
          .map((skillId) => catalog.skills[skillId])
          .filter((entry): entry is InstalledSkillAuthEntry => Boolean(entry))
          .map((entry) => publicSkillAuthMutation(entry))
        : undefined;
    }
    await recordAudit(workspace.path, {
      id: shortId(),
      workspaceId: workspace.id,
      actor: ctx.actor ?? { type: "remote" },
      action: "config.import",
      target: "workspace",
      summary: summarizeWorkspaceImportApplied(latestPreview),
      timestamp: Date.now(),
    });
    if (configFingerprintBefore !== await computeReloadFingerprint(workspace.path, "config")) {
      emitReloadEvent(ctx.reloadEvents, workspace, "config", buildConfigTrigger(mobileworkConfigPath(workspace.path)));
    }
    return jsonResponse({
      ok: true,
      preview: publicWorkspaceImportPreview(latestPreview),
      ...(importedSkillAuth ? { skill_auth: importedSkillAuth } : {}),
    });
    });
  });

  return routes;
}

function remapSessionReadError(error: unknown): never {
  if (error instanceof ApiError && error.code === "opencode_request_failed") {
    const details = error.details;
    const upstreamStatus =
      details && typeof details === "object" && "status" in details ? Number((details as { status?: unknown }).status) : NaN;
    if (upstreamStatus === 400) {
      throw new ApiError(400, "invalid_query", "OpenCode rejected the session read request", details);
    }
    if (upstreamStatus === 404) {
      throw new ApiError(404, "session_not_found", "Session not found", details);
    }
  }
  throw error;
}

/**
 * 冷启动窗口内,per-directory opencode 实例可能尚未就绪:引擎进程未监听 / 实例被
 * dispose(SDK fetch 直接 reject)、或实例 boot defect(upstream 5xx)。这些是瞬态基础
 * 设施故障 —— 绝不能按「该目录无会话」吞成 [],否则 fan-out 会合并出 HTTP 200 + 假空
 * 列表,客户端把它当权威事实缓存,任务列表「空一次 = 空到退出」。只有引擎给出明确
 * 应答的错误(upstream 4xx,由 remapSessionReadError 的语义同源)才允许目录级兜底。
 * Exported for tests.
 */
export function isTransientOpencodeInstanceError(error: unknown): boolean {
  if (error instanceof ApiError) {
    if (error.code !== "opencode_request_failed") return false;
    const details = error.details;
    const upstreamStatus =
      details && typeof details === "object" && "status" in details
        ? Number((details as { status?: unknown }).status)
        : NaN;
    // upstream 4xx = 引擎给了明确应答,非瞬态;5xx / 状态缺失 = 实例 boot defect 或
    // 应答不完整,按瞬态处理。
    return !Number.isFinite(upstreamStatus) || upstreamStatus >= 500;
  }
  // SDK fetch 的传输层失败(TypeError: fetch failed / ECONNREFUSED / socket hang up)
  // 与中止类错误 = 引擎进程不可达或实例被销毁,瞬态。其余(编程错误等)不算。
  if (error instanceof TypeError) return true;
  if (error instanceof Error) {
    return error.name === "AbortError" || error.name === "TimeoutError";
  }
  return false;
}

const WORKSPACE_INSTANCES_STARTING_MESSAGE =
  "Workspace instances are still starting; retry after the engine finishes booting.";

/**
 * 托管引擎不可用的判据（唯一实现）：`restarting`（崩溃重拉窗口）与 `down`
 * （重试到上限已放弃，等用户手动重启）都算不可用。`config.engineControl` 由
 * managed-opencode-supervisor 提供；非托管引擎缺省不参与判定。
 */
export function isManagedEngineUnavailable(
  config: Pick<ServerConfig, "engineControl">,
): boolean {
  const state = config.engineControl?.availability();
  return state === "restarting" || state === "down";
}

/**
 * 引擎不可用时，引擎绑定请求的统一出口：503 workspace_instances_starting。
 *
 * 这是「引擎不可用」对渲染层的唯一信号。若放任上游 fetch 连接失败穿透，路由层会
 * 落成 500 internal_error —— 渲染层 SSOT（runtime-availability）把 500 判为业务
 * 失败（「运行时已应答」），可用性因此不降级，重拉成功也不会有恢复事件，界面
 * 永久停在「无法连接工作区 / 模型不可用」。503 是既有的瞬态语义，会驱动
 * degraded → reachable 的恢复路径。
 */
export function throwIfManagedEngineUnavailable(
  config: Pick<ServerConfig, "engineControl">,
): void {
  if (!isManagedEngineUnavailable(config)) return;
  throw new ApiError(503, "workspace_instances_starting", WORKSPACE_INSTANCES_STARTING_MESSAGE);
}

/**
 * 托管引擎运行时快照（`GET /engine/runtime`）：渲染层「引擎重启中 / 已停止重试」
 * 入口的唯一数据面。`managed=false`（外部 `--opencode-base-url` 等非托管引擎）时
 * UI 不介入，`attempts`/`lastError` 仅作诊断。
 */
export function describeManagedEngineRuntime(
  config: Pick<ServerConfig, "engineControl">,
): {
  managed: boolean;
  state: "ready" | "restarting" | "down";
  attempts: { used: number; max: number };
  lastError: string | null;
} {
  const control = config.engineControl;
  if (!control) {
    return { managed: false, state: "ready", attempts: { used: 0, max: 0 }, lastError: null };
  }
  return {
    managed: true,
    state: control.availability(),
    attempts: control.attempts(),
    lastError: control.lastError(),
  };
}

/**
 * 瞬态基础设施故障 → 503 workspace_instances_starting 的唯一出口。
 * 默认工作区 fan-out 的 per-directory catch 与 listWorkspaceSessions 外层
 * catch（非默认路径）必须走这里，禁止再写一份 ApiError(503, …)。
 * 非瞬态错误原样返回，由调用方 remap / 吞成 []。
 */
export function throwIfTransientOpencodeInstanceError(
  error: unknown,
  details?: { directory?: string },
): void {
  if (!isTransientOpencodeInstanceError(error)) return;
  throw new ApiError(
    503,
    "workspace_instances_starting",
    WORKSPACE_INSTANCES_STARTING_MESSAGE,
    details,
  );
}

/**
 * Resolve per-session subdir ids to absolute directories, dropping any whose
 * directory no longer exists on disk. Existence-only filter: existing dirs are
 * returned untouched (even empty ones), and a missing dir is skipped because
 * booting an OpenCode instance for it can hang the whole session-list fan-out.
 * Exported for tests.
 */
export function filterExistingSubdirDirectories(workspacePath: string, subdirs: string[]): string[] {
  const directories: string[] = [];
  for (const dirId of subdirs) {
    const directory = join(workspacePath, dirId);
    if (existsSync(directory)) {
      directories.push(directory);
    } else {
      console.log(`[sessions] skipping missing session subdir: ${directory}`);
    }
  }
  return directories;
}

/**
 * client 侧会话列表的隐藏过滤（如桌面端屏蔽 remote-control 移动端会话）。
 * 必须在分页（start/limit 切片）前应用，否则合并列表的偏移会错位。
 * 未注入回调时原样返回（独立/远程 server 零行为变化）。
 */
export function filterHiddenSessions<T extends { id: string }>(
  config: Pick<ServerConfig, "isSessionHiddenFromClients">,
  items: T[],
): T[] {
  const hidden = config.isSessionHiddenFromClients;
  if (!hidden) return items;
  return items.filter((item) => !hidden(item.id));
}

async function listWorkspaceSessions(
  config: ServerConfig,
  workspace: WorkspaceInfo,
  input: { roots?: boolean; start?: number; search?: string; limit?: number; signal?: AbortSignal },
) {
  try {
    if (workspace.workspaceType === "local" && Boolean(serverEnvironment().MOBILEWORK_MC_SDK_ENTRY?.trim())) {
      throwIfManagedEngineUnavailable(config);
      const connection = resolveWorkspaceOpencodeConnection(config, workspace);
      if (!connection.baseUrl) throw new ApiError(400, "opencode_unconfigured", "OpenCode base URL is missing for this workspace");
      const path = "/global/session/search";
      const query = new URLSearchParams();
      if (input.roots === true) query.set("roots", "true");
      if (input.search !== undefined) query.set("search", input.search);
      // 全局元数据读取不经目录客户端/代理：不预热、不登记 touched，也不注入目录。
      // start/limit 必须在归属及隐藏过滤后应用，不能截取全局前 N 条再筛工作区。
      const timeout = AbortSignal.timeout(UPSTREAM_PROXY_TIMEOUT_MS);
      const response = await fetch(buildOpencodeProxyUrl(connection.baseUrl, path, query.toString()), {
        headers: connection.authHeader ? { Authorization: connection.authHeader } : {},
        signal: input.signal ? AbortSignal.any([input.signal, timeout]) : timeout,
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new ApiError(502, response.status === 404 ? "session_list_unavailable" : "opencode_request_failed",
          "Engine session list request failed", { status: response.status, path });
      }
      const value: unknown = await response.json().catch(() => {
        throw new ApiError(502, "opencode_invalid_response", "Engine returned invalid session list JSON");
      });
      const belongsToWorkspace = createSessionWorkspaceMatcher({
        workspaceId: workspace.id,
        workspaces: workspaceOwnershipEntries(config),
        sep,
        realpath: realpathBestEffort,
        spelling: engineDirectorySpelling,
        markerExists: existsSync,
      });
      const items = buildSessionList(value).filter((session) =>
        belongsToWorkspace(session.directory) && !isInternalSession(session.metadata, "memory"),
      );
      return mergeSessionLists([filterHiddenSessions(config, items)], input);
    }
    // Default workspace: sessions are spread across per-session subdir projects.
    // List each subdir and merge — pagination is applied on the merged result
    // (per-subdir start/limit would be wrong across projects). See PR2 / #69.
    //
    // 关键:一个工作区**曾经是默认**时,它的会话就散落在 per-session 子目录里。之后被
    // 降级为普通工作区(换默认),isDefault 变 false,但那些子目录会话还在磁盘上。若只按
    // isDefault 判断,降级后就只列 root(空)→ 老对话「消失」。所以只要存在子目录映射
    // (.mobilework-sessions.json 有条目),就照样聚合,不管当前是不是默认。
    let subdirs: string[] = [];
    if (workspace.workspaceType === "local") {
      const store = new SessionSubdirStore(workspace.path);
      // GC stale mappings first: a deleted subdir otherwise lingers in
      // .mobilework-sessions.json forever and every list call below would try
      // to boot an OpenCode instance for a directory that no longer exists.
      const pruned = await withWorkspaceFiles(config, workspace, async () => store.pruneMissingDirs());
      if (pruned.length > 0) {
        console.log(`[sessions] pruned stale session subdir mapping(s): ${pruned.join(", ")}`);
      }
      // 与 resolveWorkspaceSessionSubdirectories 同一口径：只有当下默认工作区才做
      // listDirs 磁盘扫描自愈；非默认（含降级）工作区只认映射文件条目——磁盘扫描会把
      // 普通工作区的用户目录（如 .opencode/）误当会话子目录，触发错误的多实例聚合
      // （start 偏移按合并后数组切片、上游错误被 per-directory catch 吞成假 200）。
      subdirs = isDefaultWorkspace(workspace) ? store.listDirs() : store.listMappedDirs();
    }
    if (isDefaultWorkspace(workspace) || subdirs.length > 0) {
      // Query each per-session subdir project AND the workspace root (root covers
      // legacy sessions created before this feature, or any whose mapping was
      // lost). Dedup in mergeSessionLists guards against overlap.
      const rootDirectory = resolveOpencodeDirectory(workspace);
      const directories = [
        ...(rootDirectory ? [rootDirectory] : []),
        ...filterExistingSubdirDirectories(workspace.path, subdirs),
      ];
      const lists = await Promise.all(
        directories.map(async (directory) => {
          try {
            const opencode = createWorkspaceOpencodeClient(config, workspace, directory);
            return buildSessionList(
              unwrapOpencodeResult(
                await opencode.session.list({ roots: input.roots, search: input.search }),
                "/session",
              ),
            );
          } catch (error) {
            // 瞬态不允许吞成 []（HTTP 200 + 假空列表会被客户端当权威缓存）。
            throwIfTransientOpencodeInstanceError(error, { directory });
            return [];
          }
        }),
      );
      return mergeSessionLists(lists.map((list) => filterHiddenSessions(config, list)), { start: input.start, limit: input.limit });
    }

    const opencode = createWorkspaceOpencodeClient(config, workspace);
    // 此路径分页在上游 opencode 完成，过滤在分页后。依赖的前提是：mobile 会话经
    // /opencode 代理创建必带 per-session 子目录映射（走上面两条本地分页路径）；
    // 若映射丢失且 DB 读模型不可用落到本路径，理论上存在分页偏移（少一条），
    // 概率低（桌面侧固定 limit、无增量分页），按可接受处理。
    return filterHiddenSessions(config, buildSessionList(
      unwrapOpencodeResult(
        await opencode.session.list({
          roots: input.roots,
          start: input.start,
          search: input.search,
          limit: input.limit,
        }),
        "/session",
      ),
    ));
  } catch (error) {
    throwIfTransientOpencodeInstanceError(error);
    remapSessionReadError(error);
  }
}

async function readWorkspaceSession(config: ServerConfig, workspace: WorkspaceInfo, sessionId: string) {
  try {
    const opencode = createWorkspaceOpencodeClient(
      config,
      workspace,
      resolveSessionDirectoryHealed(config, workspace, sessionId) ?? undefined,
    );
    return buildSession(
      unwrapOpencodeResult(
        await opencode.session.get({ sessionID: sessionId }),
        `/session/${encodeURIComponent(sessionId)}`,
      ),
    );
  } catch (error) {
    remapSessionReadError(error);
  }
}

/**
 * per-session 交付物汇总缓存。键 `${workspaceId}:${sessionId}`,记录扫描时的
 * `session.time.updated`——会话未更新则复用旧结果,避免每次全量重扫 transcript。
 * 见 `apps/app/pr/mobilework-sidebar-session-status.md` §5。
 */
const deliverableSummaryCache = new Map<string, { updated: number; summary: DeliverableSummary }>();

/** 归属判定用的工作区登记口径：与事件流一致（opencode directory 优先，回退 workspace.path）。 */
function workspaceOwnershipEntries(config: ServerConfig): WorkspaceOwnershipEntry[] {
  return config.workspaces.map((workspace) => ({
    id: workspace.id,
    path: resolveOpencodeDirectory(workspace) ?? workspace.path ?? "",
  }));
}

/**
 * C7 会话目录解析（映射 → DB 自愈回查，接管 selfheal 分支的目标）。
 *
 * 映射文件丢失/损坏时按 sessionId 回查 opencode.db 的 session.directory——
 * 比「时间戳模式磁盘扫描」更准的权威记录，且不做任何磁盘 IO。
 * 所有权护栏：DB 目录必须归属本工作区（最长前缀），否则返回 null——防止把
 * 其他工作区的会话路由进本工作区实例（confused-deputy）。
 * 读模型未激活/查询失败/未命中时返回 null，调用方按现行为回退工作区根。
 */
export function resolveSessionDirectoryHealed(
  config: ServerConfig,
  workspace: WorkspaceInfo,
  sessionId: string,
): string | null {
  return resolveSessionSubdirDirectory(workspace, sessionId);
}

/** 内部会话目录复用的判定结果。 */
export type SessionDirectoryReuseDecision =
  | { kind: "none" }
  | { kind: "reuse"; directory: string }
  | { kind: "forbidden" };

/**
 * 内部会话的**目录复用**（H4-01d(b)）：这次创建要不要复用来源会话的目录。
 *
 * 「生成对话记忆」这类内部会话没有任何产物，它需要的是「跑在来源会话那个已经热起来的
 * 实例上」；不复用的话服务端会为它分配一个新的时间目录并唤醒一个新实例——每生成一次
 * 记忆就多一个用户可见的空目录（上游同片：`prepareCreation` 的复用入口）。
 *
 * 闸门分两层，缺一不可：
 * - **请求头**（`x-mw-session-directory-source`，值为来源会话 id）说明「这次创建想复用」；
 * - **请求体 metadata 的内部会话标记**说明「这个会话确实是程序生成的内部会话」。
 *   只有头没有标记 ⇒ `forbidden`（400）：否则任何调用方都能用一次请求把两个用户可见
 *   会话塞进同一个产物目录。metadata 是服务端持久事实（引擎原样带回），比头可信。
 *
 * 来源会话的目录由服务端自己解析（映射优先、DB 自愈回查兜底，见
 * resolveSessionDirectoryHealed），并沿用它的归属护栏——客户端只说「复用哪个会话」，
 * 不能直接指定目录。解析不出来时返回 `none`（退化为分配新目录）：复用是优化，不是
 * 正确性前提，宁可多一个目录也不能让记忆生成整条失败。
 */
export function resolveReusedSessionDirectory(input: {
  config: ServerConfig;
  workspace: WorkspaceInfo;
  sourceSessionId: string | null;
  body: ArrayBuffer | undefined;
}): SessionDirectoryReuseDecision {
  const sourceSessionId = input.sourceSessionId?.trim() ?? "";
  if (!sourceSessionId) return { kind: "none" };
  if (!allowsSessionDirectoryReuse(readCreateBodyMetadata(input.body))) return { kind: "forbidden" };
  const directory = resolveSessionDirectoryHealed(input.config, input.workspace, sourceSessionId);
  if (!directory) {
    console.warn(
      `[opencode] 内部会话要复用会话目录，但来源会话目录解析不出来（${sourceSessionId}）：本次按独立目录创建`,
    );
    return { kind: "none" };
  }
  if (resolveOwningWorkspace(directory, workspaceOwnershipEntries(input.config), sep, { realpath: realpathBestEffort, spelling: engineDirectorySpelling }) !== input.workspace.id) return { kind: "none" };
  return { kind: "reuse", directory };
}

/** 读 `session.create` 请求体里的 `metadata`（解析不出来一律按「没有 metadata」）。 */
function readCreateBodyMetadata(body: ArrayBuffer | undefined): unknown {
  if (!body || body.byteLength === 0) return undefined;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(body));
    return parsed && typeof parsed === "object" ? (parsed as { metadata?: unknown }).metadata : undefined;
  } catch {
    return undefined;
  }
}

/** 有界并发地对每个会话映射一个异步结果,避免一次性对 opencode 发起过多请求。 */
async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  mapper: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await mapper(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

async function summarizeWorkspaceDeliverables(
  config: ServerConfig,
  workspace: WorkspaceInfo,
  sessions: SessionInfoReadModel[],
  transcriptReader?: (sessionId: string) => { info: unknown; parts: unknown[] }[],
): Promise<Record<string, DeliverableSummary>> {
  const out: Record<string, DeliverableSummary> = {};
  const entries = await mapWithConcurrency(sessions, 6, async (session) => {
    const sessionId = session.id.trim();
    if (!sessionId) return null;
    const updated = session.time?.updated ?? session.time?.created ?? 0;
    const cacheKey = `${workspace.id}:${sessionId}`;
    const cached = deliverableSummaryCache.get(cacheKey);
    if (cached && cached.updated === updated) {
      return { sessionId, summary: cached.summary };
    }
    try {
      // C2:有 DB 读模型时 transcript 直读 DB,不为汇总去冷启动会话实例。
      const messages = transcriptReader
        ? transcriptReader(sessionId)
        : (await readWorkspaceSessionMessages(config, workspace, sessionId, {})) ?? [];
      const summary = summarizeResultFileParts(messages);
      deliverableSummaryCache.set(cacheKey, { updated, summary });
      return { sessionId, summary };
    } catch {
      // 单个会话读取失败不应拖垮整表——跳过,当作无交付物。
      return null;
    }
  });
  for (const entry of entries) {
    // 仅回传「有交付物」或「报错」的会话,压缩载荷;前端缺省即视为无交付物、未报错。
    if (entry && (entry.summary.count > 0 || entry.summary.errored)) out[entry.sessionId] = entry.summary;
  }
  return out;
}

async function readWorkspaceSessionMessages(
  config: ServerConfig,
  workspace: WorkspaceInfo,
  sessionId: string,
  input: { limit?: number },
) {
  try {
    const opencode = createWorkspaceOpencodeClient(
      config,
      workspace,
      resolveSessionDirectoryHealed(config, workspace, sessionId) ?? undefined,
    );
    const messages = outputLengthFor(config).projectMessages({ workspaceId: workspace.id, sessionId },
      unwrapOpencodeResult(
        await opencode.session.messages({ sessionID: sessionId, limit: input.limit }),
        `/session/${encodeURIComponent(sessionId)}/message`,
      ),
    );
    return buildSessionMessages(workspace.workspaceType === "local" ? projectResponseModelMessages(messages) : messages);
  } catch (error) {
    remapSessionReadError(error);
  }
}

async function readWorkspaceSessionTodos(config: ServerConfig, workspace: WorkspaceInfo, sessionId: string) {
  try {
    const opencode = createWorkspaceOpencodeClient(
      config,
      workspace,
      resolveSessionDirectoryHealed(config, workspace, sessionId) ?? undefined,
    );
    return buildSessionTodos(
      unwrapOpencodeResult(
        await opencode.session.todo({ sessionID: sessionId }),
        `/session/${encodeURIComponent(sessionId)}/todo`,
      ),
    );
  } catch (error) {
    remapSessionReadError(error);
  }
}

async function readWorkspaceSessionStatuses(config: ServerConfig, workspace: WorkspaceInfo) {
  try {
    const opencode = createWorkspaceOpencodeClient(config, workspace);
    return buildSessionStatuses(
      unwrapOpencodeResult(await opencode.session.status(), "/session/status"),
    );
  } catch (error) {
    remapSessionReadError(error);
  }
}

async function readOpencodeActivityAtDirectory(
  config: ServerConfig,
  workspace: WorkspaceInfo,
  directory?: string | null,
): Promise<Record<string, "busy" | "waiting">> {
  return readOpencodeActivityAtDirectoryFromModule(
    config, workspace, createWorkspaceOpencodeClient, directory,
  );
}

/**
 * 活动观察的协调器事实来源（显式分支，不猜）：
 *
 * - **本地工作区 + 协调器在场** ⇒ 提供 `observeReadyDirectories`，把「touched 近似」升级成
 *   协调器就绪事实，root 也必须过这层。非选中工作区的 20s 侧栏轮询因此不再无条件扫 root、
 *   持续冷启它（H3-05c-2 剩余部分顺带收口）。reload 的 busy 预检走同一条路。
 * - **远端工作区 / 协调器缺省** ⇒ 不提供。没有观察来源时摘掉 root 等于把「无从观察」当成
 *   「确认 idle」，会漏报旁路实例（旁路实例、代理 fail-open）上的
 *   忙会话 —— 宁可保持旧的保守口径（仍带 root），也不谎报「没有忙会话」。
 */
function activityObservationOptions(
  config: ServerConfig,
  workspace: WorkspaceInfo,
): { observeReadyDirectories?: ActivityReadyDirectoryResolver } {
  if (workspace.workspaceType !== "local") return {};
  const preparation = instancePreparations.get(config);
  if (!preparation) return {};
  return {
    observeReadyDirectories: (candidates) => preparation.readyDirectories(candidates),
  };
}

async function readWorkspaceActivitySummary(
  config: ServerConfig,
  workspace: WorkspaceInfo,
  options?: { touchedOnly?: boolean },
): Promise<Record<string, "busy" | "waiting">> {
  return readWorkspaceActivitySummaryFromModule(
    config,
    workspace,
    resolveOpencodeDirectory(workspace),
    createWorkspaceOpencodeClient,
    resolveWorkspaceSessionSubdirectories,
    { ...options, ...activityObservationOptions(config, workspace) },
  );
}

async function workspaceHasBusySessions(config: ServerConfig, workspace: WorkspaceInfo): Promise<boolean> {
  return workspaceHasBusySessionsFromModule(
    config,
    workspace,
    resolveOpencodeDirectory(workspace),
    createWorkspaceOpencodeClient,
    resolveWorkspaceSessionSubdirectories,
    activityObservationOptions(config, workspace),
  );
}

/** 工作区有活跃会话时跳过 dispose/reload，与服务端 activate/reload 契约一致。 */
/**
 * reload 单飞（C4）：同一工作区同一时刻只执行一次真实 reload。
 * 事故的放大机制之一是多个 defer 源在 1 分钟内对同一工作区连发 reload
 * （实证 10:15:58/10:16:37/10:16:54 三次全量 dispose）；并发请求挂到同一
 * Promise 拿同一结果。幂等去重，非重试（§2.6 不涉及）。
 */
const engineReloadFlights = new WeakMap<ServerConfig, Map<string, Promise<{ reloaded: boolean; deferred: boolean }>>>();

/**
 * force 请求在「有在飞 reload」时最多等几轮：每轮等一个有在飞的请求结算，只有它没真重载
 * 才继续（见 `reloadOpencodeEngineRespectingBusy`）。有界，防病态情况无限推迟。
 */
const ENGINE_RELOAD_FORCE_WAIT_ATTEMPTS = 3;

async function reloadOpencodeEngineRespectingBusy(
  config: ServerConfig,
  workspace: WorkspaceInfo,
  options?: { force?: boolean; ifChanged?: boolean },
): Promise<{ reloaded: boolean; deferred: boolean; unchanged?: boolean }> {
  const assertCurrent = captureReloadTarget(config, workspace).assertCurrent;
  assertCurrent();
  let engineReloadInFlight = engineReloadFlights.get(config);
  if (!engineReloadInFlight) {
    engineReloadInFlight = new Map();
    engineReloadFlights.set(config, engineReloadInFlight);
  }
  const force = options?.force === true;
  const reloads = configurationReloads.get(config)!;
  // 单飞去重（C4）+ force 的例外：非 force 的并发请求照旧合并；但 force（「立即终止并生效」）
  // 不能复用「没真重载」的在飞结果——busy 工作区的非 force reload 只会返回 `deferred`，
  // 复用它就等于「点了立即终止并生效却没反应」。判据是结果里的 `reloaded`：
  // 真重载过才复用，`deferred`/失败都自己再走一次完整 force。等待有界，防病态情况无限推迟。
  for (let attempt = 0; !options?.ifChanged && attempt < ENGINE_RELOAD_FORCE_WAIT_ATTEMPTS; attempt += 1) {
    const existing = engineReloadInFlight.get(workspace.id);
    if (!existing) break;
    if (!force) return existing;
    const settled = await existing.catch(() => null);
    assertCurrent();
    if (settled?.reloaded === true) {
      runRecoveries.get(config)?.abandonWorkspace(workspace.id);
      return settled;
    }
  }
  const promise = (async () => {
    return reloads.coordinate(async () => {
      assertCurrent();
      const applied = options?.ifChanged && await reloads.isApplied(workspace.id);
      assertCurrent();
      if (applied) return { reloaded: true, deferred: false, unchanged: true };
      const busy = !force && await workspaceHasBusySessions(config, workspace);
      assertCurrent();
      if (busy) return { reloaded: false, deferred: true };
      const released = await reloads.release([workspace.id], options?.ifChanged === true, assertCurrent);
      assertCurrent();
      if (force) runRecoveries.get(config)?.abandonWorkspace(workspace.id);
      released.complete?.();
      return { reloaded: true, deferred: false };
    });
  })();
  if (!options?.ifChanged) engineReloadInFlight.set(workspace.id, promise);
  // 并发调用方共享同一 Promise；拒绝由所有 await 方各自接收，不产生 unhandled。
  promise.catch(() => undefined);
  try {
    return await promise;
  } finally {
    if (engineReloadInFlight.get(workspace.id) === promise) {
      engineReloadInFlight.delete(workspace.id);
    }
  }
}

async function readWorkspaceSessionSnapshot(
  config: ServerConfig,
  workspace: WorkspaceInfo,
  sessionId: string,
  input: { limit?: number },
) {
  try {
    const opencode = createWorkspaceOpencodeClient(
      config,
      workspace,
      resolveSessionDirectoryHealed(config, workspace, sessionId) ?? undefined,
    );
    const [session, messages, todos, statuses] = await Promise.all([
      opencode.session
        .get({ sessionID: sessionId })
        .then((result) => unwrapOpencodeResult(result, `/session/${encodeURIComponent(sessionId)}`)),
      opencode.session
        .messages({ sessionID: sessionId, limit: input.limit })
        .then((result) => unwrapOpencodeResult(result, `/session/${encodeURIComponent(sessionId)}/message`)),
      opencode.session
        .todo({ sessionID: sessionId })
        .then((result) => unwrapOpencodeResult(result, `/session/${encodeURIComponent(sessionId)}/todo`)),
      opencode.session.status().then((result) => unwrapOpencodeResult(result, "/session/status")),
    ]);
    const coordinator = outputLengthFor(config);
    return buildSessionSnapshot({ session,
      messages: coordinator.projectMessages({ workspaceId: workspace.id, sessionId },
        workspace.workspaceType === "local" ? projectResponseModelMessages(messages) : messages), todos,
      statuses: coordinator.projectStatuses(workspace.id, statuses),
    });
  } catch (error) {
    remapSessionReadError(error);
  }
}

function findRegisteredWorkspace(config: ServerConfig, id: string): WorkspaceInfo {
  const workspaceId = id.trim();
  const aliasWorkspaceId = workspaceId.startsWith("rem_") ? workspaceId.slice("rem_".length) : "";
  const workspace =
    config.workspaces.find((entry) => entry.id === workspaceId) ??
    (aliasWorkspaceId ? config.workspaces.find((entry) => entry.id === aliasWorkspaceId) : undefined);
  if (!workspace) {
    throw new ApiError(404, "workspace_not_found", "Workspace not found");
  }
  return qualifyWorkspace(config, workspace);
}

async function resolveWorkspace(config: ServerConfig, id: string, options: { initialize?: boolean } = {}): Promise<WorkspaceInfo> {
  const workspace = findRegisteredWorkspace(config, id);
  const resolvedWorkspace = resolve(workspace.path);
  const authorized = await isAuthorizedRoot(resolvedWorkspace, config.authorizedRoots);
  if (!authorized) {
    throw new ApiError(403, "workspace_unauthorized", "Workspace is not authorized");
  }
  const qualified = qualifyWorkspace(config, workspace, { ...workspace, path: resolvedWorkspace });
  if (!config.readOnly && options.initialize !== false) {
    const files = async () => {
      assertWorkspaceCurrent(config, qualified);
      const ensured = await ensureWorkspaceFiles(resolvedWorkspace, workspace.preset ?? "starter");
      const reasons = new Set<ReloadReason>(ensured.reloadReasons);
      if (await repairCommands(resolvedWorkspace)) reasons.add("commands");
      if (reasons.size > 0) await reloadBaselineRefreshers.get(config)?.(workspace.id, Array.from(reasons));
      return reasons;
    };
    const registry = workspaceRegistries.get(config);
    const reasons = registry ? await registry.files(files) : await files();
    if (reasons.size > 0) {
      reloadOpencodeEngineAfterInternalBootstrap(config, qualified);
    }
  }
  return qualified;
}

async function resolveWorkspaceForRegistry(config: ServerConfig, id: string): Promise<WorkspaceInfo> {
  const workspace = findRegisteredWorkspace(config, id);
  if (workspace.workspaceType === "remote") {
    return qualifyWorkspace(config, workspace, { ...workspace, path: workspace.path?.trim() ?? "" });
  }
  return resolveWorkspace(config, id, { initialize: false });
}

function reloadOpencodeEngineAfterInternalBootstrap(config: ServerConfig, workspace: WorkspaceInfo): void {
  try { assertServerExecutionCurrent(config); }
  catch { return; }
  const connection = resolveWorkspaceOpencodeConnection(config, workspace);
  if (!connection.baseUrl?.trim()) return;
  void reloadOpencodeEngine(config, workspace).catch(() => undefined);
}

async function isAuthorizedRoot(workspacePath: string, roots: string[]): Promise<boolean> {
  const resolvedWorkspace = resolve(workspacePath);
  for (const root of roots) {
    const resolvedRoot = resolve(root);
    if (resolvedWorkspace === resolvedRoot) return true;
    if (resolvedWorkspace.startsWith(resolvedRoot + sep)) return true;
  }
  return false;
}

function ensureWritable(config: ServerConfig): void {
  if (config.readOnly) {
    throw new ApiError(403, "read_only", "Server is read-only");
  }
}

function scopeRank(scope: TokenScope): number {
  if (scope === "viewer") return 1;
  if (scope === "collaborator") return 2;
  return 3;
}

function requireClientScope(ctx: RequestContext, required: TokenScope): void {
  const scope = ctx.actor?.scope;
  if (!scope) {
    throw new ApiError(401, "unauthorized", "Missing token scope");
  }
  if (scopeRank(scope) < scopeRank(required)) {
    throw new ApiError(403, "forbidden", "Insufficient token scope", { required, scope });
  }
}

async function readJsonBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const json = await request.json();
    return json as Record<string, unknown>;
  } catch {
    throw new ApiError(400, "invalid_json", "Invalid JSON body");
  }
}

async function readLimitedJsonObjectBody(
  request: Request,
  maxBytes: number,
  allowEmpty = false,
): Promise<Record<string, unknown>> {
  const contentLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new ApiError(413, "message_too_large", `Request body exceeds the ${maxBytes}-byte limit`);
  }
  const reader = request.body?.getReader();
  if (!reader) {
    if (allowEmpty) return {};
    throw new ApiError(400, "invalid_json", "Invalid JSON body");
  }
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  while (true) {
    const next = await reader.read();
    if (next.done) break;
    totalBytes += next.value.byteLength;
    if (totalBytes > maxBytes) {
      await reader.cancel();
      throw new ApiError(413, "message_too_large", `Request body exceeds the ${maxBytes}-byte limit`);
    }
    chunks.push(next.value);
  }
  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  let parsed: unknown;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (allowEmpty && !text.trim()) return {};
    parsed = JSON.parse(text);
  } catch {
    throw new ApiError(400, "invalid_json", "Invalid JSON body");
  }
  if (!isRecord(parsed)) {
    throw new ApiError(400, "invalid_payload", "Request body must be a JSON object");
  }
  return parsed;
}

async function readOptionalJsonBody(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (!text.trim()) return {};
  try {
    return ensurePlainObject(JSON.parse(text));
  } catch {
    throw new ApiError(400, "invalid_json", "Invalid JSON body");
  }
}

function parseOptionalPositiveInteger(value: string | null, name: string): number | undefined {
  if (value === null) return undefined;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new ApiError(400, "invalid_query", `${name} must be a positive integer`);
  }
  return parsed;
}

function parseOptionalNonNegativeInteger(value: string | null, name: string): number | undefined {
  if (value === null) return undefined;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new ApiError(400, "invalid_query", `${name} must be a non-negative integer`);
  }
  return parsed;
}

function parseOptionalBoolean(value: string | null, name: string): boolean | undefined {
  if (value === null) return undefined;
  const normalized = value.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  throw new ApiError(400, "invalid_query", `${name} must be a boolean`);
}

function ensurePlainObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

type OpenworkServerConfigFile = Record<string, unknown> & {
  workspaces?: Array<Record<string, unknown>>;
  authorizedRoots?: string[];
};

async function readServerConfigFile(configPath: string): Promise<OpenworkServerConfigFile> {
  if (!(await exists(configPath))) {
    return {};
  }

  try {
    const raw = await readFile(configPath, "utf8");
    return ensurePlainObject(JSON.parse(raw)) as OpenworkServerConfigFile;
  } catch (error) {
    throw new ApiError(422, "invalid_json", "Failed to parse server config", {
      path: configPath,
      error: String(error),
    });
  }
}

function serializeWorkspaceConfigEntry(workspace: WorkspaceInfo): Record<string, unknown> {
  const isLocalWorkspace = workspace.workspaceType !== "remote";
  return {
    id: workspace.id,
    path: workspace.path,
    name: workspace.name,
    preset: workspace.preset,
    ...(workspace.isDefault ? { isDefault: true } : {}),
    ...(workspace.automationKey ? { automationKey: workspace.automationKey } : {}),
    workspaceType: workspace.workspaceType,
    ...(workspace.remoteType ? { remoteType: workspace.remoteType } : {}),
    ...(!isLocalWorkspace && workspace.baseUrl ? { baseUrl: workspace.baseUrl } : {}),
    ...(!isLocalWorkspace && workspace.directory ? { directory: workspace.directory } : {}),
    ...(workspace.displayName ? { displayName: workspace.displayName } : {}),
    ...(workspace.openworkHostUrl ? { openworkHostUrl: workspace.openworkHostUrl } : {}),
    ...(workspace.openworkToken ? { openworkToken: workspace.openworkToken } : {}),
    ...(workspace.openworkWorkspaceId ? { openworkWorkspaceId: workspace.openworkWorkspaceId } : {}),
    ...(workspace.openworkWorkspaceName ? { openworkWorkspaceName: workspace.openworkWorkspaceName } : {}),
    ...(workspace.sandboxBackend ? { sandboxBackend: workspace.sandboxBackend } : {}),
    ...(workspace.sandboxRunId ? { sandboxRunId: workspace.sandboxRunId } : {}),
    ...(workspace.sandboxContainerName ? { sandboxContainerName: workspace.sandboxContainerName } : {}),
    ...(!isLocalWorkspace && workspace.opencodeUsername ? { opencodeUsername: workspace.opencodeUsername } : {}),
    ...(!isLocalWorkspace && workspace.opencodePassword ? { opencodePassword: workspace.opencodePassword } : {}),
  };
}

async function persistServerWorkspaceState(config: ServerConfig): Promise<boolean> {
  const configPath = config.configPath?.trim() ?? "";
  if (!configPath) return false;

  const parsed = await readServerConfigFile(configPath);
  const next: OpenworkServerConfigFile = {
    ...parsed,
    defaultWorkspaceBootstrap: parseDefaultWorkspaceBootstrap(config.defaultWorkspaceBootstrap),
    workspaces: config.workspaces.map(serializeWorkspaceConfigEntry),
    authorizedRoots: Array.from(new Set(config.authorizedRoots.map((root) => resolve(root)))),
  };

  await ensureDir(dirname(configPath));
  const tmpPath = `${configPath}.tmp.${shortId()}`;
  try {
    await writeFile(tmpPath, `${JSON.stringify(next, null, 2)}\n`, "utf8");
    await rename(tmpPath, configPath);
    workspaceRegistries.get(config)?.commit(config);
    return true;
  } finally {
    try {
      await rm(tmpPath);
    } catch {
      // ignore
    }
  }
}

function normalizeOpencodeScope(value: string | null | undefined): "project" | "global" {
  return value?.trim().toLowerCase() === "global" ? "global" : "project";
}

function resolveOpencodeConfigFilePath(scope: "project" | "global", workspaceRoot: string, globalConfigPath: string): string {
  if (scope === "global") {
    return globalConfigPath;
  }
  return mobileworkConfigPath(workspaceRoot);
}

function getRuntimeControlConfig(): { baseUrl: string; token: string } | null {
  const baseUrl = serverEnvironment().MOBILEWORK_CONTROL_BASE_URL?.trim() ?? "";
  const token = serverEnvironment().MOBILEWORK_CONTROL_TOKEN?.trim() ?? "";
  if (!baseUrl || !token) return null;
  return { baseUrl: baseUrl.replace(/\/+$/, ""), token };
}

async function fetchRuntimeControl(config: ServerConfig, path: string, init?: { method?: string; body?: unknown }) {
  const control = getRuntimeControlConfig();
  if (!control) {
    throw new ApiError(501, "runtime_upgrade_unavailable", "Worker runtime control is not configured on this host");
  }
  assertServerExecutionCurrent(config);
  const response = await fetch(`${control.baseUrl}${path}`, {
    method: init?.method ?? "GET",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${control.token}`,
    },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await response.text();
  const json = text ? JSON.parse(text) : null;
  if (!response.ok) {
    throw new ApiError(response.status, "runtime_upgrade_failed", "Worker runtime control request failed", json);
  }
  return json;
}

async function readOpencodeConfig(workspaceRoot: string): Promise<Record<string, unknown>> {
  const { data } = await readJsoncFile(mobileworkConfigPath(workspaceRoot), {} as Record<string, unknown>, { allowInvalid: true });
  return data;
}

async function readOpenworkConfig(workspaceRoot: string): Promise<Record<string, unknown>> {
  const path = openworkConfigPath(workspaceRoot);
  if (!(await exists(path))) return {};
  try {
    const raw = await readFile(path, "utf8");
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    throw new ApiError(422, "invalid_json", "Failed to parse openwork.json");
  }
}

/**
 * The default (scratch / 快速对话) workspace packs each session into a random
 * container plus timestamp subdir (`<dirId>/<ts>`); other local workspaces use
 * the timestamp dir directly (see the session-create branch in the opencode
 * proxy). Identified by the explicit `isDefault` flag set when the desktop
 * registers the scratch workspace (see ensureScratchWorkspace). Local-only —
 * remote/scratch isolation is out of scope.
 */
function isDefaultWorkspace(workspace: WorkspaceInfo): boolean {
  return workspace.isDefault === true && workspace.workspaceType === "local";
}

/**
 * For a session with a per-session subdirectory mapping, the absolute path of
 * that subdirectory (its OpenCode project), or null when the session predates
 * the feature / has no mapping (caller falls back to the workspace root).
 * 映射存在为准：当下或曾经默认的工作区都覆盖（降级工作区的老会话不失解析）。
 */
export function resolveSessionSubdirDirectory(workspace: WorkspaceInfo, sessionId: string): string | null {
  // 映射存在为准（P1-8/F1）：降级工作区的老会话仍解析到各自子目录；
  // 从未默认过的工作区没有映射文件，resolveDir 自然返回 null → 回退工作区根。
  if (workspace.workspaceType !== "local") return null;
  const dirId = new SessionSubdirStore(workspace.path).resolveDir(sessionId);
  return dirId ? join(workspace.path, dirId) : null;
}

/**
 * Absolute path of a workspace file for a given (optional) session. For a
 * default-workspace session, files live in the session's per-session subdir
 * (the model CWD), so resolve there first and fall back to the workspace root
 * for legacy files written before subdir isolation. Non-default workspaces — or
 * calls without a sessionId — always resolve against the workspace root, so
 * behavior is unchanged there. Read and write share this resolver so a file
 * previewed from a subdir is also saved back to that same subdir.
 */
async function resolveWorkspaceFileAbsPath(
  config: ServerConfig,
  workspace: WorkspaceInfo,
  sessionId: string | null,
  relativePath: string,
): Promise<string> {
  const subdir = sessionId ? resolveSessionDirectoryHealed(config, workspace, sessionId) : null;
  if (subdir) {
    const candidate = resolveSafeChildPath(subdir, relativePath);
    if (await exists(candidate)) return candidate;
  }
  return resolveSafeChildPath(workspace.path, relativePath);
}

function pathWithinRoot(root: string, candidate: string): string | null {
  const relativePath = relative(resolve(root), resolve(candidate));
  if (!relativePath || relativePath === ".." || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) {
    return null;
  }
  return normalizeWorkspaceRelativePath(relativePath, { allowSubdirs: true });
}

/**
 * 文件路由统一解析入口。工作区相对路径保持原授权边界；绝对路径只有两类可用：
 * 工作区/会话子目录内的等价路径，或当前任务 `result_file(source)` 的 successful
 * `delivered` 集合。不能用 input/outputPaths 授权，避免失败路径和任意本机路径泄漏。
 */
async function resolveRequestedWorkspaceFile(
  config: ServerConfig,
  workspace: WorkspaceInfo,
  sessionId: string | null,
  requested: string,
): Promise<{ path: string; absolutePath: string }> {
  const sessionRoot = sessionId ? resolveSessionDirectoryHealed(config, workspace, sessionId) : null;
  const trimmed = requested.trim();
  if (!isAbsolute(trimmed)) {
    // 模型 CWD 相对路径：时间目录会话的上传附件在消息里写作
    // `../.mobilework/inbox/<sid>/<file>`（见 resolveSessionInbox 的 relPrefix——
    // inbox 落在时间目录的父目录）。先对会话目录解成绝对路径，再走与绝对路径
    // 完全相同的容纳校验：放行合法的会话相对路径，不放开任何 `..` 越界。
    const raw = trimmed.replace(/\\/g, "/").replace(/^(\.\/)+/, "");
    if (raw === ".." || raw.startsWith("../") || raw.includes("/../")) {
      const absolutePath = resolve(sessionRoot ?? workspace.path, raw);
      return resolveAuthorizedAbsoluteFile(config, workspace, sessionId, sessionRoot, absolutePath);
    }
    const relativePath = normalizeWorkspaceRelativePath(trimmed, { allowSubdirs: true });
    return {
      path: relativePath,
      absolutePath: await resolveWorkspaceFileAbsPath(config, workspace, sessionId, relativePath),
    };
  }

  return resolveAuthorizedAbsoluteFile(config, workspace, sessionId, sessionRoot, resolve(trimmed));
}

/** 绝对路径的容纳校验（会话子目录 → 工作区根 → result_file(source) 登记集合）。 */
async function resolveAuthorizedAbsoluteFile(
  config: ServerConfig,
  workspace: WorkspaceInfo,
  sessionId: string | null,
  sessionRoot: string | null,
  absolutePath: string,
): Promise<{ path: string; absolutePath: string }> {
  if (sessionRoot) {
    const sessionRelativePath = pathWithinRoot(sessionRoot, absolutePath);
    if (sessionRelativePath) return { path: sessionRelativePath, absolutePath };
  }
  const workspaceRelativePath = pathWithinRoot(workspace.path, absolutePath);
  if (workspaceRelativePath) return { path: workspaceRelativePath, absolutePath };

  const records = await sessionResultFileRecords(config, workspace, sessionId);
  const requestedKey = filesystemPathKey(absolutePath);
  const authorized = records.some((record) =>
    record.deliveryMode === "source"
    && record.delivered.some((path) => isAbsolute(path) && filesystemPathKey(path) === requestedKey)
  );
  if (!authorized) {
    throw new ApiError(400, "invalid_path", "Absolute path is not a registered result_file source");
  }
  return { path: absolutePath, absolutePath };
}

function resolveOpencodeDirectory(workspace: WorkspaceInfo): string | null {
  const explicit = workspace.directory?.trim() ?? "";
  if (explicit) return normalizeOpencodeDirectory(explicit);
  if (workspace.workspaceType === "local") return normalizeOpencodeDirectory(workspace.path);
  return null;
}

/**
 * 录制链路（create 的 sourceContext 验证、deliver 的 inspectMessage 对账）统一
 * 使用的会话级 OpenCode 目录：子目录映射优先，统一回退工作区 opencode 目录。
 * 与 proxyOpencodeRequest 的 session 分支（SessionSubdirStore.resolveDir → root
 * 回退）语义等价——prompt_async 投递走代理内部路由。三条路径必须落同一目录，
 * 否则会出现「创建验证通过、投递打到别的目录」的裂缝；改任一处须同步核对。
 */
function resolveSessionOpencodeDirectory(config: ServerConfig, workspace: WorkspaceInfo, sessionId: string): string | null {
  return resolveSessionDirectoryHealed(config, workspace, sessionId) ?? resolveOpencodeDirectory(workspace);
}

const INVALID_WORKSPACE_FOLDER_NAME = /[\\/:*?"<>|]/;

/** 默认存储父目录 = isDefault 本地工作空间的 path。 */
function defaultStorageDirectory(config: ServerConfig): string | null {
  for (const workspace of config.workspaces) {
    if (workspace.isDefault !== true) continue;
    if (workspace.workspaceType === "remote") continue;
    const path = workspace.path?.trim();
    if (path) return resolve(path);
  }
  return null;
}

/**
 * 默认存储目录的直接子文件夹，且不是自动化专属空间。
 * 这类空间由「默认路径下新增工作空间」创建，名称与文件夹名一一对应。
 */
function isUserCreatedDefaultStorageChild(config: ServerConfig, workspace: WorkspaceInfo): boolean {
  if (workspace.workspaceType === "remote" || workspace.isDefault === true) return false;
  if (workspace.automationKey?.trim()) return false;
  const storageDir = defaultStorageDirectory(config);
  const path = workspace.path?.trim();
  if (!storageDir || !path) return false;
  return dirname(resolve(path)) === storageDir;
}

type WorkspaceFolderRenamePatch = {
  displayName: string;
  name: string;
};

/**
 * 把已登记的本地工作空间目录挪到 targetPath，并更新 path / directory / authorizedRoots。
 * 登记表只在移动成功后改写。可选同时写入新的显示名（默认存储子空间重命名）。
 */
function assertNoWorkspaceCleanup(config: ServerConfig, path: string, includeChildren = true): void {
  const key = engineDirectoryKey(path);
  for (const pending of cleanupPaths.get(config) ?? []) {
    const pendingKey = engineDirectoryKey(pending);
    if (key === pendingKey || key.startsWith(pendingKey + "/") || (includeChildren && pendingKey.startsWith(key + "/"))) {
      throw new ApiError(409, "workspace_cleanup_pending", "工作区正在完成上一次移动，请稍后重试");
    }
  }
}

function workspaceRenameTarget(config: ServerConfig, workspace: WorkspaceInfo, displayName: string): string | undefined {
  const storageDir = defaultStorageDirectory(config);
  if (!displayName || !storageDir || !isUserCreatedDefaultStorageChild(config, workspace)
    || displayName === basename(resolve(workspace.path))) return;
  if (INVALID_WORKSPACE_FOLDER_NAME.test(displayName) || displayName === "." || displayName === "..") {
    throw new ApiError(400, "invalid_workspace_name", "Workspace name contains characters that cannot be used in a folder name");
  }
  const target = resolve(join(storageDir, displayName));
  if (config.workspaces.some((entry) => entry.id !== workspace.id
    && ((entry.path.trim() && resolve(entry.path) === target) || entry.id === workspaceIdForPath(target)))) {
    throw new ApiError(409, "workspace_name_duplicate", "A workspace with this name already exists in the default storage location");
  }
  return target;
}

async function validateWorkspaceMoveTarget(config: ServerConfig, workspace: WorkspaceInfo, rawTargetPath: string) {
  const oldPath = resolve(workspace.path);
  const targetPath = resolve(rawTargetPath);
  if (targetPath === oldPath) {
    return { oldPath, targetPath, targetExisted: true };
  }
  if (targetPath.startsWith(oldPath + sep)) {
    throw new ApiError(400, "invalid_workspace_target", "Cannot relocate a workspace into its own subfolder");
  }
  assertNoWorkspaceCleanup(config, oldPath);
  assertNoWorkspaceCleanup(config, targetPath);
  const targetExisted = await exists(targetPath);
  if (targetExisted) {
    const entries = await readdir(targetPath).catch(() => []);
    if (entries.length > 0) {
      throw new ApiError(409, "workspace_target_not_empty", "Target folder already exists and is not empty");
    }
  }
  // 迁移目标先过跨账号互斥（早于任何搬移动作）：目标罩住/落入他人授权树时拒绝。
  await ownershipStore(config).assertClaimable(targetPath);

  return { oldPath, targetPath, targetExisted };
}

async function moveRegisteredWorkspaceFolder(
  config: ServerConfig,
  runtimeConfig: ServerConfig,
  workspace: WorkspaceInfo,
  rawTargetPath: string,
  withReloadWatchersPaused: <T>(fn: () => Promise<T>) => Promise<T>,
  patch?: WorkspaceFolderRenamePatch,
): Promise<{ persisted: boolean; targetPath: string }> {
  // 迁移提交后的清理仅拥有旧目录和旧引擎；不能重新解析迁移后的登记目标。
  const oldConnection = resolveWorkspaceOpencodeConnection(runtimeConfig, workspace);
  const engineIdentity = () => JSON.stringify([
    inheritWorkspaceOpencodeConnection(runtimeConfig), runtimeConfig.engineControl?.generation?.(),
  ]);
  const oldEngineIdentity = engineIdentity();
  const cleanupTarget = {
    connection: oldConnection,
    assertCurrent: () => {
      assertServerExecutionCurrent(runtimeConfig);
      if (engineIdentity() !== oldEngineIdentity) throw new ApiError(409, "workspace_changed", "工作区连接已变化，请重新发起操作");
    },
  };
  const { oldPath, targetPath, targetExisted } = await validateWorkspaceMoveTarget(config, workspace, rawTargetPath);
  if (oldPath === targetPath) return { persisted: false, targetPath };

  const registry = workspaceRegistries.get(config);
  const pendingPaths = cleanupPaths.get(config);
  if (!registry || !pendingPaths) throw new Error("工作区事务归属丢失");
  const ownership = ownershipStore(config);
  // 整个移动期间同时保护两条路径；任何失败都不能先撤销实际数据的属主。
  await ownership.claim(targetPath, { workspaceId: patch ? workspaceIdForPath(targetPath) : workspace.id, origin: "relocate" });
  const progress: { kind: "rename" | "copy" | null; restored: boolean } = { kind: null, restored: false };
  const rollback = async () => {
    if (!progress.restored) {
      if (progress.kind === "rename") await rename(targetPath, oldPath);
      if (progress.kind === "copy") await rm(targetPath, { recursive: true, force: true });
      progress.restored = true;
    }
    if (targetExisted) await ensureDir(targetPath);
    await ownership.release(targetPath);
    pendingPaths.delete(oldPath);
    pendingPaths.delete(targetPath);
  };
  const persisted = await withReloadWatchersPaused(async () => {
    try {
      await ensureDir(dirname(targetPath));
      await moveDirectoryWithFallback(oldPath, targetPath, (kind) => { progress.kind = kind; });
      if (!(await exists(targetPath))) {
        throw new ApiError(500, "workspace_relocate_failed", "Workspace folder move did not complete");
      }
      config.workspaces = config.workspaces.map((entry) =>
        entry.id === workspace.id
          ? {
            ...entry,
            // 显示名改名会换路径身份；单独迁移路径保留现有 id 契约。
            ...(patch ? { id: workspaceIdForPath(targetPath), displayName: patch.displayName, name: patch.name } : {}),
            path: targetPath,
            directory: targetPath,
          }
          : entry,
      );
      config.authorizedRoots = [
        ...config.authorizedRoots.filter((root) => resolve(root) !== oldPath),
        ...(config.authorizedRoots.some((root) => resolve(root) === targetPath) ? [] : [targetPath]),
      ];
      return await persistServerWorkspaceState(config);
    } catch (error) {
      try { await rollback(); }
      catch (rollbackError) {
        pendingPaths.add(oldPath);
        pendingPaths.add(targetPath);
        registry.retainCleanup(() => registry.cleanupFiles(rollback));
        throw new AggregateError([error, rollbackError], "工作区移动失败且回滚未完成");
      }
      throw error;
    }
  });

  pendingPaths.add(oldPath);
  let oldDirectoryRemoved = progress.kind === "rename";
  void registry.trackCleanup(async () => {
    if (!oldDirectoryRemoved) {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 3_000));
      try {
        await reloadOpencodeEngine(runtimeConfig, { ...workspace, path: oldPath, directory: oldPath }, false, cleanupTarget);
      } catch {
        // 已撤销身份不再发起引擎请求，仍在固定旧路径完成原有文件收尾。
      }
    }
    await registry.cleanupFiles(async () => {
      // 删除、释放与撤销清理标记共同串行，显式创建不能复用中间状态的目录。
      if (!oldDirectoryRemoved) oldDirectoryRemoved = await removeOldWorkspaceDirBestEffort(oldPath);
      if (oldDirectoryRemoved) await ownership.release(oldPath);
      pendingPaths.delete(oldPath);
    });
  }).catch((error) => console.warn("[workspace] 移动已提交，旧目录清理未完成", error));

  return { persisted, targetPath };
}

/**
 * Move a workspace directory. Prefer an atomic rename; but on Windows the source
 * folder is frequently handle-locked by opencode's native @parcel/watcher (which
 * the still-connected renderer keeps re-creating right after we dispose it), so
 * rename throws EPERM/EBUSY. Copying only READS the source, so it isn't blocked by
 * that directory handle — fall back to a recursive copy and report copiedInPlace so
 * the caller cleans up the (now-orphaned) source AFTER the registry points at the
 * new path (when the old engine instance can finally be disposed for good).
 */
async function moveDirectoryWithFallback(from: string, to: string, moved: (kind: "rename" | "copy") => void): Promise<void> {
  const attempts = 3;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      await rename(from, to);
      moved("rename");
      return;
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      if (code === "EXDEV") {
        // Cross-device: copy then remove the source (not lock-related; source frees fine).
        moved("copy");
        await cp(from, to, { recursive: true });
        return;
      }
      if ((code === "EPERM" || code === "EBUSY") && attempt < attempts - 1) {
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 150));
        continue;
      }
      if (code === "EPERM" || code === "EBUSY") {
        // Rename keeps losing to a lingering handle on the source. Copy in place and
        // leave the source for post-swap cleanup.
        moved("copy");
        await cp(from, to, { recursive: true });
        return;
      }
      throw error;
    }
  }
}

/**
 * Best-effort removal of the old workspace folder after a copy-fallback relocate.
 * The registry now points at the new path, so once the old opencode instance is
 * disposed the source is idle; retry a few times to outlast the async watcher
 * release. An emptied/orphaned old folder is harmless, so never throw.
 */
async function removeOldWorkspaceDirBestEffort(oldPath: string): Promise<boolean> {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      await rm(oldPath, { recursive: true, force: true });
      return true;
    } catch {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 300));
    }
  }
  console.warn(`[relocate] left old workspace folder in place (could not remove): ${oldPath}`);
  return false;
}

/**
 * 同一工作区的实例释放。注意：**不做跨调用方的单飞合并**——force（「立即终止并
 * 生效」）必须能在在飞的非 force reload 之外另起一轮真释放（见
 * engine-reload-singleflight.e2e 的 force 用例）。技能发布不调用此流程；其他配置
 * 的重复重载由 ConfigurationReloadCoordinator 按内容版本确认。
 */
function captureReloadTarget(config: ServerConfig, workspace: WorkspaceInfo) {
  const connection = resolveWorkspaceOpencodeConnection(config, workspace);
  const assertConnectionCurrent = captureWorkspaceConnection(config, workspace);
  return {
    connection,
    assertCurrent: () => {
      assertServerExecutionCurrent(config);
      workspaceRegistries.get(config)?.assertCurrent();
      assertConnectionCurrent();
    },
  };
}

async function reloadOpencodeEngine(
  config: ServerConfig, workspace: WorkspaceInfo, strict = false,
  target = captureReloadTarget(config, workspace),
): Promise<void> {
  const { connection, assertCurrent } = target;
  assertCurrent();
  const baseUrl = connection.baseUrl?.trim() ?? "";
  if (!baseUrl) {
    throw new ApiError(400, "opencode_unconfigured", "OpenCode base URL is missing for this workspace");
  }

  const directory = resolveOpencodeDirectory(workspace);
  const headers: Record<string, string> = {};
  const auth = connection.authHeader ?? null;
  if (auth) headers.Authorization = auth;

  // A null directory means we cannot tell which instance is targeted — dispose
  // the default instance unconditionally, as before.
  if (!directory) {
    await disposeOpencodeInstance(baseUrl, null, headers, assertCurrent);
    return;
  }

  // Reload must reach EVERY live instance of this workspace, not just the root.
  // Default-workspace sessions each run in their own subdirectory (their own
  // opencode project), so disposing only the root leaves the session the user is
  // actually sitting in on stale config — the asset-center expert install bug.
  const { targets, skipped } = resolveOpencodeReloadTargets({
    rootDirectory: directory,
    sessionSubdirectories: resolveWorkspaceSessionSubdirectories(workspace),
    isTouched: hasOpencodeDirectoryBeenTouched,
  });
  for (const cold of skipped) {
    console.log(`[opencode] skipping /instance/dispose for untouched directory: ${cold}`);
  }
  // C4 dispose 容错：子目录实例 dispose 失败（引擎高压下 fetch failed，实证
  // 02:08:36 的 unhandled TypeError）不再中断整轮 reload 留下「dis 到一半」的
  // 半损毁状态——收集明细继续，结束后聚合告警（§2.8 不静默）；根实例 dispose
  // 失败 = 配置一致性无法保证，仍整体失败。
  //
  // 释放完成语义见 disposeOpencodeInstanceAndWait：每个目录要等确切目录的
  // server.instance.disposed，实测清理 ~1.5s。因此根目录先单独释放（失败即整体失败），
  // 其余子目录按并发上限并行释放——顺序累加会让已触达目录多的默认工作区把一次重载
  // 拖过客户端 30s 预算（客户端超时后按瞬态失败重试，整轮再跑一遍）。
  const preparation = instancePreparations.get(config);
  // 协调器在场时，单目录释放走 `runReload`：先等该目录正在进行的初始化收尾、期间封闭该键的
  // 新初始化，再发释放；该目录从未请求过引擎时跳过释放（不发会让冷目录醒来的 dispose）。
  const disposeTarget = async (target: string): Promise<void> => {
    assertCurrent();
    if (!preparation) {
      await disposeOpencodeInstance(baseUrl, target, headers, assertCurrent);
      return;
    }
    await preparation.runReload(
      { connectionId: baseUrl, authHeader: headers.Authorization ?? null, directory: target },
      () => disposeOpencodeInstance(baseUrl, target, headers, assertCurrent),
    );
  };
  const rootKey = normalizeOpencodeDirectory(directory);
  const rootTarget = targets.find((target) => normalizeOpencodeDirectory(target) === rootKey) ?? null;
  if (rootTarget) {
    await disposeTarget(rootTarget);
    // dispose 成功（或该目录从未请求过引擎）= 无活实例，touched 事实失效——否则 activity
    // 探测（touchedOnly 扇出）会在 reload 后把刚销毁的实例全部重新冷启动。
    unmarkOpencodeDirectory(rootTarget);
  }
  const coldTargets = targets.filter((target) => target !== rootTarget);
  const batchFailures = await disposeOpencodeInstanceBatch({
    baseUrl,
    directories: coldTargets,
    headers,
    dispose: (target) => disposeTarget(target),
  });
  const failedTargets = new Set(batchFailures.map(({ directory: target }) => target));
  assertCurrent();
  for (const target of coldTargets) {
    if (!failedTargets.has(target)) unmarkOpencodeDirectory(target);
  }
  const failures = batchFailures.map(({ directory: target, error }) =>
    `${target} (${error instanceof Error ? error.message : String(error)})`,
  );
  if (failures.length > 0) {
    if (strict) throw new ApiError(502, "skills_instance_reload_failed", "部分任务的技能配置刷新失败", { failures });
    console.warn(
      `[opencode] engine reload: ${failures.length}/${targets.length} session-instance dispose failed for workspace ${workspace.id}: ${failures.join("; ")}`,
    );
  }
}

/**
 * Absolute paths of a default workspace's per-session subdirectories (each its
 * own opencode project). Empty for every other workspace — their sessions share
 * the workspace root, so the root is the only instance.
 *
 * Never throws: a reload must not fail because the mapping file is unreadable.
 * The root dispose alone is the previous behaviour, so a read failure degrades
 * to it rather than breaking reload entirely.
 */
export function resolveWorkspaceSessionSubdirectories(workspace: WorkspaceInfo): string[] {
  if (workspace.workspaceType !== "local") return [];
  try {
    const store = new SessionSubdirStore(workspace.path);
    // 映射存在为准（P1-8/F1）：降级工作区只扇出到映射知道的会话目录（listMappedDirs
    // 不做磁盘扫描，避免把降级后新增的用户目录误当会话子目录）；当下默认工作区保持
    // listDirs 全量（含磁盘扫描自愈）。
    const dirIds = isDefaultWorkspace(workspace) ? store.listDirs() : store.listMappedDirs();
    // 已收起的空目录不在磁盘上：扇出与重载不要去唤醒它。下次使用时再按绑定名重建。
    return dirIds
      .map((dirId) => normalizeOpencodeDirectory(join(workspace.path, dirId)))
      .filter((directory) => existsSync(directory));
  } catch {
    return [];
  }
}

/**
 * 释放目录实例并**等到清理结束**。以响应为完成会让重载后拿到旧实例（固定引擎先响应后清理），
 * 因此实际实现是「订阅 /global/event → 发释放 → 等确切目录的 server.instance.disposed」，
 * 见 opencode-instance-dispose.ts。传输层失败与事件等待失败仍映射为原来的
 * 502 opencode_reload_failed，错误细节形状不变。
 */
async function disposeOpencodeInstance(
  baseUrl: string,
  directory: string | null,
  headers: Record<string, string>,
  assertCurrent: () => void,
): Promise<void> {
  try {
    await disposeOpencodeInstanceAndWait({ baseUrl, directory, headers, assertCurrent });
  } catch (error) {
    assertCurrent();
    if (error instanceof EngineInstanceDisposeError) {
      throw new ApiError(502, "opencode_reload_failed", "OpenCode reload failed", error.details);
    }
    // 传输层失败（引擎高压下 fetch failed）归为语义化错误，不再以裸 TypeError
    // 穿透成 openwork-server 的 Unhandled error（实证 main.log 02:08:36）。
    throw new ApiError(502, "opencode_reload_failed", "OpenCode reload failed", {
      directory,
      cause: error instanceof Error ? error.message : String(error),
    });
  }
}

async function writeOpenworkConfig(workspaceRoot: string, payload: Record<string, unknown>, merge: boolean): Promise<void> {
  const path = openworkConfigPath(workspaceRoot);
  const next = merge ? { ...(await readOpenworkConfig(workspaceRoot)), ...payload } : payload;
  await ensureDir(dirname(path));
  await writeFile(path, JSON.stringify(next, null, 2) + "\n", "utf8");
}

async function exportWorkspace(
  workspace: WorkspaceInfo,
  options?: { sensitiveMode?: WorkspaceExportSensitiveMode },
) {
  const sensitiveMode = options?.sensitiveMode ?? "auto";
  const rawOpencode = await readOpencodeConfig(workspace.path);
  let opencode = sanitizePortableOpencodeConfig(rawOpencode);
  const openwork = await readOpenworkConfig(workspace.path);
  const skills = await listWorkspaceSkills(workspace.path);
  const commands = await listCommands(workspace.path, "workspace");
  let files = await listPortableFiles(workspace.path);
  const warnings = collectWorkspaceExportWarnings({ opencode: rawOpencode, files });
  if (warnings.length && sensitiveMode === "auto") {
    throw new ApiError(
      409,
      "workspace_export_requires_decision",
      "This workspace includes sensitive config. Choose whether to exclude it or include it before exporting.",
      { warnings },
    );
  }
  if (sensitiveMode === "exclude") {
    const sanitized = stripSensitiveWorkspaceExportData({ opencode, files });
    opencode = sanitized.opencode;
    files = sanitized.files;
  }
  const skillContents = await Promise.all(
    skills.map(async (skill) => ({
      name: skill.name,
      description: skill.description,
      content: await readFile(skill.path, "utf8"),
    })),
  );
  const commandContents = await Promise.all(
    commands.map(async (command) => ({
      name: command.name,
      description: command.description,
      template: command.template,
    })),
  );

  return {
    workspaceId: workspace.id,
    exportedAt: Date.now(),
    opencode,
    openwork,
    skills: skillContents,
    commands: commandContents,
    ...(files.length ? { files } : {}),
  };
}

function parseWorkspaceExportSensitiveMode(input: string | null): WorkspaceExportSensitiveMode {
  const trimmed = (input ?? "").trim();
  if (!trimmed) return "auto";
  if (trimmed === "auto" || trimmed === "include" || trimmed === "exclude") {
    return trimmed;
  }
  throw new ApiError(400, "invalid_workspace_export_sensitive_mode", `Invalid workspace export sensitive mode: ${trimmed}`);
}

function parseWorkspaceImportPreviewFingerprint(payload: Record<string, unknown>): string | null {
  const value = payload.previewFingerprint;
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") {
    throw new ApiError(
      400,
      "invalid_workspace_import_preview_fingerprint",
      "Workspace import preview fingerprint must be a string",
    );
  }
  return value;
}

function workspaceImportRelativePath(workspace: WorkspaceInfo, path: string): string {
  return relative(workspace.path, path).replaceAll("\\", "/");
}

async function importWorkspace(
  workspace: WorkspaceInfo,
  payload: Record<string, unknown>,
  preview: WorkspaceImportPlan,
): Promise<string[]> {
  const input = normalizeWorkspaceImportPayload(workspace.path, payload);
  const importedSkillNames: string[] = [];
  const changed = new Set(
    preview.changes
      .filter((change) => change.action !== "unchanged")
      .map((change) => `${change.kind}:${change.path}`),
  );
  const changedPath = (kind: string, path: string) => changed.has(`${kind}:${path}`);

  if (
    input.opencode !== undefined &&
    changedPath("opencode", workspaceImportRelativePath(workspace, mobileworkConfigPath(workspace.path)))
  ) {
    if (input.modes.opencode === "replace") {
      await writeJsoncFile(mobileworkConfigPath(workspace.path), input.opencode);
    } else {
      await updateJsoncTopLevel(mobileworkConfigPath(workspace.path), input.opencode);
    }
  }

  if (
    input.openwork !== undefined &&
    changedPath("openwork", workspaceImportRelativePath(workspace, openworkConfigPath(workspace.path)))
  ) {
    if (input.modes.openwork === "replace") {
      await writeOpenworkConfig(workspace.path, input.openwork, false);
    } else {
      await writeOpenworkConfig(workspace.path, input.openwork, true);
    }
  }

  if (input.sections.skills) {
    for (const skill of input.skills) {
      const path = workspaceImportRelativePath(workspace, join(sharedSkillsDir(), skill.name, "SKILL.md"));
      if (!changedPath("skill", path)) continue;
      await upsertSkill(workspace.path, { ...skill, overwrite: true });
      importedSkillNames.push(skill.name);
    }
  }

  if (input.sections.commands) {
    for (const command of input.commands) {
      const path = workspaceImportRelativePath(workspace, join(projectCommandsDir(workspace.path), `${command.name}.md`));
      if (!changedPath("command", path)) continue;
      await upsertCommand(workspace.path, command);
    }
    if (input.modes.commands === "replace") {
      for (const change of preview.changes) {
        if (change.kind === "command" && change.action === "delete") {
          await rm(change.absolutePath, { force: true });
        }
      }
    }
  }

  if (input.sections.files) {
    for (const file of input.files) {
      if (!changedPath("file", file.path)) continue;
      const path = join(workspace.path, file.path);
      await ensureDir(dirname(path));
      await writeFile(path, file.content, "utf8");
    }
    if (input.modes.files === "replace") {
      for (const change of preview.changes) {
        if (change.kind === "file" && change.action === "delete") {
          await rm(change.absolutePath, { force: true });
        }
      }
    }
  }
  return importedSkillNames;
}

