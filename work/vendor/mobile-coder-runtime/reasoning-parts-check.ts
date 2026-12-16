import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createManagedOpencodeServer } from "../../apps/server/src/managed-opencode";
import { runWithBudget } from "../../packages/types/src/backoff.mjs";
import { desktopConnection, request, saveResult, evidence } from "./system-context.mjs";

const c = await desktopConnection();
const sourceID = process.env.MC_UI_SESSION ?? "ses_ee94fca60ffeXTwRbz7JRW7GP0";
const source = await request(`${c.engine}/session/${sourceID}/message`, c.headers);
assert.equal(source.status, 200);
const input = source.data.find(message => message.info.role === "user");
assert(input, "未找到桌面测试输入");
const config = JSON.parse(await readFile(resolve(import.meta.dir, "../../outputs/mc-sdk-chat-model.json"), "utf8"));
const separator = config.model.indexOf("/");
const model = { providerID: config.model.slice(0, separator), modelID: config.model.slice(separator + 1) };
const root = resolve(evidence, `reasoning-opencode-${Date.now()}`);
const workspace = resolve(root, "workspace");
const home = resolve(root, "home");
await mkdir(workspace, { recursive: true });
await mkdir(home, { recursive: true });
delete process.env.MOBILEWORK_MC_SDK_ENTRY;
let engine;
try {
  engine = await createManagedOpencodeServer({ cwd: workspace, bin: "D:/client/apps/desktop/resources/sidecars/opencode.exe", timeoutMs: 60_000,
    env: { HOME: home, USERPROFILE: home, XDG_DATA_HOME: resolve(root, "data"), XDG_CONFIG_HOME: resolve(root, "config"), XDG_CACHE_HOME: resolve(root, "cache"), XDG_STATE_HOME: resolve(root, "state"), MOBILE_CODER_CONFIG_CONTENT: JSON.stringify({ ...config, plugin: [] }), MOBILE_CODER_DISABLE_DEFAULT_PLUGINS: "1" } });
  const headers = { Authorization: `Basic ${Buffer.from(`${engine.username}:${engine.password}`).toString("base64")}`, "Content-Type": "application/json" };
  const call = async (path, body?) => {
    const response = await fetch(engine.url + path, { headers, ...(body ? { method: "POST", body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(25_000) });
    assert(response.ok, `接口状态 ${response.status}`);
    if (response.status === 204) return undefined;
    return response.json();
  };
  const session = await call("/session", { title: "思考段消息合同对照", permission: [{ permission: "*", pattern: "*", action: "deny" }] });
  await call(`/session/${session.id}/prompt_async`, { model, parts: input.parts.filter(part => part.type === "text").map(part => ({ type: "text", text: part.text })) });
  const messages = await runWithBudget({ label: "reasoning-parts-opencode", delays: Array(45).fill(1000), attempt: async () => {
    const all = await call(`/session/${session.id}/message`);
    const assistant = all.findLast(message => message.info.role === "assistant");
    return assistant?.info.time.completed ? all : undefined;
  } });
  assert(messages, "旧引擎在预算内未完成");
  const result = { sourceID, oldSessionID: session.id, model, fixtureRoot: root, messages: messages.filter(message => message.info.role === "assistant").map(message => ({ error: message.info.error, finish: message.info.finish, parts: message.parts.map(part => ({ type: part.type, length: part.text?.length, thinkTag: part.text?.includes("<think>") })) })) };
  await saveResult("reasoning-parts-opencode.json", result);
  console.log(JSON.stringify(result));
} finally { await engine?.close(); }
