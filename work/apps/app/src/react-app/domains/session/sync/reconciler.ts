import { OpenworkServerError } from "@/app/lib/openwork-server";
import { snapshotReadError } from "./snapshot-read-error";
/**
 * 重连/恢复对账 —— 「恢复中会话集合」的唯一归属地。
 *
 * ## 关于那份 Map(务必先读)
 *
 * `recovering` 看起来像 recovery store 的投影,**但它不是**,不要「优化」成现算:
 *
 * - `collect()` 只增不减:从 store 捞出非 stopped 的记录塞进来。
 * - 全局只有两处删除:`markReconnected()` 与外部的 stopRecovery。
 *
 * 也就是说它是**粘性**的 —— store 记录被 `stop()`(转 stopped)或 `clear()`(直接移除)
 * 之后,本 Map 仍保留该条目。这正是它存在的意义:`planReconnectReconcile` 用它区分
 * 「完整恢复对账(含零产出自动重放)」与「轻量快照」,改成纯从 store 现算会让这些粘性
 * 条目静默降级为快照,踩中 commit 57f848bd6 修的那条「零产出自动重放」老伤。
 *
 * 所以这里把它从闭包里的裸 Map 提升为带语义命名的显式状态,而**不是**删掉它。
 */
import type { SessionStatus } from "@opencode-ai/sdk/v2/client";
import type { MafOutputController } from "../maf/session-output-gate";

import { getReactQueryClient } from "../../../infra/query-client";
import { useSessionActivityStore } from "../status/session-activity-store";
import { getSessionRecovery, isSessionRecoverySuppressedPhase } from "../status/session-recovery-store";
import { planReconnectReconcile } from "./retry-policy";
import { refreshPendingHitlRequests } from "./hitl-snapshot";
import { idleStatus } from "./sync-types";
import type { syncClient } from "./sync-registry";
import { ingestCanonicalSnapshot } from "./canonical-snapshot-ingestor";

/** 与 startSync 使用的是同一个 opencode client 类型,保证 messages/status 的具体类型不丢。 */
type SyncOpencodeClient = ReturnType<typeof syncClient>;
type MessagesData = NonNullable<Awaited<ReturnType<SyncOpencodeClient["session"]["messages"]>>["data"]>;
type TargetMessageData = Awaited<ReturnType<SyncOpencodeClient["session"]["message"]>>["data"];

export type ReconcileSessionResult = {
  status: SessionStatus;
  messages: MessagesData;
  targetMessage: TargetMessageData | null;
};

export type ReconcilerDeps = {
  workspaceId: string;
  client: SyncOpencodeClient;
  /** 整体是否已释放:为 true 时对账结果一律丢弃。 */
  isDisposed: () => boolean;
  /** 当前 tracked 的会话 id(引用计数 > 0 或仍在保留期)。 */
  trackedSessionIds: () => string[];
  /**
   * 离线呈现是否拥有恢复记录的裁决权（离线确认**且引擎连接也断了**）。
   * 只有此时才不做对账，否则只会显示一个「中途被打断」的状态，而服务端重试本就
   * 会解决它；连接健康时公网探活误报不得压住对账，否则重连成功后记录永远清不掉。
   */
  offlinePresentationOwnsRecovery: () => boolean;
  /** 恢复完成时通知 store(engine 侧同时会清理本地粘性条目)。 */
  onMarkReconnected: (sessionId: string, messageId: string) => void;
  /** 单条恢复记录的对账判定(含服务端 replay 协商),由 engine 注入以避免循环依赖。 */
  reconcileRecovery: (sessionId: string, messageId: string, onReadFailure?: (error: unknown) => void) => Promise<boolean>;
  onSessionMissing?: (sessionId: string) => void;
  prepareMafController: () => Promise<{
    controller: MafOutputController | null;
    gateRequired: boolean;
  }>;
};

export class SessionReconciler {
  /** 见模块头注:粘性集合,不可改为从 store 现算。 */
  constructor(private readonly deps: ReconcilerDeps, private readonly recovering = new Map<string, string>()) {}

  // ── 粘性集合读写 ────────────────────────────────────────────────
  get size(): number {
    return this.recovering.size;
  }

  entries(): Array<[string, string]> {
    return Array.from(this.recovering.entries());
  }

  get(sessionId: string): string | undefined {
    return this.recovering.get(sessionId);
  }

  remember(sessionId: string, messageId: string): void {
    this.recovering.set(sessionId, messageId);
  }

  forget(sessionId: string): void {
    this.recovering.delete(sessionId);
  }

  /** 从 recovery store 补齐仍可恢复的 tracked 会话(只增不减 —— 粘性由此而来)。 */
  collect(): void {
    for (const sessionId of this.deps.trackedSessionIds()) {
      const recovery = getSessionRecovery(this.deps.workspaceId, sessionId);
      if (!recovery || isSessionRecoverySuppressedPhase(recovery.phase)) continue;
      this.recovering.set(sessionId, recovery.messageId);
    }
  }

