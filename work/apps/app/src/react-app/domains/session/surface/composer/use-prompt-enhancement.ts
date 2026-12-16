import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { PROMPT_ENHANCEMENT_LIMITS, parsePromptEnhancementRequest, promptEnhancementError } from "@openwork/types/prompt-enhancement";
import type { ModelRef } from "@/app/types";
import { toast } from "@/components/ui/sonner";
import { enhancePrompt, cancelPromptEnhancement, supportsPromptEnhancement } from "../../../auth/mobilework-client";
import { useAccountId } from "../../../auth/auth-provider";
import { formatMobileWorkError, resolveMobileWorkBoundaryError } from "../../../shared/errors/mobilework-error";
import { ensureTokenBalanceAllowsSend } from "../../status/token-quota-preflight";
import { useComposerStateStore } from "../composer-state-store";
import { isComposerSending } from "./send-attempt-store";
import { IDLE_ENHANCEMENT } from "./prompt-enhancement-state";
import { parseComposerPrompt, protectPromptSegments, restorePromptReferences } from "./prompt-segments";
import type { WorkMode } from "./work-mode";

export function usePromptEnhancement(options: {
  scope: string; workspaceId?: string; model: ModelRef; mode: WorkMode; available: boolean; disabled: boolean;
}) {
  const accountId = useAccountId();
  const { scope } = options;
  const contextKey = JSON.stringify([accountId, options.workspaceId, options.model.providerID, options.model.modelID, options.mode, options.available]);
  const currentOptions = useRef({ ...options, contextKey });
  currentOptions.current = { ...options, contextKey };
  const session = useComposerStateStore((state) => state.sessions[scope]);
  const submitting = useComposerStateStore((state) => isComposerSending(state, scope));
  const enhancement = session?.enhancement ?? IDLE_ENHANCEMENT;
  const hasBody = useMemo(() => session ? parseComposerPrompt(session.draft, session.mentions, session.pasteParts)
    .some((segment) => segment.type === "text" && segment.raw.trim().length > 0) : false, [session?.draft, session?.mentions, session?.pasteParts]);
  const visible = supportsPromptEnhancement() && options.available && hasBody;

  useLayoutEffect(() => {
    const unsubscribe = useComposerStateStore.subscribe((next, before) => {
      const previous = before.sessions[scope]?.enhancement;
      const current = next.sessions[scope]?.enhancement;
      if (previous?.phase !== "running") return;
      if ((current?.phase === "running" || current?.phase === "applied") && current.requestId === previous.requestId) return;
      void cancelPromptEnhancement(previous.requestId).catch((error: unknown) => {
        const failure = resolveMobileWorkBoundaryError(error, "ipcDesktopFailed");
        console.warn("[prompt-enhancement] cancellation failed", { requestId: previous.requestId, code: failure.code });
      });
    });
    return () => {
      useComposerStateStore.getState().invalidateEnhancement(scope);
      unsubscribe();
    };
  }, [scope, contextKey]);

  const enhance = useCallback(async () => {
    const options = currentOptions.current;
    if (options.disabled || !options.available || !supportsPromptEnhancement()) return;
    const store = useComposerStateStore.getState();
    const snapshot = store.sessions[scope];
    if (!snapshot) return;
    const requestId = crypto.randomUUID();
    if (store.beginEnhancement(scope, requestId, options.contextKey) === null) return;
    const isCurrent = () => {
      const active = useComposerStateStore.getState().sessions[scope]?.enhancement;
      return active?.phase === "running" && active.requestId === requestId && currentOptions.current.contextKey === options.contextKey;
    };
    const reportFailure = (error: unknown) => {
      if (!isCurrent()) return;
      useComposerStateStore.getState().finishEnhancement(scope, requestId, true);
      toast.error(formatMobileWorkError(resolveMobileWorkBoundaryError(error, "promptEnhancementFailed")));
    };
    const timer = window.setTimeout(() => reportFailure(promptEnhancementError("timeout")), PROMPT_ENHANCEMENT_LIMITS.waitTimeoutMs);
    try {
      const protectedInput = protectPromptSegments(parseComposerPrompt(snapshot.draft, snapshot.mentions, snapshot.pasteParts), requestId);
      const request = parsePromptEnhancementRequest({
        requestId, ...(options.workspaceId ? { workspaceId: options.workspaceId } : {}),
        model: options.model, input: protectedInput.input, workMode: options.mode,
      });
      const allows = await ensureTokenBalanceAllowsSend(scope, { providerId: options.model.providerID });
      if (!isCurrent()) return;
      if (!allows) { store.finishEnhancement(scope, requestId); return; }
      const result = await enhancePrompt(request);
      if (!isCurrent()) return;
      if (result.status === "enhanced") {
        store.applyEnhancedDraft(scope, requestId, restorePromptReferences(result.text, protectedInput.originals));
      } else store.finishEnhancement(scope, requestId);
    } catch (error) { reportFailure(error); }
    finally { window.clearTimeout(timer); }
  }, [scope]);

  return {
    visible,
    running: enhancement.phase === "running",
    canRevert: enhancement.phase === "applied" && enhancement.contextKey === contextKey,
    submitting,
    historyRevision: session?.historyRevision ?? 0,
    enhance,
    revert: () => useComposerStateStore.getState().revertEnhancedDraft(scope),
    invalidate: () => useComposerStateStore.getState().invalidateEnhancement(scope),
  };
}
