/**
 * MobileWork 主进程出站 OTel 追踪（云犀 / OTA / MAF 三类请求的 span 出口）。
 *
 * 设计要点：
 * - **始终启用**：没有任何动态开关；一旦端点可用就上报。
 * - **惰性初始化**：首个需要追踪的出站请求才加载 SDK 并建 Provider；endpoint 为空时
 *   完全不加载，零开销。
 * - 只使用分散包（api / sdk-trace-base / exporter-trace-otlp-http / resources /
 *   core），不用 sdk-node；协议与引擎插件线一致走 OTLP http/json，
 *   `POST {endpoint}/v1/traces`。
 * - Resource 与引擎线同名（`service.name=mobilework`、版本、环境），另加
 *   `mobilework.process=main` 区分进程来源；共享处理器在 span 开始时读取身份，
 *   将 `user.name` 与手机号检索标识写入独立 Resource，支持登录与换号。
 * - fail-open：初始化/导出失败只记一条 warn，绝不影响登录、升级、送检。
 * - 退出前由 main.mjs 现有 before-quit dispose 链调 `shutdownOtel()` flush。
 *
 * env（`.env.uat` / `.env.prod`，dev 也读同一份；键用 MW_ 前缀，见
 * apps/desktop/AGENTS.md 的 parseDemoEnv 约束）：
 * - `MW_OTEL_EGRESS_ENDPOINT`  可选覆盖；缺省复用 `MW_OTEL_PLUGIN_ENDPOINT`，
 *   两者都为空则不上报（仅记一条 warn）
 * - `MW_OTEL_EGRESS_SAMPLE_RATIO`        默认比例（缺省 1）
 * - `MW_OTEL_EGRESS_<CLASS>_SAMPLE_RATIO` 按类覆盖：<CLASS> 与 span 的
 *   `mobilework.egress.class` 同名、大小写不敏感（新模块无需改代码即可降采样，
 *   如 `..._KNOWLEDGE_SAMPLE_RATIO`；缺省跟随默认比例）
 * - `MW_OTEL_EGRESS_DEBUG=1`   每条 span 打一行调试日志（本地联调）
 *
 * 信号：traces 之外还导出 **logs**（同一端点，`POST {endpoint}/v1/logs`）。
 * 关键业务事件经 `traced-fetch` 的 `scope.log()` 或 `emitEgressEvent()` 以 OTel
 * log record 发出；带 context 的日志自动带 `trace_id`/`span_id`，Loki 里可与
 * Tempo 互跳（主进程文件日志不上报，仍只落盘）。
 *
 * 本地用 ops 提供的 LGTM 镜像联调时，在 `.env.uat.local` 里设
 * `MW_OTEL_EGRESS_ENDPOINT=http://127.0.0.1:43180` 即可，不需要改入库文件。
 */
import { createTelemetryProcessors, readTelemetryIdentity } from "@openwork/types/telemetry-privacy";

import { loadDemoEnvFile } from "../demo-env.mjs";
import { readProductVersionSync } from "./build-info.mjs";

export const OTEL_EGRESS_ENDPOINT_ENV = "MW_OTEL_EGRESS_ENDPOINT";
/** 与引擎两个既有通道共用的采集端 base（见 .env.uat / .env.prod 注释）。 */
export const OTEL_EGRESS_FALLBACK_ENDPOINT_ENV = "MW_OTEL_PLUGIN_ENDPOINT";
export const EGRESS_CLASS_ATTR = "mobilework.egress.class";
export const EGRESS_OPERATION_ATTR = "mobilework.operation";

const SERVICE_NAME = "mobilework";
const TRACER_NAME = "mobilework.desktop";

/** 主进程权威的当前账号文件路径（main.mjs 启动时注入，避免从重定向后的 HOME 派生）。 */
let configuredCurrentAccountPath = "";
let runtimePromise = null;
let warnedOnce = false;

