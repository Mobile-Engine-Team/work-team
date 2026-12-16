import { subscribeIdentityRevocation } from "@/app/lib/execution-identity";
import type { UIMessage } from "ai";

import { SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX } from "../../../../app/types";
import {
  resolveMobileWorkError,
  type MobileWorkError,
} from "../../shared/errors/mobilework-error";
import {
  classifyRetryNetworkCheck,
  type RetryNetworkProbeResult,
} from "./retry-policy";

// 重试阈值处的网络检测(每轮 run 一次),方案见 prds/session-retry-network-check.md。

// 「每轮 run 只检一次」的守卫:key = `${workspaceId}:${sessionId}`。
// 所有权与生命周期:
// - 写:claimRetryNetworkCheck(event-router session.status 达重试阈值的分支);
// - 读:仅本守卫自身(claim 时查重);
// - 清:resetRetryNetworkCheck —— event-router 在状态离开 retry(恢复 / idle / 新一轮)
//   时复位,session-sync 在检测不通自动终止 run 时复位,下一轮可重新检测。
// 模块级(进程级)而非 sync entry 级:key 自带 workspaceId+sessionId 天然跨工作区隔离,
// 且每条 key 在状态离开 retry 时即被复位,不随时间累积。
const checkedRunKeys = new Set<string>();

// 首次 retry 发起的探测 Promise：SRS 4.2 BR-09 要求第一次 retry 就探测、不可达立即停；
// 但「可达 → 可能是上游故障」的提示只在第 3 次用户出口时才有意义。探测只发一次，
// 第 3 次复用同一个 Promise，避免同一轮重复探测（SES-30「每轮只检一次」）。
const retryNetworkProbes = new Map<string, Promise<RetryNetworkCheckOutcome>>();
// 「第 3 次的呈现已经排过队」的守卫，防止第 4、5 次 retry 重复插同一条气泡。
const retryNetworkPresented = new Set<string>();

// 本轮重试序列首个 retry 状态的出现时间。用途:归因查询(modelProxyStreamOutcomes)
// 的 since 窗口下界——掐流结局的 finishedAt 略早于首个 retry 事件(掐流 → 引擎识别
// → 发布状态),故读取时留提前量(见 RETRY_SEQUENCE_SINCE_SLACK_MS)。
// 生命周期与 checkedRunKeys 一致:note 于任意 retry 状态,reset 时一并清除。
const retrySequenceStartedAt = new Map<string, number>();

const RETRY_SEQUENCE_SINCE_SLACK_MS = 15_000;

export function retryNetworkCheckKey(workspaceId: string, sessionId: string): string {
  return `${workspaceId}:${sessionId}`;
}

/** 返回 true 表示本轮尚未检测过、本次调用获得检测权;否则 false(已在检 / 已检过)。 */
export function claimRetryNetworkCheck(key: string): boolean {
  if (checkedRunKeys.has(key)) return false;
  checkedRunKeys.add(key);
  return true;
}

export function resetRetryNetworkCheck(key: string): void {
  checkedRunKeys.delete(key);
  retrySequenceStartedAt.delete(key);
  retryDiagnosticMessageIds.delete(key);
  retryNetworkProbes.delete(key);
  retryNetworkPresented.delete(key);
}

export function noteRetryNetworkProbe(key: string, probe: Promise<RetryNetworkCheckOutcome>): void {
  retryNetworkProbes.set(key, probe);
}

export function retryNetworkProbe(key: string): Promise<RetryNetworkCheckOutcome> | null {
  return retryNetworkProbes.get(key) ?? null;
}

/** 第 3 次出口的呈现权：同一轮只允许一次。 */
export function claimRetryNetworkPresentation(key: string): boolean {
  if (retryNetworkPresented.has(key)) return false;
  retryNetworkPresented.add(key);
  return true;
}

/** 记录本轮重试序列的起点（幂等：只在首个 retry 状态落笔）。 */
export function noteRetrySequenceStart(key: string, now = Date.now()): void {
  if (!retrySequenceStartedAt.has(key)) retrySequenceStartedAt.set(key, now);
}

// 本轮重试注入的「瞬态诊断气泡」消息 id(见 TRANSIENT_RETRY_DIAGNOSTIC_ERROR_IDS)。
// 注入是单向的,而气泡文案(「网络检测正常,仍在重试」)只在重试进行中成立——重试成功、
// 流式恢复后它就是过时信息,须撤回。id 记在本模块的每轮状态里,重试恢复为 busy 时
// 由 event-router 取走并按 isTransientRetryDiagnosticMessage 精确删除。
// 生命周期与 checkedRunKeys 一致:note 于阈值处注入,retry-network-check reset 时清除。
const retryDiagnosticMessageIds = new Map<string, string>();

export function noteRetryDiagnosticMessage(key: string, messageId: string): void {
  retryDiagnosticMessageIds.set(key, messageId);
}

/** 取走本轮记录的诊断气泡 id(无记录返回 null)。take 而非 peek:恢复只处理一次。 */
export function takeRetryDiagnosticMessage(key: string): string | null {
  const messageId = retryDiagnosticMessageIds.get(key);
  if (messageId === undefined) return null;
  retryDiagnosticMessageIds.delete(key);
  return messageId;
}

