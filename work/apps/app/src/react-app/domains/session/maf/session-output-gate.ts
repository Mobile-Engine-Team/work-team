// 会话级输出门控控制器：把 session-sync 的流式文本（part.updated 快照 + part.delta 增量）
// 路由到 per-part OutputGate，实现「先审后揭示」。session-sync 只需在两处极小的守卫里
// 调用本控制器，逻辑集中在此。
//
// 关键不变量：控制器接管的会话，session-sync 不再让原始 delta 自行上屏，所有 assistant
// 文本都经本控制器产出「已审可展示文本」。揭示主要由 handleDelta 驱动——opencode ≥1.17
// 起 part.updated 只在 text-start/end 发布，光靠快照会把整段积压到收尾才揭示；
// handleCumulative 仍负责建 gate 并用服务端权威全量文本校准 delta 累积基线。

import {
  ContentType,
  MAF_FINAL_OUTPUT_BLOCKED_TEXT,
  UseStream,
  defaultMafModelPolicy,
  buildExtensions,
  isMafEnabledForProvider,
  isMafEnabledForUnknownProvider,
  type MafModelPolicy,
  type ModerateClient,
} from "@openwork/maf-shield";
import { OutputGate, type OutputGateState } from "./output-gate";
import { createMafClient, isMafStreamEnabled, type MafConfig, type MafIdentity } from "./maf-runtime";

export interface MafOutputHost {
  /** 捕获本轮资源身份，阻止旧审核在换代、退订或销毁后回写。 */
  captureSession?: (sessionId: string) => () => boolean;
  /** 把某 part 的可展示文本写回 UI（setQueryData）。 */
  writePartText: (sessionId: string, messageId: string, partId: string, reasoning: boolean, text: string) => void;
  /** 命中 BLOCK：停止本轮生成。 */
  abort: (sessionId: string) => void;
  /** 解析某会话当前用的 opencode provider id（= 模型的 id）；未知返回 null。
   *  用于按模型判定该会话的输出要不要过 MAF。 */
  resolveProviderId: (sessionId: string) => string | null;
  /** 该会话是否已「关闭校验」（MAF 不可用时用户确认担责）。 */
  isBypassed: (sessionId: string) => boolean;
  /** MAF 不可用导致校验做不了：进入暂停流程（状态栏接管），而非拦截。 */
  onDegraded: (sessionId: string) => void;
  /** 记下这个 part 被拦到第几个字符，供快照重建时还原（见 maf-refusal-store）。
   *  只写缓存的话，切走再回来就会被服务端那份未截断的原文覆盖。 */
  persistBlocked: (
    sessionId: string,
    entry: { messageId: string; partId: string; reasoning: boolean; revealedLength: number },
  ) => void;
  /** 在被拦的这条消息之后插入独立的合规提示气泡。 */
  showNotice: (sessionId: string, messageId: string) => void;
}

interface GateEntry {
  isCurrent: () => boolean;
  gate: OutputGate;
  sessionId: string;
  messageId: string;
  reasoning: boolean;
}

export class MafOutputController {
  /** 装配 client：带模型 provider 时随送检交给宿主做本机开关闸门。注入的测试 client
   *  不参与 provider 透传（它自带传输替身，不出网）。 */
  private readonly clientFor: (provider: string | undefined) => ModerateClient;
  private readonly config: MafConfig;
  private identity: MafIdentity | undefined;
  private readonly host: MafOutputHost;
  private readonly gates = new Map<string, GateEntry>();
  /** 逐 part 的 delta 累积文本；基线由 handleCumulative 用服务端权威全量文本校准。 */
  private readonly pendingDeltaText = new Map<string, string>();
  private disposed = false;
  /** 已声明且类别（文本/思维链）未纳入门控的 part → 它所属的会话与 assistant 消息。
   *  它的 delta 走快路径，不过门控；记归属只为了跟 gates 一起按消息回收。 */
  private readonly ungatedParts = new Map<string, { sessionId: string; messageId: string }>();
  /** 逐模型开关快照。handleCumulative 是同步热路径，只能读快照；由 setPolicy 在
   *  设置页改动后刷新。 */
  private policy: MafModelPolicy = defaultMafModelPolicy();
  /** 透传给每个 OutputGate 的 degraded 重试退避；undefined 用 OutputGate 默认值
   *  [2000, 4000]。仅供测试缩短等待，生产路径不传。 */
  private readonly retryDelaysMs: number[] | undefined;