/** main.mjs 启动时注入 `desktopPaths.persistent.currentAccountJsonPath`。 */
/**
 * @param {{ currentAccountPath?: string }} [options]
 */
export function configureOtelRuntime({ currentAccountPath } = {}) {
  if (typeof currentAccountPath === "string" && currentAccountPath.trim()) {
    configuredCurrentAccountPath = currentAccountPath.trim();
  }
}

/** 合并 env 文件与进程 env（process.env 优先；与 buildChildEnv 同序）。 */
export function resolveEgressEnv(env = process.env) {
  return { ...loadDemoEnvFile(), ...env };
}

/** OTLP base：显式覆盖优先，否则复用引擎插件线同一采集端。 */
export function resolveEgressEndpoint(env) {
  const explicit = String(env?.[OTEL_EGRESS_ENDPOINT_ENV] ?? "").trim();
  if (explicit) return explicit.replace(/\/+$/, "");
  const fallback = String(env?.[OTEL_EGRESS_FALLBACK_ENDPOINT_ENV] ?? "").trim();
  return fallback ? fallback.replace(/\/+$/, "") : "";
}

function parseRatio(value, fallback) {
  const raw = String(value ?? "").trim();
  if (!raw) return fallback;
  const parsed = Number.parseFloat(raw);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) return fallback;
  return parsed;
}

/** 按类采样比例：MAF 与资产频次高，可单独降采样；其余用默认比例。 */
const SAMPLE_RATIO_ENV = "MW_OTEL_EGRESS_SAMPLE_RATIO";
const SAMPLE_RATIO_ENV_PREFIX = "MW_OTEL_EGRESS_";
const SAMPLE_RATIO_ENV_SUFFIX = "_SAMPLE_RATIO";
const EGRESS_CLASS_NAME_PATTERN = /^[a-z0-9_]+$/;

/**
 * 采样比例：`MW_OTEL_EGRESS_SAMPLE_RATIO` 为默认值；按类覆盖用
 * `MW_OTEL_EGRESS_<CLASS>_SAMPLE_RATIO`（<CLASS> 与 egressClass 同名、大小写不敏感）。
 * 非法/空值忽略并回落默认；新增模块无需改本函数。
 */
export function resolveEgressSampleRatios(env) {
  const fallback = parseRatio(env?.[SAMPLE_RATIO_ENV], 1);
  const ratios = { default: fallback };
  for (const [key, raw] of Object.entries(env ?? {})) {
    if (!key.startsWith(SAMPLE_RATIO_ENV_PREFIX) || !key.endsWith(SAMPLE_RATIO_ENV_SUFFIX)) continue;
    const className = key.slice(SAMPLE_RATIO_ENV_PREFIX.length, -SAMPLE_RATIO_ENV_SUFFIX.length).toLowerCase();
    if (!EGRESS_CLASS_NAME_PATTERN.test(className)) continue;
    const ratio = parseRatio(raw, Number.NaN);
    if (!Number.isNaN(ratio)) ratios[className] = ratio;
  }
  return ratios;
}

export function resolveEgressServiceVersion(env) {
  return String(env?.MW_REPORT_APP_VERSION ?? "").trim() || readProductVersionSync() || "";
}

/**
 * @param {Record<string, string | undefined>} env
 * @param {{ version?: string }} [options]
 */
export function buildEgressResourceAttributes(env, { version } = {}) {
  const attributes = {
    "service.name": SERVICE_NAME,
    "mobilework.process": "main",
  };
  const resolvedVersion = version ?? resolveEgressServiceVersion(env);
  if (resolvedVersion) attributes["service.version"] = resolvedVersion;
  const deploymentEnvironment = String(env?.MOBILEWORK_ENV_NAME ?? "").trim();
  if (deploymentEnvironment) attributes["deployment.environment"] = deploymentEnvironment;
  return attributes;
}

function defaultCurrentAccountPath(env) {
  return configuredCurrentAccountPath || String(env?.MOBILEWORK_CURRENT_ACCOUNT_PATH ?? "").trim();
}

