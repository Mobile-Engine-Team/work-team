/**
 * Single entry point for embedding the OpenWork server in-process.
 *
 * Handles config resolution, managed OpenCode spawn, and server start
 * in one call -- mirrors what cli.ts does but returns a handle instead
 * of owning the process lifecycle.
 */
import { contextUsageStore, closeContextUsageStore, type ContextUsageStore } from "./context-usage-store.js";
import { mkdir, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveServerConfig, type CliArgs } from "./config.js";
import { prepareManagedOpencodeConfig, readManagedOpencodeConfig, managedOpencodeConfigsEqual, type ManagedOpencodeConfig } from "./managed-opencode-config.js";
import { directoryComparisonKey } from "@openwork/mobilework-paths/directory-identity";
import { createManagedOpencodeServer, managedEngineGeneration, type ManagedOpencodeServer, type OpencodeExecutionSnapshot } from "./managed-opencode.js";
import {
  applyManagedOpencodeConnection,
  createManagedOpencodeSupervisor,
  type ManagedOpencodeSupervisor,
} from "./managed-opencode-supervisor.js";
import { createInstancePreparation, type InstancePreparation } from "./instance-preparation.js";
import { warmManagedEngineCatalog } from "./engine-catalog-warm.js";
import { getEngineEventHub } from "./engine-event-hub.js";
import { initializeOpencodeInstanceAndWait } from "./opencode-instance-initialize.js";
import { startServer } from "./server.js";
import { ensureWorkspaceFilesBestEffort } from "./workspace-init.js";
import type { ServeResult } from "./serve-node.js";
import type { ServerConfig } from "./types.js";
import { shareInFlight } from "./in-flight-operation.js";
import { initializeServerFileScope, runInServerFileScope, setServerFileRunner, withServerFiles } from "./server-file-scope.js";
import { WorkspaceRegistry } from "./workspace-registry.js";
import {
  RESULT_FILE_DELIVERY_MODE_ENV,
  type ResultFileDeliveryMode,
} from "./result-file-delivery-mode.js";

export type EmbeddedServerOptions = CliArgs & {
  signal?: AbortSignal;
  registerCleanup?: (close: () => Promise<void>) => void;
  executionIdentity?: ServerConfig["executionIdentity"];
  assertExecutionCurrent?: () => void;
  acceptEngineRestart?: (restart: () => Promise<void>) => string;
  onManagedEngineDown?: () => void;
  resolveKnowledgeVipModel?: ServerConfig["resolveKnowledgeVipModel"];
  isSessionHiddenFromClients?: ServerConfig["isSessionHiddenFromClients"];
  /** When true, spawn a managed OpenCode child process. */
  manageOpencode?: boolean;
  /** Path to the OpenCode binary. Falls back to MOBILEWORK_OPENCODE_BIN env. */
  opencodeBin?: string;
  /** Working directory for the managed OpenCode process. */
  opencodeCwd?: string;
  /**
   * Max time (ms) to wait for the managed OpenCode child to report ready before
   * failing the spawn. Desktop passes a platform-tuned value (larger on Windows,
   * where a cold start behind Defender is slow). Falls back to the managed
   * server's own default / MOBILEWORK_OPENCODE_STARTUP_TIMEOUT_MS when unset.
   */
  opencodeStartupTimeoutMs?: number;
  /**
   * Path to the LibreOffice `soffice` binary used for Office → PDF preview
   * conversion. Null/omitted disables the pdf-preview route (501).
   */
  officeConverterBin?: string | null;
  /** Desktop uses source; omitted embedded/standalone callers retain outbox. */
  resultFileDeliveryMode?: ResultFileDeliveryMode;
  /** Private main-process input; never included in ServerConfig or snapshots. */
  searchPolicy?: import("@openwork/types/search-contract").SearchPolicy;
  resolveSearchApiKey?: () => Promise<string | undefined>;
  /**
   * 托管引擎每次成功拉起后回调（首次启动与崩溃重拉共用），供宿主把新的引擎
   * 地址/凭据/执行快照写回自己的状态。内嵌模式下宿主是 Electron 主进程：它只在
   * startOpenworkServer 时探一次 `/workspaces`，若不回写，引擎崩溃后换端口重拉
   * 会让 host 侧 `engineInfo()` / `runtimeStatus()`（诊断弹窗、上报元数据）一直
   * 显示旧地址。
   */
  onManagedEngineReady?: (engine: {
    baseUrl: string;
    username: string;
    password: string;
    execution: OpencodeExecutionSnapshot;
  }) => void;
};

