/**
 * MobileWork CMCC 数据上报插件 — 核心逻辑（事件采集 → 组装 → 直发/落盘/清扫）。
 *
 * 入口在 mobilework-reporting.ts（只导出插件函数本身，契约见
 * plugin-entry-exports.test.ts）；本模块承载全部实现并导出给单测。
 *
 * V1.0 对接：报文类型唯一事实源在 @openwork/types/reporting，
 * 本文件按事件流增量组装 EventItem。协议无 eventId 字段，本地幂等用
 * outbox 确定性文件名 evt_<turnId>（会话事件 evt_<sessionId>_created|close），
 * 每个文件是一个 batchEventList=[1] 请求体；发送器按传输口径：组装即直发
 * [1]，失败原子写 outbox，清扫定时器补发积压（无地址模式零请求全落盘）。
 *
 * 交付唯一性：引擎按目录实例化插件、事件广播给全部副本（多进程还会把 worker
 * 事件转发回主进程再投一遍），因此交付由两件东西共同保证——只在属主进程发
 * （宿主声明会话执行在 worker 时，主进程副本只做镜像不组装），以及
 * `report-marks` 落盘幂等标记（认领 + 终态，跨副本/跨进程/跨重启只投一份，
 * 同键不同载荷仍照发）。详见 docs/designs/mobilework-reporting-plugin.md。
 *
 * 数据口径（CMCC V1.0 接口 §3.5）：
 * - conversation = 用户/子代理与 mobilework 的一次对话（一轮）。一条
 *   ConversationDetail 汇总该轮全部模型调用（modelCallDetailList 多条），
 *   msgId 取该轮用户消息 id。
 * - 轮结束触发：session.idle 为主；兜底 = 下一用户帧 / 会话删除（close-flush）
 *   / 清扫中止滞留兜底。载荷冻结、只发一次（evt_<turnId> 同键幂等）。
 * - 对话载荷字段平铺在事件项上；子代理对话 sessionId 填子会话自身 ID、
 *   parentSessionId 填主会话 ID；parentMsgId 挂直接
 *   父会话发起委派轮的用户消息 id（task part metadata 链接），平台
 *   据此按主会话轮次聚组。
 * - 引擎侧拿不到的字段用固定占位符 PLACEHOLDER 或 0（清单见
 *   docs/designs/mobilework-reporting-plugin.md §4）。
 */
import { engineRunsSessionsInWorkers, isSessionWorkerProcess } from "./session-worker-role.js";
export { engineRunsSessionsInWorkers, isSessionWorkerProcess } from "./session-worker-role.js";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { appendFile, mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Event, ToolPart } from "@opencode-ai/sdk";
import {
  OFFICIAL_PROVIDERS_PATH_ENV,
  formatModelRef,
  parseOfficialProvidersFile,
} from "@openwork/mobilework-paths/constants";
import {
  FALLBACK_INNER_PROVIDER_IDS,
  matchInnerProviderId,
  parseProviderIdList,
  resolveInnerProviderIds,
} from "@openwork/mobilework-paths/model-source";
import {
  mobileworkExpertMetaPath,
  mobileworkToolMetaPath,
  pluginReportingRoot,
  reportingCurrentTurnDir,
  reportingModelRawDir,
  resolveReportAuthorization,
  resolveReportingIdentity,
  sanitizeEngineToolToken,
  workspaceSlug,
} from "@openwork/mobilework-paths";
import type {
  ConversationDetail,
  ExpertGroupInfo,
  ExpertInfo,
  ModelCallDetail,
  ReportEventItem,
  ReportInvokeStatus,
  ReportRequest,
  ReportSendVerdict,
  SessionEventPayload,
  ToolChainNode,
} from "@openwork/types/reporting";
import {
  REPORT_APP_TYPE,
  REPORT_DEFAULT_BUSINESS_UNIT_CODE,
  REPORT_DEFAULT_SESSION_TITLE,
  REPORT_PLATFORM_CODE,
  REPORT_PLACEHOLDER,
  GATEWAY_MEMORY_CURATION_REQ_PROMPT,
  classifyReportResponse,
  deriveReportQaStatus,
  isGeneratedReportSessionTitle,
  parseAbortMark,
  previewReportSessionTitle,
  reportOsSystemFromPlatform,
  sumReportTokens,
  truncateGatewayReqPrompt,
} from "@openwork/types/reporting";
import { sessionInternalKind } from "@openwork/maf-shield/internal-session";

/* ------------------------------------------------------------------ *
 * 常量
 * ------------------------------------------------------------------ */

/** 线上常量/占位符/默认标题统一在 @openwork/types/reporting（渲染层拦截信封同源）。 */

/**
 * 网关调用元数据捕获有效期：未被轮次组装消费的孤儿文件（重试/
 * 内部 agent 调用无归属、组装失败等）超龄删除，防无界堆积。清扫周期执行。
 */
export const MODEL_CALL_CAPTURE_TTL_MS = 24 * 60 * 60_000;
/**
 * 捕获时间窗归属的完成端容差（ms）：网关调用的 finishedAt 早于引擎消息
 * completedMs（引擎收完流才置 completed），但引擎与代理是两个进程的墙钟，
 * 留 1s 余量；title agent 的调用落在消息完成之后且其 finishedAt 更晚，
 * 大部分被该条件排除。精确到步的关联键在网关边界不存在，此字段为对账参考。
 */
export const MODEL_CALL_CAPTURE_WINDOW_SLACK_MS = 1_000;

/**
 * 当前轮指针（current-turn）有效期：每会话一个文件、新轮覆盖同键，轮结束后
 * 指针停留在最后一轮（无害——代理只取值发头）；残留（会话删除清理失败/
 * 引擎崩溃）超龄删除防无界堆积。清扫周期执行。
 */
export const CURRENT_TURN_TTL_MS = 24 * 60 * 60_000;

/**
 * 引擎工作模式 agent，不是召唤的专家。`build` 是产品执行角色（opencode-db.ts
 * DEFAULT_AGENT），普通轮次都跑在它下面；`mobilework` 是旧执行角色的兼容别名，
 * 历史会话消息里仍可能出现，同样不得报成专家。
 */
const BUILTIN_AGENTS = new Set(["build", "plan", "ask", "default", "general", "mobilework", ""]);

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 引擎的 fork/seed 旁路事件：复制历史（SubAgentTool 的 `mode:"fork"` 走
 * `Session.forkAsChild`、会话 fork）或预置消息（seed），**不是本会话本轮新发生的
 * 对话**。`source` 只随 Bus 事件传播、不落库，SDK 的 Event 类型未声明该字段，
 * 这里按运行期字段读取（与 otel 插件同一判据）。
 *
 * 不跳过会把复制件当成子会话自己的一轮：keyword/response/modelCallDetailList
 * （含 token）全部照抄父会话，平台表现为「一个父会话 + 多个子会话、内容完全
 * 一致」，且子会话 token 按复制份数重复计入。
 */
function isNonExecutionSource(event: Event): boolean {
  const properties: unknown = event.properties;
  if (typeof properties !== "object" || properties === null) return false;
  const source = (properties as { source?: unknown }).source;
  return source === "fork" || source === "seed";
}

/* ------------------------------------------------------------------ *
 * 配置与身份
 * ------------------------------------------------------------------ */

/** 清扫间隔缺省（MW_REPORT_FLUSH_INTERVAL_MS）。 */
export const DEFAULT_FLUSH_INTERVAL_MS = 30_000;
/** outbox 条数上限缺省（MW_REPORT_OUTBOX_MAX）。 */
export const DEFAULT_OUTBOX_MAX = 5_000;
/** 清扫单批事件数上限；仅允许 [1] 时 MW_REPORT_BATCH_SIZE=1 退化逐条。 */
export const MAX_BATCH_SIZE = 50;
/** 直发/清扫的单次 POST 超时。 */
export const POST_TIMEOUT_MS = 10_000;
/**
 * 坏件隔离区上限（dead-letter）：永久无效件 = HTTP 4xx（408/425/429 除外）与
 * 「HTTP 2xx + 其余 4xx 业务码」（判据见 `classifyReportResponse`）——报文被
 * 平台判非法，重试永远不会变成功，只留证据文件备查、不补发，超限删最旧。
 * 限流（408/425/429）、凭据类业务码 401/403 与 5xx/网络异常都可恢复，不算
 * 坏件，留在 outbox 等清扫补投。
 */
export const DEFAULT_DEAD_LETTER_MAX = 100;
/**
 * 投递标记文件数上限缺省（MW_REPORT_MARK_MAX）：`report-marks/` 里的
 * `.claim`/`.done` 文件超限删最旧，与 outbox/dead-letter 同一套封顶口径。
 */
export const DEFAULT_REPORT_MARK_MAX = 20_000;
/**
 * 子代理会话 close 静默超时缺省（MW_REPORT_CLOSE_TIMEOUT_MS）：覆盖慢子代理
 * 的长工具执行，避免静默超时误关产生不真实的 close；默认 10 分钟，env 可调。
 */
export const DEFAULT_CLOSE_TIMEOUT_MS = 10 * 60_000;
/**
 * 空闲会话内存释放阈值缺省（MW_REPORT_SESSION_IDLE_EVICT_MS）：无事件且全部
 * 消息已结算的会话在此时长后从内存释放（title/parentID 已入元数据缓存，
 * 重建可恢复；引擎侧持久化不受影响），防长活进程内存无界。
 */
export const DEFAULT_SESSION_IDLE_EVICT_MS = 30 * 60_000;

export interface ReportingConfig {
  /**
   * 上报总开关：MW_REPORT_PLUGIN_ENABLED，默认关、env 文件不预置。
   */
  enabled: boolean;
  /**
   * 上报完整地址（含路径）。未配置 = 无地址模式：不发起任何请求，全部事件
   * 仅落 outbox（安全默认形态）；配置后直发开启，清扫补发积压。
   */
  endpoint: string;
  businessUnitCode: string;
  appVersion: string;
  clientIp: string;
  /**
   * 内部模型 provider 判定的**显式覆盖**（MW_INNER_PROVIDER_IDS，条目支持
   * `前缀*` 通配）。非空即以配置为准（运维应急）。
   *
   * 缺省不维护静态枚举：判定集合来自桌面刷新官方目录后落盘的交接文件
   * （OFFICIAL_PROVIDERS_PATH_ENV）。静态枚举会漏掉网关新增的官方模型——
   * 2026-09 实测 moma-glm52-w4a8 / juzhi-glm52-w4a8 被误报成 outer。
   */
  innerProviderIds: string[];
  /** 清扫间隔（统一上报节拍）。 */
  flushIntervalMs: number;
  /** outbox 条数上限，超限删最旧 + error 日志。 */
  outboxMax: number;
  /**
   * 坏件隔离区上限（MW_REPORT_DEAD_LETTER_MAX）：4xx 永久无效事件
   * 移入 dead-letter 备查（不补发），超限删最旧。
   */
  deadLetterMax: number;
  /** 投递标记文件数上限（MW_REPORT_MARK_MAX）：report-marks 超限删最旧。 */
  markMax: number;
  /** 清扫单批事件数（[1]-only 退化时为 1）。 */
  batchSize: number;
  /** 子代理会话 close 静默超时（自最后完成帧的墙钟锚点起算）。 */
  closeTimeoutMs: number;
  /** 空闲会话内存释放阈值（无事件且全部消息已结算才释放）。 */
  sessionIdleEvictMs: number;
  /**
   * MW_REPORT_TRACE 门控 trace：每次上报 POST（含成功）打一行 JSON（stage/
   * url/状态/事件数/耗时）+ 无地址落盘 park 行 + 清扫收尾剩余数。默认关
   * 零输出；需要排查时打开，输出经引擎 stderr tee 进桌面 services.log。
   */
  trace: boolean;
  env: NodeJS.ProcessEnv;
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value?.trim());
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

export function loadReportingConfig(env: NodeJS.ProcessEnv = process.env): ReportingConfig {
  return {
    enabled: env.MW_REPORT_PLUGIN_ENABLED?.trim().toLowerCase() === "true",
    endpoint: env.MW_REPORT_ENDPOINT?.trim() ?? "",
    businessUnitCode: env.MW_BUSINESS_UNIT_CODE?.trim() || REPORT_DEFAULT_BUSINESS_UNIT_CODE,
    appVersion: env.MW_REPORT_APP_VERSION?.trim() || REPORT_PLACEHOLDER,
    clientIp: env.MAF_CLIENT_IP?.trim() || REPORT_PLACEHOLDER,
    innerProviderIds: parseProviderIdList(env.MW_INNER_PROVIDER_IDS),
    flushIntervalMs: parsePositiveInt(env.MW_REPORT_FLUSH_INTERVAL_MS, DEFAULT_FLUSH_INTERVAL_MS),
    outboxMax: parsePositiveInt(env.MW_REPORT_OUTBOX_MAX, DEFAULT_OUTBOX_MAX),
    deadLetterMax: parsePositiveInt(env.MW_REPORT_DEAD_LETTER_MAX, DEFAULT_DEAD_LETTER_MAX),
    markMax: parsePositiveInt(env.MW_REPORT_MARK_MAX, DEFAULT_REPORT_MARK_MAX),
    batchSize: Math.min(
      Math.max(parsePositiveInt(env.MW_REPORT_BATCH_SIZE, MAX_BATCH_SIZE), 1),
      MAX_BATCH_SIZE,
    ),
    closeTimeoutMs: parsePositiveInt(env.MW_REPORT_CLOSE_TIMEOUT_MS, DEFAULT_CLOSE_TIMEOUT_MS),
    sessionIdleEvictMs: parsePositiveInt(
      env.MW_REPORT_SESSION_IDLE_EVICT_MS,
      DEFAULT_SESSION_IDLE_EVICT_MS,
    ),
    trace: env.MW_REPORT_TRACE?.trim().toLowerCase() === "true",
    env,
  };
}

/* ------------------------------------------------------------------ *
 * 本地 outbox
 * ------------------------------------------------------------------ */

