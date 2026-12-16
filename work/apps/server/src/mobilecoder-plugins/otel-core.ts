/**
 * MobileWork OTEL 遥测插件 —— `@devtheops/opencode-plugin-otel` 的托管 wrapper。
 *
 * 为什么不直接用 npm 插件名 + tuple options 注入：
 *
 * 1. `MOBILE_CODER_CONFIG_CONTENT` 是引擎 spawn 时刻的快照，而引擎在登录前预热启动，
 *    此刻读不到登录用户名（`user.name` 会永远是空）——与 runtime.mjs 中
 *    MAF_USERNAME env 快照踩过的是同一个坑。因此本 wrapper 把初始化推迟到
 *    首个引擎事件（会话事件发生时用户必然已登录），再实时读
 *    `current-account.json` 取 `account.username`。
 * 2. npm 形式插件由引擎首次加载时联网安装，内网离线/弱网首启不可靠；本文件经
 *    `bun build` 把上游插件**构建期内联**进自包含产物（dist/mobilecoder-plugins/
 *    mobilework-otel.js），运行时零网络依赖。
 *
 * 配置通道（全部进程 env，desktop 侧经 buildChildEnv 铺入，见 runtime.mjs）：
 * - `MW_OTEL_PLUGIN_ENDPOINT`   OTLP 采集端点（http/json 协议），按环境写在 .env.uat/.env.prod；
 *                               缺省/留空则本插件完全不启用（返回空 hooks，零开销）。
 * - `MW_REPORT_APP_VERSION`     产品对外版本号 MW-Vx.y.z → service.version。
 * - `MOBILEWORK_ENV_NAME`       部署环境名（uat/prod）→ deployment.environment。
 * - `MOBILEWORK_CURRENT_ACCOUNT_PATH` 当前登录账号快照路径 → user.name。
 * - `MW_MODEL_TRACE_REGISTRY`   moma 模型 trace id registry（NDJSON）绝对路径：桌面主进程
 *                               model-proxy 在每次模型调用收尾写入 x-trace-id /
 *                               api-trace-id / modelCallId，并从入站 W3C traceparent 拆出
 *                               traceId/spanId（= 该次模型调用所属 llm span）；上游插件的
 *                               **pnpm patch 二开**（patches/@devtheops__opencode-plugin-otel@1.5.1.patch，
 *                               handleMessageUpdated 的 api_request / api_error 两条路径）
 *                               按 llm span 的 traceId/spanId 精确匹配 entry（标题生成等内部
 *                               调用插队不再错位，同 span 多条取最近一条；trace 未开启时回退
 *                               按 sessionID:parentID 键的追加顺序消费），给 llm span 完成
 *                               属性与 api_request / api_error 日志补 llm.moma.x_trace_id /
 *                               llm.moma.api_trace_id / input.x_model_call_id /
 *                               input.x_msg_id / llm.moma.model / llm.moma.provider_id 属性。
 *                               未设置（standalone server 等无桌面主进程场景）直接跳过，
 *                               零开销。desktop 侧路径权威与生命周期见
 *                               apps/desktop/electron/mobilework/model-trace-registry.mjs。
 *                               关联键 parentID（= 本轮用户消息 id）与 registry msgId 的
 *                               同源性由本 wrapper 保证：chat.headers 转发时把 hook input
 *                               的 message.id 注入出站 x-msg-id 头（见 injectCurrentTurnMsgId），
 *                               model-proxy 网关分支优先采用入站 x-msg-id 作 registry msgId
 *                               （current-turn 指针文件降级为内部调用等无 header 场景的兜底）。
 *
 * 业务配置仍走上游 env 接口（`OPENCODE_*`）；隐私处理器通过二开补丁的
 * `mobileworkTelemetry.processors` 注入，避免复制脱敏与身份规则。
 *
 * 两条遥测线共用隐私处理器：记录生成时读取账号，用户身份放在 Resource，
 * 进入批处理队列前对手机号、邮箱、银行卡号脱敏；不改变模型与工具收到的业务数据。
 *
 * 本模块是插件实现核心；插件入口 mobilework-otel.ts 只能导出插件函数本身
 * （opencode v1.16.2 legacy 加载器把入口命名空间里的每个 export 都当插件入口
 * 调用，多余函数 export 会被拿 PluginInput 误调）。守护测试：
 * plugin-entry-exports.test.ts。
 */

