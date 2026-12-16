import { expect, test } from "bun:test";
import { createResponseModelSseTransform, projectResponseModelInfo, projectResponseModelMessages, projectResponseModelPayload } from "./response-model.js";
const info = { id: "assistant", sessionID: "session", parentID: "turn", role: "assistant", modelID: "auto", providerID: "mw-auto", time: { created: 10, completed: 20 } };
const lookup = (sessionId: string, turnId: string) => sessionId === "session" && turnId === "turn" ? "deepseek-v4-flash" : null;
test("历史列表、单条消息与实时投影同源，保留自动身份", () => {
  const expected = { ...info, responseModel: "deepseek-v4-flash" };
  expect(projectResponseModelInfo(info, lookup)).toEqual(expected);
  expect(projectResponseModelMessages([{ info, parts: [] }], lookup)).toEqual([{ info: expected, parts: [] }]);
  expect(projectResponseModelPayload({ info, parts: [] }, lookup)).toEqual({ info: expected, parts: [] });
  expect(projectResponseModelPayload([{ info, parts: [] }], lookup)).toEqual([{ info: expected, parts: [] }]);
});
test("生成中、别的会话、缺字段时不串入元信息", () => {
  const streaming = { ...info, time: { created: 10 } };
  expect(projectResponseModelInfo(streaming, lookup)).toBe(streaming);
  const other = { ...info, sessionID: "other" };
  expect(projectResponseModelInfo(other, lookup)).toBe(other);
  expect(projectResponseModelInfo(null, lookup)).toBeNull();
});
test("同轮多步快照只读取一次模型记录", () => {
  let reads = 0;
  projectResponseModelMessages(Array.from({ length: 1000 }, () => ({ info })), () => { reads++; return "model"; });
  expect(reads).toBe(1);
});
test("SSE 跨块解析并保留心跳与畸形帧，完成帧携带真实模型", async () => {
  const event = JSON.stringify({ type: "message.updated", properties: { info } });
  const input = ': heartbeat\n\ndata: ' + event + '\n\ndata: [DONE]\n\n';
  const stream = new ReadableStream<string>({ start(controller) { for (let i = 0; i < input.length; i += 7) controller.enqueue(input.slice(i, i + 7)); controller.close(); } });
  const text = await new Response(stream.pipeThrough(createResponseModelSseTransform(lookup)).pipeThrough(new TextEncoderStream())).text();
  expect(text).toContain('"responseModel":"deepseek-v4-flash"');
  expect(text).toContain(': heartbeat');
  expect(text).toContain('data: [DONE]');
});
