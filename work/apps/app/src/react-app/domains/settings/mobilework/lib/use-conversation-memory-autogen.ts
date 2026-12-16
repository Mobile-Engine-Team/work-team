/**
 * 「生成对话记忆」自动触发钩子(PRD §3.3):把 session 活动 store 的状态快照喂给
 * memory-autogen-scheduler,由它判定「一段对话真正结束」并串行执行生成。
 *
 * 事件源(model B):本 fork 未挂载全局 SDK/事件流,改为订阅 per-workspace 的
 * session 活动 store(由 session-sync 按当前工作空间的 opencode 事件实时喂养)。
 * client 取当前活动工作区的 per-workspace client(useEngineClient,与 session-route
 * 同源的工作区与鉴权)。
 *
 * 触发语义(详见 memory-autogen-scheduler 的头部注释):
 * - 只有 thinking/responding → idle 才算一段对话结束;权限/提问等待期的
 *   waiting → idle(opencode 在 HITL 暂停时也发 session.idle)不触发;
 * - 静默期(IDLE_DEBOUNCE_MS)内任何非 idle 跳变(用户继续对话、权限等待等)都会
 *   取消排期 —— 不会在对话进行中基于半成品转写生成;
 * - 生成串行执行:同一时刻只跑一个,排队请求按会话去重、出队时再校验仍 idle;
 * - 记忆生成自己的临时会话经 isEphemeralSession 排除,避免自触发递归;
 * - 本端 run 代次门禁(H4-01d(a),见 memory-autogen-admission):只有本次挂载期间由
 *   本端提交、并进入过 thinking/responding 的会话才真正生成——其他连接驱动的运行、
 *   重启后引擎仍在跑的运行同样会产生 →idle 跳变,只看事件流就会在用户没在用的工作区
 *   新建会话 + prompt,把冷目录唤醒。
 *
 * 全局挂载一次(见 MwSettingsModal),不渲染任何 UI。
 */
import { useEffect, useRef } from "react";

import { assertExecutionIdentityCurrent } from "@/app/lib/execution-identity";
import { useEngineClient } from "@/react-app/domains/shared/use-engine-client";
import { useAuth } from "@/react-app/domains/auth/auth-provider";
import { withConversationMemoryRun } from "@/react-app/domains/shared/conversation-memory-runs";
import { useActiveWorkspaceRoot } from "@/react-app/domains/shared/use-workspace-root";
import { useOpenworkStore } from "@/react-app/kernel/store";
import { useSessionActivityStore } from "@/react-app/domains/session/status/session-activity-store";
import {
  fetchSessionMemoryBatch,
  abortActiveMemoryGenerations,
  generateConversationMemory,
  isEphemeralSession,
  readGenerationEnabled,
  readSessionMemoryCheckpoint,
  writeSessionMemoryCheckpoint,
} from "./conversation-memory";
import { runIncrementalMemoryUpdate } from "./incremental-memory-run";
import { createMemoryAutogenAdmission } from "./memory-autogen-admission";
import { createMemoryAutogenScheduler } from "./memory-autogen-scheduler";
import { enqueueMemoryGeneration } from "./memory-generation-queue";

const IDLE_DEBOUNCE_MS = 10_000;

