import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createOpencodeClient } from "@opencode-ai/sdk/v2/client";
import OpenWorkCompactionLanguage from "./mobilework-compaction-language.js";
import OpenWorkCompactionCheckpoint from "./mobilework-compaction-checkpoint.js";
import { createContextPromptController, type ContextMessage } from "./context-prompt-core.js";
import { ContextPromptStore } from "./context-prompt-store.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

// 使用项目依赖的 v2 SDK 序列化请求；只替换传输，避免宽松 mock 掩盖参数错配。
function fixture(system: string) {
  const sessionID = "ses_plugin_contract";
  const requests: Request[] = [];
  let messages: ContextMessage[] = [{
    info: { role: "user", system }, parts: [{ type: "text", text: "测试" }],
  }];
  const client = createOpencodeClient({
    baseUrl: "http://plugin-contract.invalid",
    fetch: Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      requests.push(request);
      const path = new URL(request.url).pathname;
      if (path === `/session/${sessionID}/message`) return Response.json(messages);
      if (path === `/session/${sessionID}/todo`) return Response.json([{ content: "保留检查点", status: "pending", priority: "high" }]);
      if (path === `/session/${sessionID}`) return Response.json({ id: sessionID, directory: "fixture-workspace" });
      return Response.json({ error: "unexpected_session_path" }, { status: 500 });
    }, { preconnect: fetch.preconnect }),
  });
  return { sessionID, client, requests, setMessages: (value: ContextMessage[]) => { messages = value; } };
}

test("压缩语言插件经实际 SDK 确认英文会话，不误走中文兜底", async () => {
  const f = fixture("Reply in English.");
  const plugin = await OpenWorkCompactionLanguage({ client: f.client });
  const output = { context: [] as string[] };
  await plugin["experimental.session.compacting"]({ sessionID: f.sessionID }, output);
  expect(output.context).toEqual([]);
  expect(f.requests.map(request => new URL(request.url).pathname)).toEqual([`/session/${f.sessionID}/message`]);
});

test("压缩语言插件经实际 SDK 提取原约束，续跑使用缓存", async () => {
  const constraint = "重要语言要求\n- 保留这条会话独有的语言约束。";
  const f = fixture(`环境变量说明\n\n${constraint}`);
  const plugin = await OpenWorkCompactionLanguage({ client: f.client });
  const summary = { context: [] as string[] };
  await plugin["experimental.session.compacting"]({ sessionID: f.sessionID }, summary);
  expect(summary.context.join("\n")).toContain("必须使用简体中文");
  expect(f.requests).toHaveLength(2);
  const next = { system: ["agent"] };
  await plugin["experimental.chat.system.transform"]({ sessionID: f.sessionID }, next);
  expect(next.system).toEqual(["agent", constraint]);
  expect(f.requests).toHaveLength(2);
});

test("压缩检查点经实际 SDK 读取当前任务清单", async () => {
  const f = fixture("");
  const plugin = await OpenWorkCompactionCheckpoint({ client: { session: f.client.session } });
  const output = { context: [] as string[] };
  await plugin["experimental.session.compacting"]({ sessionID: f.sessionID }, output);
  expect(output.context.join("\n")).toContain("- [pending] 保留检查点");
  expect(f.requests.map(request => new URL(request.url).pathname)).toEqual([`/session/${f.sessionID}/todo`]);
});

test("上下文登记经实际 SDK 读取会话与消息并成功落盘", async () => {
  const f = fixture("");
  f.setMessages([]);
  const base = resolve(import.meta.dir, "../../../../outputs/plugin-session-sdk-tests");
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, "case-"));
  roots.push(root);
  const store = new ContextPromptStore(root, "fixture-workspace");
  const diagnostics: string[] = [];
  const controller = createContextPromptController({
    client: f.client, store, directoryKey: value => value, skills: false, system: true,
    diagnostic: reason => diagnostics.push(reason),
  });
  await controller.submitted({ sessionID: f.sessionID, agent: "build" }, {
    info: { id: "msg_contract", sessionID: f.sessionID, role: "user", agent: "build", system: "原始约束" },
    parts: [{ id: "prt_contract", messageID: "msg_contract", sessionID: f.sessionID, type: "text", text: "输入" }],
  });
  expect(diagnostics).toEqual([]);
  expect((await store.read(f.sessionID))?.sources.map(source => source.id)).toEqual(["msg_contract"]);
  expect(f.requests.map(request => new URL(request.url).pathname).sort()).toEqual([
    `/session/${f.sessionID}`, `/session/${f.sessionID}/message`,
  ]);
});