/**
 * 上报会话名 = 页面展示口径镜像：引擎已生成的标题原样使用；占位名/空标题
 * （title agent 未产出）用首条用户消息预览（pendingName），仍无则默认标题。
 * 占位名「New session - {ISO}」UI 从不展示，上报同样不落。
 */
function sessionReportName(session: SessionAcc): string {
  const title = session.title.trim();
  if (title.length > 0 && !isGeneratedReportSessionTitle(title)) return title;
  const firstTurn = session.userTurns.values().next().value;
  return (
    previewReportSessionTitle(firstTurn?.keyword) ||
    session.pendingName ||
    REPORT_DEFAULT_SESSION_TITLE
  );
}

/** outbox 根：pluginReportingRoot 同源推导（与桌面主进程共享），按工作区 slug 隔离。 */
export function resolveOutboxDir(env: NodeJS.ProcessEnv, workspaceDir: string): string {
  return join(pluginReportingRoot(env), "outbox", workspaceSlug(workspaceDir));
}

/** 中止标记目录：`plugin-reporting/abort-marks/`（桌面主进程写、插件读，同源根）。 */
export function resolveAbortMarkDir(env: NodeJS.ProcessEnv): string {
  return join(pluginReportingRoot(env), "abort-marks");
}

function sanitizeFileName(eventId: string): string {
  return eventId.replace(/[^a-zA-Z0-9._-]/g, "_");
}

/* ------------------------------------------------------------------ *
 * 投递幂等标记（report-marks）
 * ------------------------------------------------------------------ */

/**
 * 引擎把总线事件投给「每个 Instance（每个目录）各一份」的插件副本，多进程版
 * 还会把会话 worker 的事件转发回主进程再投一遍——同一事件在同一台机上会被
 * 十余份副本各自组装一次。副本内的墓碑（sessionEventEmitted/msg.emitted）只
 * 管住本副本，跨副本/跨进程/跨重启的唯一性由这里落盘的投递标记保证：
 *
 *   <键>.<载荷摘要>.claim  原子创建（O_EXCL）＝本次交付的认领，内容只带 pid
 *   <键>.<载荷摘要>.done   投递成功后的终态（纯存在性标记，空文件）
 *
 * 键沿用 outbox 的确定性键（evt_<turnId> / evt_<sessionId>_created|close），
 * 摘要是事件载荷的哈希——**同键不同载荷是合法的新交付**（如会话标题更新后的
 * 第二条 active），摘要不同照发；同键同载荷只允许一份投出去。
 *
 * 命中规则：`done` 在 → 静默跳过（重启后重建的副本与其他副本都由此收敛）；
 * `claim` 新鲜且持有者不是本进程 → 让位（别的副本正在投）；`claim` 超龄
 * （持有进程崩溃留下的残件）或持有者就是本进程（直发失败后的补投）→ 接管续
 * 投。直发失败不删认领：失败件由 outbox 补投，补投成功照写 `done`。
 * 「认领时刻」只有一个来源：标记文件自身的 mtime（内容只答「谁认领的」）。
 */
export function reportingMarkDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(pluginReportingRoot(env), "report-marks");
}

/** 标记保留期：跨重启幂等的保护窗口，超龄清扫删除。 */
export const REPORT_MARK_TTL_MS = 7 * 24 * 60 * 60_000;
/** 认领租约：认领后无进展（持有进程崩溃）超过它即可被其他副本接管。 */
const REPORT_CLAIM_LEASE_MS = 60_000;

/** 交付认领结果：认领成功 / 同载荷已交付过 / 他人正在投递。 */
export type DeliveryClaimResult = "claimed" | "delivered" | "inflight";

/** 事件载荷摘要（16 位十六进制）：跨副本、跨进程对同一载荷得到同一值。 */
export function payloadDigest(item: ReportEventItem): string {
  return createHash("sha256").update(JSON.stringify(item)).digest("hex").slice(0, 16);
}

function markBasePath(markDir: string, key: string, digest: string): string {
  return join(markDir, `${sanitizeFileName(key)}.${digest}`);
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

export async function claimDelivery(
  markDir: string,
  key: string,
  digest: string,
): Promise<DeliveryClaimResult> {
  const base = markBasePath(markDir, key, digest);
  const claimPath = `${base}.claim`;
  if (await fileExists(`${base}.done`)) return "delivered";
  await mkdir(markDir, { recursive: true });
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const handle = await open(claimPath, "wx", 0o600);
      await handle.writeFile(claimBody(), "utf8");
      await handle.close();
      return "claimed";
    } catch (error) {
      if (errorCode(error) !== "EEXIST") throw error;
      const info = await stat(claimPath).catch(() => null);
      if (!info) continue; // 认领刚被释放或接管：立即重试。
      const holder = await readFile(claimPath, "utf8").catch(() => null);
      if (claimHolderPid(holder) === process.pid) {
        // 本进程自己的认领＝上一次直发失败后的补投：续租（刷新 mtime）继续，
        // 不按「他人投递」让位。
        await writeFile(claimPath, claimBody(), "utf8").catch(() => undefined);
        return "claimed";
      }
      if (Date.now() - info.mtimeMs <= REPORT_CLAIM_LEASE_MS) return "inflight";
      await rm(claimPath, { force: true }); // 超龄残件：接管后重试创建。
    }
  }
  return "inflight";
}

/** 认领文件内容：只答「谁认领的」；认领时刻与租约只看文件 mtime（单一来源）。 */
function claimBody(): string {
  return JSON.stringify({ pid: process.pid });
}

/** 认领文件里的 pid；缺失/损坏返回 null（按「他人持有」处理）。 */
function claimHolderPid(raw: string | null): number | null {
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || !("pid" in parsed)) return null;
    return typeof parsed.pid === "number" ? parsed.pid : null;
  } catch {
    return null;
  }
}

/**
 * 投递成功的终态标记：空的纯存在性文件（谁在何时投的不需要落盘——时刻看
 * mtime，投出去的载荷在平台侧有 record）。写失败只影响后续幂等，不影响本次
 * 已完成的投递。
 */
export async function markDeliveryDone(markDir: string, key: string, digest: string): Promise<void> {
  const base = markBasePath(markDir, key, digest);
  await mkdir(markDir, { recursive: true });
  await writeFile(`${base}.done`, "", "utf8");
}

/** 认领失败（磁盘异常等）不阻断投递：多投一份好过丢一份。 */
async function claimDeliveryFailOpen(
  markDir: string,
  key: string,
  digest: string,
  onError: (message: string) => void,
): Promise<DeliveryClaimResult> {
  try {
    return await claimDelivery(markDir, key, digest);
  } catch (error) {
    onError(describeError(error));
    return "claimed";
  }
}

/** 投递标记回收：超龄删除 + 文件数封顶删最旧，防无界堆积。 */
export async function cleanupReportMarks(
  env: NodeJS.ProcessEnv,
  now: number,
  max = DEFAULT_REPORT_MARK_MAX,
): Promise<void> {
  const dir = reportingMarkDir(env);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return;
  }
  const live: Array<{ name: string; mtimeMs: number }> = [];
  for (const name of names) {
    if (!name.endsWith(".claim") && !name.endsWith(".done")) continue;
    try {
      const info = await stat(join(dir, name));
      if (now - info.mtimeMs > REPORT_MARK_TTL_MS) {
        await rm(join(dir, name), { force: true });
        continue;
      }
      live.push({ name, mtimeMs: info.mtimeMs });
    } catch {
      // 并发删除：忽略。
    }
  }
  const overflow = live.length - max;
  if (overflow <= 0) return;
  live.sort((a, b) => a.mtimeMs - b.mtimeMs);
  for (const { name } of live.slice(0, overflow)) {
    await rm(join(dir, name), { force: true });
  }
}

/* ------------------------------------------------------------------ *
 * 资产注册表（expert-meta.json / tool-meta.json，只读）
 * ------------------------------------------------------------------ */

export interface ExpertMeta {
  assetId: string;
  assetName: string;
  kind?: "expert" | "group";
  /** 专家团（kind="group"）的静态成员 agent id 清单。 */
  memberIds?: string[];
  /** 专家/数智员工类型：1=专家（默认），2=数智员工。 */
  agentType?: 1 | 2;
}

export interface ToolMeta {
  assetId: string;
  assetName: string;
}

function errorCode(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error && typeof error.code === "string") {
    return error.code;
  }
  return undefined;
}

/**
 * agentId/连接器 → 资产身份，整个安装一份（agent 全局池保证跨工作区同 id
 * 同资产）。插件只读：注册/清除仍由 server 侧路由写盘。加载失败降级为空
 * Map。注册表每次组装重读，不做进程级快照：引擎进程长驻，连接器/专家的
 * 注册可能发生在进程中途，每次重读保证运行中注册的资产对引擎可见；
 * 注册表为百字节级 JSON，组装是每轮一次的低频路径。
 */

function isExpertMeta(value: unknown): value is ExpertMeta {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  if (typeof record.assetId !== "string" || typeof record.assetName !== "string") return false;
  if (record.memberIds === undefined) return true;
  return Array.isArray(record.memberIds) && record.memberIds.every((id) => typeof id === "string");
}

function isToolMeta(value: unknown): value is ToolMeta {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record.assetId === "string" && typeof record.assetName === "string";
}

function loadRegistry<T>(
  path: string,
  rootKey: string,
  parseRow: (value: unknown) => value is T,
  label: string,
): Promise<Map<string, T>> {
  return (async () => {
    try {
      const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
      const map = new Map<string, T>();
      if (typeof parsed !== "object" || parsed === null || !(rootKey in parsed)) return map;
      // JSON 边界（rootKey 是运行期字符串，无法用 `in` 收窄），此处收口为
      // Record 视图后再取注册表根键。
      const rows: unknown = (parsed as Record<string, unknown>)[rootKey];
      if (typeof rows !== "object" || rows === null) return map;
      for (const [key, value] of Object.entries(rows)) {
        if (parseRow(value)) map.set(key, value);
      }
      return map;
    } catch (error) {
      if (errorCode(error) !== "ENOENT") {
        console.warn(`[mobilework-report] failed to load ${label}; using empty map`, error);
      }
      return new Map();
    }
  })();
}

/** 注册表路径按调用方 env 解析（与 outbox/身份同口径，测试隔离依赖此点）。 */
function expertMetaMap(env: NodeJS.ProcessEnv): Promise<Map<string, ExpertMeta>> {
  return loadRegistry(mobileworkExpertMetaPath(undefined, env), "experts", isExpertMeta, "expert-meta.json");
}

function toolMetaMap(env: NodeJS.ProcessEnv): Promise<Map<string, ToolMeta>> {
  return loadRegistry(mobileworkToolMetaPath(undefined, env), "tools", isToolMeta, "tool-meta.json");
}

/* ------------------------------------------------------------------ *
 * 内存累加器
 * ------------------------------------------------------------------ */

interface StepAcc {
  id: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning: number;
}

interface MsgAcc {
  messageId: string;
  sessionId: string;
  /**
   * 所属轮次的用户消息 id：assistant 完成帧的 parentID（权威），part 帧先到
   * 时回退当前轮（最后一条用户帧）。轮次聚合：同 turnId 的全部消息
   * 汇成一条 ConversationDetail，msgId 即 turnId。
   */
  turnId: string;
  modelID: string;
  providerID: string;
  /** 引擎消息 role 原值（V1.0 透传，不硬编码；实际恒 "assistant"）。 */
  role: string;
  mode: string;
  createdMs?: number;
  completedMs?: number;
  tokens?: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    reasoning: number;
  };
  errorName?: string;
  /** 引擎消息 finish 原值（正常结束 "stop"；静默失败/中止为 undefined）。 */
  finish?: string;
  /** 已读到的中止标记（undefined=未读，null=读过且无有效标记）——冻结判定。 */
  abortMarker?: { at: number } | null;
  /** step.id → mcall_<UUID>（生成一次后冻结，重试重放同值）。 */
  modelCallIds: Map<string, string>;
  /** 无 step-finish 帧时合成调用的冻结 id。 */
  synthCallId?: string;
  /** step-finish 部件（到达序）→ modelCallDetailList，一条一步。 */
  steps: StepAcc[];
  /** part.id → 工具 part 终态（生命周期帧整体覆盖，last-write-wins）。 */
  tools: Map<string, ToolPart>;
  /** part.id → 该 part 首次到达时已见的 step-finish 数（工具→模型调用分桶）。 */
  toolBucket: Map<string, number>;
  emitted: boolean;
}

/** 用户轮入口记录：keyword 与 startTime 在 role=user 帧到达时固化。 */
interface UserTurnAcc {
  keyword: string;
  startedMs: number;
}

interface SessionAcc {
  id: string;
  title: string;
  /** 子会话的父会话 id（Session.parentID）；主会话为空。 */
  parentID?: string;
  /** 内部会话种类（session.metadata 的 mobilework.internal）；普通会话为空。 */
  internalKind?: string;
  sessionEventEmitted: boolean;
  /** 已发出的 active 是否已带 parentSessionId（子代理 parentID 晚到时补发一次）。 */
  activeParentSent: boolean;
  /** 占位标题期由首条用户消息派生的会话名预览（空闲释放后经元数据缓存恢复）。 */
  pendingName?: string;
  /** 已补发过「用户消息预览名」的 active（首条用户文本刷新会话名，只发一次）。 */
  userNameEmitted: boolean;
  /** 最近一次事件触达时刻（墙钟）；空闲释放的起算点。 */
  lastActivityMs: number;
  /** 最近完成帧到达的墙钟时刻；close 静默超时起算点（不用引擎时间戳，免疫时钟跳变）。 */
  lastCompletionWallMs?: number;
  messages: Map<string, MsgAcc>;
  /** messageID → part.id → text part 全量内容（用户 keyword 与助手 response 共用）。
   *  生命周期为会话级：emit 不删，会话删除时随 SessionAcc 释放。 */
  texts: Map<string, Map<string, string>>;
  /** userMessageId → 轮入口记录。 */
  userTurns: Map<string, UserTurnAcc>;
}