export function useConversationMemoryAutogen(): void {
  // 当前活动工作区的 client;尚无可用工作区/连接时为 null。
  const client = useEngineClient();
  const auth = useAuth();
  const accountId = auth.account?.id ?? "";
  const identity = auth.identityState.identity;
  const clientRef = useRef(client);
  clientRef.current = client;
  const workspaceRoot = useActiveWorkspaceRoot();
  // 活动 store 以 workspace id 为键;需与 workspaceRoot 同属当前活动工作空间。
  const workspaceId = useOpenworkStore((state) => state.activeWorkspaceId);
  useEffect(() => {
    if (!accountId || !workspaceRoot || !workspaceId) return;
    let alive = true;
    const assertCurrent = () => {
      if (!alive) throw new Error("记忆整理宿主已退出");
      if (identity) assertExecutionIdentityCurrent(identity);
    };

    const statusOf = (sessionID: string) =>
      useSessionActivityStore.getState().statusesByWorkspaceId[workspaceId]?.[sessionID];

    // 本端 run 代次门禁(H4-01d(a)):判定与理由见 memory-autogen-admission 头部注释。
    // 代次在这里实时读,但受理只在订阅回调里「进入 thinking/responding 的那一刻」记录
    // ——run 结束时代次会被清空(completeRun → idleSessionRun()),事后回查拿不到。
    const admission = createMemoryAutogenAdmission({
      getRunGeneration: (sessionID) =>
        useSessionActivityStore.getState().getRun(workspaceId, sessionID).generation,
    });

    const runFor = async (sessionID: string) => {
      // 出队才取当前传输。开始后固定本轮 client，不重建整理会话或重发 prompt。
      const client = clientRef.current;
      if (!alive || !client) return;
      // 整理期间打标记：技能应用的等待文案据此区分「后台整理对话记忆」与「用户任务在跑」
      // （内部会话不上列表，用户看不到它在跑）。手动入口走同一个包装（见 conversation-memory-runs）。
      return withConversationMemoryRun(workspaceId, async () => {
        try {
          // 不是本次挂载由本端受理的运行就不写(冷会话、其他连接驱动的运行)。直接返回、
          // 不阻塞队列:调度器照常出队,后续会话的生成不受影响。
          assertCurrent();
          if (!admission.has(sessionID)) return;
          // 开关状态每次触发前实时读取。
          if (!(await readGenerationEnabled(accountId))) return;
          assertCurrent();
          await runIncrementalMemoryUpdate({
            loadCheckpoint: () => readSessionMemoryCheckpoint(client, sessionID, workspaceRoot),
            loadBatch: (checkpoint) => fetchSessionMemoryBatch(client, sessionID, workspaceRoot, checkpoint),
            generate: async (batch) => {
              assertCurrent();
              // 拉转写期间用户可能又开始了新一轮:基于半成品转写生成没有意义,放弃本次,
              // 这段对话结束后的 idle 会重新调度,不会丢。
              if (statusOf(sessionID) !== "idle") return { ok: false };
              return generateConversationMemory({
                client,
                assertCurrent,
                expectedIdentity: identity ?? undefined,
                accountId,
                workspaceRoot,
                // 整理会话复用这个刚跑完的会话的目录（热实例，不新建产物目录）。
                sourceSessionId: sessionID,
                transcript: batch.transcript,
                model: batch.model,
              });
            },
            saveCheckpoint: (messageID) =>
              writeSessionMemoryCheckpoint(client, sessionID, workspaceRoot, messageID, assertCurrent),
          });
        } catch {
          /* best-effort:自动生成失败静默,不打扰用户 */
        }
      }, () => abortActiveMemoryGenerations(client));
    };

    const scheduler = createMemoryAutogenScheduler({
      debounceMs: IDLE_DEBOUNCE_MS,
      getStatus: statusOf,
      isExcluded: isEphemeralSession,
      // 与手动「从最近对话更新」共用全局串行队列:两条路径的生成在同一根队列上
      // 排布,不会并发写同一记忆文档(见 memory-generation-queue)。
      run: (sessionID) => enqueueMemoryGeneration(() => runFor(sessionID)),
    });

    // 订阅活动 store:先记录本端受理(必须在把快照交给调度器之前、趁代次还在),再把
    // 前后两份状态快照交给调度器做跳变判定(首次挂载时 before === undefined,不会误触发;
    // 一开始就是 idle 的会话也不会触发)。
    const unsubscribe = useSessionActivityStore.subscribe((state, prevState) => {
      const current = state.statusesByWorkspaceId[workspaceId] ?? {};
      const before = prevState.statusesByWorkspaceId[workspaceId] ?? {};
      admission.observe(current, before);
      scheduler.handleStatuses(current, before);
    });

    return () => {
      alive = false;
      unsubscribe();
      scheduler.dispose();
      admission.clear();
    };
  }, [identity, accountId, workspaceRoot, workspaceId]);
}