import {
  createTelemetryProcessors, readTelemetryIdentity,
  type TelemetryProcessorSdk,
} from "@openwork/types/telemetry-privacy";
import os from "node:os";
import path from "node:path";
import { directoryComparisonKey } from "@openwork/mobilework-paths/directory-identity";
import { RESPONSE_MODEL_TURN_HEADER, responseModelTurnId } from "@openwork/mobilework-paths/response-model";
import { engineRunsSessionsInWorkers, isSessionWorkerProcess } from "./session-worker-role.js";

type OtelEventInput = {
  event: unknown;
  publication?: { id: string; source: { kind: string; directory?: string } };
};

/** 上游插件返回的 hooks（dist/index.js 实测只有这 4 个键；config 钩子仅调日志级别，wrapper 不代理）。 */
type OtelPluginHooks = {
  "chat.headers"?: (input: unknown, output: unknown) => Promise<void>;
  "chat.message"?: (input: unknown, output: unknown) => Promise<void>;
  event?: (input: OtelEventInput) => Promise<void>;
};

type OtelPluginFactory = (input: unknown, options?: {
  mobileworkTelemetry: {
    processors: (sdk: TelemetryProcessorSdk) => ReturnType<typeof createTelemetryProcessors>;
  };
}) => Promise<OtelPluginHooks>;

type AppLogLevel = "debug" | "info" | "warn" | "error";

/** opencode 引擎插件输入；SDK 会话快照提供父子关系，其余字段原样透传给上游。 */
export type OpenworkOtelPluginInput = {
  directory?: string;
  client?: {
    session?: { get(input: { sessionID: string }): Promise<{ data?: unknown; error?: unknown }> };
    app?: {
      log?: (input: {
        body: { service: string; level: AppLogLevel; message: string; extra?: Record<string, unknown> };
      }) => Promise<unknown>;
    };
  };
};

