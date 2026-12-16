import type { MobileWorkErrorAction, MobileWorkErrorRetryability } from "./errors.js";
export type PromptEnhancementRequest = {
  requestId: string;
  workspaceId?: string;
  model: { providerID: string; modelID: string };
  input: { text: string; protectedTokens: string[] };
  workMode?: "ask" | "craft" | "plan";
};
export type PromptEnhancementResult =
  | { ok: true; requestId: string; status: "enhanced"; text: string }
  | { ok: true; requestId: string; status: "cancelled" };
export const PROMPT_ENHANCEMENT_LIMITS: Readonly<{
  inputCharacters: number; payloadBytes: number; outputBytes: number; timeoutMs: number; waitTimeoutMs: number;
}>;
export type PromptEnhancementCause = "invalid_input" | "input_too_long" | "model_unavailable"
  | "authentication_required" | "quota_exceeded" | "timeout" | "model_error"
  | "invalid_output" | "policy_blocked" | "duplicate_request";
export const PROMPT_ENHANCEMENT_ERRORS: Readonly<Record<PromptEnhancementCause, {
  errorId: string; code: string; retryable: MobileWorkErrorRetryability; action: MobileWorkErrorAction;
}>>;
export function promptEnhancementError(causeCode: PromptEnhancementCause, message?: string): Error & {
  errorId: string; code: string; causeCode: PromptEnhancementCause;
};
export function promptBodyText(text: string, protectedTokens: string[]): string;
export function validatePromptReferences(text: string, protectedTokens: string[]): boolean;
export function parsePromptEnhancementRequest(value: unknown): PromptEnhancementRequest;
export function parsePromptEnhancementCancel(value: unknown): { requestId: string };
