import {
  createSkillSnapshot, listPendingSkillIds,
  type SkillApplicationState, type SkillPolicyFile, type SkillSnapshot,
} from "@openwork/mobilework-paths/skill-policy";
import type { SkillOverlayState } from "@openwork/mobilework-paths";

export type SkillApplicationDependencies = {
  files?: <T>(operation: () => Promise<T>) => Promise<T>;
  read: () => Promise<SkillPolicyFile | null>;
  write: (policy: SkillPolicyFile) => Promise<void>;
  publish: (snapshot: SkillSnapshot) => Promise<void>;
  readEnabledOverlay: () => Promise<SkillOverlayState>;
};

/** 技能发布只提交文件与策略；不拥有会话、引擎实例或发送请求的生命周期。 */
export class SkillApplicationCoordinator {
  private policy: SkillPolicyFile | null = null;
  private initialized = false;
  private phase: SkillApplicationState["state"] = "applied";
  private error: string | undefined;
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly deps: SkillApplicationDependencies) {}

  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const execute = async () => {
      if (!this.initialized) {
        this.policy = await this.deps.read();
        this.initialized = true;
        this.phase = this.policy?.desired.revision === this.policy?.published?.revision ? "applied" : "pending";
      }
      return operation();
    };
    const next = this.queue.then(() => this.deps.files ? this.deps.files(execute) : execute());
    this.queue = next.then(() => undefined, () => undefined);
    return next;
  }

  private async snapshot(): Promise<SkillApplicationState> {
    return {
      desiredRevision: this.policy?.desired.revision ?? null,
      appliedRevision: this.policy?.published?.revision ?? null,
      state: this.phase,
      pendingSkillIds: listPendingSkillIds(this.policy?.desired ?? null, await this.deps.readEnabledOverlay()),
      ...(this.error ? { error: this.error } : {}),
    };
  }

  status(): Promise<SkillApplicationState> { return this.serial(() => this.snapshot()); }

  private async commit(enabled: Record<string, boolean>): Promise<SkillApplicationState> {
    const desired = createSkillSnapshot(enabled);
    const previous = this.policy?.published ?? null;
    const drift = listPendingSkillIds(desired, await this.deps.readEnabledOverlay());
    // 启停版本与覆盖层实际可用性共同决定是否需要发布；不依赖引擎状态。
    if (desired.revision !== previous?.revision || drift.length > 0 || this.phase !== "applied") {
      const pending: SkillPolicyFile = { version: 1, desired, published: previous };
      await this.deps.write(pending);
      this.policy = pending;
      this.phase = "applying";
      this.error = undefined;
      try {
        await this.deps.publish(desired);
        const applied: SkillPolicyFile = { version: 1, desired, published: desired };
        await this.deps.write(applied);
        this.policy = applied;
        this.phase = "applied";
      } catch (error) {
        this.phase = "failed";
        this.error = error instanceof Error ? error.message : String(error);
        // 发布回滚归发布事务所有；发送链路从不补做或重试此事务。
        try {
          await this.deps.publish(previous ?? createSkillSnapshot({}));
        } catch (recoveryError) {
          throw new AggregateError([error, recoveryError], `${this.error}；恢复上次技能发布也失败`, { cause: error });
        }
        throw error;
      }
    }
    return this.snapshot();
  }

  save(enabled: Record<string, boolean>): Promise<SkillApplicationState> {
    return this.serial(() => this.commit({
      ...Object.fromEntries(Object.keys(this.policy?.desired.enabled ?? {}).map(id => [id, false])),
      ...enabled,
    }));
  }

  mutate(partial: Record<string, boolean>): Promise<{ application: SkillApplicationState; enabled: Record<string, boolean> }> {
    return this.serial(async () => {
      const enabled = { ...this.policy?.desired.enabled, ...partial };
      return { application: await this.commit(enabled), enabled };
    });
  }

  /** 安装池变化使用同一发布入口，不依赖渲染进程是否打开技能页面。 */
  reconcile(installedIds: readonly string[]): Promise<SkillApplicationState> {
    return this.serial(() => {
      const previous = this.policy?.desired.enabled ?? {};
      const enabled = Object.fromEntries(Object.keys(previous).map(id => [id, false]));
      for (const id of installedIds) enabled[id] = previous[id] ?? true;
      return this.commit(enabled);
    });
  }

  ensure(): Promise<SkillApplicationState> {
    return this.serial(() => this.commit(this.policy?.desired.enabled ?? {}));
  }
}