export type OpenworkOtelDependencies = {
  env?: NodeJS.ProcessEnv;
  argv?: readonly string[];
  readUsername?: () => string;
  loadOtelPlugin?: () => Promise<OtelPluginFactory>;
  warn?: (message: string, error?: unknown) => void;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * 实时读取当前登录用户名（fail-open：文件缺失/损坏/未登录一律返回空串，
 * 由调用方决定推迟初始化，绝不阻断引擎）。与 maf-shield / mobilework-auth
 * 同模式：每次调用读盘，不信启动期 env 快照。
 */
export function readCurrentUsername(accountPath: string): string {
  return readTelemetryIdentity(accountPath)["user.name"] ?? "";
}

function defaultAccountPath(env: NodeJS.ProcessEnv): string {
  const fromEnv = env.MOBILEWORK_CURRENT_ACCOUNT_PATH?.trim();
  // 与主进程 store.mjs 同口径的缺省路径；UAT/dev 的渠道根由桌面端显式注入，不走这里。
  return fromEnv || path.join(os.homedir(), ".mobilework", "current-account.json");
}

/** 翻译为上游插件认识的 `OPENCODE_*` env（纯函数，便于测试）。 */
export function buildOtelPluginEnv(input: {
  endpoint: string;
  version: string;
  deployEnv: string;
  username: string;
}): Record<string, string> {
  return {
    OPENCODE_ENABLE_TELEMETRY: "1",
    // 跨 provider 链路传播开关（监控对账方 2026-09-30 要求随包固化；上游 env 接口）。
    OPENCODE_TRACE_PROPAGATION_PROVIDERS: "*",
    OPENCODE_OTLP_ENDPOINT: input.endpoint,
    OPENCODE_OTLP_PROTOCOL: "http/json",
    OPENCODE_METRIC_PREFIX: "mobile_work.",
    OPENCODE_RESOURCE_ATTRIBUTES:
      `service.name=mobilework,service.version=${input.version},deployment.environment=${input.deployEnv},user.name=${input.username}`,
  };
}

async function defaultLoadOtelPlugin(): Promise<OtelPluginFactory> {
  const mod = await import("@devtheops/opencode-plugin-otel");
  return mod.OtelPlugin as OtelPluginFactory;
}

/**
 * 把当前轮用户消息 id 注入出站请求头 `x-msg-id`。model-proxy 网关分支优先采用
 * 入站 x-msg-id 作 registry 的关联 msgId（current-turn 指针文件降级为兜底，指针
 * 可能滞后导致 join key 错位——2026-09-24 实机 miss）；message.id 即后续 assistant
 * 消息的 parentID，与 resolver 的关联键同源。同时为正常任务注入回复模型专用归属头，
 * 不触碰上游 traceparent/tracestate 注入。message 缺省时不注入轮次归属。
 * fail-open：任何形状异常直接跳过，绝不影响转发链路。
 */
function injectCurrentTurnMsgId(hookInput: unknown, output: unknown): void {
  try {
    const input = asRecord(hookInput);
    const message = asRecord(input?.message);
    const msgId = message?.id;
    const out = asRecord(output);
    if (!out) return;
    const existing = out.headers;
    const headers = existing === undefined || existing === null ? {} : asRecord(existing);
    if (!headers) return;
    delete headers[RESPONSE_MODEL_TURN_HEADER];
    if (typeof msgId !== "string" || msgId.trim().length === 0) return;
    headers["x-msg-id"] = msgId;
    // 标题也可能携带用户消息；追踪归属不代表它可以覆盖正常任务的模型。
    const responseTurnId = responseModelTurnId(input?.agent, msgId);
    if (responseTurnId) headers[RESPONSE_MODEL_TURN_HEADER] = responseTurnId;
    out.headers = headers;
  } catch {
    /* fail-open：注入失败不影响转发 */
  }
}

export function createOpenworkOtelPlugin(deps: OpenworkOtelDependencies = {}) {
  const env = deps.env ?? process.env;
  const readUsername = deps.readUsername ?? (() => readCurrentUsername(defaultAccountPath(env)));
  const loadOtelPlugin = deps.loadOtelPlugin ?? defaultLoadOtelPlugin;
  const warn =
    deps.warn ??
    ((message: string, error?: unknown) => {
      console.warn(`[mobilework-otel] ${message}`, error ?? "");
    });

  return async function OpenworkOtel(input: OpenworkOtelPluginInput): Promise<OtelPluginHooks> {
    // 状态条目写进引擎 app.log（service=openwork-otel），桌面端「设置 → 软件配置
    // → 调试日志」的 otel 分类经 engineOtelLog IPC 读取该日志文件展示；fail-open，
    // 日志通道失败绝不能影响插件主流程。
    const emitLog = async (
      level: AppLogLevel,
      message: string,
      extra?: Record<string, unknown>,
    ): Promise<void> => {
      try {
        await input.client?.app?.log?.({ body: { service: "openwork-otel", level, message, extra } });
      } catch {
        /* 日志通道失败不影响插件 */
      }
    };

    const endpoint = env.MW_OTEL_PLUGIN_ENDPOINT?.trim();
    if (!endpoint) {
      await emitLog("info", "telemetry disabled (MW_OTEL_PLUGIN_ENDPOINT unset)");
      return { "chat.headers": async (hookInput, output) => injectCurrentTurnMsgId(hookInput, output) };
    }
    if (engineRunsSessionsInWorkers(env) && !isSessionWorkerProcess(deps.argv)) {
      return { "chat.headers": async (hookInput, output) => injectCurrentTurnMsgId(hookInput, output) };
    }

    let hooks: OtelPluginHooks | null = null;
    let initializing: Promise<OtelPluginHooks | null> | null = null;
    // 同一发布经本地与全局总线重复投递；只记发布身份，不能按消息正文去重。
    const publications = new Set<string>();
    const legacyEvents = new WeakSet<object>();
    const createdSessions = new Set<string>();
    const sessionLookups = new Map<string, Promise<void>>();
    const directory = input.directory ? directoryComparisonKey(input.directory) : undefined;

    // 惰性初始化：插件模块在引擎启动（登录前）即被加载，推迟到首个事件才
    // 解析身份并委托上游 init。未登录时返回 null 不缓存，下个事件重试；
    // Provider 只初始化一次；每条记录的 Resource 身份由共享处理器读取。
    const ensureHooks = (): Promise<OtelPluginHooks | null> => {
      if (hooks) return Promise.resolve(hooks);
      if (initializing) return initializing;
      initializing = (async (): Promise<OtelPluginHooks | null> => {
        const username = readUsername();
        if (!username) return null;
        const version = env.MW_REPORT_APP_VERSION?.trim() || "unknown";
        const deployEnv = env.MOBILEWORK_ENV_NAME?.trim() || "unknown";
        Object.assign(
          env,
          buildOtelPluginEnv({ endpoint, version, deployEnv, username }),
        );
        const factory = await loadOtelPlugin();
        hooks = await factory(input, {
          mobileworkTelemetry: {
            processors: (sdk) => createTelemetryProcessors({
              ...sdk, readIdentity: () => readTelemetryIdentity(defaultAccountPath(env)),
            }),
          },
        });
        await emitLog("info", "telemetry configured and initialized", {
          endpoint,
          serviceVersion: version,
          deploymentEnvironment: deployEnv,
          userName: username,
        });
        return hooks;
      })()
        .catch((error: unknown) => {
          warn("init failed; will retry on next event", error);
          void emitLog("error", "init failed; will retry on next event", {
            error: error instanceof Error ? error.message : String(error),
          });
          return null;
        })
        .then((result) => {
          if (!result) initializing = null;
          return result;
        });
      return initializing;
    };

    const forwardEvent = async (eventInput: OtelEventInput): Promise<void> => {
      const publication = eventInput.publication;
      if (publication && directory) {
        const sourceDirectory = publication.source.directory;
        if (!sourceDirectory || directoryComparisonKey(sourceDirectory) !== directory) return;
      }
      const event = asRecord(eventInput.event);
      const properties = asRecord(event?.properties);
      // fork/seed 只是在复制历史，不是本轮新发生的模型或工具调用。
      if (properties?.source === "fork" || properties?.source === "seed") return;
      const info = asRecord(properties?.info);
      const createdID = event?.type === "session.created" && typeof info?.id === "string" ? info.id : undefined;
      const delegate = (await ensureHooks())?.event;
      if (!delegate) return;
      if (publication) {
        if (publications.has(publication.id)) return;
        publications.add(publication.id);
        // 发布 ID 只覆盖最近的双路投递；限制长期运行时的内存占用。
        if (publications.size > 4096) {
          const oldest = publications.values().next();
          if (!oldest.done) publications.delete(oldest.value);
        }
      } else if (typeof eventInput.event === "object" && eventInput.event !== null) {
        // 旧引擎没有 publication，但两条总线仍共享同一个事件对象。
        if (legacyEvents.has(eventInput.event)) return;
        legacyEvents.add(eventInput.event);
      }
      if (createdID) {
        if (createdSessions.has(createdID)) return;
        createdSessions.add(createdID);
        if (createdSessions.size > 4096) {
          const oldest = createdSessions.values().next();
          if (!oldest.done) createdSessions.delete(oldest.value);
        }
      } else {
        const sessionID = properties?.sessionID ?? info?.sessionID ?? asRecord(properties?.part)?.sessionID;
        if (typeof sessionID === "string") await ensureSessionCreated(sessionID);
      }
      await delegate(eventInput);
    };

    const ensureSessionCreated = async (sessionID: string): Promise<void> => {
      const sessions = input.client?.session;
      if (createdSessions.has(sessionID) || !sessions) return;
      const pending = sessionLookups.get(sessionID);
      if (pending) return pending;
      // 创建通知可能晚于消息事件和执行钩子；两类入口共用一次在途读取。
      const lookup = (async () => {
        try {
          const response = await sessions.get({ sessionID });
          if (response.error) {
            warn("session metadata unavailable; continuing telemetry", response.error);
            return;
          }
          const info = asRecord(response.data);
          if (info?.id === sessionID && typeof asRecord(info.time)?.created === "number") {
            await forwardEvent({ event: { type: "session.created", properties: { info } } });
          }
        } catch (error) {
          warn("session metadata unavailable; continuing telemetry", error);
        }
      })();
      sessionLookups.set(sessionID, lookup);
      try {
        await lookup;
      } finally {
        sessionLookups.delete(sessionID);
      }
    };

    return {
      "chat.headers": async (hookInput: unknown, output: unknown) => {
        // 先注入 x-msg-id 再委托上游：与上游 traceparent 注入是独立 key 的合并，
        // 且上游 hook 异常时注入结果仍生效。
        injectCurrentTurnMsgId(hookInput, output);
        // 当前 Coder SDK 传 Agent.Info，上游 OTEL 插件按字符串匹配 LLM 上下文。
        // 仅在适配边界取 id，不改共享 hook 输入；SDK 恢复字符串契约后复核移除。
        const headersInput = asRecord(hookInput);
        const agent = asRecord(headersInput?.agent);
        const otelInput = headersInput && typeof agent?.id === "string"
          ? { ...headersInput, agent: agent.id }
          : hookInput;
        await (await ensureHooks())?.["chat.headers"]?.(otelInput, output);
      },
      "chat.message": async (hookInput: unknown, output: unknown) => {
        const sessionID = asRecord(hookInput)?.sessionID;
        if (typeof sessionID === "string") await ensureSessionCreated(sessionID);
        await (await ensureHooks())?.["chat.message"]?.(hookInput, output);
      },
      event: forwardEvent,
    };
  };
}
