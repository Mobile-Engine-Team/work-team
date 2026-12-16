import { test } from "node:test";
import assert from "node:assert/strict";
import { completePromptText } from "./text-completion-adapter.mjs";

const base = { connection: { baseURL: "https://model.invalid/v1", apiKey: "test-key" }, modelId: "chosen-model",
  messages: [{ role: "system", content: "Rewrite only" }, { role: "user", content: "写周报" }], maxTokens: 1024,
  requestId: "request", signal: new AbortController().signal };
function sse(chunks) {
  return new Response(new ReadableStream({ start(c) { for (const chunk of chunks) c.enqueue(new TextEncoder().encode(chunk)); c.close(); } }), { headers: { "content-type": "text/event-stream" } });
}

test("streams are assembled once, excluding reasoning, across split CRLF and Unicode chunks", async (t) => {
  const frames = 'data: {"choices":[{"delta":{"reasoning_content":"PRIVATE"}}]}\r\n\r\ndata: {"choices":[{"delta":{"content":"请整理"}}]}\r\n\r\ndata: {"choices":[{"delta":{"content":"周报。"},"finish_reason":"stop"}]}\r\n\r\ndata: {"choices":[],"usage":{"prompt_tokens":225,"completion_tokens":741,"completion_tokens_details":{"reasoning_tokens":283}}}\r\n\r\ndata: [DONE]\r\n\r\n';
  const logs = t.mock.method(console, "info", () => {});
  let calls = 0;
  const result = await completePromptText({ ...base, fetchImpl: async (url, init) => {
    calls++; assert.equal(url, "https://model.invalid/v1/chat/completions");
    const body = JSON.parse(init.body); assert.equal(body.model, base.modelId); assert.equal(body.stream, true);
    assert.equal(body.max_tokens, base.maxTokens);
    assert.equal(body.tools, undefined); assert.equal(init.headers["x-session-id"], undefined); assert.equal(init.signal, base.signal);
    return sse([...frames]);
  } });
  assert.deepEqual(result, { text: "请整理周报。", finishReason: "stop" }); assert.equal(calls, 1);
  assert.deepEqual(logs.mock.calls[0].arguments, ["[prompt-enhancement] completion", {
    requestId: "request", modelId: "chosen-model", maxTokens: 1024, finishReason: "stop",
    inputTokens: 225, outputTokens: 741, reasoningTokens: 283,
  }]);
});

test("non-streaming compatible responses and full endpoint URLs are supported", async () => {
  const result = await completePromptText({ ...base, connection: { ...base.connection, baseURL: "https://model.invalid/chat/completions/" }, fetchImpl: async (url) => {
    assert.equal(url, "https://model.invalid/chat/completions");
    return Response.json({ choices: [{ message: { content: "任务要求", reasoning_content: "PRIVATE" }, finish_reason: "stop" }] });
  } });
  assert.deepEqual(result, { text: "任务要求", finishReason: "stop" });
});

/** @type {[number, string][]} */
const httpFailures = [[401, "authentication_required"], [404, "model_unavailable"], [500, "model_error"]];
for (const [status, causeCode] of httpFailures) {
  test(`HTTP ${status} returns semantic failure without leaking provider payload`, async () => {
    await assert.rejects(completePromptText({ ...base, fetchImpl: async () => new Response("private diagnostic", { status }) }), (error) => error instanceof Error && "causeCode" in error && error.causeCode === causeCode && !error.message.includes("private"));
  });
}

test("malformed SSE and tool calls fail instead of entering the draft", async () => {
  for (const frame of ['data: invalid\n\n', 'data: {"choices":[{"delta":{"tool_calls":[{}]}}]}\n\n']) {
    await assert.rejects(completePromptText({ ...base, fetchImpl: async () => sse([frame]) }), { causeCode: "invalid_output" });
  }
});

test("gateway exhausted allowance differs from transient HTTP 429 throttling", async () => {
  for (const [body, causeCode] of [["Too Many Requests", "rate_limit"], ["Too Many Requests, Current Remaining Quantity Only -1", "quota_exceeded"]]) {
    await assert.rejects(completePromptText({ ...base, fetchImpl: async () => new Response(body, { status: 429 }) }), { causeCode });
  }
});

test("cancellation reaches the existing model transport", async () => {
  const controller = new AbortController();
  const pending = completePromptText({ ...base, signal: controller.signal, fetchImpl: async (_url, { signal }) => {
    return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  } });
  controller.abort(); await assert.rejects(pending, { name: "AbortError" });
});