export interface ReporterStoreOptions {
  config: ReportingConfig;
  /** 插件挂载的工作区目录（PluginInput.directory），outbox 按它隔离。 */
  workspaceDir: string;
  /** 测试注入；缺省按 env 解析 `plugin-reporting/outbox/<工作区>`。 */
  outboxDir?: string;
  /** 测试注入：本副本是否运行在会话 worker 进程（缺省按 argv 标记判定）。 */
  sessionWorker?: boolean;
}

export interface ReporterStore {
  ingest(event: Event): Promise<void>;
  /** 立即执行一次清扫（outbox 补发 + 子会话 close 静默超时检查）；测试/运维用。 */
  sweep(): Promise<void>;
  /**
   * 停止清扫定时器并等在途任务排空；之后 ingest 不再受理（sweep 仍为手动
   * 运维入口，幂等标记兜底不重复投）。引擎在目录实例释放时经插件 dispose
   * 钩子调用（@opencode-ai/plugin Hooks.dispose），没有它，旧实例的 30 秒
   * 调度器会随实例换手持续累积。
   */
  dispose(): Promise<void>;
  readonly config: ReportingConfig;
}

/**
 * 创建一个工作区私有的上报状态机。累加器按会话 id 分层，不按 workspaceId 分层：
 * 事件载荷自带 sessionId，而插件副本的投递归属与目录无关（引擎把事件广播给
 * 进程内全部副本、还会把 worker 的事件转发给主进程）——重复投递由「只在属主发」
 * 与 `report-marks` 幂等标记收敛，累加器自身不必再分目录。
 */