/**
 * 按 `mobilework.egress.class` 选择采样比例的采样器。
 * 采样判定用 traceId 低位做稳定桶，同一 trace 内各 span 判定一致。
 */
function createEgressSampler({ SamplingDecision }, ratios) {
  const ratioFor = (attributes) => {
    const raw = attributes?.[EGRESS_CLASS_ATTR];
    const className = typeof raw === "string" ? raw.trim().toLowerCase() : "";
    if (className && Object.hasOwn(ratios, className)) return ratios[className];
    return ratios.default;
  };
  return {
    shouldSample(_context, traceId, _spanName, _spanKind, attributes) {
      const ratio = ratioFor(attributes);
      if (!(ratio > 0)) return { decision: SamplingDecision.NOT_RECORD };
      if (ratio >= 1) return { decision: SamplingDecision.RECORD_AND_SAMPLED };
      const bucket = Number.parseInt(String(traceId).slice(-8), 16) / 0x1_0000_0000;
      return {
        decision: bucket < ratio ? SamplingDecision.RECORD_AND_SAMPLED : SamplingDecision.NOT_RECORD,
      };
    },
    toString() {
      return "MobileworkEgressSampler";
    },
  };
}

function warn(message, error) {
  if (warnedOnce) return;
  warnedOnce = true;
  console.warn(`[otel-egress] ${message}`, error instanceof Error ? error.message : (error ?? ""));
}

function debugLog(enabled, message) {
  if (!enabled) return;
  console.log(`[otel-egress] ${message}`);
}

async function loadOtelSdk() {
  const [api, apiLogs, sdkTraceBase, sdkLogs, exporterHttp, exporterLogsHttp, resources, core] =
    await Promise.all([
      import("@opentelemetry/api"),
      import("@opentelemetry/api-logs"),
      import("@opentelemetry/sdk-trace-base"),
      import("@opentelemetry/sdk-logs"),
      import("@opentelemetry/exporter-trace-otlp-http"),
      import("@opentelemetry/exporter-logs-otlp-http"),
      import("@opentelemetry/resources"),
      import("@opentelemetry/core"),
    ]);
  return {
    api,
    apiLogs,
    ...sdkTraceBase,
    ...sdkLogs,
    ...exporterHttp,
    ...exporterLogsHttp,
    ...resources,
    ...core,
  };
}

/**
 * 确保主进程 OTel 已初始化（幂等；首次调用才加载 SDK）。
 * 测试可通过 options 注入 env / sdk / exporter / version。
 */
export function ensureOtel(options = {}) {
  if (!runtimePromise) runtimePromise = initOtel(options);
  return runtimePromise;
}

