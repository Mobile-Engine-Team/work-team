import { AsyncLocalStorage } from "node:async_hooks";
import { ApiError } from "./errors.js";

/** 工作区登记操作只经此入口排队，候选提交前不暴露给并发读取。 */
export class WorkspaceRegistry<State, Draft> {
  private fileContext = new AsyncLocalStorage<{ active: boolean }>();
  private tail: Promise<void> = Promise.resolve();
  private closed = false;
  private active: Draft | undefined;
  private closing: Promise<void> | null = null;
  private qualifications = new Map<string, { fingerprint: string; token: object }>();
  private qualifiedReferences = new WeakMap<object, () => void>();
  private cleanups = new Set<{ operation: () => Promise<void>; pending: Promise<void> | null }>();

  constructor(private readonly operations: {
    current: () => State;
    draft: (state: State) => Draft;
    publish: (draft: Draft) => void;
    assertCurrent?: () => void;
    qualificationKeys?: (state: State) => ReadonlyMap<string, string>;
  }) { this.refreshQualifications(); }

  /** 资格随已发布登记推进；同值提交保留，删除或变化后不能借改回原值复活。 */
  private refreshQualifications(): void {
    const next = new Map<string, { fingerprint: string; token: object }>();
    for (const [key, fingerprint] of this.operations.qualificationKeys?.(this.operations.current()) ?? []) {
      const previous = this.qualifications.get(key);
      next.set(key, previous?.fingerprint === fingerprint ? previous : { fingerprint, token: {} });
    }
    this.qualifications = next;
  }

  /** 引用和派生副本共用原资格；不能在迟到写入时重新取得当前同编号登记的资格。 */
  qualify(key: string, source: object, target: object = source): void {
    this.assertCurrent();
    let assert = this.qualifiedReferences.get(source);
    if (!assert) {
      const captured = this.qualifications.get(key);
      if (!captured) throw new ApiError(404, "workspace_not_found", "工作区不存在");
      assert = () => {
        this.assertCurrent();
        const current = this.qualifications.get(key);
        if (!current) throw new ApiError(404, "workspace_not_found", "工作区不存在");
        if (current.token !== captured.token) throw new ApiError(409, "workspace_changed", "工作区已变化，请重新发起操作");
      };
      this.qualifiedReferences.set(source, assert);
    }
    assert();
    this.qualifiedReferences.set(target, assert);
  }

  assertCurrent(): void {
    if (this.closed) throw new ApiError(409, "execution_identity_stale", "服务已停止接收本轮操作，请重新发起操作");
    this.operations.assertCurrent?.();
  }

  run<Result>(operation: (draft: Draft) => Promise<Result>): Promise<Result> {
    const result = this.tail.then(async () => {
      this.assertCurrent();
      const draft = this.operations.draft(this.operations.current());
      this.active = draft;
      const group = { active: true };
      try {
        const result = await this.fileContext.run(group, () => operation(draft));
        this.commit(draft);
        return result;
      } finally {
        group.active = false;
        this.active = undefined;
      }
    });
    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }

  /** 持久化成功即发布；之后的审计失败不能撤回已提交登记。 */
  commit(draft: Draft): void {
    if (draft !== this.active) throw new Error("Workspace registry transaction is not active");
    this.operations.publish(draft);
    this.refreshQualifications();
  }

  /** 提交后的文件收尾仍归本账号所有，停止服务时必须等待它。 */
  trackCleanup(operation: () => Promise<void>): Promise<void> {
    const entry: { operation: () => Promise<void>; pending: Promise<void> | null } = { operation, pending: null };
    this.cleanups.add(entry);
    return this.startCleanup(entry);
  }

  /** 已失败的回滚保留归属；下一次显式停止/身份清理继续完成。 */
  retainCleanup(operation: () => Promise<void>): void {
    this.cleanups.add({ operation, pending: null });
  }

  /** 已归属的清理文件组与登记串行；关闭后仍须允许其完成原路径收尾。 */
  files<Result>(operation: () => Promise<Result>): Promise<Result> {
    if (this.fileContext.getStore()?.active) return operation();
    return this.cleanupFiles(async () => {
      this.assertCurrent();
      const group = { active: true };
      try { return await this.fileContext.run(group, operation); }
      finally { group.active = false; }
    });
  }

  /** 清理只能使用已经固定的旧路径，不再取得新身份的写入资格。 */
  cleanupFiles<Result>(operation: () => Promise<Result>): Promise<Result> {
    const result = this.tail.then(operation);
    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }

  private startCleanup(entry: { operation: () => Promise<void>; pending: Promise<void> | null }): Promise<void> {
    if (entry.pending) return entry.pending;
    const pending = Promise.resolve().then(entry.operation);
    entry.pending = pending;
    void pending.then(() => this.cleanups.delete(entry), () => { entry.pending = null; });
    return pending;
  }

  /** 拒绝尚未开始的写入，已开始的文件组仍在固定作用域收尾。 */
  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true;
    const pending = (async () => {
      await this.tail;
      const results = await Promise.allSettled([...this.cleanups].map((entry) => this.startCleanup(entry)));
      const failures = results.flatMap((result) => result.status === "rejected" ? [result.reason] : []);
      if (failures.length) throw new AggregateError(failures, "工作区文件清理未完成");
    })();
    this.closing = pending;
    void pending.finally(() => { if (this.closing === pending) this.closing = null; }).catch(() => {});
    return pending;
  }
}