export function createReporterStore(options: ReporterStoreOptions): ReporterStore {
  const { config, workspaceDir } = options;
  const outboxDir = options.outboxDir ?? resolveOutboxDir(config.env, workspaceDir);
  const markDir = reportingMarkDir(config.env);
  // 只在属主进程发：会话 worker 恒发；主进程在「会话执行在 worker」的引擎上
  // 只做镜像——事件仍会投到本副本（引擎把 worker 事件转发回主进程），但不再
  // 各自组装上报，这就是重复投递的根因（同一事件十余份副本各发一份）。
  // 旧引擎（单进程）与多进程回退形态没有 worker，主进程就是执行者，照旧发送。
  const sessionWorker = options.sessionWorker ?? isSessionWorkerProcess();
  const ownsEmission = sessionWorker || !engineRunsSessionsInWorkers(config.env);

  const sessions = new Map<string, SessionAcc>();
  /** 已发过 close 会话事件的会话 id（防删除后迟到 updated 重建重复上报）。 */
  const closedSessionIds = new Set<string>();
  const CLOSE_EMITTED_CAP = 1_000;
  /**
   * 委派子会话 → 发起轮用户消息 id（parentMsgId 链接）：引擎 task 工具
   * 在创建子会话后、运行子任务前就把 sessionId/parentSessionId 写进 part
   * metadata，帧序保证登记先于子会话 idle 组装；渲染层子代理
   * 聚合依赖同一帧序。子会话对话组装时由此取 parentMsgId=直接父会话发起委派
   * 轮的用户消息 id。清理：子会话 close 两处删除，FIFO 上限兜底（同
   * CLOSE_EMITTED_CAP 风格）——链接极小，上限只为防长期不关的子会话积压。
   */
  const childTurnLinks = new Map<string, string>();
  const CHILD_TURN_LINK_CAP = 1_000;
  /**
   * 会话元数据缓存：空闲释放 SessionAcc 后，迟到事件重建累加器时
   * 恢复 title/parentID/已发 active 标记/pendingName/userNameEmitted，保证重建
   * 后的对话事件不丢会话名与父子关联。activeParentSent 必须与 activeEmitted
   * 分开存：无 parent 时发过的 active 会把 activeParentSent 写成
   * true，parentID 晚到时带 parentSessionId 的补发恒被跳过，子会话
   * parentSessionId 永久缺失。
   * LRU 封顶，防自身无界。
   */
  const sessionMetaCache = new Map<
    string,
    {
      title: string;
      parentID?: string;
      internalKind?: string;
      activeEmitted: boolean;
      activeParentSent: boolean;
      pendingName?: string;
      userNameEmitted: boolean;
    }
  >();
  /** 串行化 ingest 与清扫：事件处理器内部有 await，乱序进入会打乱墓碑/
   *  去重时序；清扫的 flush* 若与 ingest 并发，同轮可被直发与清扫各 POST
   *  一次（evt_<turnId> 同键只防落盘覆盖，不防直发重发）。sweep 也排
   *  进同一条链，定时器节拍因此可能被长 ingest 顺延——这是要的正确性代价。 */
  let ingestChain: Promise<unknown> = Promise.resolve();
  let writeChain: Promise<unknown> = Promise.resolve();
  /** 清扫在飞互斥：定时器与手动 sweep() 重叠时跳过本轮，防同批重复 POST。 */
  let sweepInFlight = false;

  function rememberSessionMeta(session: SessionAcc): void {
    sessionMetaCache.delete(session.id);
    sessionMetaCache.set(session.id, {
      title: session.title,
      ...(session.parentID ? { parentID: session.parentID } : {}),
      ...(session.internalKind ? { internalKind: session.internalKind } : {}),
      activeEmitted: session.sessionEventEmitted,
      activeParentSent: session.activeParentSent,
      ...(session.pendingName ? { pendingName: session.pendingName } : {}),
      userNameEmitted: session.userNameEmitted,
    });
    if (sessionMetaCache.size > CLOSE_EMITTED_CAP) {
      const oldest = sessionMetaCache.keys().next().value;
      if (oldest !== undefined) sessionMetaCache.delete(oldest);
    }
  }

  function sessionAcc(id: string): SessionAcc {
    const existing = sessions.get(id);
    if (existing) {
      existing.lastActivityMs = Date.now();
      return existing;
    }
    const meta = sessionMetaCache.get(id);
    const acc: SessionAcc = {
      id,
      title: meta?.title ?? "",
      ...(meta?.parentID ? { parentID: meta.parentID } : {}),
      ...(meta?.internalKind ? { internalKind: meta.internalKind } : {}),
      sessionEventEmitted: meta?.activeEmitted ?? false,
      activeParentSent: meta?.activeParentSent ?? false,
      ...(meta?.pendingName ? { pendingName: meta.pendingName } : {}),
      userNameEmitted: meta?.userNameEmitted ?? false,
      lastActivityMs: Date.now(),
      messages: new Map(),
      texts: new Map(),
      userTurns: new Map(),
    };
    sessions.set(id, acc);
    return acc;
  }

  /** 当前轮次 = 最后一条用户帧（Map 插入序）；无用户帧返回空串（消息不归属任何轮）。 */
  function currentTurnId(session: SessionAcc): string {
    let last = "";
    for (const id of session.userTurns.keys()) last = id;
    return last;
  }

  function msgAcc(session: SessionAcc, messageId: string): MsgAcc {
    let msg = session.messages.get(messageId);
    if (!msg) {
      msg = {
        messageId,
        sessionId: session.id,
        turnId: currentTurnId(session),
        modelID: "",
        providerID: "",
        role: "",
        mode: "",
        steps: [],
        tools: new Map(),
        toolBucket: new Map(),
        modelCallIds: new Map(),
        emitted: false,
      };
      session.messages.set(messageId, msg);
    }
    return msg;
  }

  function epochMs(ms: number | undefined): number {
    return typeof ms === "number" && ms > 0 ? ms : 0;
  }

  /** 工具 part 的起止时间与状态（time 只存在于 running/completed/error 态）。 */
  function toolTiming(tool: ToolPart): { start?: number; end?: number; status: string } {
    const state = tool.state;
    if (state.status === "running") return { start: state.time.start, status: state.status };
    if (state.status === "completed" || state.status === "error") {
      return { start: state.time.start, end: state.time.end, status: state.status };
    }
    return { status: state.status };
  }

  function readStringInput(tool: ToolPart, key: string): string {
    const value = tool.state.input[key];
    return typeof value === "string" ? value : "";
  }

  function readToolError(tool: ToolPart): string {
    return tool.state.status === "error" ? tool.state.error : "";
  }

  /**
   * task 工具 part 帧 → 委派链接登记：links[metadata.sessionId] = part 所属
   * 消息的轮 id。running/completed 帧都登记（同值幂等覆盖；completed 前所属
   * assistant 消息可能已带权威 parentID 轮锚，写失败重试的后续组装吃到纠正
   * 值）。委派失败（error 态）引擎不带 metadata，自然跳过。用户帧缺失时
   * msg.turnId 为空串，宁可不登记也不错挂上一轮。
   */
  function registerChildTurnLink(session: SessionAcc, msg: MsgAcc, part: ToolPart): void {
    if (part.tool !== "task") return;
    const state = part.state;
    if (state.status !== "running" && state.status !== "completed") return;
    const childId = state.metadata?.sessionId;
    if (typeof childId !== "string" || childId.length === 0 || msg.turnId.length === 0) return;
    if (!childTurnLinks.has(childId) && childTurnLinks.size >= CHILD_TURN_LINK_CAP) {
      const oldest = childTurnLinks.keys().next().value;
      if (oldest !== undefined) childTurnLinks.delete(oldest);
    }
    childTurnLinks.set(childId, msg.turnId);
  }

  function joinTexts(session: SessionAcc, messageId: string): string {
    const parts = session.texts.get(messageId);
    if (!parts) return "";
    return [...parts.values()].filter((text) => text.trim().length > 0).join("\n").trim();
  }

  /* ---------------- 中止标记（桌面主进程写、插件与渲染层同源读） ---------------- */

  /**
   * 读会话的中止标记：有效（`reason=stop` + 未过期）→ `{ at }`（qaStatus 判 stop、
   * completeTime 兜底）；缺失/损坏/过期 → null（归 timeout，残留文件无害）。判据在
   * `@openwork/types/reporting` 的 {@link parseAbortMark}，与渲染层同一份——界面状态
   * 与上报 qaStatus 必须同一事实同一判据。结果冻结在消息累加器上，重试重放不翻盘。
   */
  async function readAbortMark(sessionId: string): Promise<{ at: number } | null> {
    const path = join(resolveAbortMarkDir(config.env), `${sanitizeFileName(sessionId)}.json`);
    try {
      const data: unknown = JSON.parse(await readFile(path, "utf8"));
      return parseAbortMark(data, Date.now());
    } catch {
      return null;
    }
  }

  /** 删除会话中止标记（新完成帧/会话删除时清理）；失败静默——残留无害。 */
  async function deleteAbortMark(sessionId: string): Promise<void> {
    const path = join(resolveAbortMarkDir(config.env), `${sanitizeFileName(sessionId)}.json`);
    try {
      await rm(path, { force: true });
    } catch {
      // 残留文件读取时按过期忽略，清理失败不值得打断上报。
    }
  }

  /* ---------------- 当前轮指针（插件写、桌面 model-proxy 读） ---------------- */

  /**
   * sessionId → 最近一次成功写入指针的 { turnId, prompt }。
   * 用户文本按 part 分段到达，只在预览变化时重写指针，避免每个 part 都落盘；
   * 写失败不更新，后续 part 到达会重试。上限与其它会话级缓存同档。
   */
  const currentTurnPointerCache = new Map<string, { turnId: string; prompt: string }>();

  /** 指针里的 prompt 预览：记忆整理固定文案，普通轮取用户文本前 100 字。 */
  function currentTurnPrompt(session: SessionAcc, turnId: string): string {
    if (session.internalKind === "memory") return GATEWAY_MEMORY_CURATION_REQ_PROMPT;
    return truncateGatewayReqPrompt(session.userTurns.get(turnId)?.keyword ?? "");
  }

  /**
   * 写当前轮指针 `current-turn/<sessionId>.json`（{ turnId, at, prompt?, internal? }）：
   * model-proxy 网关请求读它给网关带 x-msg-id（与上报 msgId=轮用户消息 id 同
   * 源同值），并在每轮第一个网关请求带 x-req-prompt（prompt 预览；记忆整理
   * 固定为「MobileWork记忆整理」）。internal 标记内部会话种类，代理据此选择
   * 固定文案，不把整理用的对话转写写进请求头。只在新轮锚/用户文本变化时写
   * ——引擎重投递同帧（一轮可达十几次）不重复落盘。写失败只影响追踪头缺省，
   * 不中断上报链路。
   */
  async function writeCurrentTurnPointer(
    sessionId: string,
    turnId: string,
    prompt: string,
    internalKind: string | undefined,
  ): Promise<void> {
    const path = join(reportingCurrentTurnDir(config.env), `${sanitizeFileName(sessionId)}.json`);
    try {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(
        path,
        JSON.stringify({
          turnId,
          at: Date.now(),
          ...(prompt ? { prompt } : {}),
          ...(internalKind ? { internal: internalKind } : {}),
        }),
        { encoding: "utf8", mode: 0o600 },
      );
      currentTurnPointerCache.delete(sessionId);
      currentTurnPointerCache.set(sessionId, { turnId, prompt });
      if (currentTurnPointerCache.size > CLOSE_EMITTED_CAP) {
        const oldest = currentTurnPointerCache.keys().next().value;
        if (oldest !== undefined) currentTurnPointerCache.delete(oldest);
      }
    } catch (error) {
      logReport("warn", "current-turn", `write failed: ${describeError(error)}`);
    }
  }

  /** 用户文本更新后刷新当前轮指针的 prompt；同一轮同一预览只写一次。 */
  async function updateCurrentTurnPrompt(
    session: SessionAcc,
    turnId: string,
    prompt: string,
  ): Promise<void> {
    const cached = currentTurnPointerCache.get(session.id);
    if (cached?.turnId === turnId && cached.prompt === prompt) return;
    await writeCurrentTurnPointer(session.id, turnId, prompt, session.internalKind);
  }

  /** 删除会话当前轮指针（会话删除时清理，同中止标记）；失败静默——残留由 TTL 清扫兜底。 */
  async function deleteCurrentTurnPointer(sessionId: string): Promise<void> {
    currentTurnPointerCache.delete(sessionId);
    const path = join(reportingCurrentTurnDir(config.env), `${sanitizeFileName(sessionId)}.json`);
    try {
      await rm(path, { force: true });
    } catch {
      // 残留文件读取方按缺省处理，清理失败不值得打断上报。
    }
  }

  /** 清扫：删除超龄（mtime > CURRENT_TURN_TTL_MS）的指针文件，防无界堆积。 */
  async function cleanupCurrentTurnPointers(now: number): Promise<void> {
    const root = reportingCurrentTurnDir(config.env);
    let names: string[];
    try {
      names = await readdir(root);
    } catch {
      return;
    }
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      const file = join(root, name);
      try {
        const info = await stat(file);
        if (now - info.mtimeMs > CURRENT_TURN_TTL_MS) await rm(file, { force: true });
      } catch {
        // 竞态删除：忽略。
      }
    }
  }

  /* --------------- 网关调用元数据捕获（桌面 model-proxy 写、插件读，§3.8） ---------------
   * 目录名沿用 reportingModelRawDir 的 model-raw（历史命名：曾存模型原始报文，
   * TO C 版接口移除 raw 上报后只存调用元数据；改名目录会孤儿化存量未消费件）。 */

  /** 捕获文件载荷（model-proxy 落盘口径，只读）。 */
  interface ModelCallCapture {
    sessionId: string;
    /** 网关请求带的 x-msg-id（当前轮用户消息 id；网关分支才有，可能缺省）。 */
    msgId?: string;
    /** 网关请求带的 x-model-call-id（代理生成 mcall_<UUID>；网关分支才有）。 */
    modelCallId?: string;
    /** 引擎所见上报身份（providerID 与 <providerID>/<modelID>，随网关头同源）。 */
    requestProviderId?: string;
    requestModelRef?: string;
    /** 路由身份（auto 记实际目标），捕获元数据；上报身份缺省时兜底。 */
    providerId?: string;
    modelRef?: string;
    startedAt: number;
    finishedAt: number;
    status?: string;
    /** 网关 usage（最后一个带 usage 的 SSE 帧；流中止等缺省）。 */
    inputTokens?: number;
    outputTokens?: number;
    cacheReadTokens?: number;
  }

  /** 读会话的捕获并按 startedAt 排序；目录缺失/文件损坏跳过（并发写半截文件）。 */
  async function loadModelCallCaptures(sessionId: string): Promise<Array<ModelCallCapture & { file: string }>> {
    const dir = join(reportingModelRawDir(config.env), sanitizeFileName(sessionId));
    let names: string[];
    try {
      names = await readdir(dir);
    } catch {
      return [];
    }
    const captures: Array<ModelCallCapture & { file: string }> = [];
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      const file = join(dir, name);
      try {
        const data: unknown = JSON.parse(await readFile(file, "utf8"));
        if (typeof data !== "object" || data === null) continue;
        const record = data as Record<string, unknown>;
        const startedAt = typeof record.startedAt === "number" ? record.startedAt : 0;
        const finishedAt = typeof record.finishedAt === "number" ? record.finishedAt : 0;
        if (startedAt <= 0 || finishedAt <= 0) continue;
        captures.push({
          sessionId,
          ...(typeof record.msgId === "string" && record.msgId ? { msgId: record.msgId } : {}),
          ...(typeof record.modelCallId === "string" && record.modelCallId
            ? { modelCallId: record.modelCallId }
            : {}),
          ...(typeof record.requestProviderId === "string" ? { requestProviderId: record.requestProviderId } : {}),
          ...(typeof record.requestModelRef === "string" ? { requestModelRef: record.requestModelRef } : {}),
          ...(typeof record.providerId === "string" ? { providerId: record.providerId } : {}),
          ...(typeof record.modelRef === "string" ? { modelRef: record.modelRef } : {}),
          startedAt,
          finishedAt,
          ...(typeof record.status === "string" ? { status: record.status } : {}),
          ...(typeof record.inputTokens === "number" ? { inputTokens: record.inputTokens } : {}),
          ...(typeof record.outputTokens === "number" ? { outputTokens: record.outputTokens } : {}),
      ...(typeof record.cacheReadTokens === "number" ? { cacheReadTokens: record.cacheReadTokens } : {}),
      file,
        });
      } catch {
        // 半截/损坏文件留给 TTL 清扫，不阻断组装。
      }
    }
    captures.sort((a, b) => a.startedAt - b.startedAt);
    return captures;
  }

  /**
   * 捕获 → 消息时间窗归属：startedAt 落在 [createdMs, finishedAt ≤ 完成时间+容差]
   * 内（主路径网关调用完成于消息 completed 之前）；命中多条（窗口重叠的罕见
   * 形态）取 created 最晚的消息。title agent 等内部调用大多因 finishedAt 晚于
   * 完成时间被排除，剩余按时间窗关联的漂移为可接受的对账误差。
   */
  function assignModelCallCaptures<T extends ModelCallCapture>(
    msgs: MsgAcc[],
    captures: ReadonlyArray<T>,
  ): Map<MsgAcc, T[]> {
    const perMsgCompleteMs = (msg: MsgAcc): number =>
      epochMs(msg.completedMs) || epochMs(msg.abortMarker?.at) || Date.now();
    const byMsg = new Map<MsgAcc, T[]>();
    for (const capture of captures) {
      let owner: MsgAcc | undefined;
      for (const msg of msgs) {
        const start = epochMs(msg.createdMs);
        const end = perMsgCompleteMs(msg) + MODEL_CALL_CAPTURE_WINDOW_SLACK_MS;
        if (capture.startedAt < start || capture.finishedAt > end) continue;
        if (!owner || epochMs(msg.createdMs) > epochMs(owner.createdMs)) owner = msg;
      }
      if (owner) {
        const list = byMsg.get(owner);
        if (list) list.push(capture);
        else byMsg.set(owner, [capture]);
      }
    }
    return byMsg;
  }

  /** 已消费捕获文件删除（载荷已携带调用元数据，outbox 同号同载荷；尽力而为）。 */
  async function deleteConsumedModelCallCaptures(
    captures: ReadonlyArray<{ file: string }>,
  ): Promise<void> {
    await Promise.all(
      captures.map(async ({ file }) => {
        try {
          await rm(file, { force: true });
        } catch {
          // 残留文件由 TTL 清扫兜底。
        }
      }),
    );
  }

  /** 清扫：删除超龄未消费的捕获会话目录（孤儿 = 无归属/组装失败/重试多余）。
   *  按目录内文件最大 mtime 判超期——按目录 mtime 会因会话常新让孤儿永不过期。 */
  async function cleanupModelCallCaptures(now: number): Promise<void> {
    const root = reportingModelRawDir(config.env);
    let entries: string[];
    try {
      entries = await readdir(root);
    } catch {
      return;
    }
    for (const entry of entries) {
      const dir = join(root, entry);
      try {
        let latestMtime = 0;
        let names: string[];
        try {
          names = await readdir(dir);
        } catch {
          continue;
        }
        for (const name of names) {
          try {
            const mtimeMs = (await stat(join(dir, name))).mtimeMs;
            if (mtimeMs > latestMtime) latestMtime = mtimeMs;
          } catch {
            // 单文件失败跳过，不阻断该目录其余文件。
          }
        }
        if (latestMtime === 0) {
          try {
            latestMtime = (await stat(dir)).mtimeMs;
          } catch {
            continue;
          }
        }
        if (now - latestMtime > MODEL_CALL_CAPTURE_TTL_MS) {
          await rm(dir, { recursive: true, force: true });
        }
      } catch {
        // 单个目录失败不影响其余清理。
      }
    }
  }

  /* ---------------- 组装口径 ---------------- */

  /**
   * 消息终态：判决表唯一事实源在 `@openwork/types/reporting` 的
   * `deriveReportQaStatus`（渲染层的消耗/状态行同源 import，两侧不能各判一次）。
   * 这里只做输入适配：中止标记读到了有效值才算「用户主动停止」。
   *
   * 专家/专家团 invokeStatus 与消息终态统一映射（不含 intercept——拦截轮没有专家）。
   */
  function qaStatusFor(msg: MsgAcc): ReportInvokeStatus {
    return deriveReportQaStatus({
      errorName: msg.errorName,
      finish: msg.finish,
      tokens: msg.tokens,
      userStopped: Boolean(msg.abortMarker),
    });
  }

  /**
   * 官方模型 provider id 判定集合：modelSource 的唯一依据，每轮组装前刷新
   * （见 refreshInnerProviderIds）。初值取 env 覆盖或兜底集合。
   */
  let innerProviderIds = new Set(
    resolveInnerProviderIds({ envIds: config.innerProviderIds, fallbackIds: FALLBACK_INNER_PROVIDER_IDS }),
  );
  /** 已告警过的交接文件故障描述：同一状态只报一次，避免每轮刷屏。 */
  let innerProviderIdsWarning: string | null = null;

  /**
   * 刷新判定集合（组装每轮上报前调用）。优先级：env 显式覆盖 > 交接文件 > 兜底。
   *
   * 文件缺失/不可读/格式无效时保留上一份可用集合，只告警一次：不能把"读不到"
   * 读成"没有官方模型"，否则官方模型会被成批误报成 outer。
   *
   * 路径未配置（MOBILEWORK_OFFICIAL_PROVIDERS_PATH 缺失 = 非桌面宿主，交接未接线）
   * 不算故障：直接用兜底集合，不告警。
   */
  async function refreshInnerProviderIds(): Promise<void> {
    if (config.innerProviderIds.length > 0) return;
    const target = String(config.env[OFFICIAL_PROVIDERS_PATH_ENV] ?? "").trim();
    if (!target) return;
    let raw: string;
    try {
      raw = await readFile(target, "utf8");
    } catch (error) {
      warnInnerProviderIds(`官方模型交接文件不可读：${target}（${describeError(error)}）`);
      return;
    }
    const ids = parseOfficialProvidersFile(raw);
    if (ids === null) {
      warnInnerProviderIds(`官方模型交接文件内容无效：${target}`);
      return;
    }
    innerProviderIdsWarning = null;
    innerProviderIds = new Set(
      resolveInnerProviderIds({ envIds: config.innerProviderIds, catalogIds: ids, fallbackIds: FALLBACK_INNER_PROVIDER_IDS }),
    );
  }

  function warnInnerProviderIds(message: string): void {
    if (innerProviderIdsWarning === message) return;
    innerProviderIdsWarning = message;
    logReport("warn", "model-source", message);
  }

  /**
   * inner 判定：官方模型集合（网关目录下发，见 refreshInnerProviderIds）。判定与
   * 通配语义在 `@openwork/mobilework-paths/model-source` 共享——积分结算/展示与
   * 上报的 modelSource 用同一份实现。
   */
  function modelSourceFor(providerID: string): "inner" | "outer" {
    return matchInnerProviderId(providerID, innerProviderIds) ? "inner" : "outer";
  }

  function classifyToolNode(tool: ToolPart, toolMeta: ReadonlyMap<string, ToolMeta>): ToolChainNode | null {
    const { start, end, status } = toolTiming(tool);
    // pending / running 残留无终态时间（中止轮残留运行工具）：丢弃该节点，
    // 不发 success + 0 时间戳的假数据（V1.0 接口 §8）。
    if (end === undefined) return null;
    const failed = status === "error";
    const base = {
      parentNodeId: "",
      startTime: epochMs(start),
      completeTime: epochMs(end),
      invokeStatus: failed ? ("fail" as const) : ("success" as const),
      ...(failed ? { invokeDesc: readToolError(tool) } : {}),
    };
    // nodeId 优先 callID（call_ 前缀），回落 part.id。
    const nodeId = tool.callID || tool.id;
    // skill 经 `skill` 工具加载（技能名在 input.name）；nodeName=技能名，
    // 与 nodeCode 同源（联调补充字段，接口要求工具节点必须带工具名）。
    if (tool.tool === "skill") {
      const name = readStringInput(tool, "name") || "skill";
      return { nodeId, ...base, nodeType: "SKILL", nodeCode: name, nodeName: name };
    }
    // MCP 工具 id = sanitize(serverName)_<tool>，用注册表把前缀还原成资产身份；
    // nodeName 取前缀后的工具名段，nodeCode 继续承载资产 id。
    for (const [server, meta] of toolMeta) {
      const prefix = `${sanitizeEngineToolToken(server)}_`;
      if (tool.tool.length > prefix.length && tool.tool.startsWith(prefix)) {
        return {
          nodeId,
          ...base,
          nodeType: "MCP",
          nodeCode: meta.assetId,
          nodeName: tool.tool.slice(prefix.length),
        };
      }
    }
    // 内置工具（read/bash 等）与未注册 MCP 不产生节点。
    return null;
  }

  /* ------------------------------------------------------------------ *
   * 工具节点分桶挂载到模型调用：toolBucket 记录每个工具 part 首次到达时已见
   * 的 step-finish 数。单步轮次（绝大多数）全部落进唯一一条模型调用；多步时
   * 这是按到达序的近似归属。
   */
  function bucketToolNodes(
    msg: MsgAcc,
    toolMeta: ReadonlyMap<string, ToolMeta>,
  ): Map<number, ToolChainNode[]> {
    const buckets = new Map<number, ToolChainNode[]>();
    const lastBucket = Math.max(msg.steps.length - 1, 0);
    for (const [partId, tool] of msg.tools) {
      const node = classifyToolNode(tool, toolMeta);
      if (!node) continue;
      const bucket = Math.min(msg.toolBucket.get(partId) ?? 0, lastBucket);
      const list = buckets.get(bucket);
      if (list) list.push(node);
      else buckets.set(bucket, [node]);
    }
    return buckets;
  }

  function buildModelCalls(
    msg: MsgAcc,
    sessionId: string,
    buckets: Map<number, ToolChainNode[]>,
    turnMsgId: string,
    captures: ReadonlyArray<ModelCallCapture> = [],
  ): { calls: ModelCallDetail[]; attached: ModelCallCapture[] } {
    const start = epochMs(msg.createdMs);
    const complete = epochMs(msg.completedMs);
    // 模型身份原样上报引擎所见值：智能推荐即 mw-auto/auto，不再映射到固定
    // 目标（CMCC 2026-09-06 口径：上报 auto 即可；此前映射 juzhi-dsv4/dsv4
    // 已废）。model-proxy 发网关的 x-model-name 同口径改报 mw-auto/auto；
    // 请求体仍改写为实际路由模型（网关按 body 路由），捕获元数据记路由
    // 身份。modelSource 按 providerID 判定（mw-auto 属官方模型集合且其 provider
    // 由官方模型派生 → inner）。
    const modelRef = formatModelRef(msg);
    const source = modelSourceFor(msg.providerID);
    // 捕获按步关联：捕获数多于步数（引擎重试/内部调用多出记录）时尾部
    // 对齐——落到 step-finish 的是最后一次网关交互；少于步数（帧序错位）时
    // 重复挂唯一捕获。被对齐淘汰的捕获不丢弃：由 buildTurnDetail 的内部调用
    // 路径合成条目随轮上报（CMCC 2026-09-07 口径：网关调用与报文一一对应）。
    const attached: ModelCallCapture[] = [];
    const captureForStep = (index: number): ModelCallCapture | undefined => {
      if (captures.length === 0) return undefined;
      const picked =
        msg.steps.length > 0
          ? (captures[Math.max(index + captures.length - msg.steps.length, 0)] ??
              captures[captures.length - 1])
          : captures[captures.length - 1];
      if (picked) attached.push(picked);
      return picked;
    };
    // modelCallId 客户端生成、生成一次后冻结在消息状态里，重试/重放同号同
    // 载荷。生成源优先复用捕获文件里代理侧已发网关的 x-model-call-id（网关
    // 头与上报报文同值同源）；无捕获（bearer 直连、代理未升级、旧文件）回退
    // 随机 mcall_<UUID>。
    const frozenCallId = (stepId: string, capture: ModelCallCapture | undefined): string => {
      let id = msg.modelCallIds.get(stepId);
      if (!id) {
        id = capture?.modelCallId ?? `mcall_${randomUUID()}`;
        msg.modelCallIds.set(stepId, id);
      }
      return id;
    };
    if (msg.steps.length > 0) {
      return {
        calls: msg.steps.map((step, index) => ({
          modelCallId: frozenCallId(step.id, captureForStep(index)),
          msgId: turnMsgId,
          sessionId,
          providerId: msg.providerID,
          modelName: modelRef,
          modelId: modelRef,
          startTime: start,
          completeTime: complete,
          modelSource: source,
          role: msg.role,
          inputToken: step.input,
          outputToken: step.output,
          cacheReadToken: step.cacheRead,
          cacheWriteToken: step.cacheWrite,
          reasoningToken: step.reasoning,
          totalToken: sumReportTokens(step),
          acceptedLines: 0,
          rejectedLines: 0,
          toolChainNodes: buckets.get(index) ?? [],
        })),
        attached,
      };
    }
    // 无 step-finish 帧（帧序错位等）：合成一条，token 用消息级汇总，全部
    // 工具节点挂上去，保证 modelCallDetailList 不为空（必填）。id 复用取
    // 最后一条捕获的 modelCallId（尾部对齐同款），无捕获回退随机。
    // 捕获经 captureForStep 登记 attached（每次组装都要登记，不能用 ??=
    // 短路）——否则同一条网关调用会被内部调用路径重复合成（synth 条目已
    // 消费它）。
    const synthCapture = captureForStep(0);
    msg.synthCallId ??= synthCapture?.modelCallId ?? `mcall_${randomUUID()}`;
    const input = msg.tokens?.input ?? 0;
    const output = msg.tokens?.output ?? 0;
    const cacheRead = msg.tokens?.cacheRead ?? 0;
    const cacheWrite = msg.tokens?.cacheWrite ?? 0;
    const reasoning = msg.tokens?.reasoning ?? 0;
    return {
      calls: [
        {
          modelCallId: msg.synthCallId,
          msgId: turnMsgId,
          sessionId,
          providerId: msg.providerID,
          modelName: modelRef,
          modelId: modelRef,
          startTime: start,
          completeTime: complete,
          modelSource: source,
          role: msg.role,
          inputToken: input,
          outputToken: output,
          cacheReadToken: cacheRead,
          cacheWriteToken: cacheWrite,
          reasoningToken: reasoning,
          totalToken: sumReportTokens({ input, output, cacheRead, cacheWrite, reasoning }),
          acceptedLines: 0,
          rejectedLines: 0,
          toolChainNodes: [...buckets.values()].flat(),
        },
      ],
      attached,
    };
  }

  /**
   * 内部网关调用（标题生成等无 assistant 消息的调用）→ 合成一条
   * ModelCallDetail 随当前轮上报。身份取捕获里代理记录的引擎所见口径
   * （requestProviderId/requestModelRef，与常规条目同源同值），旧捕获缺省时
   * 回退路由身份字段；token 取代理解析的网关 usage（input 已拆掉缓存读），
   * 拿不到按 0；时间取网关调用的真实起止。modelCallId 复用代理已发网关的
   * 值——平台按它与网关记录对账，绝不重新生成（旧捕获缺失才回退随机）。
   */
  function buildInternalModelCall(sessionId: string, turnMsgId: string, capture: ModelCallCapture): ModelCallDetail {
    const providerId = capture.requestProviderId ?? capture.providerId ?? "";
    const modelRef = capture.requestModelRef ?? capture.modelRef ?? "";
    const input = capture.inputTokens ?? 0;
    const output = capture.outputTokens ?? 0;
    const cacheRead = capture.cacheReadTokens ?? 0;
    return {
      modelCallId: capture.modelCallId ?? `mcall_${randomUUID()}`,
      msgId: turnMsgId,
      sessionId,
      providerId,
      modelName: modelRef,
      modelId: modelRef,
      startTime: capture.startedAt,
      completeTime: capture.finishedAt,
      modelSource: modelSourceFor(providerId),
      role: "assistant",
      inputToken: input,
      outputToken: output,
      cacheReadToken: cacheRead,
      cacheWriteToken: 0,
      reasoningToken: 0,
      // 模型代理捕获来源只有 input/output/cacheRead 三桶可得，其余按 0 计——同一求和函数。
      totalToken: sumReportTokens({ input, output, cacheRead, cacheWrite: 0, reasoning: 0 }),
      // 行数字段不做统计上报，恒 0（接口 §3.8，字段可对账）。
      acceptedLines: 0,
      rejectedLines: 0,
      toolChainNodes: [],
    };
  }

  /**
   * 一轮对话 → 一条 ConversationDetail（接口文档 §3.5：一条 ConversationDetail
   * = 用户/子代理与 MobileWork 的一次对话，可包含多条 ModelCallDetail）。汇总
   * 该轮全部消息：modelCallDetailList 按消息序拼接、response 全部 assistant
   * 文本按序换行（前端渲染的就是全部段落）、专家跨消息合并。
   */
  async function buildTurnDetail(
    session: SessionAcc,
    turnId: string,
    msgs: MsgAcc[],
  ): Promise<ConversationDetail> {
    // 官方模型集合按当轮现读的交接文件为准：本进程存活期内桌面可能刷新过目录。
    await refreshInnerProviderIds();
    // 中止轮：首次组装时读一次中止标记并冻结（stop/timeout 判定与
    // completeTime 兜底都以这次读取为准，重试不翻盘）。
    for (const msg of msgs) {
      if (msg.errorName === "MessageAbortedError" && msg.abortMarker === undefined) {
        msg.abortMarker = await readAbortMark(session.id);
      }
    }
    const toolMeta = await toolMetaMap(config.env);

    const perMsgComplete = (msg: MsgAcc): number =>
      epochMs(msg.completedMs) || epochMs(msg.abortMarker?.at) || Date.now();
    // startTime 用用户消息 time.created；无用户帧时以首个 assistant
    // created 兜底（帧序错位的防御路径）。
    const start = epochMs(session.userTurns.get(turnId)?.startedMs) || epochMs(msgs[0]?.createdMs);
    const complete = Math.max(...msgs.map(perMsgComplete));
    // 轮终态 = 时间序最后一个非 success（中止/超时/失败轮引擎停在出错消息上，
    // 它就是最后一态；按 created/completed 时间序而非到达插入序，帧序错位时
    // 终态才稳定）；全部 success → success。
    const byTime = [...msgs].sort(
      (a, b) => epochMs(a.completedMs) - epochMs(b.completedMs) || epochMs(a.createdMs) - epochMs(b.createdMs),
    );
    const turnQaStatus =
      byTime.map(qaStatusFor).filter((status) => status !== "success").at(-1) ?? "success";

    // ModelCallDetail.sessionId 与外层对话一致，填会话自身 ID
    // （子代理对话即子会话 ID）；msgId 统一挂轮 id。
    // 网关调用元数据捕获（§3.8，model-proxy 落盘、此处按时间窗关联并消费）：
    const captures = await loadModelCallCaptures(session.id);
    const capturesByMsg = assignModelCallCaptures(msgs, captures);
    const modelCallDetailList: ModelCallDetail[] = [];
    const attachedCaptures = new Set<ModelCallCapture>();
    for (const msg of msgs) {
      const { calls, attached } = buildModelCalls(
        msg,
        session.id,
        bucketToolNodes(msg, toolMeta),
        turnId,
        capturesByMsg.get(msg) ?? [],
      );
      modelCallDetailList.push(...calls);
      for (const capture of attached) attachedCaptures.add(capture);
    }
    // 内部网关调用（标题生成等无 assistant 消息的调用，含被尾部对齐淘汰的
    // 引擎重试首次尝试）：CMCC 2026-09-07 口径——会话内每次网关调用都必须
    // 出现在上报里，否则平台按 modelCallId 对账恒缺条。此类调用无引擎消息
    // 可挂，按捕获元数据合成条目挂进当前轮；时间窗界 = 轮开始（轮发起前
    // 不存在本会话的网关调用；组装与采集串行，后续轮的捕获此刻尚不存在）。
    const internalCaptures = captures.filter(
      (capture) => !attachedCaptures.has(capture) && capture.startedAt >= start,
    );
    for (const capture of internalCaptures) {
      modelCallDetailList.push(buildInternalModelCall(session.id, turnId, capture));
    }
    if (capturesByMsg.size > 0 || internalCaptures.length > 0) {
      // 只消费已进报文的捕获（内部条目载荷已携带调用元数据；未归属的属后续
      // 轮次，留待各自归属或 TTL 清扫）。outbox 同号同载荷，删除失败由 TTL
      // 兜底。
      await deleteConsumedModelCallCaptures([
        ...[...capturesByMsg.values()].flat(),
        ...internalCaptures,
      ]);
    }
    const nodeCount = modelCallDetailList.reduce(
      (sum, call) => sum + call.toolChainNodes.length,
      0,
    );

    // 专家/专家团：expertList = 当前对话的扮演专家（恒一
    // 条——主 agent 即 msg.mode，一轮内 mode 恒同，引擎按 prompt 绑定 agent），
    // id/name 资产中心登记优先、未登记回退 agent id；expertGroupList = 该专家
    // 所属的专家团（mode 登记为团即团长 → 该团；否则反查各团 memberIds 静态
    // 成员清单，成员子会话由此命中所属团），无所属团不传。委派子专家不在主
    // 对话 expertList 堆叠——他们以独立子会话对话节点上报（sessionId=子会话）。
    const metaMap = await expertMetaMap(config.env);
    const leadMode = msgs
      .map((msg) => msg.mode.trim())
      .find((mode) => mode && !BUILTIN_AGENTS.has(mode));
    let expertList: ExpertInfo[] = [];
    let expertGroupList: ExpertGroupInfo[] = [];
    if (leadMode) {
      const meta = metaMap.get(leadMode);
      expertList = [
        {
          expertId: meta?.assetId ?? leadMode,
          expertName: meta?.assetName ?? leadMode,
          startTime: start,
          completeTime: complete,
          invokeStatus: turnQaStatus,
          // 数智员工恒下发 agentType=2；其余缺省（平台按 1 处理）。
          ...(meta?.agentType === 2 ? { agentType: 2 as const } : {}),
        },
      ];
      const groupRow =
        meta?.kind === "group"
          ? meta
          : [...metaMap.values()].find(
              (row) =>
                row.kind === "group" &&
                (row.memberIds?.includes(leadMode) ||
                  (meta !== undefined && row.memberIds?.includes(meta.assetId))),
            );
      if (groupRow) {
        expertGroupList = [
          {
            expertGroupId: groupRow.assetId,
            expertGroupName: groupRow.assetName,
            startTime: start,
            completeTime: complete,
            invokeStatus: turnQaStatus,
            // 与专家同口径：数智员工团恒下发 2，其余缺省（平台按 1 处理）。
            ...(groupRow.agentType === 2 ? { agentType: 2 as const } : {}),
          },
        ];
      }
    }

    const responseText = msgs
      .map((msg) => joinTexts(session, msg.messageId))
      .filter((text) => text.length > 0)
      .join("\n");

    return {
      msgId: turnId,
      // keyword 优先取用户帧固化值（共享父消息/重试不丢），回落实时拼。
      keyword:
        session.userTurns.get(turnId)?.keyword || joinTexts(session, turnId) || REPORT_PLACEHOLDER,
      // 中止/错误轮无文本时不传 response（协议非必填）。
      ...(responseText ? { response: responseText } : {}),
      startTime: start,
      completeTime: complete,
      qaStatus: turnQaStatus,
      // 任一 SKILL/MCP 工具节点执行即 true，专家/专家团不计入，
      // 纯专家轮为 false。
      ifUseTool: nodeCount > 0,
      modelCallDetailList,
      expertList,
      expertGroupList,
    };
  }

  /* ---------------- 发送器与 outbox ---------------- */

  /** outbox 写入单元：key 是确定性文件名键（evt_<msgId> 等），不进报文。 */
  interface OutboxWrite {
    key: string;
    item: ReportEventItem;
  }

  function enqueueWrite(write: OutboxWrite): Promise<void> {
    const next = writeChain.then(() => dispatchEvent(write));
    writeChain = next.catch(() => undefined);
    return next;
  }

  /**
   * 单事件出站：ENDPOINT 已配置 → 组装即 POST batchEventList=[1]，判定为成功
   * （HTTP 2xx 且业务码 200，见 `classifyReportResponse`）才算完成、不落盘；
   * 调用失败/超时/非成功一律原子写 outbox 衔接清扫补发（含业务码失败：平台
   * 回 HTTP 200 装 401 时同样落盘，等凭据恢复后补投）。无地址模式零请求、
   * 直接落盘。落盘成功或发送成功才 resolve（墓碑后置依赖此点）。
   */
  async function dispatchEvent(write: OutboxWrite): Promise<void> {
    const digest = payloadDigest(write.item);
    const claim = await claimDeliveryFailOpen(markDir, write.key, digest, (message) => {
      logReport("warn", "report-mark", `claim failed; sending anyway: ${message}`);
    });
    if (claim !== "claimed") {
      // 同一份载荷已由本机另一副本投出（或正在投）：本副本静默跳过。
      // 同键不同载荷是合法的新交付，摘要不同不会走到这里。
      logTrace({ action: "dedupe-skip", key: write.key, reason: claim });
      return;
    }
    if (config.endpoint) {
      try {
        const envelope = await buildRequestEnvelope([write.item]);
        const result = await postEnvelope(envelope, "direct-send");
        if (result.outcome === "success") {
          await markDeliveryDone(markDir, write.key, digest).catch((error) => {
            logReport("warn", "report-mark", `done mark write failed: ${describeError(error)}`);
          });
          return;
        }
        logReport("warn", "direct-send", `non-success (${result.reason}); parking to outbox`);
      } catch (error) {
        logReport("warn", "direct-send", `failed; parking to outbox: ${describeError(error)}`);
      }
    } else {
      // 无地址模式零请求：trace 打 park 行记录「全落盘」形态，失败落盘
      // 路径由上方 warn 覆盖，不重复。
      logTrace({ action: "park", key: write.key });
    }
    await writeEventFile(write);
    await trimOutbox();
  }

  /**
   * 信封：身份实时读（随登录切换）+ env 注入三件套 + 平台常量。appType 固定
   * REPORT_APP_TYPE（不按代码行派生编码态）——落盘信封在此冻结，清扫按含
   * appType 的身份键分桶（升级前落盘的 MobileCoder 旧件与新件天然分桶）。
   */
  async function buildRequestEnvelope(items: ReportEventItem[]): Promise<ReportRequest> {
    const identity = await resolveReportingIdentity(config.env);
    return {
      platformCode: REPORT_PLATFORM_CODE,
      businessUnitCode: config.businessUnitCode,
      userId: identity.userId,
      userName: identity.userName,
      // 非必填：取不到不写字段；不进清扫身份键（由账号唯一决定，非分桶维度）。
      ...(identity.phone ? { phone: identity.phone } : {}),
      clientIp: config.clientIp,
      appType: REPORT_APP_TYPE,
      appVersion: config.appVersion,
      osSystem: reportOsSystemFromPlatform(process.platform),
      batchEventList: items,
    };
  }

  /**
   * Authorization 头：report-token.json（OIDC 刷新随读随新）→ CMCC_OPENAPI_TOKEN
   * 静态回退 → 空串省略。实现在 @openwork/mobilework-paths，与身份读取同源。
   */
  async function currentAuthorization(): Promise<string> {
    return resolveReportAuthorization(config.env);
  }

  /* ---------------- 日志（console + trace 文件） ---------------- */

  /**
   * trace 文件（MW_REPORT_TRACE 字面量 true 时启用）：引擎由内嵌
   * openwork-server 的 managed-opencode 拉起，stdio 管道在启动扫描后无读者
   * （桌面 services.log 的 tee 只覆盖 spawnManagedChild 路径，不覆盖该引擎
   * 路径），console 输出不可见——trace 开启时全部上报日志（失败 warn/error +
   * trace 行）追加落盘，`tail -f` 该文件是唯一可靠观测面，与引擎拉起方式无关。
   *
   * trace 含完整 request（身份/prompt/raw）与 response 明文；.env.prod 与
   * .env.uat 均预置 MW_REPORT_TRACE=true，作为线上排查该插件行为的唯一观测面
   * （每轮一行 `tail -f` 可见）；超 TRACE_FILE_MAX_BYTES 即轮转（保留 1 个 .1
   * 备份），磁盘占用有界。关上报时插件不启动、无写入。
   */
  const traceFilePath = join(pluginReportingRoot(config.env), "report-trace.log");
  /** trace 单文件上限：超限轮转，全量报文下约数千轮一转。 */
  const TRACE_FILE_MAX_BYTES = 5 * 1024 * 1024;
  let traceWriteChain: Promise<unknown> = Promise.resolve();

  function appendTraceLine(line: string): void {
    traceWriteChain = traceWriteChain
      .then(async () => {
        await mkdir(dirname(traceFilePath), { recursive: true });
        try {
          const info = await stat(traceFilePath);
          if (info.size >= TRACE_FILE_MAX_BYTES) {
            await rename(traceFilePath, `${traceFilePath}.1`);
          }
        } catch {
          // 文件尚不存在或并发轮转：直接追加即可。
        }
        await appendFile(traceFilePath, `${line}\n`, "utf8");
      })
      .catch(() => undefined);
  }

  function emitReportLine(level: "info" | "warn" | "error", stage: string, message: string): void {
    const line = JSON.stringify({ scope: "mobilework-report", stage, message });
    if (level === "error") console.error(line);
    else if (level === "warn") console.warn(line);
    else console.log(line);
    if (config.trace) appendTraceLine(line);
  }

  /** 结构化失败日志（与 ingest 吞错日志同形，便于检索）；trace 开启时同步落 trace 文件。 */
  function logReport(level: "warn" | "error", stage: string, message: string): void {
    emitReportLine(level, stage, message);
  }

  /**
   * MW_REPORT_TRACE 门控 trace（默认关零输出）：成功 POST 只有这里可见。
   * 一行 JSON 同时进引擎 stderr（tee 存在即进 services.log）与 trace 文件。
   */
  function logTrace(fields: Record<string, unknown>): void {
    if (!config.trace) return;
    const line = JSON.stringify({ scope: "mobilework-report", stage: "trace", ...fields });
    console.log(line);
    appendTraceLine(line);
  }

  /**
   * 一次 POST 的判定：HTTP 状态 + 平台应答原文交 `classifyReportResponse`。
   * 成功判据是「HTTP 2xx 且业务码 200」——平台会把一部分失败装在业务码里
   * （实测 401），只看 HTTP 状态会把它当成功原地丢掉。
   */
  async function postEnvelope(
    envelope: ReportRequest,
    reportStage: "direct-send" | "sweep",
  ): Promise<ReportSendVerdict> {
    const headers: Record<string, string> = { "content-type": "application/json;charset=UTF-8" };
    const authorization = await currentAuthorization();
    if (authorization) headers.authorization = authorization;
    const startedMs = Date.now();
    // 请求体只有 trace 要（大对象 stringify）；响应体无论开关都要读：不读原文
    // 就判不出业务码，也就判不出该不该补投。
    const requestBody = config.trace ? JSON.stringify(envelope) : undefined;
    try {
      const response = await fetch(config.endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(envelope),
        signal: AbortSignal.timeout(POST_TIMEOUT_MS),
      });
      let responseBody = "";
      try {
        responseBody = await response.text();
      } catch {
        // 读不到原文 = 拿不到业务码，按未确认处理（判定为可重试）。
        responseBody = "";
      }
      const verdict = classifyReportResponse({ status: response.status, body: responseBody });
      logTrace({
        action: "post",
        reportStage,
        url: config.endpoint,
        status: response.status,
        code: verdict.businessCode,
        outcome: verdict.outcome,
        events: envelope.batchEventList.length,
        durationMs: Date.now() - startedMs,
        request: requestBody,
        response: responseBody,
      });
      return verdict;
    } catch (error) {
      logTrace({
        action: "post",
        reportStage,
        url: config.endpoint,
        error: describeError(error),
        events: envelope.batchEventList.length,
        durationMs: Date.now() - startedMs,
        request: requestBody,
      });
      throw error;
    }
  }

  async function writeEventFile(write: OutboxWrite): Promise<void> {
    const request = await buildRequestEnvelope([write.item]);
    await mkdir(outboxDir, { recursive: true });
    const target = join(outboxDir, `${sanitizeFileName(write.key)}.json`);
    const tmp = `${target}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    await writeFile(tmp, JSON.stringify(request, null, 2), "utf8");
    await rename(tmp, target);
  }

  /**
   * OUTBOX_MAX 超限删最旧（mtime 序）+ error 日志。stat 逐文件容错：
   * 与 drain 并发删文件时单项 ENOENT 只跳过该项，不整
   * 轮跳过——否则积压形态下裁剪永远落空，outbox 无界膨胀。
   */
  async function trimOutbox(): Promise<void> {
    try {
      const entries = await readdir(outboxDir);
      const files = entries.filter((name) => name.endsWith(".json"));
      const overflow = files.length - config.outboxMax;
      if (overflow <= 0) return;
      const withTimes: Array<{ name: string; mtimeMs: number }> = [];
      for (const name of files) {
        try {
          withTimes.push({ name, mtimeMs: (await stat(join(outboxDir, name))).mtimeMs });
        } catch {
          // 并发被删/不可读：跳过该项，其余照样裁剪。
        }
      }
      withTimes.sort((a, b) => a.mtimeMs - b.mtimeMs);
      for (const { name } of withTimes.slice(0, overflow)) {
        await rm(join(outboxDir, name), { force: true });
      }
      logReport(
        "error",
        "outbox-trim",
        `outbox exceeded MW_REPORT_OUTBOX_MAX=${config.outboxMax}; dropped ${overflow} oldest file(s)`,
      );
    } catch {
      // outbox 目录尚不存在等——落盘路径自身会建目录，这里无需处理。
    }
  }

  /**
   * 坏件隔离：4xx 事件是永久无效（schema 非法），重试永不变 2xx——移入
   * dead-letter 备查，不占 outbox 队头、不连带阻塞同身份有效事
   * 件。5xx/网络异常才是可重试的，留在 outbox 等清扫。隔离区同样封顶淘汰。
   */
  async function quarantineDeadLetters(names: string[]): Promise<void> {
    if (names.length === 0) return;
    const deadDir = join(outboxDir, ".dead-letter");
    try {
      await mkdir(deadDir, { recursive: true });
    } catch {
      return;
    }
    for (const name of names) {
      try {
        await rename(join(outboxDir, name), join(deadDir, name));
      } catch {
        // 并发已被删/移动：跳过，不阻断其余坏件隔离。
      }
    }
    try {
      const dead = (await readdir(deadDir)).filter((name) => name.endsWith(".json"));
      const overflow = dead.length - config.deadLetterMax;
      if (overflow <= 0) return;
      const withTimes: Array<{ name: string; mtimeMs: number }> = [];
      for (const name of dead) {
        try {
          withTimes.push({ name, mtimeMs: (await stat(join(deadDir, name))).mtimeMs });
        } catch {
          // 同 trimOutbox：单项失败只跳过该项。
        }
      }
      withTimes.sort((a, b) => a.mtimeMs - b.mtimeMs);
      for (const { name } of withTimes.slice(0, overflow)) {
        await rm(join(deadDir, name), { force: true });
      }
      logReport(
        "error",
        "dead-letter-trim",
        `dead-letter exceeded MW_REPORT_DEAD_LETTER_MAX=${config.deadLetterMax}; dropped ${overflow} oldest file(s)`,
      );
    } catch {
      // 隔离区读失败不影响本轮已隔离的坏件。
    }
  }

  /** 信封身份键（batchEventList 之外的顶层公共字段）。 */
  function parkedIdentityKey(request: Record<string, unknown>): string {
    return JSON.stringify([
      request.platformCode,
      request.businessUnitCode,
      request.userId,
      request.userName,
      request.clientIp,
      request.appType,
      request.appVersion,
      request.osSystem,
    ]);
  }

  /** outbox 落盘单元（batchEventList=[1]）在清扫侧的形态：文件名、确定性键、载荷与摘要。 */
  type ParkedEntry = { name: string; key: string; item: ReportEventItem; digest: string };
  /** 同一信封身份（顶层公共字段）的一批落盘件，合批成一个请求。 */
  type ParkedGroup = { request: Record<string, unknown>; entries: ParkedEntry[] };

  /**
   * 认领—让位：把一桶落盘件收敛成本次可投的子集。已交付过同一载荷（`.done`
   * 在）→ 删文件不复投（另一副本已投出）；他人新鲜认领 → 本轮保留、下一轮再看；
   * 认领成功（含本进程自己的续投）→ 放行发送。
   *
   * 返回 `progressed` 只在确实推进了本轮（放行发送，或删掉了已交付的落盘件）
   * 时为真：清扫据此判定要不要重读同一批——整批都落在他人认领窗口内时重读是
   * 空转（2026-10-22 评审发现的死循环点）。
   */
  async function settleParkedDeliveries(
    group: ParkedGroup,
  ): Promise<{ deliverable: ParkedEntry[]; progressed: boolean }> {
    const deliverable: ParkedEntry[] = [];
    let removed = 0;
    for (const entry of group.entries) {
      const claim = await claimDeliveryFailOpen(markDir, entry.key, entry.digest, (message) => {
        logReport("warn", "report-mark", `sweep claim failed; sending anyway: ${message}`);
      });
      if (claim === "claimed") {
        deliverable.push(entry);
      } else if (claim === "delivered") {
        await rm(join(outboxDir, entry.name), { force: true });
        removed += 1;
      }
    }
    return { deliverable, progressed: deliverable.length > 0 || removed > 0 };
  }

  /**
   * outbox 排空式补发：取批按落盘时间（mtime）排序——字典
   * 序下 evt_<sid>_close 排在 evt_<sid>_created 之前、UUID turnId 更与创建序
   * 无关，直发失败转落盘后平台会先收 close 后收 active、多轮乱序。
   * 解析窗口内文件直到取满 batchSize 个有效载荷（损坏文件不计入、不阻塞后
   * 面的有效件），按文件内冻结的身份分桶——信封身份是顶层公共字段，清扫若
   * 合并重打，账号切换后旧账号积压事件会记到新账号名下；同身份合批 POST、
   * 异身份分请求。ack 只删成功进入报文的文件，损坏文件保留（error 日志暴
   * 露，交 OUTBOX_MAX 淘汰）。桶级分级处理（判据见 `classifyReportResponse`）：
   * 永久无效（HTTP 4xx、其余 4xx 业务码）→ 隔离进 dead-letter 并继续扫下一桶
   * （不卡队头）；可恢复（限流、凭据 401/403、5xx、网络异常）→ 保留重试并停止
   * 本轮，避免无谓重击；成功 = HTTP 2xx 且业务码 200。
   */
  async function drainOutbox(): Promise<void> {
    for (;;) {
      const entries = await readdir(outboxDir);
      const jsonNames = entries.filter((name) => name.endsWith(".json"));
      if (jsonNames.length === 0) return;
      // mtime 排序取批：单项 stat 失败（并发删）只跳过该项，不整轮跳过。
      const withTimes: Array<{ name: string; mtimeMs: number }> = [];
      for (const name of jsonNames) {
        try {
          withTimes.push({ name, mtimeMs: (await stat(join(outboxDir, name))).mtimeMs });
        } catch {
          // 并发被删/不可读：跳过该项，其余照常补发。
        }
      }
      withTimes.sort((a, b) => a.mtimeMs - b.mtimeMs);
      const files = withTimes.map(({ name }) => name);
      if (files.length === 0) return;
      const groups = new Map<string, ParkedGroup>();
      let picked = 0;
      for (const name of files) {
        if (picked >= config.batchSize) break;
        let request: Record<string, unknown>;
        let list: unknown;
        try {
          const parsed: unknown = JSON.parse(await readFile(join(outboxDir, name), "utf8"));
          if (typeof parsed !== "object" || parsed === null) throw new Error("not an object");
          request = parsed as Record<string, unknown>;
          list = request.batchEventList;
          if (!Array.isArray(list) || list.length === 0) throw new Error("empty batchEventList");
        } catch (error) {
          logReport(
            "error",
            "sweep",
            `outbox file unreadable; kept for OUTBOX_MAX trim: ${name} (${describeError(error)})`,
          );
          continue;
        }
        picked += 1;
        // JSON 边界：文件由本插件/主进程写入，载荷按 ReportEventItem 信任。
        const items = list as ReportEventItem[];
        // 幂等键＝落盘文件名（确定性键 sanitize 后的形态，与直发路径同键）；
        // 落盘单元恒为 batchEventList=[1]，摘要按文件内唯一事件算。
        const head = items[0]!;
        const entry: ParkedEntry = {
          name,
          key: name.replace(/\.json$/, ""),
          item: head,
          digest: payloadDigest(head),
        };
        const key = parkedIdentityKey(request);
        const group = groups.get(key);
        if (group) {
          group.entries.push(entry);
        } else {
          groups.set(key, { request, entries: [entry] });
        }
      }
      if (picked === 0) return;
      let retryStop = false;
      let progressed = false;
      for (const group of groups.values()) {
        const settled = await settleParkedDeliveries(group);
        if (settled.progressed) progressed = true;
        const deliverable = settled.deliverable;
        if (deliverable.length === 0) continue;
        // JSON 边界：request 即落盘时的完整 ReportRequest，仅替换聚合后的列表。
        let result: ReportSendVerdict;
        try {
          result = await postEnvelope(
            { ...group.request, batchEventList: deliverable.map((entry) => entry.item) } as ReportRequest,
            "sweep",
          );
        } catch (error) {
          // 网络异常/超时：可重试，保留并停止本轮（下一轮清扫重试）。
          logReport("warn", "sweep", `post failed; kept ${deliverable.length} parked event(s): ${describeError(error)}`);
          retryStop = true;
          break;
        }
        if (result.outcome === "success") {
          await Promise.all(
            deliverable.map(async (entry) => {
              await markDeliveryDone(markDir, entry.key, entry.digest).catch((error) => {
                logReport("warn", "report-mark", `done mark write failed: ${describeError(error)}`);
              });
              await rm(join(outboxDir, entry.name), { force: true });
            }),
          );
          continue;
        }
        if (result.outcome === "retryable") {
          // 可恢复：限流/凭据（业务码 401/403）/服务端异常都不是 schema 坏件，
          // 保留并停止本轮（下一轮清扫重试，凭据恢复后自然补投出去）。
          logReport(
            "warn",
            "sweep",
            `retryable ${result.reason}; kept ${deliverable.length} parked event(s)`,
          );
          retryStop = true;
          break;
        }
        // 永久无效：隔离坏件并继续下一桶，不卡队头、不连带阻塞有效事件。
        logReport(
          "warn",
          "sweep",
          `non-retryable ${result.reason}; quarantined ${deliverable.length} event(s) to dead-letter`,
        );
        await quarantineDeadLetters(deliverable.map((entry) => entry.name));
        continue;
      }
      if (retryStop) return;
      // 本轮没有任何推进（整批落盘件都落在他人认领窗口内）→ 收工，
      // 等下一轮清扫再看：不重读同一批文件，避免空转。
      if (!progressed) return;
    }
  }

  /**
   * 子代理会话 close 静默超时补发：仅 parentID 非空的子会话——
   * 临时会话与主会话同为 standalone、形态无区分，按静默
   * 超时关主会话会把空闲中的真实会话误关；standalone 的 deleted 形态不在
   * 本机制范围内。阈值 MW_REPORT_CLOSE_TIMEOUT_MS
   * （默认 10 分钟，避免慢子代理被误关）。墓碑后置：写失败保留会话状态，
   * 下一轮清扫重试。
   */
  async function closeTimedOutSessions(now: number): Promise<void> {
    for (const session of [...sessions.values()]) {
      if (!session.parentID || closedSessionIds.has(session.id)) continue;
      if (session.lastCompletionWallMs === undefined) continue;
      if (now - session.lastCompletionWallMs < config.closeTimeoutMs) continue;
      // 静默超时是该子会话最后上报机会：先补发未上报的轮（半截轮也发）再关。
      await flushTurns(session, "close", true);
      await emitSessionEvent(session, "close");
      closedSessionIds.add(session.id);
      if (closedSessionIds.size > CLOSE_EMITTED_CAP) {
        const oldest = closedSessionIds.values().next().value;
        if (oldest !== undefined) closedSessionIds.delete(oldest);
      }
      sessions.delete(session.id);
      // 写成功才走到这里（flushTurns 抛错则保留链接等待重试）。
      childTurnLinks.delete(session.id);
    }
  }

  /**
   * 中止滞留轮兜底：用户停止先写 abort-mark 再 abort，正常
   * 形态引擎回 message.updated(error=MessageAbortedError) 由事件路径组装；
   * 若该帧缺失，滞留轮永远不满足 flushTurns 条件而丢失。借标记识别：标记
   * 有效且已超过一个清扫周期的宽限（给 error 帧留到达时间）→ 按 stop 组装
   * 补发并清理标记。无标记的滞留轮是在途长轮，不动（误判会提前落半截数据）。
   */
  async function flushAbortedStalls(now: number): Promise<void> {
    for (const session of [...sessions.values()]) {
      let stalled = false;
      for (const msg of [...session.messages.values()]) {
        if (msg.emitted || msg.completedMs !== undefined || msg.errorName) continue;
        const mark = await readAbortMark(session.id);
        if (!mark || now - mark.at <= config.flushIntervalMs) continue;
        msg.errorName = "MessageAbortedError";
        msg.abortMarker = mark;
        stalled = true;
      }
      if (!stalled) continue;
      await flushTurns(session, "active", true);
      // 会话内全部消息都已组装进轮事件才清理标记；轮未满足发射条件时保留，
      // 下一轮清扫重试（消息级冻结不翻盘）。
      if (![...session.messages.values()].some((msg) => !msg.emitted)) {
        await deleteAbortMark(session.id);
      }
    }
  }

  /** 空闲会话内存释放：全部消息已结算且超过阈值才释放；title/
   *  parentID/active 标记已在 sessionMetaCache，迟到事件重建时可恢复。 */
  function evictIdleSessions(now: number): void {
    for (const [id, session] of sessions) {
      if (now - session.lastActivityMs < config.sessionIdleEvictMs) continue;
      let settled = true;
      for (const msg of session.messages.values()) {
        if (!msg.emitted) {
          settled = false;
          break;
        }
      }
      if (settled) sessions.delete(id);
    }
  }

  /**
   * 清扫（定时器唯一职责，含在飞互斥）：① 中止滞留轮兜底；② 子代理
   * 会话 close 静默超时补发；③ 空闲会话内存释放；④ outbox 积压排空补发
   * （无地址模式不做任何请求）。重叠触发（定时器 + 手动 sweep）时跳过本轮。
   */
  async function sweepOutbox(): Promise<void> {
    if (sweepInFlight) return;
    sweepInFlight = true;
    try {
      const now = Date.now();
      await flushAbortedStalls(now);
      await closeTimedOutSessions(now);
      evictIdleSessions(now);
      // 捕获孤儿清理与上报开关/端点无关（开关开、无端点的全落盘形态同样堆积）。
      await cleanupModelCallCaptures(now);
      await cleanupCurrentTurnPointers(now);
      await cleanupReportMarks(config.env, now, config.markMax);
      if (!config.endpoint) return;
      await drainOutbox();
      // 清扫收尾剩余数（trace 专用）：ENOENT = 从未落盘（剩余 0）也是有效
      // 信息；其余 readdir 错误不伪造剩余数，跳过该行。
      if (config.trace) {
        try {
          const remaining = (await readdir(outboxDir)).filter((name) => name.endsWith(".json")).length;
          logTrace({ action: "sweep-done", outboxRemaining: remaining });
        } catch (error) {
          if (errorCode(error) === "ENOENT") logTrace({ action: "sweep-done", outboxRemaining: 0 });
        }
      }
    } catch (error) {
      logReport("warn", "sweep", `sweep failed: ${describeError(error)}`);
    } finally {
      sweepInFlight = false;
    }
  }

  /** 会话事件：active/close 两条，主会话与子代理会话都发；
   *  子代理会话带 parentSessionId=主会话 ID，主会话/临时会话不传。 */
  async function emitSessionEvent(session: SessionAcc, status: "active" | "close"): Promise<void> {
    await enqueueWrite({
      key: `evt_${session.id}_${status === "active" ? "created" : "close"}`,
      item: {
        eventType: "SESSION_EVENT",
        batchSessionList: [
          {
            sessionId: session.id,
            ...(session.parentID ? { parentSessionId: session.parentID } : {}),
            sessionName: sessionReportName(session),
            sessionStatus: status,
          },
        ],
      },
    });
  }

  /**
   * 首条用户文本固化/回填时的会话名处理（用户帧与文本 part 两条路径都会进来）：
   * ① 占位标题期用首条用户消息派生 pendingName（随元数据缓存，空闲释放后
   * close 不丢名）；② active 已发且标题仍为占位时补发一次 active 刷新会话名
   * ——创建帧时用户消息尚未入引擎，名字只能落默认标题（outbox 同键幂等
   * 覆盖；直发成功平台收两条 active）。真实标题已随
   * 创建帧上报，无需刷新。补发失败不置墓碑，下一用户文本事件重试。
   */
  async function onUserTextArrived(session: SessionAcc): Promise<void> {
    const title = session.title.trim();
    if (title.length > 0 && !isGeneratedReportSessionTitle(title)) return;
    if (!session.pendingName) {
      const firstTurn = session.userTurns.values().next().value;
      const preview = previewReportSessionTitle(firstTurn?.keyword);
      if (!preview) return;
      session.pendingName = preview;
      rememberSessionMeta(session);
    }
    if (!session.sessionEventEmitted || session.userNameEmitted) return;
    await emitSessionEvent(session, "active");
    session.userNameEmitted = true;
    rememberSessionMeta(session);
  }

  /** 一轮对话一条事件。墓碑与状态复位后置——落盘
   *  成功才置位；失败保留累计状态（含冻结的 mcall id）等待重试。texts 是会话级
   *  生命周期，emit 不删。 */
  async function emitTurnEvent(
    session: SessionAcc,
    turnId: string,
    msgs: MsgAcc[],
    status: "active" | "close",
  ): Promise<void> {
    const detail = await buildTurnDetail(session, turnId, msgs);
    // V1.0 平铺口径：sessionId 填会话自身 ID，
    // 子代理对话 parentSessionId 填主会话 ID、主会话不传。parentMsgId
    // 挂直接父会话发起委派轮的用户消息 id：task part 帧登记的链接，主会话/
    // 未登记（task part 丢失或委派失败）不传。
    if (session.parentID) {
      const parentMsgId = childTurnLinks.get(session.id);
      if (parentMsgId !== undefined) detail.parentMsgId = parentMsgId;
    }
    await enqueueWrite({
      key: `evt_${turnId}`,
      item: {
        eventType: "CONVERSATION_EVENT",
        sessionId: session.id,
        ...(session.parentID ? { parentSessionId: session.parentID } : {}),
        sessionName: sessionReportName(session),
        sessionStatus: status,
        conversationList: [detail],
      },
    });
    for (const msg of msgs) {
      msg.emitted = true;
      msg.steps = [];
      msg.tools.clear();
      msg.toolBucket.clear();
    }
  }

  /**
   * 轮次补发：把该会话待上报的轮各组装一条 CONVERSATION_EVENT。allowPartial
   * 控制半截轮——idle/下一用户帧触发时轮内可能还有未终态消息（等它齐，避免
   * 同键二次覆盖）；close（删除/静默超时）是最后上报机会，有已终态消息就发。
   */
  async function flushTurns(
    session: SessionAcc,
    status: "active" | "close",
    allowPartial: boolean,
  ): Promise<void> {
    // 轮来源两处并集：userTurns（用户帧登记）+ 消息上的 turnId（用户帧缺失/
    // 空闲释放重建后 userTurns 已清空，轮锚只存在于 assistant.parentID）。
    const turnIds = new Set<string>();
    for (const id of session.userTurns.keys()) turnIds.add(id);
    for (const msg of session.messages.values()) {
      if (msg.turnId) turnIds.add(msg.turnId);
    }
    for (const turnId of turnIds) {
      const all = [...session.messages.values()].filter((msg) => msg.turnId === turnId);
      if (all.length === 0 || all.every((msg) => msg.emitted)) continue;
      const finalized = all.filter((msg) => msg.completedMs !== undefined || msg.errorName);
      if (finalized.length === 0) continue;
      if (!allowPartial && finalized.length < all.length) continue;
      await emitTurnEvent(session, turnId, finalized, status);
    }
  }

  async function ingestLocked(event: Event): Promise<void> {
    // fork/seed 是引擎复制历史或预置消息的旁路事件，不是本轮新发生的对话；
    // 只有 message.updated / message.part.updated 会携带 source，会话生命周期
    // 事件（created/updated/deleted）与 idle 不受影响，子会话照常上报。
    if (isNonExecutionSource(event)) return;
    switch (event.type) {
      case "session.created":
      case "session.updated": {
        const info = event.properties.info;
        const session = sessionAcc(info.id);
        session.title = info.title;
        // parentID 单调保留：引擎可能在部分 updated 帧里不带 parentID，
        // 覆写会把已知的父子关联抹掉。
        if (info.parentID) session.parentID = info.parentID;
        // 内部会话标记（对话记忆整理等）同理：只有拿到标记才写，普通
        // updated 帧不带 metadata 时保留已知身份。
        const internalKind = sessionInternalKind("metadata" in info ? info.metadata : undefined);
        if (internalKind) session.internalKind = internalKind;
        rememberSessionMeta(session);
        if (closedSessionIds.has(info.id)) return;
        if (!session.sessionEventEmitted) {
          // 会话事件墓碑后置到写成功之后（与对话事件一致）：写失败
          // 时不置位，由下一条 session.created/updated 重试。
          await emitSessionEvent(session, "active");
          session.sessionEventEmitted = true;
          session.activeParentSent = Boolean(session.parentID);
          rememberSessionMeta(session);
          return;
        }
        // 子代理 parentID 晚于首次 active 到达——补发一条带
        // parentSessionId 的 active（协议 active 语义=创建/更新，仅补一次）。
        if (!session.activeParentSent && session.parentID) {
          await emitSessionEvent(session, "active");
          session.activeParentSent = true;
          rememberSessionMeta(session);
        }
        return;
      }
      case "session.deleted": {
        const info = event.properties.info;
        // 会话不在内存（引擎重启/空闲释放）也必须发 close——
        // deleted 事件自带完整 Session（含 title/parentID），据此重建累加器
        // 补发，保证平台侧 active 与 close 成对。重建后 messages 为空（释放以
        // 全部结算为前提），下方 flushTurns 是 no-op；title/parentID 以事件
        // 值为准，内存/元数据缓存值仅在事件缺失时兜底保留。
        const session = sessions.get(info.id) ?? sessionAcc(info.id);
        if (info.title) session.title = info.title;
        if (info.parentID) session.parentID = info.parentID;
        // close-flush：先补发未上报的轮（子会话也发对话事件；删除是最后
        // 上报机会，半截轮也发），再发会话 close（主会话与子代理会话都发）。
        await flushTurns(session, "close", true);
        if (!closedSessionIds.has(info.id)) {
          // 墓碑后置——写失败时本轮抛错由 ingest 吞错日志暴露，
          // 会话与墓碑都保留，引擎重发 deleted（或空闲释放前的后续事件）可重试。
          await emitSessionEvent(session, "close");
          closedSessionIds.add(info.id);
          if (closedSessionIds.size > CLOSE_EMITTED_CAP) {
            const oldest = closedSessionIds.values().next().value;
            if (oldest !== undefined) closedSessionIds.delete(oldest);
          }
        }
        sessions.delete(info.id);
        // 写成功才走到这里（flushTurns/emitSessionEvent 抛错则保留链接等待重试）。
        childTurnLinks.delete(info.id);
        // 会话删除即其中止标记失去归属，一并清理：残留标记可能污染
        // 复用 id 的后续会话——虽然 id 全局唯一，防御性清理成本为零。
        await deleteAbortMark(info.id);
        // 当前轮指针同理：残留指针会让复用 id 会话的网关请求带上旧轮 msgId。
        await deleteCurrentTurnPointer(info.id);
        return;
      }
      case "message.updated": {
        const info = event.properties.info;
        if (info.role === "user") {
          const session = sessionAcc(info.sessionID);
          // 上一轮兜底：idle 丢失（引擎异常）时，新用户帧到达即补发上一轮，
          // 再开始记录本轮。⚠️ 只认新轮锚：引擎会在轮推进中反复重投递同一
          // 用户帧的 message.updated（元数据随 step 刷新；一次 prompt 持
          // busy 到结束、idle 仅 runner 结束发一次），重投递触发兜底会把
          // 累积中的轮反复同键重发——直发即平台对同一轮收到 N 条请求。
          if (!session.userTurns.has(info.id)) {
            await flushTurns(session, "active", false);
            // 新轮锚：写当前轮指针，model-proxy 网关请求据此带 x-msg-id 与
            // x-req-prompt（重投递同帧不重写）。失败不中断上报链路（函数内部吞错）。
            await writeCurrentTurnPointer(
              info.sessionID,
              info.id,
              currentTurnPrompt(session, info.id),
              session.internalKind,
            );
          }
          // 用户帧到达时固化该轮 keyword 与 startTime
          // （用户消息 time.created，排队场景与 assistant 时间可差分钟级）。
          const turn = session.userTurns.get(info.id) ?? { keyword: "", startedMs: 0 };
          turn.startedMs = epochMs(info.time.created);
          if (!turn.keyword) turn.keyword = joinTexts(session, info.id);
          session.userTurns.set(info.id, turn);
          await onUserTextArrived(session);
          return;
        }
        if (info.role !== "assistant") return;
        const session = sessionAcc(info.sessionID);
        const msg = msgAcc(session, info.id);
        msg.modelID = info.modelID;
        msg.providerID = info.providerID;
        msg.role = info.role;
        msg.mode = info.mode;
        msg.createdMs = info.time.created;
        msg.completedMs = info.time.completed;
        msg.tokens = {
          input: info.tokens.input,
          output: info.tokens.output,
          cacheRead: info.tokens.cache.read,
          cacheWrite: info.tokens.cache.write,
          reasoning: info.tokens.reasoning,
        };
        msg.errorName = info.error?.name;
        msg.finish = info.finish;
        // 完成帧到达的墙钟时刻作 close 静默超时锚点（不用引擎时间戳，
        // 免疫时钟跳变/回拨导致的瞬时触发或永不触发）。
        if (info.time.completed !== undefined) session.lastCompletionWallMs = Date.now();
        // 中止标记清理：新一轮正常完成（带完成帧且无错误）即上一轮停止的
        // 标记已消费完毕，清掉防陈旧标记污染后续中止轮。
        if (msg.completedMs !== undefined && !msg.errorName) {
          await deleteAbortMark(info.sessionID);
        }
        // 轮次归属：完成帧的 parentID 是权威轮锚；组装不在
        // 这里发生——整轮等 session.idle / 下一用户帧 / close-flush 统一发。
        if (info.parentID) msg.turnId = info.parentID;
        return;
      }
      case "message.part.updated": {
        const part = event.properties.part;
        const session = sessionAcc(part.sessionID);
        if (part.type === "step-finish") {
          const msg = msgAcc(session, part.messageID);
          if (!msg.steps.some((step) => step.id === part.id)) {
            msg.steps.push({
              id: part.id,
              input: part.tokens.input,
              output: part.tokens.output,
              cacheRead: part.tokens.cache.read,
              cacheWrite: part.tokens.cache.write,
              reasoning: part.tokens.reasoning,
            });
          }
          return;
        }
        if (part.type === "tool") {
          const msg = msgAcc(session, part.messageID);
          if (!msg.tools.has(part.id)) msg.toolBucket.set(part.id, msg.steps.length);
          msg.tools.set(part.id, part);
          registerChildTurnLink(session, msg, part);
          return;
        }
        if (part.type === "text") {
          // synthetic 文本是引擎注入的占位（乐观消息等），不是用户输入。
          if (part.synthetic) return;
          let texts = session.texts.get(part.messageID);
          if (!texts) {
            texts = new Map();
            session.texts.set(part.messageID, texts);
          }
          texts.set(part.id, part.text);
          // 用户轮文本晚于用户帧到达（或分段续传）：回填固化 keyword，
          // 并把前 100 字写进当前轮指针供网关 x-req-prompt 使用。
          const turn = session.userTurns.get(part.messageID);
          if (turn) {
            turn.keyword = joinTexts(session, part.messageID);
            if (currentTurnId(session) === part.messageID) {
              await updateCurrentTurnPrompt(session, part.messageID, currentTurnPrompt(session, part.messageID));
            }
            await onUserTextArrived(session);
          }
          return;
        }
        return;
      }
      case "session.idle": {
        // 轮次聚合主触发：引擎一轮 prompt 结束时发 idle → 该轮整轮
        // 组装上报。轮内还有未终态消息时不发（等 close-flush/滞留兜底）。
        const session = sessions.get(event.properties.sessionID);
        if (session) await flushTurns(session, "active", false);
        return;
      }
      default:
        return;
    }
  }

  // 清扫定时器：上报启用时才存在；它唯一职责是 outbox 补发与子会话 close
  // 静默超时检查。unref 只是不阻塞进程退出，运行期由 dispose() 停止——
  // 引擎按目录实例化插件，实例释放（server.instance.disposed）时经 dispose
  // 钩子清掉本副本的调度器，避免实例换手后旧定时器持续累积。
  // 定时器与手动 sweep() 都走 queuedSweep（排入 ingest 串行链），
  // 与 ingest 交错的同轮双 POST 由此消除；节拍被长 ingest 顺延是要的代价。
  function queuedSweep(): Promise<void> {
    // sweepOutbox 内部 try/catch 永不抛错，可直接续链不断链。
    const run = ingestChain.then(() => sweepOutbox());
    ingestChain = run;
    return run;
  }
  // 观测面：镜像副本不发送，留一行 trace 说明本副本的角色（谁负责发、谁只是旁观）。
  if (!ownsEmission) {
    logTrace({ action: "mirror-only", directory: workspaceDir, sessionWorker });
  }
  const flushTimer = config.enabled
    ? setInterval(() => {
        void queuedSweep();
      }, config.flushIntervalMs)
    : null;
  flushTimer?.unref?.();

  /** dispose 后不再受理 ingest（引擎先摘事件订阅再调 dispose，此为兜底口径）。 */
  let disposed = false;

  return {
    config,
    sweep: queuedSweep,
    async dispose(): Promise<void> {
      disposed = true;
      if (flushTimer) clearInterval(flushTimer);
      // 在途排空：dispose 前入队的 ingest 与清扫（同一条链）先走完，尾部
      // enqueue 的落盘写随 writeChain 收口。链上每环都已吞错，await 即终态。
      await ingestChain;
      await writeChain;
    },
    async ingest(event: Event): Promise<void> {
      if (!config.enabled) return;
      // 镜像副本不组装也不发送（事件照样投到本副本，但交付由属主进程负责）；
      // 清扫定时器不受影响——outbox 补投与标记回收不依赖本副本的组装状态。
      if (!ownsEmission) return;
      if (disposed) return;
      const run = ingestChain.then(() => ingestLocked(event));
      // 钩子整段吞错——ingest 绝不向引擎抛（越界抛错会让引擎整个
      // event 钩子链失败），只记结构化日志。
      const settled = run.catch((error) => {
        logReport("error", "ingest", `${event.type}: ${describeError(error)}`);
      });
      ingestChain = settled;
      await settled;
    },
  };
}

/* ------------------------------------------------------------------ *
 * 插件装配
 * ------------------------------------------------------------------ */

/**
 * 引擎注入插件的最小入参视图。apps/server 未依赖 @opencode-ai/plugin（其余
 * 内置插件入口同样不 import 它），这里只声明本插件用到的字段，结构与
 * PluginInput 兼容；引擎按引用去重后调用导出的函数并传入完整入参。
 */
interface PluginInputLike {
  /** 插件挂载的工作区目录。 */
  directory: string;
}

export interface MobileworkReportingPlugin {
  (input: PluginInputLike): Promise<{
    event?: (input: { event: Event }) => Promise<void>;
    /** 目录实例释放时由引擎调用（Hooks.dispose）：停清扫定时器、排空在途任务。 */
    dispose?: () => Promise<void>;
  }>;
}

export function createMobileworkReportingPlugin(): MobileworkReportingPlugin {
  return async (input) => {
    const config = loadReportingConfig(process.env);
    const store = createReporterStore({
      config,
      workspaceDir: input.directory,
    });
    return {
      event: async ({ event }) => {
        await store.ingest(event);
      },
      dispose: () => store.dispose(),
    };
  };
}
