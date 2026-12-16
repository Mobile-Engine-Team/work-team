// 渲染层输出门控控制器：对单个流式 assistant text/reasoning part 实现「先审后揭示」。
//
// 模型输出经 opencode SSE 以「累积文本快照」形式到达。本控制器：
//   1. 把累积增量喂给共享包的 StreamModerator（窗口算法节流，不是每 token 都打 MAF）；
//   2. 只把「已审通过（并按处置方式脱敏/替换）的文本」作为可展示文本 display；
//   3. 未审的尾巴暂扣，直到下一次窗口发送或末片；
//   4. 命中 BLOCK 时置 blocked，交由渲染层停揭示 + abort；
//   5. MAF 连不上且 degraded 重试耗尽时维持 fail-close：置 blocked（reason=degraded），
//      由渲染层中止本轮并弹出「MAF 不可用」连接暂停流程，把处置权交给用户
//      （见 session-output-gate.ts 的 onReveal 与 MafOutputHost.onDegraded）。
//
// 窗口算法的时间触发只在 push 时被顺带检查，而模型停顿时不会再有 push。所以这里额外
// 挂一个定时催发（scheduleDue）：到期后以空增量再喂一次，把不足一窗的尾巴揭示出去。
//
// 控制器本身不碰 React/Query——feed() 异步跑审核，通过 onReveal 回调把新的
// display 推回渲染层。纯逻辑，可单测。

import {
  ModerateClient,
  MAF_FINAL_OUTPUT_BLOCKED_TEXT,
  StreamModerator,
  maskWords,
  resolveDisposition,
  type BlockAction,
  type ContentTypeValue,
  type ModerateFacet,
  type ModerateReason,
  type ModerateVerdict,
} from "@openwork/maf-shield";
import { ContentType } from "@openwork/maf-shield";
import { runWithBudget } from "@/app/lib/backoff";

export interface OutputGateState {
  /** 当前可展示的累积文本（已审通过 + 处置后）。 */
  display: string;
  /** 是否整段被拦截（渲染层应停揭示 + abort）。 */
  blocked: boolean;
  reason?: ModerateReason;
  masked: boolean;
}

export interface OutputGateInit {
  /** 已装配好送检身份的 client：模型的 provider 经 createMafClient 的 gate 固化在
   *  实例上，宿主据此在本机开关关掉时不拉云端配置、不出网。 */
  client: ModerateClient;
  facet: Extract<ModerateFacet, "output" | "reasoning">;
  action: BlockAction;
  scene?: string;
  /** 会话追踪与用户溯源扩展字段（session_id / run_id / user_custom_info）。 */
  extensions?: Record<string, string>;
  /** 覆盖时间触发阈值（毫秒）。默认取 StreamModerator 的内置值；测试用来缩短等待。 */
  maxIntervalMs?: number;
  /** 覆盖 degraded 重试退避时间（毫秒）。默认 [2000, 4000]；测试用来缩短等待。 */
  retryDelaysMs?: number[];
  /** 审核结论变化时回调；display 只含已审内容。 */
  onReveal: (state: OutputGateState) => void;
}

const ROLE_ASSISTANT = "assistant";

export class OutputGate {
  private readonly client: ModerateClient;
  private readonly action: BlockAction;
  private readonly stream: StreamModerator;
  private readonly onReveal: (state: OutputGateState) => void;
  /** degraded 重试退避时间（毫秒，默认 [2000, 4000]）。 */
  private readonly retryDelays: number[];

  /** 已喂给窗口算法的累积文本长度（用于切出增量）。 */
  private consumed = 0;
  private disposed = false;
  /** 最近一次收到的累积文本（供 finalize 收尾）。 */
  private lastCumulative = "";
  private state: OutputGateState = { display: "", blocked: false, masked: false };
  /** 串行化 feed，避免并发审核导致 display 回退。 */
  private queue: Promise<void> = Promise.resolve();
  /** 定时催发句柄（见文件头说明）。 */
  private dueTimer: ReturnType<typeof setTimeout> | null = null;
  /** 末片在途与审核结束分开；只有结束后控制器才能回收 gate。 */
  private phase: "open" | "finishing" | "finished" = "open";

