/**
 * 首发阶段。`updating-resources` 是内置资源动态更新的下载安装阶段
 * （PRD docs/prd/builtin-preset-dynamic-update.md §4/§5），仅在
 * checkPresetUpdates 判定需更新时出现，运行于 preparing-workspace 之前。
 */
export type FirstSendPhase =
  | "updating-resources"
  | "preparing-workspace"
  | "creating-session"
  | "initializing-session"
  | "finalizing-session"
  | "sending-message";

export type FirstSendResult<TSession> =
  | { ok: true; session: TSession }
  | {
      ok: false;
      phase: FirstSendPhase;
      session: TSession | null;
      error: unknown;
    };

type FirstSendFlowOptions<TPrepared, TSession> = {
  existingSession: TSession | null;
  prepare: () => Promise<TPrepared>;
  createSession: (prepared: TPrepared) => Promise<TSession>;
  initializeSession: (prepared: TPrepared, session: TSession) => Promise<void>;
  send: (prepared: TPrepared, session: TSession) => Promise<void>;
  onPhase: (phase: FirstSendPhase) => void;
};

export type FirstSendGate = {
  tryEnter: () => boolean;
  leave: () => void;
};

export function createFirstSendGate(): FirstSendGate {
  let inFlight = false;
  return {
    tryEnter: () => {
      if (inFlight) return false;
      inFlight = true;
      return true;
    },
    leave: () => {
      inFlight = false;
    },
  };
}

export async function runFirstSendFlow<TPrepared, TSession>(
  options: FirstSendFlowOptions<TPrepared, TSession>,
): Promise<FirstSendResult<TSession>> {
  let prepared: TPrepared;
  options.onPhase("preparing-workspace");
  try {
    prepared = await options.prepare();
  } catch (error) {
    return {
      ok: false,
      phase: "preparing-workspace",
      session: options.existingSession,
      error,
    };
  }

  let session = options.existingSession;
  if (!session) {
    options.onPhase("creating-session");
    try {
      session = await options.createSession(prepared);
    } catch (error) {
      return { ok: false, phase: "creating-session", session: null, error };
    }
  }

  options.onPhase("initializing-session");
  try {
    await options.initializeSession(prepared, session);
  } catch (error) {
    return { ok: false, phase: "initializing-session", session, error };
  }

  options.onPhase("sending-message");
  try {
    await options.send(prepared, session);
    return { ok: true, session };
  } catch (error) {
    return { ok: false, phase: "sending-message", session, error };
  }
}
