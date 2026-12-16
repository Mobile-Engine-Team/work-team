/**
 * SSE 连接原语 —— 单活跃连接不变量的唯一归属地。
 *
 * ## 为什么单独成模块
 *
 * 「同一时刻只能有一条活跃 SSE 流」这条不变量,过去散落在 startSync 闭包的 4 处守卫里
 * (连接入口 abort 旧连接、握手成功后比对、消费循环内比对、finally 清理),任何一处漏写
 * 都会导致两条流并存、同一事件被应用两次 —— 渲染层表现为「逐 token 重复」
 * (见 commit 25be4ab8a)。这里把 4 处守卫收进一个类,调用方无法绕过。
 *
 * ## 不变量
 *
 * 1. `open()` 启动新连接前,先 abort 旧连接。
 * 2. 握手期间若又有更新的连接启动,本次连接自杀(不置 healthy、不消费事件)。
 * 3. 消费循环每次迭代都比对「自己是否仍是活跃连接」,被取代即立刻停手。
 * 4. 连接结束时只有「自己仍是活跃连接」才清空活跃引用,避免误清新连接。
 *
 * 依赖全部注入(`subscribe` / 回调),便于用 fake stream 单测上述不变量。
 */

export type SseConnectionSubscribe = (signal: AbortSignal) => Promise<{ stream: AsyncIterable<unknown> }>;

/** 连接结束的原因载荷,交由调用方(engine)决定如何分类与调度重试。 */
export type SseConnectionCloseInput = {
  /** 抛出的错误;EOF 正常结束时是一个 `stream EOF` Error。 */
  error: unknown;
  /** 本次连接的重试序号(0 = 首次连接)。 */
  attempt: number;
  /** 本连接的 controller 是否已被 abort(通常意味着被主动取代/掐断)。 */
  aborted: boolean;
  /** true = 流自然结束(EOF);false = 抛错结束。 */
  eof: boolean;
  /**
   * 本连接是否已被更新的连接取代。
   *
   * **务必区分对待**:被取代的连接不得触发故障分类与重试调度(否则会在健康连接之上
   * 再起一条流),但它仍需要清理「offline 重试在途」这类与连接实例无关的标志 ——
   * 原实现正是在 catch 分支里先无条件重置该标志、再判断是否仍活跃。故这里始终上报,
   * 由调用方按 superseded 精确分流。
   */
  superseded: boolean;
};

export type SseConnectionDeps = {
  subscribe: SseConnectionSubscribe;
  /** 握手成功、且确认自己仍是活跃连接后调用(用于清重试定时器、重连对账)。 */
  onOpen: (attempt: number) => Promise<void>;
  /** 每条原始事件。仅在「自己仍是活跃连接」时才会被调用。 */
  onEvent: (raw: unknown) => void;
  /**
   * 连接结束(EOF 或抛错)。**始终**调用,包含被取代的旧连接 —— 调用方必须先看
   * `superseded`:为 true 时只做与连接实例无关的清理,不得分类错误、不得调度重试。
   */
  onClose: (input: SseConnectionCloseInput) => void;
  /** 外部整体是否已释放(dispose / abort),为 true 时一切回调都不再触发。 */
  isDisposed: () => boolean;
};

export class SseConnection {
  private active: AbortController | null = null;
  private healthy = false;

  constructor(private readonly deps: SseConnectionDeps) {}

  /** 当前是否有一条握手成功且未被 abort 的连接。 */
  isHealthy(): boolean {
    return this.healthy && this.active !== null && !this.active.signal.aborted;
  }

  /**
   * 是否存在一条「未被 abort 的活跃 controller」——**不要求握手已完成**。
   *
   * 与 isHealthy() 的区别在握手窗口:此时 controller 已建立但尚未 healthy。原实现里
   * 多处判断写的是 `!activeConnectionController || activeConnectionController.signal.aborted`,
   * 语义正是本方法的取反,故单独暴露以保证逐条等价,不用 isHealthy() 近似替代。
   */
  hasActiveController(): boolean {
    return this.active !== null && !this.active.signal.aborted;
  }

  /** 主动掐断当前连接(如 watchdog 判定流已僵死)。不触发 onClose 的取代抑制逻辑。 */
  abort(): void {
    this.active?.abort();
  }

  /** 释放:abort 并清空活跃引用。 */
  dispose(): void {
    this.active?.abort();
    this.active = null;
    this.healthy = false;
  }

  async open(attempt = 0): Promise<void> {
    const controller = new AbortController();
    // 不变量 1:替换前先终止旧连接,否则旧消费循环继续跑,两条流并存 → 事件应用两次。
    this.active?.abort();
    this.active = controller;
    try {
      // 事件流指向本机 host stack(127.0.0.1),因此**不得**以公网可达性为前提 ——
      // 断网不能掐掉本地事件(权限、提问、工具进度在离线时照常工作)。
      const sub = await this.deps.subscribe(controller.signal);
      // 不变量 2:握手期间又有更新的连接启动 → 自己退出,不抢事件、不置 healthy。
      if (this.active !== controller) {
        controller.abort();
        return;
      }
      this.healthy = true;
      await this.deps.onOpen(attempt);
      for await (const raw of sub.stream) {
        if (this.deps.isDisposed() || controller.signal.aborted) return;
        // 不变量 3:已被更新的连接取代 → 立即停手,不得再应用事件。
        if (this.active !== controller) return;
        this.deps.onEvent(raw);
      }
      const supersededOnEof = this.active !== controller;
      if (!supersededOnEof) this.healthy = false;
      this.deps.onClose({
        error: new Error("stream EOF"),
        attempt,
        aborted: controller.signal.aborted,
        eof: true,
        superseded: supersededOnEof,
      });
    } catch (error) {
      const superseded = this.active !== controller;
      if (!superseded) this.healthy = false;
      this.deps.onClose({ error, attempt, aborted: controller.signal.aborted, eof: false, superseded });
    } finally {
      // 分类完成后关闭本次订阅；onOpen 对账失败时还没有进入流消费循环。
      controller.abort();
      // 不变量 4:只有自己仍是活跃连接时才清空,避免把刚建立的新连接引用抹掉。
      if (this.active === controller) this.active = null;
    }
  }
}
