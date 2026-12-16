/**
 * 重连重试调度 —— 定时器 + generation 令牌的唯一归属地。
 *
 * ## 为什么单独成模块
 *
 * 重试定时器原先在 startSync 闭包里被 **6 处** 各自操作(scheduleRetry、连接握手成功、
 * retryNow、resumeConnection、handleOnline/探活回连、dispose),每处都手写
 * `clearTimeout` + `retryGeneration += 1` 的组合。一旦漏掉 bump generation,
 * 已排队的旧回调仍会触发 beginRetry —— 在健康连接之上再起一条 SSE 流,
 * 于是同一事件被应用两次(渲染层逐 token 重复,见 25be4ab8a)。
 *
 * generation 令牌的作用:`schedule()` 记下当次序号,回调触发时若序号已被 bump,
 * 说明这次重试已被作废,直接 return。把「清定时器」与「bump 序号」绑成原子操作后,
 * 调用方无法只做一半。
 *
 * ## 方法与原调用点的对应(刻意保留各自的细微差异,勿「统一」)
 *
 * | 方法 | 原调用点 | 差异要点 |
 * |---|---|---|
 * | `schedule` | scheduleRetry | 已有待触发定时器时**直接跳过**,不重排 |
 * | `cancelKeepingDeadline` | retryNow | 清定时器但**保留** nextRetryAt |
 * | `clearOnConnected` | 连接握手成功 | 定时器与 nextRetryAt 都清;**无论有无定时器都** bump |
 * | `consumeForFire` | beginRetry 入口 | 仅把 timer/nextAt 归零(不 bump) |
 * | `takeIfDue` | resumeConnection | 仅当有定时器**且已过期**时才作废并交出执行权 |
 */

export type RetrySchedulerDeps = {
  setTimeout: (handler: () => void, timeoutMs: number) => ReturnType<typeof setTimeout>;
  clearTimeout: (handle: ReturnType<typeof setTimeout>) => void;
  now: () => number;
};

export class RetryScheduler {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private generation = 0;
  constructor(private readonly deps: RetrySchedulerDeps, private readonly deadline: { nextAt: number | null } = { nextAt: null }) {}

  private get nextAt() { return this.deadline.nextAt; }
  private set nextAt(value: number | null) { this.deadline.nextAt = value; }

  /** 是否有待触发的重试定时器。 */
  get pending(): boolean {
    return this.timer !== null;
  }

  /** 下次重试的绝对时刻;无排期时为 null。 */
  get nextRetryAt(): number | null {
    return this.nextAt;
  }

  /**
   * 排一次重试。**已有待触发定时器时直接跳过**(与原 scheduleRetry 的 `|| retryTimer` 早返回一致),
   * 避免多个信号(online/探活/焦点)把同一次重试排成多条。
   */
  schedule(delayMs: number, fire: () => void): void {
    if (this.timer) return;
    this.nextAt = this.deps.now() + delayMs;
    const generation = ++this.generation;
    this.timer = this.deps.setTimeout(() => {
      // 已被作废的排期:令牌对不上,直接丢弃。
      if (generation !== this.generation) return;
      fire();
    }, delayMs);
  }

  /**
   * 连接握手成功:作废任何残留排期。
   *
   * 注意两点与其它方法的差异:定时器与 nextAt **都**清;且**无论当前有没有定时器**
   * 都要 bump generation —— 可能有一个刚触发、尚未执行完的回调需要被令牌挡住。
   */
  clearOnConnected(): void {
    if (this.timer) {
      this.deps.clearTimeout(this.timer);
      this.timer = null;
      this.nextAt = null;
    }
    this.generation += 1;
  }

  /**
   * 手动立即重试前的清理:清掉定时器并作废令牌,但**保留 nextAt**
   * (与原 retryNow 一致 —— 它只清 retryTimer,没碰 nextRetryAt)。
   */
  cancelKeepingDeadline(): void {
    if (this.timer) {
      this.deps.clearTimeout(this.timer);
      this.timer = null;
    }
    this.generation += 1;
  }

  /** 重试真正开始执行时把排期归零(对应 beginRetry 入口的两行赋值,不 bump 令牌)。 */
  consumeForFire(): void {
    this.timer = null;
    this.nextAt = null;
  }

  /**
   * 唤醒路径(前台/焦点)使用:仅当**有定时器且已到期**时,作废它并返回 true 表示
   * 由调用方立刻发起重试;未到期则返回 false,让原排期继续等待。
   */
  takeIfDue(): boolean {
    if (!this.timer) return false;
    if (this.nextAt !== null && this.deps.now() < this.nextAt) return false;
    this.deps.clearTimeout(this.timer);
    this.timer = null;
    this.generation += 1;
    return true;
  }

  /** 释放:只清定时器(dispose 时整体销毁,无需 bump)。 */
  dispose(): void {
    this.generation += 1;
    if (this.timer) this.deps.clearTimeout(this.timer);
    this.timer = null;
  }
}
