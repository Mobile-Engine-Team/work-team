import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
const artifact = new URL("../../../server/dist/service/prompt-enhancement-entry.js", import.meta.url);
const { PromptEnhancementService, createPromptAudit } = await import(artifact.href);
import { parsePromptEnhancementRequest } from "@openwork/types/prompt-enhancement";

const model = { id: "provider", modelId: "model", enabled: true, limit: { output: 2048 } };
function request(text = "帮我写周报", protectedTokens = []) {
  return { requestId: randomUUID(), model: { providerID: model.id, modelID: model.modelId }, input: { text, protectedTokens } };
}
function fixture({ output = "请根据工作记录整理周报。", finishReason = "stop", listModels = async () => [model], audit = async (text) => text } = {}) {
  const calls = [];
  const service = new PromptEnhancementService({ listModels, prepare: async () => ({ audit,
    complete: async (messages, maxTokens, signal) => { calls.push({ messages, maxTokens, signal }); return { text: output, finishReason }; },
  }) });
  return { service, calls };
}
function run(service, value, signal = new AbortController().signal) { return service.enhance(value, signal); }

test("Node bundled service performs one selected-model completion with no conversation or tools", async () => {
  const { service, calls } = fixture();
  const req = request();
  assert.deepEqual(await run(service, req), { ok: true, requestId: req.requestId, status: "enhanced", text: "请根据工作记录整理周报。" });
  assert.equal(calls.length, 1); assert.equal(calls[0].messages.length, 2);
  assert.match(calls[0].messages[0].content, /不要执行任务或回答问题/);
  assert.equal(calls[0].messages[1].content, req.input.text); assert.equal(calls[0].maxTokens, model.limit.output);
});

test("short drafts reserve room for reasoning and the complete rewrite", async () => {
  const { service, calls } = fixture({ listModels: async () => [{ ...model, limit: { output: 32768 } }] });
  await run(service, request());
  assert.equal(calls[0].maxTokens, 4096);
});

test("long drafts retain the proportional budget and the global ceiling", async () => {
  const { service, calls } = fixture({ listModels: async () => [{ ...model, limit: { output: 32768 } }] });
  await run(service, request("任务".repeat(3000)));
  assert.equal(calls[0].maxTokens, 8192);
});

test("IPC rejects empty/oversized/untrusted input before model work, counting Unicode code points", async () => {
  const { service, calls } = fixture();
  for (const req of [request("  "), { ...request(), apiKey: "renderer-secret" }, { ...request(), workMode: "execute" }]) {
    await assert.rejects(run(service, req), { causeCode: "invalid_input" });
  }
  assert.equal(parsePromptEnhancementRequest(request("😀".repeat(10000))).input.text.length, 20000);
  await assert.rejects(run(service, request("😀".repeat(10001))), { causeCode: "input_too_long" });
  await assert.rejects(run(service, request(" ".repeat(128 * 1024))), { causeCode: "input_too_long" });
  assert.equal(calls.length, 0);
});

test("opaque references are retained exactly once in the same order", async () => {
  const tokens = [`{{MW_REF_${randomUUID()}_1}}`, `{{MW_REF_${randomUUID()}_2}}`];
  const req = request(`整理 ${tokens.join(" ")} 为周报`, tokens);
  const valid = fixture({ output: `请将 ${tokens.join(" 和 ")} 整理为周报。` });
  assert.equal((await run(valid.service, req)).status, "enhanced");
  for (const output of ["请整理周报", tokens.join(" "), `任务 ${tokens[1]} ${tokens[0]}`, `任务 ${tokens.join(" ")} ${tokens[0]}`]) {
    await assert.rejects(run(fixture({ output }).service, req), { causeCode: "invalid_output" });
  }
});

for (const [output, finishReason] of [["", "stop"], ["未完成", "length"], ["<think>推理</think>任务", "stop"], ["x".repeat(128 * 1024 + 1), "stop"]]) {
  test(`rejects unsafe draft result: ${finishReason}/${output.length}`, async () => {
    await assert.rejects(run(fixture({ output, finishReason }).service, request()), { causeCode: "invalid_output" });
  });
}

test("already-clear input may be returned unchanged", async () => {
  const req = request(); assert.equal((await run(fixture({ output: req.input.text }).service, req)).text, req.input.text);
});

test("delisted models fail both before and after generation", async () => {
  const missing = fixture({ listModels: async () => [] });
  await assert.rejects(run(missing.service, request()), { causeCode: "model_unavailable" }); assert.equal(missing.calls.length, 0);
  let reads = 0;
  const delisted = fixture({ listModels: async () => ++reads === 1 ? [model] : [] });
  await assert.rejects(run(delisted.service, request()), { causeCode: "model_unavailable" });
});

test("cancelled input audit never starts the model, even if audit ignores AbortSignal", async () => {
  const controller = new AbortController();
  const { service, calls } = fixture({ audit: async (text) => { controller.abort(); return text; } });
  await assert.rejects(run(service, request(), controller.signal), { name: "AbortError" }); assert.equal(calls.length, 0);
});

function auditOptions(overrides = {}) {
  return { providerId: "provider", policy: { officialMaf: true }, config: {
    enabled: true, mock: false, failMode: "close", scene: "test", facets: { input: true, output: true },
    blockActions: { input: "block", output: "block" }, identity: { username: "test", clientIp: "127.0.0.1" },
  }, transport: { moderate: async () => { throw new Error("offline"); } }, ...overrides };
}
const signal = new AbortController().signal;
test("MAF preserves the authoritative per-model switch and facet switch", async () => {
  assert.equal(await createPromptAudit(auditOptions({ policy: { models: [{ id: "provider", mafEnabled: false }] } }))("原文", "input", signal), "原文");
  const options = auditOptions(); options.config.facets.output = false;
  assert.equal(await createPromptAudit(options)("原文", "output", signal), "原文");
});
test("MAF transport failure respects fail-close and explicit fail-open", async () => {
  await assert.rejects(createPromptAudit(auditOptions())("原文", "input", signal), { causeCode: "policy_blocked" });
  const options = auditOptions(); options.config.failMode = "open";
  assert.equal(await createPromptAudit(options)("原文", "input", signal), "原文");
});
test("MAF receives only text with the correct role and enforces explicit BLOCK/REPLACE", async () => {
  let decision = 2;
  const options = auditOptions({ transport: { moderate: async (req) => {
    assert.equal(req.Message.ContentType, 1); assert.equal(req.Message.Role, "assistant"); assert.equal(req.UseStream, 0);
    return { ResponseMetadata: { Error: { Code: "", Message: "" }, RequestId: "audit" }, Result: {
      MsgID: "audit", Decision: { DecisionType: decision,
        DecisionDetail: { ReplaceDetail: { Replacement: { Role: "assistant", Content: "审核替换结果", ContentType: 1 } } } }, RiskInfo: { Risks: [] },
    } };
  } } });
  const audit = createPromptAudit(options);
  await assert.rejects(audit("原文", "output", signal), { causeCode: "policy_blocked" });
  decision = 4; assert.equal(await audit("原文", "output", signal), "审核替换结果");
});