  /** `client` / `retryDelaysMs` 仅供测试注入（如注入一个必然失败的传输器来验证 MAF
   *  不可用的分支，并把降级重试退避压到 0 以便同步断言）；生产路径一律由
   *  createMafClient 依配置装配、退避用 OutputGate 默认值。 */
  constructor(
    config: MafConfig,
    host: MafOutputHost,
    policy?: MafModelPolicy,
    client?: ModerateClient,
    retryDelaysMs?: number[],
  ) {
    this.config = config;
    this.identity = config.identity;
    this.host = host;
    this.clientFor = client
      ? () => client
      : (provider) => createMafClient(config, provider ? { provider } : undefined);
    this.retryDelaysMs = retryDelaysMs;
    if (policy) this.policy = policy;
  }

  /** 刷新逐模型开关快照（设置页改了 MAF 开关后调用）。 */
  setPolicy(policy: MafModelPolicy): void {
    this.policy = policy;
  }

  /** 登录、切号或登出后刷新用户溯源快照；只影响之后新建的审核请求。 */
  setIdentity(identity: MafIdentity | undefined): void {
    this.identity = identity;
  }

  /** 输出门控机制是否装配（总开关开 + 至少一个输出面开）。是否真的审某个会话，
   *  还要看该会话所用模型的开关，见 shouldGate。 */
  active(): boolean {
    return isMafStreamEnabled(this.config);
  }

  /** 该会话的输出要不要过门控。模型未知时跟随官方总开关。 */
  shouldGate(sessionId: string): boolean {
    if (!this.active()) return false;
    // 本会话已「关闭校验」：用户在 MAF 不可用的暂停流程里确认担责（含跨进程日志
    // 同步来的同一事实），后续不再送检。
    if (this.host.isBypassed(sessionId)) return false;
    const providerId = this.host.resolveProviderId(sessionId);
    if (providerId === null) return isMafEnabledForUnknownProvider(this.policy);
    return isMafEnabledForProvider(this.policy, providerId);
  }

  /** 探活：拿一段无害文本打一次 MAF，用于「重新连接」。通则 true。
   *  role 用 assistant——"ping" 不是用户手打文本，role=user 只送手打内容。
   *  探活不带模型身份：拿不到 provider 时由宿主按本机官方总开关处理。 */
  async probe(): Promise<boolean> {
    const extensions = buildExtensions({
      ip: this.identity?.clientIp,
      username: this.identity?.username,
    });
    const verdict = await this.clientFor(undefined).moderate({
      Message: { Role: "assistant", Content: "ping", ContentType: ContentType.TEXT },
      ...(this.config.scene ? { Scene: this.config.scene } : {}),
      ...(extensions ? { Extensions: extensions } : {}),
      UseStream: UseStream.NONE,
    }, undefined, { facet: "streamOutput" });
    // 降级判定即「这次也没连上」；内容是 "ping"，正常时不可能被判违规。
    return verdict.reason !== "degraded";
  }

  /** 该类别（文本/思维链）是否纳入门控。 */
  private facetOn(reasoning: boolean): boolean {
    return reasoning ? this.config.facets.reasoning : this.config.facets.streamOutput;
  }

