import { AsyncLocalStorage } from "node:async_hooks";

export type ReleasedInstances = { directories: string[]; complete?: () => void };

/** 仅对配置变更按内容版本确认；显式恢复请求仍可无条件释放实例。请求与配置重载共用顺序，技能热发布独立于此生命周期。 */
export class ConfigurationReloadCoordinator {
  private readonly applied = new Map<string, string>();
  private queue: Promise<void> = Promise.resolve();
  private readonly activeReads = new Set<Promise<unknown>>();
  private readonly transactionScope = new AsyncLocalStorage<{ active: boolean }>();

  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.queue.then(async () => {
      const scope = { active: true };
      return this.transactionScope.run(scope, async () => {
        try { return await operation(); }
        finally { scope.active = false; }
      });
    });
    this.queue = next.then(() => undefined, () => undefined);
    return next;
  }

  coordinate<T>(operation: () => Promise<T>): Promise<T> {
    return this.serial(async () => {
      await Promise.allSettled(this.activeReads);
      return operation();
    });
  }

  read<T>(operation: () => Promise<T>): Promise<T> {
    if (this.transactionScope.getStore()?.active) return operation();
    return this.serial(async () => {
      const scope = { active: true };
      const response = this.transactionScope.run(scope, operation);
      this.activeReads.add(response);
      void response.finally(() => {
        scope.active = false;
        this.activeReads.delete(response);
      }).catch(() => undefined);
      return { response };
    }).then(result => result.response);
  }

  start<T>(send: () => Promise<T>): Promise<{ response: Promise<T> }> {
    return this.serial(async () => ({ response: send() }));
  }

  admit<T>(send: () => Promise<T>): Promise<T> {
    return this.start(send).then(result => result.response);
  }

  constructor(private readonly deps: {
    revision: (workspaceId: string) => Promise<string>;
    release: (workspaceId: string, strict: boolean, assertCurrent?: () => void) => Promise<string[]>;
  }) {}

  async isApplied(workspaceId: string): Promise<boolean> {
    const applied = this.applied.get(workspaceId);
    return applied !== undefined && applied === await this.deps.revision(workspaceId);
  }

  async release(workspaceIds: string[], strict: boolean, assertCurrent?: () => void): Promise<ReleasedInstances> {
    assertCurrent?.();
    // 旧的无条件恢复允许子目录释放失败后告警；这种结果不能作为配置全部生效的确认。
    const revisions = strict
      ? await Promise.all(workspaceIds.map(async id => ({ id, revision: await this.deps.revision(id) })))
      : [];
    // 任一释放/发布/验证失败都不能继续复用旧确认。
    assertCurrent?.();
    for (const id of workspaceIds) this.applied.delete(id);
    const directories: string[] = [];
    for (const id of workspaceIds) {
      assertCurrent?.();
      directories.push(...await this.deps.release(id, strict, assertCurrent));
    }
    return {
      directories,
      complete: () => {
        assertCurrent?.();
        // 只确认开始时的版本；执行期间的新写入会产生不同指纹，下一次请求必须再生效。
        for (const { id, revision } of revisions) this.applied.set(id, revision);
      },
    };
  }
}