async function initOtel(options) {
  let debug = false;
  try {
    const env = options.env ?? resolveEgressEnv();
    debug = String(env?.MW_OTEL_EGRESS_DEBUG ?? "").trim() === "1";
    const endpoint = resolveEgressEndpoint(env);
    if (!endpoint) {
      warn(`missing endpoint (${OTEL_EGRESS_ENDPOINT_ENV} / ${OTEL_EGRESS_FALLBACK_ENDPOINT_ENV})`);
      return { active: false, reason: "no-endpoint", debug };
    }

    const sdk = options.sdk ?? (await loadOtelSdk());
    const resource = sdk.resourceFromAttributes(
      buildEgressResourceAttributes(env, { version: options.version }),
    );
    const privacy = createTelemetryProcessors({
      readIdentity: () => readTelemetryIdentity(defaultCurrentAccountPath(env)),
      resourceFromAttributes: sdk.resourceFromAttributes,
      getSpan: sdk.api.trace.getSpan,
    });
    const exporter = options.exporter ?? new sdk.OTLPTraceExporter({
      url: `${endpoint}/v1/traces`,
    });
    const spanProcessor = options.spanProcessor ?? new sdk.BatchSpanProcessor(exporter);
    const provider = new sdk.BasicTracerProvider({
      resource,
      sampler: createEgressSampler(sdk.api, resolveEgressSampleRatios(env)),
      spanProcessors: [privacy.spanProcessor(spanProcessor)],
    });
    sdk.api.trace.setGlobalTracerProvider(provider);
    sdk.api.propagation.setGlobalPropagator(
      new sdk.CompositePropagator({
        propagators: [new sdk.W3CTraceContextPropagator(), new sdk.W3CBaggagePropagator()],
      }),
    );
    // logs：同端点；关键业务事件带 span context 时可被 Loki 反查（trace_id）。
    // logs 初始化失败只降级为"仅 traces"，不能让整个遥测出口失效。
    let loggerProvider = null;
    let emitLog = () => {};
    try {
      const logExporter =
        options.logExporter ?? new sdk.OTLPLogExporter({
          url: `${endpoint}/v1/logs`,
        });
      loggerProvider = new sdk.LoggerProvider({
        resource,
        processors: [privacy.logProcessor(options.logProcessor ?? new sdk.BatchLogRecordProcessor(logExporter))],
      });
      sdk.apiLogs.logs.setGlobalLoggerProvider(loggerProvider);
      const logger = loggerProvider.getLogger(TRACER_NAME);
      emitLog = ({ body, attributes, context, severityNumber, severityText }) => {
        try {
          logger.emit({
            body,
            attributes,
            context,
            severityNumber: severityNumber ?? sdk.apiLogs.SeverityNumber.INFO,
            severityText: severityText ?? "INFO",
            timestamp: Date.now(),
          });
        } catch {
          /* fail-open：日志导出绝不影响业务 */
        }
      };
    } catch (error) {
      warn("logs exporter init failed, trace-only mode", error);
    }
    debugLog(
      debug,
      `initialized endpoint=${endpoint} env=${env?.MOBILEWORK_ENV_NAME ?? "?"} `
        + `version=${resolveEgressServiceVersion(env) || "(none)"}`,
    );
    return {
      active: true,
      api: sdk.api,
      apiLogs: sdk.apiLogs,
      provider,
      loggerProvider,
      tracer: provider.getTracer(TRACER_NAME),
      emitLog,
      env,
      debug,
    };
  } catch (error) {
    warn("init failed, egress tracing disabled", error);
    return { active: false, reason: "init-failed", debug };
  }
}

/**
 * 发一条带业务属性的 OTel log record（供无法拿到 span scope 的模块使用）。
 * 传入 `context`（含 span 的 api Context）时日志自动带 trace_id/span_id；
 * 未启用/未初始化时 no-op。
 *
 * @param {{
 *   body: string,
 *   attributes?: Record<string, unknown>,
 *   context?: import("@opentelemetry/api").Context,
 *   severityNumber?: number,
 *   severityText?: string,
 * }} event
 */
export async function emitEgressEvent({ body, attributes, context, severityNumber, severityText }) {
  try {
    const runtime = await ensureOtel();
    runtime.emitLog?.({ body, attributes, context, severityNumber, severityText });
  } catch {
    /* fail-open */
  }
}

/** 退出前 flush：挂 main.mjs 现有 before-quit dispose 链（不得放进 Promise.all）。 */
export async function shutdownOtel() {
  if (!runtimePromise) return;
  try {
    const runtime = await runtimePromise;
    if (runtime?.active && typeof runtime.provider?.shutdown === "function") {
      await runtime.provider.shutdown();
    }
    if (runtime?.active && typeof runtime.loggerProvider?.shutdown === "function") {
      await runtime.loggerProvider.shutdown();
    }
  } catch (error) {
    warn("shutdown flush failed", error);
  }
}

/** 仅测试用：清掉进程内单例与缓存。 */
export function __resetOtelForTest() {
  runtimePromise = null;
  configuredCurrentAccountPath = "";
  warnedOnce = false;
}