  constructor(init: OutputGateInit) {
    this.client = init.client;
    this.action = init.action;
    this.onReveal = init.onReveal;
    this.retryDelays = init.retryDelaysMs ?? [2000, 4000];
    const contentType: ContentTypeValue = ContentType.TEXT;
    this.stream = init.client.createStream({
      message: { Role: ROLE_ASSISTANT, ContentType: contentType },
      ...(init.scene !== undefined ? { scene: init.scene } : {}),
      ...(init.extensions !== undefined ? { extensions: init.extensions } : {}),
      ...(init.maxIntervalMs !== undefined ? { maxIntervalMs: init.maxIntervalMs } : {}),
    });
  }

  /** 当前可展示状态（同步读取）。 */
  get current(): OutputGateState {
    return this.state;
  }

  /**
   * 喂入最新累积文本快照。内部按窗口算法决定是否真的调 MAF；
   * 有新结论时更新 display 并回调 onReveal。串行执行以保证顺序。
   *
   * 累积文本对 gate 是**单调**的：迟到的 part.updated 快照帧比已喂入的 delta 短
   * 是常态（帧交错），让它把基线拉回去会让下一次送检重复喂入同一段文本。
   */
  feed(cumulative: string, isFinal: boolean): Promise<void> {
    if (this.phase !== "open" || this.state.blocked || this.disposed) return this.queue;
    if (cumulative.length > this.lastCumulative.length) {
      this.lastCumulative = cumulative;
    }
    this.queue = this.queue.then(() => this.run(isFinal));
    return this.queue;
  }

  /** 末片审核是否已完成。控制器据此回收已完结的 gate。 */
  get isFinalized(): boolean {
    return this.phase === "finished";
  }

  /** 接受引擎终稿审核后的固定拒答，废弃在途判决，防止迟到结果恢复原文。 */
  acceptFinalRefusal(): void {
    this.dispose();
    this.phase = "finished";
    this.state = { display: MAF_FINAL_OUTPUT_BLOCKED_TEXT, blocked: false, masked: false };
  }

  /** 收尾：以末片语义送检剩余增量，揭示最后暂扣的尾巴。幂等，见 run()。 */
  finalize(): Promise<void> {
    this.clearDueTimer();
    return this.feed(this.lastCumulative, true);
  }

  /** 释放定时器。会话/同步销毁时必须调用，否则挂起的催发会在卸载后回写 UI。 */
  dispose(): void {
    this.disposed = true;
    this.clearDueTimer();
  }

  private clearDueTimer(): void {
    if (this.dueTimer === null) return;
    clearTimeout(this.dueTimer);
    this.dueTimer = null;
  }

  /**
   * 若还有暂扣的尾巴，安排一次到期催发。已排的定时器先撤销——每次 run 后剩余时间
   * 都变了，留着旧的会提前空转。
   */
  private scheduleDue(): void {
    this.clearDueTimer();
    if (this.state.blocked || this.disposed) return;
    const due = this.stream.msUntilDue();
    if (due === null) return;
    this.dueTimer = setTimeout(() => {
      this.dueTimer = null;
      // 空增量探针：不带新内容，只让窗口算法看见「时间到了」。
      void this.feed(this.lastCumulative, false);
    }, due);
  }

