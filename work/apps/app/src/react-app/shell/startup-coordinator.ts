export type StartupTicket = { isCurrent: () => boolean; assertCurrent: () => void };
type RouteRead = (ticket: StartupTicket) => Promise<void>;

/** 应用级启动所有者。通知只合并下一次读取，不能释放正在执行的读取。 */
export class StartupCoordinator {
  private scope: string | null = null;
  private epoch = 0;
  private routeRevision = 0;
  private prepared = false;
  private failed = false;
  private preparation: Promise<boolean> | null = null;
  private reading: Promise<void> | null = null;
  private pendingRead: RouteRead | null = null;
  private attachedRead: RouteRead | null = null;
  private prepareOperation: (ticket: StartupTicket) => Promise<void> = async () => {};
  private validateScope: () => boolean = () => true;
  private reportError: (error: unknown) => void = () => {};

  isPrepared(): boolean { return this.prepared && this.validateScope(); }

  configure(scope: string | null, prepare: (ticket: StartupTicket) => Promise<void>, reportError: (error: unknown) => void, validateScope: () => boolean = () => true) {
    this.prepareOperation = prepare;
    this.reportError = reportError;
    this.validateScope = validateScope;
    if (scope === this.scope) return;
    this.scope = scope;
    this.epoch += 1;
    this.routeRevision += 1;
    this.prepared = false;
    this.failed = false;
    this.pendingRead = null;
    this.preparation = null;
    // 旧读取仍持有自己的 Promise，finally 必须按所有权释放。
    this.reading = null;
  }

  private ticket(route = false): StartupTicket {
    const epoch = this.epoch;
    const validateScope = this.validateScope;
    const revision = this.routeRevision;
    const isCurrent = () => this.scope !== null && validateScope() && epoch === this.epoch && (!route || revision === this.routeRevision);
    return { isCurrent, assertCurrent: () => { if (!isCurrent()) throw new Error("启动操作已失效"); } };
  }

  prepare(): Promise<boolean> {
    if (!this.scope || this.failed) return Promise.resolve(false);
    if (this.prepared) return Promise.resolve(true);
    if (this.preparation) return this.preparation;
    const ticket = this.ticket();
    const operation = this.prepareOperation;
    const pending = Promise.resolve().then(() => operation(ticket)).then(() => {
      if (!ticket.isCurrent()) return false;
      this.prepared = true;
      return true;
    }, (error: unknown) => {
      if (ticket.isCurrent()) { this.failed = true; this.reportError(error); }
      return false;
    }).finally(() => { if (this.preparation === pending) this.preparation = null; });
    this.preparation = pending;
    return pending;
  }

  attach(read: RouteRead): () => void {
    this.attachedRead = read;
    void this.requestRefresh(read);
    return () => {
      if (this.attachedRead !== read) return;
      this.attachedRead = null;
      this.pendingRead = null;
      this.routeRevision += 1;
    };
  }

  notifyConnectionChanged(): Promise<void> {
    this.routeRevision += 1;
    if (this.attachedRead) return this.requestRefresh(this.attachedRead);
    return this.prepare().then(() => undefined);
  }

  requestRefresh(read: RouteRead): Promise<void> {
    this.pendingRead = read;
    if (this.reading) return this.reading;
    const owner = this.ticket();
    const pending = Promise.resolve().then(async () => {
      while (owner.isCurrent() && this.pendingRead) {
        if (!await this.prepare() || !owner.isCurrent() || !this.pendingRead) return;
        const operation = this.pendingRead;
        this.pendingRead = null;
        const ticket = this.ticket(true);
        try { await operation(ticket); }
        catch (error) { if (ticket.isCurrent()) this.reportError(error); }
      }
    }).finally(() => { if (this.reading === pending) this.reading = null; });
    this.reading = pending;
    return pending;
  }

  async retry(options: { restart?: () => Promise<unknown>; reprepare?: boolean } = {}): Promise<void> {
    const ticket = this.ticket();
    if (!ticket.isCurrent()) return;
    if (options.restart || options.reprepare) {
      // 显式重启或已无健康实例时重做准备；健康实例上的普通重试只重读。
      this.routeRevision += 1;
      this.prepared = false;
    }
    if (options.restart) {
      try { await options.restart(); }
      catch (error) { if (ticket.isCurrent()) this.reportError(error); return; }
      if (!ticket.isCurrent()) return;
    }
    this.failed = false;
    await this.notifyConnectionChanged();
  }
}
