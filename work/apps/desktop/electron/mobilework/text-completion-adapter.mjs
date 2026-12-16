import { PROMPT_ENHANCEMENT_LIMITS, promptEnhancementError } from "@openwork/types/prompt-enhancement";
import { isUpstreamTokenQuotaExhaustedMessage } from "@openwork/types/model-errors";
import { MOBILEWORK_HTTP_ERROR_DEFINITIONS } from "@openwork/types/errors";

function record(value) { return value !== null && typeof value === "object" && !Array.isArray(value); }

/** Full-text adapter over existing OpenAI-compatible endpoints; never an agent. */
export async function completePromptText({ connection, modelId, messages, maxTokens, requestId, signal, fetchImpl = fetch }) {
  const base = connection.baseURL.replace(/\/+$/, "");
  const url = base.endsWith("/chat/completions") ? base : `${base}/chat/completions`;
  const response = await fetchImpl(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json", Accept: "text/event-stream, application/json",
      ...(connection.apiKey ? { Authorization: `Bearer ${connection.apiKey}` } : {}),
      "x-msg-id": requestId,
    },
    body: JSON.stringify({ model: modelId, messages, max_tokens: maxTokens, stream: true }),
    signal,
  });
  if (!response.ok) {
    // Classify the gateway's bounded error text locally; never send it to the UI.
    let quotaExceeded = false;
    if (response.status === 429 && response.body) {
      const reader = response.body.getReader();
      try {
        const decoder = new TextDecoder();
        let diagnostic = "", size = 0;
        while (size < 16 * 1024) {
          signal.throwIfAborted();
          const part = await reader.read();
          if (part.done) break;
          diagnostic += decoder.decode(part.value.subarray(0, 16 * 1024 - size), { stream: true });
          size += part.value.byteLength;
        }
        quotaExceeded = isUpstreamTokenQuotaExhaustedMessage(diagnostic);
      } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
    } else await response.body?.cancel();
    if (response.status === 429 && !quotaExceeded) {
      throw Object.assign(new Error("Model request rate limited"), MOBILEWORK_HTTP_ERROR_DEFINITIONS.rateLimit,
        { errorId: "rateLimit", causeCode: "rate_limit" });
    }
    const cause = response.status === 401 || response.status === 403 ? "authentication_required"
      : quotaExceeded ? "quota_exceeded" : response.status === 404 ? "model_unavailable" : "model_error";
    throw promptEnhancementError(cause, `Model request failed (${response.status})`);
  }
  if (!response.body) throw promptEnhancementError("invalid_output");
  let text = "", finishReason = "", bytes = 0, buffer = "";
  /** @type {{ prompt_tokens?: number; completion_tokens?: number; completion_tokens_details?: { reasoning_tokens?: number } }} */
  let usage = {};
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const stream = response.headers.get("content-type")?.includes("text/event-stream");
  function consume(data) {
    if (data === "[DONE]") return;
    let packet;
    try { packet = JSON.parse(data); } catch { throw promptEnhancementError("invalid_output"); }
    if (!record(packet) || packet.error) throw promptEnhancementError("model_error");
    if (record(packet.usage)) usage = packet.usage;
    const choice = Array.isArray(packet.choices) ? packet.choices[0] : undefined;
    if (!record(choice)) return; // usage-only final frame
    if (Array.isArray(choice.delta?.tool_calls) || Array.isArray(choice.message?.tool_calls)) throw promptEnhancementError("invalid_output");
    const content = stream ? choice.delta?.content : choice.message?.content;
    if (typeof content === "string") text += content;
    if (typeof choice.finish_reason === "string") finishReason = choice.finish_reason;
  }
  function drain(final = false) {
    let boundary;
    while ((boundary = buffer.indexOf("\n\n")) >= 0) {
      const frame = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const data = frame.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
      if (data) consume(data);
    }
    if (final && buffer.trim()) { buffer += "\n\n"; drain(); }
  }
  try {
    while (true) {
      signal.throwIfAborted();
      const next = await reader.read();
      if (next.done) break;
      bytes += next.value.byteLength;
      // Includes reasoning and framing, bounded independently of editor output.
      if (bytes > PROMPT_ENHANCEMENT_LIMITS.outputBytes * 16) throw promptEnhancementError("invalid_output");
      buffer += decoder.decode(next.value, { stream: true });
      if (stream) { buffer = buffer.replace(/\r\n/g, "\n"); drain(); }
    }
    buffer += decoder.decode();
    if (stream) { buffer = buffer.replace(/\r\n/g, "\n"); drain(true); }
    else consume(buffer);
    signal.throwIfAborted();
    console.info("[prompt-enhancement] completion", {
      requestId, modelId, maxTokens, finishReason: finishReason || undefined,
      inputTokens: typeof usage?.prompt_tokens === "number" ? usage.prompt_tokens : undefined,
      outputTokens: typeof usage?.completion_tokens === "number" ? usage.completion_tokens : undefined,
      reasoningTokens: typeof usage?.completion_tokens_details?.reasoning_tokens === "number"
        ? usage.completion_tokens_details.reasoning_tokens : undefined,
    });
    return { text, finishReason };
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
