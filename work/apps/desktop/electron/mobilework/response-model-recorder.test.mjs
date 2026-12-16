import { test } from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { createResponseModelRecorder, pipeUpstream } from "./model-proxy.mjs";
import { RESPONSE_MODEL_TURN_HEADER, responseModelTurnId } from "@openwork/mobilework-paths/response-model";

const taskHeaders = { [RESPONSE_MODEL_TURN_HEADER]: "turn" };
test("真实 SSE model 帧在转发前记录，一次调用不按 token 重写", async () => {
  const writes = [];
  const recorder = createResponseModelRecorder("session", taskHeaders, (...args) => writes.push(args));
  const input = 'data: {"model":"deepseek-v4-flash","choices":[{"delta":{"content":"ok"},"index":0}]}\n\n';
  const out = [];
  await pipeUpstream(Readable.from([input.slice(0, 12), input.slice(12), input, 'data: [DONE]\n\n']), { write(chunk) { assert.equal(writes.length, 1); out.push(chunk); }, end() {} }, { onChunk: recorder });
  assert.deepEqual(writes, [["session", "turn", "deepseek-v4-flash"]]);
  assert.ok(out.join("").includes('"model":"deepseek-v4-flash"'));
});
test("没有显式轮次不记录，最后一次有效模型变化可更新", () => {
  const writes = [];
  const write = (...args) => writes.push(args);
  createResponseModelRecorder("session", {}, write)({ model: "title-model" });
  const record = createResponseModelRecorder("session", taskHeaders, write);
  record({}); record({ model: 42 }); record({ model: "one" }); record({ model: "two" });
  assert.deepEqual(writes, [["session", "turn", "one"], ["session", "turn", "two"]]);
});

test("正文完成后，带相同追踪轮次的标题、摘要和压缩响应不能覆盖正文模型", () => {
  const stored = new Map();
  const write = (session, turn, model) => stored.set(`${session}:${turn}`, model);
  const headersFor = (agent) => ({ "x-msg-id": "turn", [RESPONSE_MODEL_TURN_HEADER]: responseModelTurnId(agent, "turn") });
  createResponseModelRecorder("session", headersFor("mobilework"), write)({ model: "tool-model" });
  createResponseModelRecorder("session", headersFor("mobilework"), write)({ model: "deepseek-v4-flash" });
  for (const agent of ["title", "summary", "compaction", undefined]) {
    createResponseModelRecorder("session", headersFor(agent), write)({ model: "GLM5.2" });
  }
  createResponseModelRecorder("session", { "x-msg-id": "turn" }, write)({ model: "GLM5.2" });
  assert.equal(stored.get("session:turn"), "deepseek-v4-flash");
});
