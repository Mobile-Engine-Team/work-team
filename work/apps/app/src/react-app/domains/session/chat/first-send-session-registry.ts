type FirstSendSession = { id: string };

type PendingFirstSendSession<TSession extends FirstSendSession> = {
  session: TSession;
  releaseTracking: () => void;
};

function registryKey(workspaceId: string, sessionId: string) {
  return `${workspaceId}\u0000${sessionId}`;
}

export function createFirstSendSessionRegistry<TSession extends FirstSendSession>() {
  const entries = new Map<string, PendingFirstSendSession<TSession>>();

  const take = (workspaceId: string, sessionId: string): TSession | null => {
    const key = registryKey(workspaceId, sessionId);
    const entry = entries.get(key);
    if (!entry) return null;
    entries.delete(key);
    entry.releaseTracking();
    return entry.session;
  };

  return {
    begin(workspaceId: string, session: TSession, releaseTracking: () => void): TSession {
      const key = registryKey(workspaceId, session.id);
      const current = entries.get(key);
      if (current) {
        releaseTracking();
        return current.session;
      }
      entries.set(key, { session, releaseTracking });
      return session;
    },

    merge(
      workspaceId: string,
      sessionId: string,
      update: (session: TSession) => TSession,
    ): boolean {
      const key = registryKey(workspaceId, sessionId);
      const current = entries.get(key);
      if (!current) return false;
      current.session = update(current.session);
      return true;
    },

    consume(workspaceId: string, sessionId: string): TSession | null {
      return take(workspaceId, sessionId);
    },

    release(workspaceId: string, sessionId: string): TSession | null {
      return take(workspaceId, sessionId);
    },

    has(workspaceId: string, sessionId: string): boolean {
      return entries.has(registryKey(workspaceId, sessionId));
    },

    get(workspaceId: string, sessionId: string): TSession | null {
      return entries.get(registryKey(workspaceId, sessionId))?.session ?? null;
    },

    releaseAll(): void {
      const pending = [...entries.values()];
      entries.clear();
      for (const entry of pending) entry.releaseTracking();
    },
  };
}

export type FirstSendSessionRegistry<TSession extends FirstSendSession> = ReturnType<
  typeof createFirstSendSessionRegistry<TSession>
>;
