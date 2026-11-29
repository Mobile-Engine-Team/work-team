import { z } from "zod";

export const PROMPT_ENHANCEMENT_LIMITS = Object.freeze({
  inputCharacters: 10_000,
  payloadBytes: 128 * 1024,
  outputBytes: 128 * 1024,
  timeoutMs: 30_000,
  waitTimeoutMs: 35_000,
});

export const PROMPT_ENHANCEMENT_ERRORS = Object.freeze({
  invalid_input: { errorId: "promptEnhancementInvalidInput", code: "MW208010001", retryable: false, action: "CHECK_INPUT" },
  input_too_long: { errorId: "promptEnhancementTooLong", code: "MW208012001", retryable: false, action: "CHECK_INPUT" },
  model_unavailable: { errorId: "promptEnhancementModelUnavailable", code: "MW108030001", retryable: "conditional", action: "OPEN_SETTINGS" },
  authentication_required: { errorId: "promptEnhancementAuthRequired", code: "MW108050001", retryable: "conditional", action: "REAUTHENTICATE" },
  quota_exceeded: { errorId: "promptEnhancementQuotaExceeded", code: "MW108050002", retryable: "conditional", action: "OPEN_SETTINGS" },
  timeout: { errorId: "promptEnhancementTimeout", code: "MW108032001", retryable: "conditional", action: "RETRY" },
  model_error: { errorId: "promptEnhancementFailed", code: "MW108050003", retryable: "conditional", action: "RETRY" },
  invalid_output: { errorId: "promptEnhancementInvalidOutput", code: "MW208010002", retryable: "conditional", action: "RETRY" },
  policy_blocked: { errorId: "promptEnhancementPolicyBlocked", code: "MW208050001", retryable: false, action: "CHECK_INPUT" },
  duplicate_request: { errorId: "promptEnhancementDuplicate", code: "MW208010003", retryable: false, action: "NONE" },
});

export function promptEnhancementError(causeCode, message = causeCode) {
  return Object.assign(new Error(message), PROMPT_ENHANCEMENT_ERRORS[causeCode], { causeCode });
}

const requestId = z.string().uuid();
const reference = z.string().regex(/^\{\{MW_REF_[a-f\d-]+_\d+\}\}$/i);
const schema = z.object({
  requestId,
  workspaceId: z.string().min(1).max(256).optional(),
  model: z.object({ providerID: z.string().min(1).max(256), modelID: z.string().min(1).max(256) }).strict(),
  input: z.object({ text: z.string(), protectedTokens: z.array(reference).max(512) }).strict(),
  workMode: z.enum(["ask", "craft", "plan"]).optional(),
}).strict();

export function promptBodyText(text, protectedTokens) {
  for (const token of protectedTokens) text = text.replaceAll(token, "");
  return text.trim();
}

export function validatePromptReferences(text, protectedTokens) {
  const found = text.match(/\{\{MW_REF_[^{}]*\}\}/g) ?? [];
  return found.length === protectedTokens.length
    && found.every((token, index) => token === protectedTokens[index]);
}

export function parsePromptEnhancementRequest(value) {
  let serialized;
  try { serialized = JSON.stringify(value); } catch { throw promptEnhancementError("invalid_input"); }
  const size = new TextEncoder().encode(serialized).byteLength;
  if (size > PROMPT_ENHANCEMENT_LIMITS.payloadBytes) throw promptEnhancementError("input_too_long");
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw promptEnhancementError("invalid_input");
  const request = parsed.data;
  const { text, protectedTokens } = request.input;
  if (new Set(protectedTokens).size !== protectedTokens.length || !validatePromptReferences(text, protectedTokens)) {
    throw promptEnhancementError("invalid_input");
  }
  const body = promptBodyText(text, protectedTokens);
  if (!body) throw promptEnhancementError("invalid_input");
  if (Array.from(body).length > PROMPT_ENHANCEMENT_LIMITS.inputCharacters) throw promptEnhancementError("input_too_long");
  return request;
}

export function parsePromptEnhancementCancel(value) {
  const parsed = z.object({ requestId }).strict().safeParse(value);
  if (!parsed.success) throw promptEnhancementError("invalid_input");
  return parsed.data;
}
