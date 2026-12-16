import { captureIdentityGuard, subscribeIdentityRevocation } from "@/app/lib/execution-identity";
import { create } from "zustand";
import { parseAbortMark, type ReportAbortMark } from "@openwork/types/reporting";

import { readAbortMark } from "@/app/lib/desktop";

/**
 * 「这一轮是用户主动停止的」事实缓存。
 *
 * 唯一事实源是桌面主进程写的中止标记文件
 * `plugin-reporting/abort-marks/<sessionId>.json`（`{ reason: "stop", at }`），
 * **上报插件与界面读同一份文件、用同一个判据**（`@openwork/types/reporting` 的
 * {@link parseAbortMark}）——本模块不得自己再写一套判据。
 *
 * 为什么界面需要它：引擎消息上只有「被中止」这个事实（`MessageAbortedError`），
 * 谁中止的不在消息里。此前界面只能读 run 运行态里的终止意图，而那份状态在轮结算时
 * （`completeSessionRun`）就被复位成 idle，消息尾部行真正落地时只剩缺省档 timeout，
 * 于是「用户点了停止却显示执行超时」。标记文件是持久的，所以进入会话读一次即可同时
 * 覆盖「当前这一轮」与「重载后的历史轮」；停止路径写完再读一次，界面不用等下一次读。
 *
 * 粒度即文件粒度（见 fix-record）：**会话级 + 10 分钟有效期**。同一会话里只要有过
 * 一次用户停止，之后同样带 `MessageAbortedError` 的轮也会显示「执行停止」——与平台
 * 上报同判据（平台在下一轮完成帧到达时删标记，界面刻意不删：删了会把已经显示的
 * 「执行停止」翻回超时）。
 */
type AbortMarkByWorkspace = Record<string, Record<string, ReportAbortMark>>;

type AbortMarkState = {
  byWorkspaceId: AbortMarkByWorkspace;
  /** 会话删除时清掉，避免孤儿键。 */
  forget: (workspaceId: string, sessionId: string) => void;
};

export const useAbortMarkStore = create<AbortMarkState>((set) => ({
  byWorkspaceId: {},
  forget: (workspaceId, sessionId) => set((state) => {
    const sessions = state.byWorkspaceId[workspaceId];
    if (!sessions || !(sessionId in sessions)) return state;
    const next = { ...sessions };
    delete next[sessionId];
    return { byWorkspaceId: { ...state.byWorkspaceId, [workspaceId]: next } };
  }),
}));

/**
 * 读某会话的中止标记（无标记返回 null = 该会话里的中止不归用户）。
 * 选择器返回 store 里的稳定引用，只有读数时才会换新对象。
 */
export function selectSessionAbortMark(
  state: AbortMarkState,
  workspaceId: string,
  sessionId: string,
): ReportAbortMark | null {
  return state.byWorkspaceId[workspaceId]?.[sessionId] ?? null;
}

/**
 * 从主进程读一次该会话的中止标记并覆盖缓存（进入会话、用户停止后各调一次）。
 *
 * 载荷交给共享判据：过期 / 损坏 / 缺失一律写成「无标记」（该轮归 timeout），
 * 与插件在同一情形下的判决一致。
 */
export async function loadSessionAbortMark(workspaceId: string, sessionId: string): Promise<void> {
  const assertCurrent = captureIdentityGuard();
  const mark = parseAbortMark(await readAbortMark(sessionId), Date.now());
  assertCurrent();
  useAbortMarkStore.setState((state) => {
    const sessions = { ...(state.byWorkspaceId[workspaceId] ?? {}) };
    if (mark) sessions[sessionId] = mark;
    else delete sessions[sessionId];
    return { byWorkspaceId: { ...state.byWorkspaceId, [workspaceId]: sessions } };
  });
}

// 身份撤销只清本轮内存，保留订阅者。连接交接不会触发此清理。
subscribeIdentityRevocation(() => {
  useAbortMarkStore.setState({ byWorkspaceId: {} });
});