  /**
   * 处理一个 part 的最新累积文本快照，返回「此刻应展示的文本」。
   * 未纳入门控的类别原样返回；纳入的经 gate 暂扣未审尾巴，异步审后由 host 回写。
   */
  handleCumulative(
    sessionId: string,
    messageId: string,
    partId: string,
    reasoning: boolean,
    cumulative: string,
    isFinal: boolean,
  ): string {
    if (this.disposed) return "";
    if (!this.shouldGate(sessionId)) return cumulative;
    if (!this.facetOn(reasoning)) {
      // 该 part 的类别未纳入门控：标记后，它的 delta 走快路径自揭示（见 handleDelta）。
      this.ungatedParts.set(partId, { sessionId, messageId });
      this.pendingDeltaText.delete(partId);
      return cumulative;
    }
    this.ungatedParts.delete(partId);
    // Snapshot/part.updated reads can lag behind already-buffered deltas. Raw
    // input to a stream gate is monotonic; a stale cumulative frame must not
    // rewind the moderation cursor or the visible projection.
    const buffered = this.pendingDeltaText.get(partId);
    const effectiveCumulative = buffered && buffered.length > cumulative.length
      ? buffered
      : cumulative;
    this.pendingDeltaText.set(partId, effectiveCumulative);

    let entry = this.gates.get(partId);
    if (!entry) {
      // 新消息的第一个 gate 落地时，回收本会话上一条消息里已经收尾的 gate。
      // gate 持有整段正文，控制器又是 per-workspace 长驻的，不回收就是按会话轮次
      // 线性增长的内存占用；也让每轮的 finalizeSession 不必再遍历历史轮次。
      this.releaseFinalizedGates(sessionId, messageId);
      // 会话追踪（session_id=会话、run_id=本条 assistant 消息）+ 用户溯源（OIDC 用户名 / 客户端 IP）。
      const extensions = buildExtensions({
        sessionId,
        runId: messageId,
        ip: this.identity?.clientIp,
        username: this.identity?.username,
      });
      // 本会话当前模型身份：随送检交给宿主做本机开关闸门（关掉就不拉云、不出网）。
      const provider = this.host.resolveProviderId(sessionId) ?? undefined;
      const gate = new OutputGate({
        client: this.clientFor(provider),
        facet: reasoning ? "reasoning" : "output",
        action: reasoning ? this.config.blockActions.reasoning : this.config.blockActions.output,
        ...(this.config.scene ? { scene: this.config.scene } : {}),
        ...(extensions ? { extensions } : {}),
        ...(this.retryDelaysMs ? { retryDelaysMs: this.retryDelaysMs } : {}),
        onReveal: (state) => this.onReveal(partId, gate, state),
      });
      entry = { gate, sessionId, messageId, reasoning, isCurrent: this.host.captureSession?.(sessionId) ?? (() => true) };
      this.gates.set(partId, entry);
    }

    if (isFinal && !reasoning && cumulative === MAF_FINAL_OUTPUT_BLOCKED_TEXT) {
      this.pendingDeltaText.set(partId, cumulative);
      entry.gate.acceptFinalRefusal();
    } else {
      void entry.gate.feed(effectiveCumulative, isFinal);
    }
    return entry.gate.current.display;
  }

  /**
   * 流式增量入口。opencode ≥1.17 起 part.updated 只在 text-start/end 发布，流式揭示
   * 必须由 delta 驱动；否则门控只看得见「空帧 → 终帧」，整段积压到收尾才揭示。
   *
   * 返回 true 表示该 delta 已被门控接管（调用方不得再走 delta 快路径自揭示）；
   * 返回 false 表示门控不管它（总开关关 / 会话不该审 / 该 part 类别未纳入），
   * 调用方走原快路径，逐字流式不受影响。
   */
  handleDelta(sessionId: string, partId: string, delta: string): boolean {
    if (this.disposed) return true;
    if (!this.active()) return false;
    // 已声明且类别未纳入门控的 part：快路径。
    if (this.ungatedParts.has(partId)) return false;
    if (!this.shouldGate(sessionId)) return false;
    const entry = this.gates.get(partId);
    // 声明前类型未知，等待权威累计帧；不为无人消费的原文分配缓冲。
    if (!entry || entry.gate.isFinalized || !entry.isCurrent()) return true;
    const cumulative = (this.pendingDeltaText.get(partId) ?? "") + delta;
    this.pendingDeltaText.set(partId, cumulative);
    void entry.gate.feed(cumulative, false);
    return true;
  }