  private async run(isFinal: boolean): Promise<void> {
    if (this.state.blocked || this.disposed) return; // 已拦截或销毁，后续增量丢弃
    // 末片送过一次之后，这个 part 的送检生命周期就结束了，任何再次喂入都丢弃。
    //
    // 这条守卫是必须的，不是防御性编程：StreamModerator.push(_, isLast=true) 对
    // isLast 是**无条件发送**（stream-moderator.ts 的 shouldSend 里 `|| isLast`），
    // 而 runOnce 的空增量早退又被 isFinal 放行。于是每重复 finalize 一次，就会带着
    // 已经终结的 MsgID 再当作末片送检一次。控制器每轮结束都会对该会话
    // 所有 gate 调 finalize，gate 又跨轮存活，第 N 轮就会并发发出 N 次陈旧末片；
    // 其中任何一次失败都会被 fail-close 归一成 degraded，把会话推进「MAF 连接超时」
    // 暂停流程并中止当前这一轮——这正是多轮/排队连发时那条超时横幅的来源。
    if (this.phase !== "open") return;
    // 末片之后不再有后续，无需续排催发。
    if (isFinal) {
      this.phase = "finishing";
      try {
        await this.runOnce(true);
      } finally {
        this.phase = "finished";
      }
      return;
    }
    try {
      await this.runOnce(false);
    } finally {
      // 无论本次是否真的送检，都按最新的暂扣状态重排催发：还有尾巴就等到期，
      // 尾巴已随本次送检揭示则 msUntilDue 返回 null，自然不排。
      this.scheduleDue();
    }
  }

  private async runOnce(isFinal: boolean): Promise<void> {
    // 送检取「执行这一刻的最新累积」，而不是入队时的那一帧。
    //
    // feed 是串行队列：一次网络往返期间到达的每个增量都各排一个 run。若每个 run
    // 只带自己入队时的累积，队列就会在「第一个凑满窗口的条目」上再次阻塞去打网络，
    // 于是每个往返只推进一个窗口（MAX_WINDOW=40 码点）。模型出字快于 40 码点/RTT
    // 时，揭示进度会单调落后并累积——引擎早已进入下一个 part（如工具调用），屏幕上
    // 的正文还在补前面的段落，表现为「文本与工具卡同时在流式输出」。
    //
    // 取最新累积后，一次往返覆盖全部积压；排在后面的条目 delta 为空且无暂扣，
    // 自然塌缩成空转早退；本次请求只包含上次发送后新增的文本。
    const cumulative = this.lastCumulative;
    const delta = cumulative.slice(this.consumed);
    // 空增量在有暂扣尾巴时仍要放行——那是定时催发的探针。
    if (delta.length === 0 && !isFinal && !this.stream.hasPending) return;
    this.consumed = cumulative.length;

    const verdict = await this.client.pushStream(this.stream, delta, isFinal);
    if (!verdict || this.disposed) return; // 未达窗口阈值：沿用上次 display，尾巴继续暂扣

    // 瞬时降级不立即中断——重试 2 次（退避 2s/4s）。
    // 重试针对的是 MAF 服务本身不可用（degraded），而非内容违规（violation）。
    // 内容违规的重试只会浪费时间，内容已被判违规，重试不会改变结果。
    const effectiveVerdict = !verdict.allowed && verdict.reason === "degraded"
      ? (await this.retryDegraded() ?? verdict)
      : verdict;
    if (this.disposed) return;

    // HTTP 流式响应对应当次增量；累积的是处置后的文本，不能在下次 PASS 时
    // 用原始全文覆盖已经打码或替换的前缀。
    const moderated = this.stream.submitted;
    const disp = resolveDisposition(moderated, effectiveVerdict, this.action);
    if (disp.text === null) {
      this.update({ display: this.state.display, blocked: true, masked: false, reason: disp.reason });
      return;
    }
    const display = this.state.display + disp.text;
    // 风险词可能横跨两片；只重用已处置的前缀，按本次命中词补打码。
    this.update({ display: disp.masked ? maskWords(display, effectiveVerdict.hitWords) : display, blocked: false,
      masked: this.state.masked || disp.masked, reason: disp.reason });
  }

  /**
   * 瞬时降级重试：原样重发失败的那一片。重试成功返回有效判定，否则返回 undefined。
   */
  private async retryDegraded(): Promise<ModerateVerdict | undefined> {
    return runWithBudget({
      label: "maf-output-gate",
      delays: this.retryDelays,
      attempt: async () => {
        const v = await this.client.retryStream(this.stream);
        // 非 degraded 说明这次连上了，无论是 PASS 还是 BLOCK（内容违规）都算有效。
        return v && v.reason !== "degraded" ? v : undefined;
      },
    });
  }

  private update(next: OutputGateState): void {
    this.state = next;
    this.onReveal(next);
  }
}