export type EmbeddedServerHandle = {
  contextUsagePersistence: ContextUsageStore | null;
  /** Bound port the HTTP server is listening on. */
  port: number;
  /** Full base URL, e.g. http://127.0.0.1:48123 */
  url: string;
  /** The resolved server config (with OpenCode URLs populated). */
  config: ServerConfig;
  /** Redacted details for the managed OpenCode child process, when spawned. */
  managedOpencodeExecution: OpencodeExecutionSnapshot | null;
  /** 是否已建立托管引擎主管；只有启动参数不代表已经存在引擎。 */
  hasManagedEngine: boolean;
  /** Stop the HTTP server and managed OpenCode (if any). */
  stop: () => Promise<void>;
  restartEngine: () => Promise<void>;
  canReuseManagedEngine: (workspacePath: string) => Promise<boolean>;
};

export async function startEmbeddedServer(input: EmbeddedServerOptions): Promise<EmbeddedServerHandle> {
  const hostEnv = Object.freeze({ ...process.env });
  const lifetime = new AbortController();
  const options = { ...input, signal: input.signal ? AbortSignal.any([input.signal, lifetime.signal]) : lifetime.signal };
  options.signal?.throwIfAborted();
  let cleanupConfig: ServerConfig | null = null;
  let fileGroupsReady = false;
  let managedOpencode: ManagedOpencodeSupervisor | null = null;
  let instancePreparation: InstancePreparation | undefined;
  let server: ServeResult | undefined;
  let closeServer: (() => Promise<void>) | undefined;
  let canReuseManagedEngine: EmbeddedServerHandle["canReuseManagedEngine"] = async () => false;
  // 首个配置文件写入之前就归属清理；文件组结束前，换号不得发布下一账号环境。
  const startupFiles = new Set<Promise<unknown>>();
  const startupFileQueue = new WorkspaceRegistry({
    current: () => null, draft: () => null, publish: () => {},
    assertCurrent: () => { options.signal.throwIfAborted(); options.assertExecutionCurrent?.(); },
  });
  const ownStartupFiles = <T>(operation: () => Promise<T>): Promise<T> => {
    options.signal.throwIfAborted();
    const pending = Promise.resolve().then(() => {
      options.signal.throwIfAborted();
      return cleanupConfig
        ? runInServerFileScope(cleanupConfig, () => fileGroupsReady ? withServerFiles(operation) : startupFileQueue.files(operation))
        : startupFileQueue.files(operation);
    });
    startupFiles.add(pending);
    void pending.finally(() => startupFiles.delete(pending)).catch(() => {});
    return pending;
  };
  const close = shareInFlight(async () => {
    lifetime.abort(new Error("服务正在关闭"));
    await startupFileQueue.close();
    await Promise.allSettled([...startupFiles]);
    const failures: unknown[] = [];
    for (const operation of [() => closeServer?.(), () => instancePreparation?.dispose(), () => managedOpencode?.stop(),
      () => cleanupConfig ? closeContextUsageStore(cleanupConfig) : undefined]) {
      try { await operation(); } catch (error) { failures.push(error); }
    }
    if (failures.length) throw new AggregateError(failures, "服务资源尚未完成清理");
  });
  options.registerCleanup?.(close);
  try {
  const config = await ownStartupFiles(() => resolveServerConfig(options));
  cleanupConfig = config;
  initializeServerFileScope(config, hostEnv);
  setServerFileRunner(config, (operation) => startupFileQueue.files(operation), () => startupFileQueue.assertCurrent());
  options.signal?.throwIfAborted();
  config.executionIdentity = options.executionIdentity;
  config.assertExecutionCurrent = options.assertExecutionCurrent;
  config.resolveKnowledgeVipModel = options.resolveKnowledgeVipModel;
  // ?? 而非直接赋值：未来 resolveServerConfig 若从文件/CLI 解析同名字段，
  // 嵌入侧未传时不至于把已解析的值覆盖成 undefined。
  config.isSessionHiddenFromClients = options.isSessionHiddenFromClients ?? config.isSessionHiddenFromClients;
  // 嵌入式专用选项,不经 CLI/文件配置:直接落到 ServerConfig 供路由读取。
  config.officeConverterBin = options.officeConverterBin ?? null;
  config.resultFileDeliveryMode = options.resultFileDeliveryMode ?? "outbox";
  const serverUrl = `http://${config.host === "0.0.0.0" ? "127.0.0.1" : config.host}:${config.port}`;
  if (!config.readOnly) {
    await ownStartupFiles(() => ensureWorkspaceFilesBestEffort(config.workspaces));
    options.signal.throwIfAborted();
  }

  if (!config.opencodeBaseUrl && options.manageOpencode) {
    const workspace = config.workspaces[0];
    if (workspace?.path) {
      const cwd = options.opencodeCwd
        || hostEnv.MOBILEWORK_MANAGED_OPENCODE_CWD?.trim()
        || workspace.path;
      await ownStartupFiles(() => mkdir(cwd, { recursive: true }));
      options.signal.throwIfAborted();
      const managedInput = {
        config,
        cwd,
        inheritedConfigPath: hostEnv.MOBILE_CODER_CONFIG,
        inheritedConfigContent: hostEnv.MOBILE_CODER_CONFIG_CONTENT,
      };
      let actualConfig: ManagedOpencodeConfig | null = null;
      canReuseManagedEngine = async (workspacePath) => {
        options.assertExecutionCurrent?.();
        const target = config.workspaces.find((entry) => entry.workspaceType !== "remote"
          && directoryComparisonKey(entry.path) === directoryComparisonKey(workspacePath));
        if (!actualConfig || !target) return false;
        const candidate = await ownStartupFiles(() => readManagedOpencodeConfig({ ...managedInput, workspaceId: target.id }));
        options.assertExecutionCurrent?.();
        return managedOpencodeConfigsEqual(actualConfig, candidate);
      };

      // 崩溃重拉时优先复用同一端口与凭据（桌面主进程 engineInfo / 上游 Basic
      // 认证保持稳定）；同端口起不来（端口被占、恢复慢）则放弃钉住，下一次重试
      // 换随机端口 —— 渲染层的引擎端点是 <server>/workspace/<id>/opencode 挂载，
      // 与引擎端口无关，换端口对渲染层透明。
      let pinnedPort: number | undefined;
      let pinnedCredentials: { username: string; password: string } | undefined;
      const spawnManagedOpencode = async (registerPendingCleanup: (close: () => Promise<void>) => void) => {
        try {
          options.signal?.throwIfAborted();
          // 明确重启与崩溃恢复都重新读取当前活动工作区的配置；复用检查不执行这些写入。
          const target = config.workspaces.find((entry) => entry.workspaceType !== "remote") ?? workspace;
          const managedConfig = await ownStartupFiles(() => prepareManagedOpencodeConfig({ ...managedInput, workspaceId: target.id }));
          options.signal?.throwIfAborted();
          const server = await createManagedOpencodeServer({
            signal: options.signal,
            registerPendingCleanup,
            bin: options.opencodeBin || hostEnv.MOBILEWORK_OPENCODE_BIN,
            baseEnv: hostEnv,
            cwd,
            projectDirectories: config.workspaces.flatMap((entry) =>
              entry.workspaceType === "remote" ? [] : [entry.path]
            ),
            excludedPorts: [config.port],
            timeoutMs: options.opencodeStartupTimeoutMs,
            port: pinnedPort,
            credentials: pinnedCredentials,
            env: {
              MOBILEWORK_SERVER_URL: serverUrl,
              MOBILEWORK_SERVER_TOKEN: config.token,
              [RESULT_FILE_DELIVERY_MODE_ENV]: config.resultFileDeliveryMode,
              MOBILE_CODER_CONFIG_CONTENT: managedConfig.inlineConfig,
              MOBILE_CODER_CONFIG: managedConfig.configPath,
            },
          });
          actualConfig = managedConfig;
          pinnedPort = Number(new URL(server.url).port) || undefined;
          pinnedCredentials = { username: server.username, password: server.password };
          return server;
        } catch (error) {
          pinnedPort = undefined;
          throw error;
        }
      };

      /**
       * 引擎就绪后的「一次性付掉」：共享事件订阅预连接（片 27）+ 目录级 catalog 后台预热（片 26）。
       *
       * 预热目录必须是**我们自己的一次性 scratch 目录**：实例创建会让 opencode 在该目录 bootstrap
       * 一个项目（实测会改写该目录 `.opencode/` 下的文件），因此既不能用用户工作区（那正是片 16/21
       * 收口掉的行为），也不能省略 directory 走引擎默认 cwd（受管引擎的 cwd 就是第一个工作区）。
       * best-effort、不阻塞：失败只记日志。
       */
      const primeManagedEngine = (server: ManagedOpencodeServer): void => {
        const authHeader = server.username && server.password
          ? `Basic ${Buffer.from(`${server.username}:${server.password}`).toString("base64")}`
          : null;
        void getEngineEventHub({
          baseUrl: server.url,
          headers: authHeader ? { Authorization: authHeader } : {},
        }).ensureConnected(AbortSignal.timeout(30_000)).catch(() => undefined);

        const engineWarmDirectory = join(tmpdir(), "mobilework-engine-warm");
        void mkdir(engineWarmDirectory, { recursive: true })
          .then(() => warmManagedEngineCatalog({
            baseUrl: server.url,
            directory: engineWarmDirectory,
            authHeader,
            log: (level, message, attributes) => {
              const line = `[engine-warm] ${message}${attributes ? " " + JSON.stringify(attributes) : ""}`;
              if (level === "warn") console.warn(line);
              else console.log(line);
            },
          }))
          .catch((error: unknown) => {
            console.warn(`[engine-warm] engine catalog warm skipped: ${error instanceof Error ? error.message : String(error)}`);
          });
      };

      const supervisor = createManagedOpencodeSupervisor({
        spawn: spawnManagedOpencode,
        onEngineDown: () => options.onManagedEngineDown?.(),
        onEngineGaveUp: () => options.onManagedEngineDown?.(),
        onEngineReady: (server) => {
          applyManagedOpencodeConnection(config, server);
          // 每次引擎就绪都做这两件「每进程一次性」的事（片 26/27）——崩溃重拉会拉起**新端口**的
          // 新引擎，事件中心按 baseUrl 分桶，因此新引擎要重新预连接、重新预热 catalog。
          primeManagedEngine(server);
          try {
            options.onManagedEngineReady?.({
              baseUrl: server.url,
              username: server.username,
              password: server.password,
              execution: server.execution,
            });
          } catch {
            // 宿主回调异常不得把「引擎已拉起」误判成重拉失败（supervisor 会把
            // onEngineReady 抛错当成这次重拉失败并重新排期）。
          }
        },
      });
      managedOpencode = supervisor;
      config.engineControl = {
        generation: managedEngineGeneration,
        availability: supervisor.availability,
        attempts: supervisor.attempts,
        lastError: supervisor.lastError,
        restart: () => {
          options.assertExecutionCurrent?.();
          options.signal?.throwIfAborted();
          if (options.acceptEngineRestart) return Promise.resolve(options.acceptEngineRestart(supervisor.restartNow));
          void supervisor.restartNow().catch((error) => console.warn("[engine] 重启失败", error));
          return Promise.resolve();
        },
      };
      await supervisor.start();
    }
  }

  // 受管本地引擎的唯一实例准备协调器（单用户形态）：只有随包/受管引擎才装配；
  // 外部 baseUrl（未 manageOpencode）不装配，代理行为与引入前完全一致。
  // connectionId 即引擎 baseUrl —— 同进程只有一个受管引擎；authHeader 由代理逐次传入。
  instancePreparation = managedOpencode
    ? createInstancePreparation({
      engineGeneration: managedEngineGeneration,
      realpath: (directory) => realpath(directory),
      initialize: async (target, signal) => {
        await initializeOpencodeInstanceAndWait({
          baseUrl: target.connectionId,
          directory: target.directory,
          headers: target.authHeader ? { Authorization: target.authHeader } : {},
          signal,
        });
      },
      log: (level, message, attributes) => {
        const line = `[instance-preparation] ${message}${attributes ? " " + JSON.stringify(attributes) : ""}`;
        if (level === "error") console.error(line);
        else if (level === "warn") console.warn(line);
        else console.log(line);
      },
    })
    : undefined;

  options.signal?.throwIfAborted();
  server = await ownStartupFiles(() => startServer(config, {
    registerCleanup: (close) => { closeServer = close; },
    signal: options.signal,
    searchPolicy: options.searchPolicy,
    resolveSearchApiKey: options.resolveSearchApiKey,
    instancePreparation,
  }));
  fileGroupsReady = true;

  const contextUsagePersistence = await ownStartupFiles(() => contextUsageStore(config)).catch((error: unknown) => {
    console.warn("[context-usage] 分类持久化不可用", error);
    return null;
  });
  options.signal?.throwIfAborted();
  return {
    hasManagedEngine: managedOpencode !== null,
    canReuseManagedEngine,
    restartEngine: async () => { await managedOpencode?.restartNow(); },
    port: server.port,
    contextUsagePersistence,
    url: `http://${config.host === "0.0.0.0" ? "127.0.0.1" : config.host}:${server.port}`,
    config,
    managedOpencodeExecution: managedOpencode?.current()?.execution ?? null,
    stop: close,
  };
  } catch (error) {
    try { await close(); }
    catch (cleanupError) { throw new AggregateError([error, cleanupError], "启动失败且资源清理未完成"); }
    throw error;
  }
}
