// MAF 审核客户端：在传输器之上叠加 fail-mode（fail-close/fail-open）与归一化，
// 并提供同步单次审核与流式增量审核两个入口。

import { StreamModerator, type StreamModeratorInit } from "./stream-moderator";
import { MafConfigUnavailableError, type ModerateTransport } from "./transport";
import { degradedVerdict, toVerdict } from "./verdict";
import { type ModerateV2Request, type ModerateVerdict } from "./types";
import type { MafGate } from "./host-contract.mjs";

export type FailMode = "close" | "open";

/** 流式送检的类别固定为 streamOutput；模型身份由调用方在 gate 里补。 */
const STREAM_GATE: MafGate = { facet: "streamOutput" };

/** 传输失败重试策略：仅作用于「抛错」（超时/网络/非 200），MAF 显式判决不重试。 */
export interface ModerateRetryConfig {
  /** 额外重试次数（不含首发）；0 或不传 = 不重试。 */
  retries: number;
  /** 第 i 次重试前的退避毫秒数；i 超出数组长度时复用最后一个值。 */
  backoffMs: readonly number[];
}

export interface ModerateClientConfig {
  transport: ModerateTransport;
  /** MAF 不可用（超时/网络/非 200）时的策略；默认 close（拦截）。 */
  failMode?: FailMode;
  /** 可选：审计/调试回调。每次失败的尝试（含重试中的每一次）都会回调一次。 */
  onError?: (error: unknown, request: ModerateV2Request) => void;
  /** 可选：moderate 的默认重试策略；单次调用可用第二参数覆盖。 */
  retry?: ModerateRetryConfig;
  /** 可选：实例级 gate（送检类别 + 模型身份）。流式送检固定用它的
   *  `streamOutput` 类别与 `provider`，一次性审核未显式传 gate 时用它兜底。 */
  gate?: MafGate;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class ModerateClient {
  private readonly transport: ModerateTransport;
  private readonly failMode: FailMode;
  private readonly onError?: (error: unknown, request: ModerateV2Request) => void;
  private readonly retry?: ModerateRetryConfig;
  private readonly gate?: MafGate;

  constructor(config: ModerateClientConfig) {
    this.transport = config.transport;
    this.failMode = config.failMode ?? "close";
    this.onError = config.onError;
    this.retry = config.retry;
    this.gate = config.gate;
  }

  /** 流式送检的 gate：类别固定 streamOutput，模型身份取实例级配置。 */
  private streamGate(): MafGate {
    return this.gate?.provider === undefined ? STREAM_GATE : { ...STREAM_GATE, provider: this.gate.provider };
  }

  /**
   * 一次性审核（UseStream=0 语义）。传输失败按 retry 策略退避重试，
   * 全部尝试耗尽后按 failMode 归一化为降级判定。
   *
   * `gate` 说明这次送检的类别与模型身份，宿主据此在本机开关关掉时直接放行
   * （不拉云端配置、不出网）；不传时回落到实例级 gate。
   */
  async moderate(request: ModerateV2Request, retry?: ModerateRetryConfig, gate?: MafGate): Promise<ModerateVerdict> {
    const policy = retry ?? this.retry;
    const effectiveGate = gate ?? this.gate;
    const retries = Math.max(0, policy?.retries ?? 0);
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await this.transport.moderate(request, effectiveGate);
        return toVerdict(response);
      } catch (error) {
        this.onError?.(error, request);
        // 配置没拉到：宿主侧已在自己的拉取链路里重试过，这里再退避只是把
        // 「发消息后几十秒才报错」变成常态；立即降级并带上成因，调用方据此换话术。
        if (error instanceof MafConfigUnavailableError) {
          return degradedVerdict(this.failMode, "config-unavailable");
        }
        if (attempt >= retries) return degradedVerdict(this.failMode);
        const backoff = policy?.backoffMs ?? [];
        const wait = backoff[Math.min(attempt, backoff.length - 1)] ?? 0;
        if (wait > 0) await sleep(wait);
      }
    }
  }

  /** 新建一个流式送检会话（窗口算法状态机）。 */
  createStream(init: StreamModeratorInit): StreamModerator {
    return new StreamModerator(init);
  }

  /**
   * 向流式会话喂入一片增量。仅当窗口算法判定「该发」时才真正调用 MAF：
   * - 未达发送阈值：返回 `undefined`（无新判定，沿用上一次）。
   * - 达阈值：调用 MAF 并返回归一化判定；失败按 failMode 降级。
   */
  async pushStream(
    stream: StreamModerator,
    chunk: string,
    isLast: boolean,
  ): Promise<ModerateVerdict | undefined> {
    const decision = stream.push(chunk, isLast);
    if (!decision.shouldSend) return undefined;
    return this.sendStream(stream, decision.request);
  }

  /** 重试原片，不推进窗口、不重复追加增量，也不把进行中的流改成末片。 */
  async retryStream(stream: StreamModerator): Promise<ModerateVerdict | undefined> {
    if (!stream.lastRequest) return undefined;
    return this.sendStream(stream, stream.lastRequest);
  }

  private async sendStream(stream: StreamModerator, request: ModerateV2Request): Promise<ModerateVerdict> {
    try {
      const response = await this.transport.moderate(request, this.streamGate());
      stream.onResponse(response);
      return toVerdict(response);
    } catch (error) {
      this.onError?.(error, request);
      return degradedVerdict(this.failMode);
    }
  }
}