/**
 * 重试期间注入、恢复后应撤回的瞬态诊断身份(registry id)。
 * - sessionRetryNetworkOk:阈值处网络检测「可达,可能是上游故障,仍在重试」;
 * - modelStreamIdleTimeout / modelStreamEmpty:阈值处命中 model-proxy 死流归因的
 *   替换呈现(掐流 / 空响应),同样只在重试中成立。
 * 注意 attempt≥10 终局(sessionRetryExhausted)复用同一个消息 id 覆写内容——它不在
 * 这个集合里,撤回谓词认的是消息内容身份而非 id 本身,终局错误不会被误删。
 */
const TRANSIENT_RETRY_DIAGNOSTIC_ERROR_IDS = new Set([
  "sessionRetryNetworkOk",
  "modelStreamIdleTimeout",
  "modelStreamEmpty",
]);

function partMobileWorkErrorId(part: UIMessage["parts"][number]): string | null {
  if (part.type !== "text") return null;
  // registry 气泡的 providerMetadata 是平铺结构 { opencode: {...}, mobilework: {...} }
  // (见 createSessionErrorUIMessage),mobilework 是顶层键、不在 opencode 内。
  const providerMetadata = part.providerMetadata as unknown;
  if (!providerMetadata || typeof providerMetadata !== "object") return null;
  const mobilework = Reflect.get(providerMetadata, "mobilework") as unknown;
  if (!mobilework || typeof mobilework !== "object") return null;
  const id = Reflect.get(mobilework, "id");
  return typeof id === "string" ? id : null;
}

/** 消息是否为本轮重试的瞬态诊断气泡:合成错误消息 + registry id 在瞬态集合内。 */
export function isTransientRetryDiagnosticMessage(message: UIMessage): boolean {
  if (!message.id.startsWith(SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX)) return false;
  return message.parts.some((part) => {
    const id = partMobileWorkErrorId(part);
    return id !== null && TRANSIENT_RETRY_DIAGNOSTIC_ERROR_IDS.has(id);
  });
}

/** 从 transcript 中撤回指定 id 的瞬态诊断气泡(内容已非瞬态或不存在时原样返回)。 */
export function retractRetryDiagnosticMessage(
  messages: UIMessage[],
  messageId: string,
): UIMessage[] {
  if (!messages.some((message) => message.id === messageId)) return messages;
  return messages.filter((message) =>
    message.id !== messageId || !isTransientRetryDiagnosticMessage(message),
  );
}

/**
 * 本轮重试序列的归因窗口下界（含 15s 提前量，覆盖「掐流 → 引擎发布 retry」的
 * 处理延迟）。本轮尚未见过 retry 状态时返回 null，调用方用兜底窗口。
 */
export function retrySequenceSince(key: string): number | null {
  const startedAt = retrySequenceStartedAt.get(key);
  return startedAt === undefined ? null : startedAt - RETRY_SEQUENCE_SINCE_SLACK_MS;
}

async function probeDesktop(command: string): Promise<RetryNetworkProbeResult> {
  if (typeof window === "undefined") return { reachable: null, target: null };
  const invoke = window.__MOBILEWORK_ELECTRON__?.invokeDesktop;
  if (!invoke) return { reachable: null, target: null };
  try {
    const result: unknown = await invoke(command);
    if (!result || typeof result !== "object") return { reachable: null, target: null };
    const target = Reflect.get(result, "target");
    const normalizedTarget = typeof target === "string" && target ? target : null;
    // officeNetworkCheck 未配置端点 / 显式禁用时返回 skipped=true,按「探测不可用」处理。
    if (Reflect.get(result, "skipped") === true) return { reachable: null, target: normalizedTarget };
    const reachable = Reflect.get(result, "reachable");
    return {
      reachable: typeof reachable === "boolean" ? reachable : null,
      target: normalizedTarget,
    };
  } catch {
    // 桌面主进程版本早于当前渲染包 / helper 不可用:fail-open,不干预重试。
    return { reachable: null, target: null };
  }
}

export type RetryNetworkCheckOutcome =
  /** 探测不可用(非桌面端等):不干预,行为与旧版一致。 */
  | { kind: "skip" }
  /** 网络可达:提示「可能是上游故障」,继续重试。 */
  | { kind: "reachable"; presentation: MobileWorkError }
  /** 网络不可达:提示后自动终止,gate 目标用于横幅展示。 */
  | { kind: "unreachable"; presentation: MobileWorkError; target: string | null };

/** 并行探测内网 + 公网,并把判定翻译成带错误码的展示对象。任何一步失败都 fail-open 成 skip。 */
export async function evaluateRetryNetworkCheck(): Promise<RetryNetworkCheckOutcome> {
  const [office, internet] = await Promise.all([
    probeDesktop("officeNetworkCheck"),
    probeDesktop("internetNetworkCheck"),
  ]);
  const verdict = classifyRetryNetworkCheck({ office, internet });
  if (verdict.kind === "skip") return { kind: "skip" };
  if (verdict.kind === "reachable") {
    return { kind: "reachable", presentation: resolveMobileWorkError("sessionRetryNetworkOk") };
  }
  const errorId = verdict.reason === "both"
    ? "sessionRetryNetworkBothDown"
    : verdict.reason === "office"
      ? "sessionRetryNetworkOfficeDown"
      : "sessionRetryNetworkInternetDown";
  return {
    kind: "unreachable",
    presentation: resolveMobileWorkError(errorId, { target: verdict.target ?? "" }),
    target: verdict.target,
  };
}

// 身份撤销只清本轮内存，保留订阅者。连接交接不会触发此清理。
subscribeIdentityRevocation(() => {
  checkedRunKeys.clear();
  retryNetworkProbes.clear();
  retryNetworkPresented.clear();
  retrySequenceStartedAt.clear();
  retryDiagnosticMessageIds.clear();
});
