import {
  PROMPT_ENHANCEMENT_LIMITS,
  parsePromptEnhancementRequest,
  parsePromptEnhancementCancel,
  promptEnhancementError,
} from "@openwork/types/prompt-enhancement";

/** Owns IPC request resources only. The service owns all enhancement rules. */
export function createPromptEnhancementCoordinator({ run, getIdentity, timeoutMs = PROMPT_ENHANCEMENT_LIMITS.timeoutMs }) {
  const owners = new Map();
  function ownerFor(sender) {
    if (!sender || sender.isDestroyed?.() || typeof sender.id !== "number") throw promptEnhancementError("invalid_input");
    const existing = owners.get(sender.id);
    if (existing) return existing;
    const owner = { requests: new Map(), sender, cleanup: () => {} };
    const clear = () => {
      for (const entry of owner.requests.values()) {
        entry.controller?.abort();
        clearTimeout(entry.timer);
      }
      owner.requests.clear();
      owner.cleanup();
      owners.delete(sender.id);
    };
    const navigation = (_event, _url, inPlace, mainFrame) => { if (mainFrame && !inPlace) clear(); };
    sender.once("destroyed", clear);
    sender.once("render-process-gone", clear);
    sender.on("did-start-navigation", navigation);
    owner.cleanup = () => {
      sender.removeListener("destroyed", clear);
      sender.removeListener("render-process-gone", clear);
      sender.removeListener("did-start-navigation", navigation);
    };
    owners.set(sender.id, owner);
    return owner;
  }
  function remember(owner, id, cancelled) {
    const entry = { cancelled, controller: null, timer: null };
    entry.timer = setTimeout(() => {
      if (owner.requests.get(id) === entry) owner.requests.delete(id);
      if (!owner.requests.size) { owner.cleanup(); owners.delete(owner.sender.id); }
    }, PROMPT_ENHANCEMENT_LIMITS.waitTimeoutMs);
    entry.timer.unref?.();
    owner.requests.set(id, entry);
    // Only terminal entries are evicted. A live request always retains its owner.
    if (owner.requests.size > 256) {
      for (const [oldId, old] of owner.requests) {
        if (!old.controller && oldId !== id) { clearTimeout(old.timer); owner.requests.delete(oldId); break; }
      }
    }
  }
  return {
    async enhance(payload, sender) {
      const request = parsePromptEnhancementRequest(payload);
      const owner = ownerFor(sender);
      const previous = owner.requests.get(request.requestId);
      const cancelled = () => ({ ok: true, requestId: request.requestId, status: "cancelled" });
      if (previous?.cancelled) return cancelled();
      if (previous || [...owner.requests.values()].some((entry) => entry.controller && !entry.controller.signal.aborted)) {
        throw promptEnhancementError("duplicate_request");
      }
      const controller = new AbortController();
      const entry = { controller, cancelled: false, timer: null };
      owner.requests.set(request.requestId, entry); // before the first await
      let timedOut = false;
      let abortListener;
      entry.timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
      const aborted = new Promise((resolve) => {
        abortListener = () => resolve(cancelled());
        controller.signal.addEventListener("abort", abortListener, { once: true });
      });
      try {
        const work = Promise.resolve().then(async () => {
          const identity = await getIdentity();
          controller.signal.throwIfAborted();
          if (!identity) throw promptEnhancementError("authentication_required");
          const result = await run(request, controller.signal, identity);
          controller.signal.throwIfAborted();
          if (identity !== await getIdentity()) { controller.abort(); return cancelled(); }
          controller.signal.throwIfAborted();
          return result;
        });
        const result = await Promise.race([work, aborted]);
        if (timedOut) throw promptEnhancementError("timeout");
        return controller.signal.aborted ? cancelled() : result;
      } catch (error) {
        if (timedOut) throw promptEnhancementError("timeout");
        if (controller.signal.aborted) return cancelled();
        throw error;
      } finally {
        clearTimeout(entry.timer);
        controller.signal.removeEventListener("abort", abortListener);
        if (owner.requests.get(request.requestId) === entry) remember(owner, request.requestId, controller.signal.aborted);
      }
    },
    cancel(payload, sender) {
      const { requestId } = parsePromptEnhancementCancel(payload);
      const owner = ownerFor(sender);
      const entry = owner.requests.get(requestId);
      if (entry?.controller) { entry.cancelled = true; entry.controller.abort(); }
      else if (!entry) remember(owner, requestId, true);
      return { ok: true, requestId };
    },
    cancelAll() {
      for (const owner of owners.values()) {
        for (const entry of owner.requests.values()) { entry.controller?.abort(); clearTimeout(entry.timer); }
        owner.requests.clear();
        owner.cleanup();
      }
      owners.clear();
    },
  };
}