  markReconnected(sessionId: string, messageId: string): void {
    this.deps.onMarkReconnected(sessionId, messageId);
    this.recovering.delete(sessionId);
  }

  // ── 对账 ────────────────────────────────────────────────────────
  /**
   * 拉一次会话快照并落盘:transcript(经 MAF 还原/遮蔽)、status、活动状态、
   * pending 权限/提问。失败一律返回 null,由调用方决定后续。
   */
  async reconcileSession(sessionId: string, messageId?: string, onReadFailure?: (error: unknown) => void): Promise<ReconcileSessionResult | null> {
    const { workspaceId, client } = this.deps;
    const runGenerationAtReadStart = useSessionActivityStore
      .getState()
      .getRun(workspaceId, sessionId)
      .generation;
    try {
      const [messagesResult, targetMessageResult, statusesResult] = await Promise.all([
        client.session.messages({ sessionID: sessionId }),
        // 轻量快照对账（无恢复记录）没有目标消息可查，省掉这次请求。
        messageId ? client.session.message({ sessionID: sessionId, messageID: messageId }) : undefined,
        client.session.status(),
      ]);
      if (this.deps.isDisposed()) return null;
      const missing = messagesResult.error;
      if (missing instanceof OpenworkServerError && missing.status === 404 && missing.causeCode === "session_not_found") {
        this.deps.onSessionMissing?.(sessionId);
        this.recovering.delete(sessionId);
        return null;
      }
      if (messagesResult.data === undefined || statusesResult.data === undefined) {
        onReadFailure?.(snapshotReadError(messagesResult.data === undefined ? messagesResult : statusesResult));
        return null;
      }

      const queryClient = getReactQueryClient();
      const status = statusesResult.data[sessionId] ?? idleStatus;
      const maf = await this.deps.prepareMafController();
      // 门控初始化也会挂起：期间销毁或退订后，快照不得重新创建正文缓存。
      if (this.deps.isDisposed() || !this.deps.trackedSessionIds().includes(sessionId)) return null;
      ingestCanonicalSnapshot({
        queryClient,
        workspaceId,
        sessionId,
        status,
        rawMessages: messagesResult.data,
        mafController: maf.controller,
        mafGateRequired: maf.gateRequired,
        runGenerationAtReadStart,
        settlingMessageId: messageId,
      });
      // pending 权限/提问改走唯一快照读取路径（带会话真实目录）；注册表 miss
      // 时内部跳过不读不写，不再用裸调（无目录）的空列表覆盖事件流已有状态。
      const isCurrent = () => !this.deps.isDisposed() && this.deps.trackedSessionIds().includes(sessionId);
      const hitl = await refreshPendingHitlRequests({ client, workspaceId, sessionId, onReadFailure, isCurrent });
      if (!isCurrent() || hitl === "unavailable" || hitl === "stale") return null;
      return {
        status,
        messages: messagesResult.data,
        targetMessage: targetMessageResult?.data ?? null,
      };
    } catch (error) {
      if (!this.deps.isDisposed()) onReadFailure?.(error);
      return null;
    }
  }

  /**
   * 重连后的统一对账：断流窗口内丢的事件不会重放（SSE 无 replay），只捞粘性集合
   * 会让「健康但 idle（等权限）」的会话永远补不回来——权限等待期 session.idle 会清掉
   * recovery 记录。故除恢复对账外，对其余 tracked 会话做一次轻量快照
   * （transcript + status + pending 权限/提问）。
   */
  async reconcileAfterReconnect(onReadFailure?: (error: unknown) => void): Promise<boolean> {
    const reconciled = new Set<string>();
    let completed = true;
    // 握手对账期间新加入的引用也要补读；每条会话本轮只处理一次，不增加失败重试。
    while (!this.deps.isDisposed()) {
      const pending = this.deps.trackedSessionIds().filter((id) => !reconciled.has(id));
      if (!pending.length) return completed;
      const plan = planReconnectReconcile({ trackedSessionIds: pending, recoveringSessions: this.recovering });
      for (const { sessionId, messageId } of plan.recoveries) {
        if (this.deps.isDisposed()) return false;
        reconciled.add(sessionId);
        const readCompleted = await this.deps.reconcileRecovery(sessionId, messageId, onReadFailure);
        completed = readCompleted && completed;
      }
      if (this.deps.offlinePresentationOwnsRecovery()) return completed;
      for (const sessionId of plan.snapshots) {
        if (this.deps.isDisposed()) return false;
        reconciled.add(sessionId);
        const result = await this.reconcileSession(sessionId, undefined, onReadFailure);
        if (!result && this.deps.trackedSessionIds().includes(sessionId)) completed = false;
      }
    }
    return false;
  }

}
