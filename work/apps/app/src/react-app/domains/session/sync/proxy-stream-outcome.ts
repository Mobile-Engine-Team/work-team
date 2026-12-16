import { invokeDesktopCommand } from "@/app/lib/desktop";
import {
  resolveMobileWorkError,
  withDiagnosticMetadata,
  type MobileWorkError,
  type MobileWorkErrorId,
} from "../../shared/errors/mobilework-error";

// 「模型流被签名代理判定为死流」的渲染层归因。
//
// 背景：desktop model-proxy 对两类死流 destroy 下游（model-proxy.mjs 的
// pipeUpstreamToClient，行为契约见 fix-record
// 2026-08-02-session-zombie-turn-silent-stream-cut.md——明确不注入 SSE 错误帧）：
// - `idle-timeout`：连续 streamIdleTimeoutMs(180s) 零字节，流被判定已死；
// - `empty-stream`：上游 200 但整条流零字节（响应头正常、body 空）。
// 引擎看到的都是 socket 断连，进入无限重试；渲染层若只看引擎事件，无法分辨
// 「网关死流」与「普通网络故障」。归因事实的权威源是产出层（§2.5）：
// model-proxy 把每条流的结局记入 recentStreamOutcomes，经 modelProxyStreamOutcomes
// IPC 暴露；本模块是它唯一的渲染层消费点，也是 reason → 展示身份映射的唯一一处。
//
// 查询一律 fail-open：web 运行时 / 旧版主进程 / 任何 IPC 异常都返回 null，
// 调用方回落到既有通用呈现，行为不劣化。旧版主进程只会产出 idle-timeout 结局，
// 新增 reason 对它天然无害。

export type ModelProxyStreamOutcome = {
  providerId: string;
  host: string;
  reason: string;
  bytes: number;
  durationMs: number;
  finishedAt: number;
};

// 与 model-proxy.mjs 的 DEFAULT_STREAM_IDLE_TIMEOUT_MS(180s) 对应。代理在 Electron
// 主进程，渲染层不能 import，文案参数在此显式声明；代理阈值调整时需同步此处。
export const PROXY_STREAM_IDLE_TIMEOUT_MINUTES = 3;

// since 兜底窗口：按 5 次重试 × 180s 掐流 + 退避估算约 16 分钟，这里留一倍余量。
// 仅在重试序列起点不可追踪时（如页面刷新后直接进入重试风暴）使用。
export const PROXY_OUTCOME_FALLBACK_WINDOW_MS = 35 * 60_000;

function asOutcome(value: unknown): ModelProxyStreamOutcome | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (typeof record.reason !== "string" || typeof record.finishedAt !== "number") return null;
  return {
    providerId: typeof record.providerId === "string" ? record.providerId : "",
    host: typeof record.host === "string" ? record.host : "",
    reason: record.reason,
    bytes: typeof record.bytes === "number" ? record.bytes : 0,
    durationMs: typeof record.durationMs === "number" ? record.durationMs : 0,
    finishedAt: record.finishedAt,
  };
}

/**
 * 代理判定的死流 reason → 渲染层展示身份的唯一映射。model-proxy 新增死法时
 * 只改这张表：键必须与 model-proxy.mjs 的 finish(reason) 字面量一致，值是
 * mobilework-error 注册表身份。
 */
const DEAD_STREAM_PRESENTATION = {
  "idle-timeout": "modelStreamIdleTimeout",
  "empty-stream": "modelStreamEmpty",
} as const satisfies Record<string, MobileWorkErrorId>;

export type ProxyDeadStreamReason = keyof typeof DEAD_STREAM_PRESENTATION;

/** reason 已收窄到映射表里的死流结局——只有这种结局才有展示身份。 */
export type ModelProxyDeadStreamOutcome = ModelProxyStreamOutcome & {
  reason: ProxyDeadStreamReason;
};

function isDeadStreamOutcome(
  outcome: ModelProxyStreamOutcome,
): outcome is ModelProxyDeadStreamOutcome {
  return outcome.reason in DEAD_STREAM_PRESENTATION;
}

/**
 * 在近期流结局里找最新一条**死流**（见 DEAD_STREAM_PRESENTATION）且
 * finishedAt >= since 的记录。纯函数，直接可测。跨会话的并发 run 可能产生他人的
 * 死流记录——桌面端单活跃 run 是常态，残余误归因只影响文案选档（每条都是真实
 * 发生过的死流），不影响 abort/重试行为。
 */
export function classifyProxyStreamOutcomes(
  outcomes: unknown,
  input: { since: number },
): ModelProxyDeadStreamOutcome | null {
  if (!Array.isArray(outcomes)) return null;
  let latest: ModelProxyDeadStreamOutcome | null = null;
  for (const raw of outcomes) {
    const outcome = asOutcome(raw);
    if (!outcome || !isDeadStreamOutcome(outcome)) continue;
    if (outcome.finishedAt < input.since) continue;
    if (!latest || outcome.finishedAt > latest.finishedAt) latest = outcome;
  }
  return latest;
}

/** 查询桌面主进程近期的模型流死流结局；不可用/异常一律 fail-open 为 null。 */
export async function queryRecentProxyDeadStream(input: {
  since: number;
}): Promise<ModelProxyDeadStreamOutcome | null> {
  try {
    const result = await invokeDesktopCommand<{ outcomes?: unknown }>("modelProxyStreamOutcomes");
    return classifyProxyStreamOutcomes(result?.outcomes, { since: input.since });
  } catch {
    return null;
  }
}

/**
 * 命中死流归因时的展示对象：按 reason 选注册表身份（掐流 modelStreamIdleTimeout /
 * MW104032002，空响应 modelStreamEmpty / MW104032003），诊断字段带
 * provider/host/duration/reason，「复制诊断信息」可直接定位到具体网关与死法。
 *
 * minutes 只对掐流文案有意义（空响应通常几秒内就返回了，谈「N 分钟未响应」会把
 * 用户引向错误的排查方向），故按 reason 分别给参数。
 */
export function resolveProxyDeadStreamPresentation(
  outcome: ModelProxyDeadStreamOutcome,
  retryCount: number,
): MobileWorkError {
  const params: Record<string, string | number> = outcome.reason === "idle-timeout"
    ? { minutes: PROXY_STREAM_IDLE_TIMEOUT_MINUTES, count: retryCount }
    : { count: retryCount };
  return withDiagnosticMetadata(
    resolveMobileWorkError(DEAD_STREAM_PRESENTATION[outcome.reason], params),
    {
      causeCode: "modelProxyDeadStream",
      diagnosticMessage:
        `provider=${outcome.providerId} host=${outcome.host} reason=${outcome.reason} `
        + `durationMs=${outcome.durationMs} bytes=${outcome.bytes} finishedAt=${outcome.finishedAt}`,
    },
    "session",
  );
}