  /**
   * 丢弃本会话中「属于其它 assistant 消息、且末片已送检完毕」的 gate 及其附属状态。
   *
   * 只回收 finalized 的：同一轮里可能有多条 assistant 消息（子代理 / 工具循环），
   * 上一条尚未收尾时它的暂扣尾巴还要靠 gate 揭示，不能提前抹掉。
   */
  private releaseFinalizedGates(sessionId: string, keepMessageId: string): void {
    for (const [partId, entry] of this.gates) {
      if (entry.sessionId !== sessionId) continue;
      if (entry.messageId === keepMessageId) continue;
      if (!entry.gate.isFinalized) continue;
      entry.gate.dispose();
      this.gates.delete(partId);
      this.pendingDeltaText.delete(partId);
    }
    for (const [partId, owner] of this.ungatedParts) {
      if (owner.sessionId !== sessionId) continue;
      if (owner.messageId === keepMessageId) continue;
      this.ungatedParts.delete(partId);
    }
  }

  private onReveal(partId: string, gate: OutputGate, state: OutputGateState): void {
    const entry = this.gates.get(partId);
    if (this.disposed || !entry || entry.gate !== gate || !entry.isCurrent()) return;
    if (state.blocked) {
      if (state.reason === "degraded") {
        // MAF 连不上，不是内容违规——判不了就不能放行，但也不该冤枉模型给出拒答
        // 话术。停下本轮，已揭示的内容原样留在屏幕上，把处置权交给用户：
        // 重连 / 关闭校验 / 结束任务（见 MafConnectionBar）。
        this.host.onDegraded(entry.sessionId);
        this.host.abort(entry.sessionId);
        return;
      }
      // 先落记录再写缓存：快照重建以记录为准强行截回，否则服务端那份未截断的原文
      // 会在切走再回来时把提示冲掉，连带把被判违规的尾巴显示出来。
      this.host.persistBlocked(entry.sessionId, {
        messageId: entry.messageId,
        partId,
        reasoning: entry.reasoning,
        revealedLength: state.display.length,
      });
      // 正文只保留已揭示的部分（拦截时 OutputGate 原样保留了它），提示语**另起一条
      // 消息**——拼进正文既读不出边界，也会让「模型说的话」和「系统的说明」混成一段。
      // 一个字都没揭示时正文为空，整条消息会被 messageHasRenderableContent 过滤掉，
      // 屏幕上就只剩提示气泡。
      this.host.writePartText(entry.sessionId, entry.messageId, partId, entry.reasoning, state.display);
      this.host.showNotice(entry.sessionId, entry.messageId);
      this.host.abort(entry.sessionId);
      return;
    }
    this.host.writePartText(entry.sessionId, entry.messageId, partId, entry.reasoning, state.display);
  }

  /** 会话变为 idle 时收尾：揭示各 part 最后暂扣的尾巴。 */
  async finalizeSession(sessionId: string): Promise<void> {
    const isCurrent = this.host.captureSession?.(sessionId) ?? (() => true);
    const seen = new Set<OutputGate>();
    // 收尾期间还可能收到权威 part 声明；同轮新增门控也必须审完，不能被提前释放。
    // 捕获资源身份，避免旧轮等待期间把新轮的门控也结算掉。
    while (isCurrent()) {
      const pending: Promise<void>[] = [];
      for (const entry of this.gates.values()) {
        if (entry.sessionId !== sessionId || seen.has(entry.gate)) continue;
        seen.add(entry.gate);
        pending.push(entry.gate.finalize());
      }
      if (!pending.length) return;
      await Promise.all(pending);
    }
  }

  /** 退订、删除或正式结算后释放指定会话；不触及其他会话的在途审核。 */
  releaseSession(sessionId: string, messageId?: string): void {
    const owns = (owner: { sessionId: string; messageId: string }) =>
      owner.sessionId === sessionId && (messageId === undefined || owner.messageId === messageId);
    for (const [partId, entry] of this.gates) {
      if (!owns(entry)) continue;
      entry.gate.dispose();
      this.gates.delete(partId);
      this.pendingDeltaText.delete(partId);
    }
    for (const [partId, owner] of this.ungatedParts) {
      if (owns(owner)) this.ungatedParts.delete(partId);
    }
  }

  /** 会话/同步销毁时清理。逐个 dispose 以撤销 gate 上挂起的定时催发。 */
  dispose(): void {
    this.disposed = true;
    for (const entry of this.gates.values()) entry.gate.dispose();
    this.gates.clear();
    this.pendingDeltaText.clear();
    this.ungatedParts.clear();
  }
}
