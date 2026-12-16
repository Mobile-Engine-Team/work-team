// 流式送检的窗口节流状态机。窗口策略源自 golang/python SDK 的 ModerateStream，
// 报文按现网 /v2/moderate 增量契约发送（见 MAF 排查手册）：
// 边流边审，但不是每片都打 MAF——累积到窗口阈值（初始 10，每发一次 ×2 指数退避）
// 或首片 / 末片时才发；每次只发送「上次发送后新增的文本」。
//
// 窗口策略与上游 SDK 的两点偏离，都是为了「渲染层先审后揭示」这个用法：上游只求省调用量，
// 而这里每次送检同时也是一次上屏，送检间隔即用户看到的流式刷新间隔。
//   1. 退避有上限（MAX_WINDOW）：纯 ×2 退避会把窗口推到 640/1280 码点，长回答后半段
//      变成「静默很久 → 整段跳出来」，流式观感全失。
//   2. 增加时间维度（MAX_INTERVAL_MS）：码点数与时间**任一**到达即发。慢模型下即使
//      迟迟凑不满窗口，也不会出现长时间静默。
// 二者合起来把送检频率钳在「每 MAX_WINDOW 码点或每 MAX_INTERVAL_MS」，调用量仍远低于
// 逐 token 送检。
//
// 本状态机是纯逻辑（不含传输）：喂入 chunk → 告知是否该发、发什么；
// 拿到响应后回填 MsgID。窗口长度以 Unicode 码点计（比字节更贴合中文直觉）。

import { UseStream, type MessageV2, type ModerateV2Request, type ModerateV2Response } from "./types";

const BASE_WINDOW = 10;
const EXPONENT = 2;
/** 指数退避的窗口上限（码点）。 */
const MAX_WINDOW = 40;
/** 距上次送检超过这么久且有暂扣内容，即便没凑满窗口也发。 */
const MAX_INTERVAL_MS = 400;

function codePointLength(text: string): number {
  return Array.from(text).length;
}

export interface StreamModeratorInit {
  /** 送检方向对应的 message 模板（Role/ContentType/Scene 等由调用方给定）。 */
  message: Omit<MessageV2, "Content">;
  scene?: string;
  history?: MessageV2[];
  extensions?: Record<string, string>;
  /** 窗口退避上限（码点），默认 MAX_WINDOW。 */
  maxWindow?: number;
  /** 时间触发阈值（毫秒），默认 MAX_INTERVAL_MS。 */
  maxIntervalMs?: number;
  /** 时钟，仅供测试注入以取得确定性。 */
  now?: () => number;
}

/** push 的结果：是否应发送，以及要发送的请求。 */
export type PushResult =
  | { shouldSend: false }
  | { shouldSend: true; request: ModerateV2Request };

export class StreamModerator {
  private pending = "";
  private sendLen = 0;
  private window = BASE_WINDOW;
  private msgId = "";
  private request: ModerateV2Request | undefined;
  /** 上次送检时刻；null 表示还没发过（首片必发，时间触发无从谈起）。 */
  private lastSentAt: number | null = null;
  private readonly init: StreamModeratorInit;
  private readonly maxWindow: number;
  private readonly maxIntervalMs: number;
  private readonly now: () => number;

  constructor(init: StreamModeratorInit) {
    this.init = init;
    this.maxWindow = init.maxWindow ?? MAX_WINDOW;
    this.maxIntervalMs = init.maxIntervalMs ?? MAX_INTERVAL_MS;
    this.now = init.now ?? (() => Date.now());
  }

  /** 最近一片的原始请求，重试必须保持内容、MsgID 和 UseStream 不变。 */
  get lastRequest(): ModerateV2Request | undefined {
    return this.request;
  }

  /** 最近一次实际送检的增量；首片发送前为空。 */
  get submitted(): string {
    return this.request?.Message.Content ?? "";
  }

  /** 是否有已累积但尚未送检（因而尚未可揭示）的内容。 */
  get hasPending(): boolean {
    return this.sendLen > 0;
  }

  /**
   * 距时间触发到期还剩多少毫秒。没有暂扣内容、或还没发过第一次时返回 null
   * （无需定时催发）。已过期返回 0。
   *
   * 调用方据此安排一次定时催发：模型停顿时不会有新的 push 来顺带检查时间，
   * 没有这个定时器，最后不足一窗的尾巴会一直扣到整轮结束。
   */
  msUntilDue(): number | null {
    if (!this.hasPending || this.lastSentAt === null) return null;
    const elapsed = this.now() - this.lastSentAt;
    return Math.max(0, this.maxIntervalMs - elapsed);
  }

  /**
   * 喂入一片增量。`isLast` 标记末片（对应 UseStream=2）。
   * 返回是否应发送及要发送的请求；若 shouldSend，内部已推进窗口与重置计数，
   * 调用方拿到响应后需调用 onResponse() 回填 MsgID。
   *
   * 允许喂入空 chunk 作为「定时催发探针」：此时只有时间触发（或末片）才会发送。
   */
  push(chunk: string, isLast: boolean): PushResult {
    this.pending += chunk;
    this.sendLen += codePointLength(chunk);
    // 空 part 不创建流；已创建的流允许用空末片结束。
    if (!this.hasPending && this.lastSentAt === null) return { shouldSend: false };

    const now = this.now();
    // 时间触发：有暂扣内容且距上次送检够久。没有暂扣内容时不发——空转一次送检
    // 既拿不到新内容，又白费一次 MAF 调用。
    const overdue =
      this.hasPending && this.lastSentAt !== null && now - this.lastSentAt >= this.maxIntervalMs;
    // 首片、末片、累计达到窗口阈值、或时间到期时发送。
    const shouldSend = this.sendLen >= this.window || this.lastSentAt === null || isLast || overdue;
    if (!shouldSend) return { shouldSend: false };

    this.sendLen = 0;
    this.lastSentAt = now;
    this.window = Math.min(this.window * EXPONENT, this.maxWindow);

    const request: ModerateV2Request = {
      Message: { ...this.init.message, Content: this.pending },
      UseStream: isLast ? UseStream.LAST : UseStream.STREAMING,
      ...(this.msgId !== "" ? { MsgID: this.msgId } : {}),
      ...(this.init.scene !== undefined ? { Scene: this.init.scene } : {}),
      ...(this.init.history !== undefined ? { History: this.init.history } : {}),
      ...(this.init.extensions !== undefined ? { Extensions: this.init.extensions } : {}),
    };
    this.pending = "";
    this.request = request;
    return { shouldSend: true, request };
  }

  /** 发送成功后回填服务端分配的 MsgID（首次后固定）。 */
  onResponse(response: ModerateV2Response): void {
    if (this.msgId === "" && response.Result.MsgID) {
      this.msgId = response.Result.MsgID;
    }
  }
}
