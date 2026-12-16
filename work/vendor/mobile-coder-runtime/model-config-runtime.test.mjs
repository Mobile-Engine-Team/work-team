import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

test("原生模型配置在主进程和两个预热 Worker 中热更新，保留运行中的请求", async () => {
  const root = await mkdtemp(resolve(import.meta.dir, "../../outputs/model-runtime-"));
  const workspace = join(root, "workspace");
  const configFile = join(root, "config/mobile-coder/mobile-coder.jsonc");
  for (const dir of [workspace, join(root, "global/node_modules/zod"), join(root, "config/mobile-coder/node_modules/zod"), join(workspace, ".mobile-coder/node_modules/zod")]) await mkdir(dir, { recursive: true });
  await writeFile(configFile, "{}");
  Object.assign(process.env, {
    MOBILE_CODER_CONFIG: configFile, MOBILE_CODER_CONFIG_CONTENT: '{"permission":{"bash":"ask"}}',
    MOBILE_CODER_CONFIG_DIR: join(root, "global"), MOBILE_CODER_TEST_HOME: join(root, "home"),
    MOBILE_CODER_LOG_ROOT: join(root, "logs"), MOBILE_CODER_DISABLE_DEFAULT_PLUGINS: "1",
    MOBILE_CODER_DISABLE_AUTOUPDATE: "1", MOBILE_CODER_DISABLE_EXTERNAL_SKILLS: "1",
    XDG_DATA_HOME: join(root, "data"), XDG_CONFIG_HOME: join(root, "config"),
    XDG_CACHE_HOME: join(root, "cache"), XDG_STATE_HOME: join(root, "state"),
  });
  delete process.env.MOBILE_CODER_SDK_GLOBAL_CONFIG_FILE;
  delete process.env.MOBILE_CODER_SDK_PROJECT_CONFIG_FILE;
  const { Instance } = await import("@mobile-coder/engine/project/instance");
  const { Session } = await import("@mobile-coder/engine/session/index");
  const { Config } = await import("@mobile-coder/engine/config/config");
  const { ConfigWatch } = await import("@mobile-coder/engine/config/config-watch");
  const { Provider } = await import("@mobile-coder/engine/provider/provider");
  const { GlobalBus } = await import("@mobile-coder/engine/bus/global");
  await import("./model-config-runtime.mjs");
  const workerEntry = join(root, "worker.mjs");
  const engine = resolve(import.meta.dir, "node_modules/@mobile-coder/engine/src");
  await writeFile(workerEntry, `import ${JSON.stringify(pathToFileURL(resolve(import.meta.dir, "engine-config-preload.mjs")).href)};
    const { GlobalBus } = await import(${JSON.stringify(pathToFileURL(join(engine, "bus/global.ts")).href)});
    GlobalBus.on("event", e => { if (e.payload.type === "provider.changed") process.stdout.write(JSON.stringify({type:"test.provider.changed"})+"\\n"); });
    await import(${JSON.stringify(pathToFileURL(join(engine, "session/worker-entry-ndjson.ts")).href)});`);
  const workers = [];
  function startWorker(sessionID) {
    const child = spawn(process.execPath, [workerEntry], { env: { ...process.env }, stdio: ["pipe", "pipe", "pipe"] });
    const messages = [];
    let diagnostics = "";
    const pending = new Set();
    child.stderr.on("data", value => { diagnostics += value; });
    createInterface({ input: child.stdout }).on("line", line => {
      try { messages.push(JSON.parse(line)); } catch { diagnostics += line; }
      for (const notify of pending) notify();
    });
    child.on("exit", () => { for (const notify of pending) notify(); });
    const wait = (predicate, since = messages.length) => new Promise((resolve, reject) => {
      const timeout = setTimeout(() => finish(new Error(`Worker 未返回预期事件：${diagnostics}\n${JSON.stringify(messages)}`)), 20_000);
      const finish = error => { clearTimeout(timeout); pending.delete(check); error ? reject(error) : resolve(messages.slice(since).find(predicate)); };
      const check = () => {
        if (messages.slice(since).some(predicate)) finish();
        else if (child.exitCode !== null) finish(new Error(`Worker 提前退出：${diagnostics}`));
      };
      pending.add(check); check();
    });
    const send = (type, payload) => {
      const id = crypto.randomUUID();
      child.stdin.write(JSON.stringify({ id, type, payload, sessionID, timestamp: Date.now() }) + "\n");
      return id;
    };
    const ready = wait(m => m.type === "session_ready");
    send("session_start", { sessionID, directory: workspace });
    const worker = { child, wait, send, ready, messages, sessionID };
    workers.push(worker); return worker;
  }
  const enteredA = Promise.withResolvers();
  let releaseA;
  const requests = [];
  function response(label) {
    return new Response('data: ' + JSON.stringify({ id: "test", object: "chat.completion.chunk", created: 1, model: "alpha", choices: [{ index: 0, delta: { content: label }, finish_reason: "stop" }] }) + '\n\ndata: [DONE]\n\n', { headers: { "content-type": "text/event-stream" } });
  }
  const a = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    const body = await req.json(); requests.push({ endpoint: "A", model: body.model });
    if (body.tools?.length) { enteredA.resolve(); return new Promise(resolve => { releaseA = () => resolve(response("MODEL_A")); }); }
    return response("MODEL_A");
  } });
  const b = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    const body = await req.json(); requests.push({ endpoint: "B", model: body.model, authorization: req.headers.get("authorization"), maxTokens: body.max_tokens });
    return response("MODEL_B");
  } });
  const config = (port, names, key, output) => ({
    model: "hot-model/alpha", small_model: "hot-model/alpha",
    provider: { "hot-model": { npm: "@ai-sdk/openai-compatible", options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: key }, models: Object.fromEntries(names.map(name => [name, { name, limit: { context: 128000, output } }])) } },
  });
  let generations = 0;
  const identity = Instance.state(() => ++generations);
  async function publish(value) {
    const observed = workers.map(worker => worker.wait(message => message.type === "test.provider.changed"));
    const main = new Promise(resolve => {
      const handler = event => { if (event.payload.type === "provider.changed") { GlobalBus.off("event", handler); resolve(); } };
      GlobalBus.on("event", handler);
    });
    await writeFile(`${configFile}.tmp`, JSON.stringify(value));
    await rename(`${configFile}.tmp`, configFile);
    await Promise.all([main, ...observed]);
  }
  function prompt(worker, modelID) {
    const cursor = worker.messages.length;
    const id = worker.send("prompt_request", { agent: "build", model: { providerID: "hot-model", modelID }, parts: [{ type: "text", text: "你好" }] });
    return worker.wait(message => message.correlationID === id && ["prompt_response", "error"].includes(message.type), cursor);
  }
  try {
    await Instance.provide({ directory: workspace, fn: async () => {
      identity(); ConfigWatch.initGlobal();
      expect((await Provider.list())["hot-model"]).toBeUndefined();
      const first = startWorker((await Session.create({ title: "旧会话" })).id);
      const second = startWorker((await Session.create({ title: "新会话" })).id);
      await Promise.all(workers.map(worker => worker.ready));
      await publish(config(a.port, ["alpha"], "key-a", 1024));
      expect((await Provider.list())["hot-model"].models.alpha.limit.output).toBe(1024);
      expect((await Config.get()).permission.bash).toBe("ask");
      const old = prompt(first, "alpha");
      await enteredA.promise;
      await publish(config(b.port, ["alpha", "beta"], "key-b", 2048));
      expect((await Provider.list())["hot-model"].models.beta.limit.output).toBe(2048);
      expect(first.child.exitCode).toBeNull();
      expect((await prompt(second, "beta")).type).toBe("prompt_response");
      expect(first.messages.some(message => message.type === "prompt_response")).toBe(false);
      await publish({});
      expect((await Provider.list())["hot-model"]).toBeUndefined();
      expect((await prompt(second, "beta")).type).toBe("error");
      expect(first.messages.some(message => message.type === "prompt_response")).toBe(false);
      await publish(config(b.port, ["alpha", "beta"], "key-b", 2048));
      releaseA(); expect((await old).type).toBe("prompt_response");
      expect((await prompt(first, "alpha")).type).toBe("prompt_response");
      expect(requests.some(request => request.endpoint === "B" && request.model === "beta" && request.authorization === "Bearer key-b")).toBe(true);
      await publish({});
      expect((await Provider.list())["hot-model"]).toBeUndefined();
      expect((await prompt(second, "beta")).type).toBe("error");
      expect(identity()).toBe(1); expect(generations).toBe(1);
      expect(workers.every(worker => worker.child.exitCode === null)).toBe(true);
    } });
  } finally {
    releaseA?.();
    for (const worker of workers) worker.child.kill();
    await Promise.all(workers.map(worker => new Promise(resolve => worker.child.exitCode !== null || worker.child.signalCode ? resolve() : worker.child.once("exit", resolve))));
    await ConfigWatch.disposeGlobal(); await Instance.disposeAll();
    a.stop(true); b.stop(true); await rm(root, { recursive: true, force: true });
  }
}, 60_000);
