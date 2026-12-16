export type TransitionState = "idle" | "switching" | "failed";

export type RenderSource = "live" | "empty" | "error";

export type SessionRenderModel = {
  intendedSessionId: string;
  renderedSessionId: string | null;
  transitionState: TransitionState;
  renderSource: RenderSource;
};

export function deriveSessionRenderModel(input: {
  intendedSessionId: string;
  renderedSessionId: string | null;
  hasSnapshot: boolean;
  isFetching: boolean;
  isError: boolean;
}): SessionRenderModel {
  // key={sessionId} 重挂载后，唯一调用方（session-surface）传入的 renderedSessionId
  // 只可能等于 intendedSessionId 或为 null，跨会话 mismatch（recovering/cache）
  // 分支随之删除。
  if (input.isError) {
    return {
      intendedSessionId: input.intendedSessionId,
      renderedSessionId: input.renderedSessionId,
      transitionState: "failed",
      renderSource: "error",
    };
  }

  if (!input.hasSnapshot) {
    return {
      intendedSessionId: input.intendedSessionId,
      renderedSessionId: input.renderedSessionId,
      transitionState: input.isFetching ? "switching" : "idle",
      renderSource: "empty",
    };
  }

  return {
    intendedSessionId: input.intendedSessionId,
    renderedSessionId: input.renderedSessionId,
    transitionState: input.isFetching ? "switching" : "idle",
    renderSource: "live",
  };
}
