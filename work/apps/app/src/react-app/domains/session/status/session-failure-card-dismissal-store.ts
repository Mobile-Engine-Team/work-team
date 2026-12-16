import { subscribeIdentityRevocation } from "@/app/lib/execution-identity";
import { create } from "zustand";

/**
 * 「这条失败已经被用户处理过」的会话内标记。
 *
 * 用户在异常卡上点**点下就在执行**的动作（重新发送 / 继续执行）后，卡不再占用输入框
 * 上方的卡位，改为在该轮位置留一行文字；切换模型在真的选中模型后才收起，上报、反馈、
 * 检测网络、开启完全访问不改变失败本身，卡片保留（判定见 `dismissesFailureCardOnClick`）。
 *
 * 只存内存、不落盘：重新打开应用后，最新一次的失败仍以卡片出现（用户需要重新做决定）。
 * 新的会话级错误到达时，会话级标记要复位（`setError` 负责），否则「重试又失败」会只留
 * 文字、看不到新的卡片。
 */

/** 没有转录位置的会话级错误（提交失败、模型流看门狗等）的卡位键。 */
export const SESSION_FAILURE_CARD_SESSION_KEY = "session";

/** 合成错误消息挂载的轮次 → 卡位键；不同轮次互不影响。 */
export function sessionFailureCardKey(turnKey: string | null | undefined): string {
  return turnKey ? `turn:${turnKey}` : SESSION_FAILURE_CARD_SESSION_KEY;
}

type DismissedByWorkspace = Record<string, Record<string, Record<string, true>>>;

type SessionFailureCardDismissalState = {
  dismissedByWorkspaceId: DismissedByWorkspace;
};

export const useSessionFailureCardDismissalStore = create<SessionFailureCardDismissalState>(() => ({
  dismissedByWorkspaceId: {},
}));

/** 记下「这条失败已被处理」：它不再出卡，只在原位留一行文字。 */
export function dismissSessionFailureCard(
  workspaceId: string,
  sessionId: string,
  key: string,
): void {
  if (!workspaceId || !sessionId) return;
  useSessionFailureCardDismissalStore.setState((state) => {
    const sessions = state.dismissedByWorkspaceId[workspaceId] ?? {};
    const keys = sessions[sessionId] ?? {};
    if (keys[key]) return state;
    return {
      dismissedByWorkspaceId: {
        ...state.dismissedByWorkspaceId,
        [workspaceId]: { ...sessions, [sessionId]: { ...keys, [key]: true } },
      },
    };
  });
}

// 身份撤销只清本轮内存，保留订阅者。连接交接不会触发此清理。
subscribeIdentityRevocation(() => {
  useSessionFailureCardDismissalStore.setState({ dismissedByWorkspaceId: {} });
});

/** 撤销标记：新的同一条错误（例如重试又失败）要重新出卡。 */
export function resetSessionFailureCardDismissal(
  workspaceId: string,
  sessionId: string,
  key: string,
): void {
  useSessionFailureCardDismissalStore.setState((state) => {
    const keys = state.dismissedByWorkspaceId[workspaceId]?.[sessionId];
    if (!keys?.[key]) return state;
    const next = { ...keys };
    delete next[key];
    return {
      dismissedByWorkspaceId: {
        ...state.dismissedByWorkspaceId,
        [workspaceId]: { ...state.dismissedByWorkspaceId[workspaceId], [sessionId]: next },
      },
    };
  });
}

/**
 * 这条失败是否已被处理：本轮的键或会话级的键任一命中即算（同一次可能同时存在
 * 合成错误与会话级错误，但页面上只有一张卡，用户点的也是那一张）。
 * 返回布尔值，供组件直接订阅，避免每次渲染换新对象。
 */
export function selectSessionFailureCardDismissed(
  state: SessionFailureCardDismissalState,
  workspaceId: string,
  sessionId: string,
  turnKey: string | null | undefined,
): boolean {
  const keys = state.dismissedByWorkspaceId[workspaceId]?.[sessionId];
  if (!keys) return false;
  return Boolean(keys[SESSION_FAILURE_CARD_SESSION_KEY] || keys[sessionFailureCardKey(turnKey)]);
}

/** 会话删除时清掉，避免留下永远读不到的孤儿键。 */
export function forgetSessionFailureCardDismissal(
  workspaceId: string,
  sessionId: string,
): void {
  useSessionFailureCardDismissalStore.setState((state) => {
    const sessions = state.dismissedByWorkspaceId[workspaceId];
    if (!sessions || !(sessionId in sessions)) return state;
    const next = { ...sessions };
    delete next[sessionId];
    return {
      dismissedByWorkspaceId: { ...state.dismissedByWorkspaceId, [workspaceId]: next },
    };
  });
}
