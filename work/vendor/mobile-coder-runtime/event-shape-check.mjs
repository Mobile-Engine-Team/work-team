import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createManagedOpencodeServer } from "../../apps/server/src/managed-opencode.ts";
import { runWithBudget } from "../../packages/types/src/backoff.mjs";
import { desktopConnection, request, saveResult, evidence } from "./system-context.mjs";

const c = await desktopConnection();
const model = { providerID: "MiniMax----MiniMax-M3", modelID: "MiniMax-M3" };
const config = await request(c.engine + "/config", c.headers);
assert(config.data.provider[model.providerID], "当前模型配置缺失");
const outcomes = [];
for (const kind of ["coder", "opencode"]) {
  let engine;
  const controller = new AbortController();
  const root = resolve(evidence, `event-shape-${kind}-${Date.now()}`);
  const directory = kind === "coder" ? c.workspace : resolve(root, "workspace");
  await mkdir(directory, { recursive: true });
  const file = resolve(directory, "event-shape-fixture.txt");
  await writeFile(file, "EVENT_SHAPE_20261008\n");
  try {
    let base = c.engine;
    let headers = c.headers;
    if (kind === "opencode") {
      delete process.env.MOBILEWORK_MC_SDK_ENTRY;
      const home = resolve(root, "home");
      await mkdir(home, { recursive: true });
      engine = await createManagedOpencodeServer({ cwd: directory, bin: "D:/client/apps/desktop/resources/sidecars/opencode.exe", timeoutMs: 60_000, env: {
        HOME: home, USERPROFILE: home, XDG_DATA_HOME: resolve(root, "data"), XDG_CONFIG_HOME: resolve(root, "config"), XDG_CACHE_HOME: resolve(root, "cache"), XDG_STATE_HOME: resolve(root, "state"),
        MOBILE_CODER_CONFIG_CONTENT: JSON.stringify({ model: `${model.providerID}/${model.modelID}`, provider: { [model.providerID]: config.data.provider[model.providerID] }, plugin: [] }), MOBILE_CODER_DISABLE_DEFAULT_PLUGINS: "1",
      } });
      base = engine.url;
      headers = { Authorization: `Basic ${Buffer.from(`${engine.username}:${engine.password}`).toString("base64")}` };
    }
    const create = await request(base + "/session", headers, { method: "POST", body: JSON.stringify({ directory, title: "工具事件字段对照", permission: [{ permission: "*", pattern: "*", action: "deny" }, { permission: "read", pattern: "*", action: "allow" }] }) });
    assert.equal(create.status, 200, JSON.stringify(create.data));
    const id = create.data.id;
    const captures = [];
    for (const [name, path] of [["directory", "/event?directory=" + encodeURIComponent(directory)], ["global", "/global/event"]]) {
      const response = await fetch(base + path, { headers, signal: controller.signal });
      assert(response.ok, `${name} 事件流返回 ${response.status}`);
      const capture = { name, events: new Set(), tools: [] };
      const consume = (async () => {
        let buffer = "";
        const decoder = new TextDecoder();
        // ponytail: 当前服务端 data 是单行 JSON；若改成多行 data，应改用 SDK 的 SSE 解析器。
        for await (const chunk of response.body) {
          buffer += decoder.decode(chunk, { stream: true });
          let newline;
          while ((newline = buffer.indexOf("\n")) !== -1) {
            const line = buffer.slice(0, newline).trimEnd(); buffer = buffer.slice(newline + 1);
            if (!line.startsWith("data:")) continue;
            const raw = JSON.parse(line.slice(5)); const event = raw.payload ?? raw;
            capture.events.add(event.type);
            const props = event.properties;
            if (event.type === "message.part.updated" && props?.part?.type === "tool" && props.part.sessionID === id) {
              capture.tools.push({ propertiesKeys: Object.keys(props), rootSessionID: props.sessionID ?? null, partSessionID: props.part.sessionID, tool: props.part.tool, status: props.part.state.status });
            }
          }
        }
      })().catch(error => { if (!controller.signal.aborted) capture.error = error.message; });
      captures.push({ capture, consume });
    }
    const prompt = await request(base + `/session/${id}/prompt_async`, headers, { method: "POST", body: JSON.stringify({ directory, model, parts: [{ type: "text", text: `请仅调用一次 read 工具读取 ${file}，只回复文件中的登记码，不调用其他工具。` }] }) });
    assert(prompt.status >= 200 && prompt.status < 300, JSON.stringify(prompt.data));
    const all = await runWithBudget({ label: `event-shape-${kind}`, delays: Array(40).fill(1000), attempt: async () => {
      const messages = await request(base + `/session/${id}/message`, headers);
      const assistant = messages.data.findLast(message => message.info.role === "assistant");
      return assistant?.info.time.completed && assistant.info.finish !== "tool-calls" ? messages.data : undefined;
    } });
    assert(all, "未观察到对话完成");
    controller.abort(); await Promise.all(captures.map(item => item.consume));
    const result = { kind, sessionID: id, tools: all.flatMap(message => message.parts).filter(part => part.type === "tool").map(part => ({ tool: part.tool, status: part.state.status })), streams: captures.map(({ capture }) => ({ ...capture, events: [...capture.events] })) };
    outcomes.push(result); console.log(JSON.stringify(result));
  } catch (error) { outcomes.push({ kind, error: error.message }); }
  finally { controller.abort(); await engine?.close(); }
  await saveResult("event-shape-comparison.json", outcomes);
}
