import { expect, test } from "bun:test";
import { createServer } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { MafShield } from "./maf-shield.ts";
import { invalidateUiBridgeCache } from "./ui-control-bridge.ts";
import { MAF_CONFIG_KEYS, MAF_CONFIG_UNAVAILABLE_CODE, MAF_MODERATE_PATH } from "@openwork/maf-shield/host-contract";
import { createMafCredentials } from "../../../desktop/electron/mobilework/maf-credentials.mjs";
import { moderate, getMafConfig, setMafAccessTokenResolver, setMafConfigResolver, setMafModelsPath } from "../../../desktop/electron/mobilework/maf.mjs";
import { setIntranetFetchForTest } from "../../../desktop/electron/mobilework/intranet-fetch.mjs";
import { encrypted } from "../../../desktop/electron/mobilework/test-support/cloud-config-response.mjs";

test("登录前加载插件，登录主动预取后两条审核路径立即共享云配置；退出、换号无需重启引擎", async () => {
  const directory = await mkdtemp(join(import.meta.dirname, ".maf-bridge-"));
  const keys = ["MOBILEWORK_UI_CONTROL_DISCOVERY", "MAF_MOCK", "MAF_RETRY_COUNT", "MAF_FILE_LOG", "MAF_MODEL_POLICY_PATH"];
  const saved = new Map(keys.map(key => [key, process.env[key]]));
  let generation = 1, token = "", enabled = "true", configCalls = 0, moderationCalls = 0;
  let screeningConfig = {}, decision = 2;
  const wireRequests = [];
  const received = [];
  const manager = createMafCredentials({ getGeneration: () => generation, tokenResolver: async () => token,
    resolveUrl: () => "https://cloud.test/resolve", warn: () => {}, fetchImpl: async (_url, init) => {
      configCalls++;
      const body = JSON.parse(init.body);
      expect(body.moduleName).toBe("mobilework-maf");
      expect(body.configKey).toEqual([...MAF_CONFIG_KEYS]);
      return Response.json({ code: 200, data: encrypted(body.token, body.requestId, {
        MAF_ENABLED: enabled, MAF_URL: "https://gw.test/maf/chat/completions", ...screeningConfig,
      }) });
    } });
  setMafConfigResolver(() => manager.resolve());
  setMafAccessTokenResolver(() => token);
  setIntranetFetchForTest(async (url, init) => {
    moderationCalls++;
    expect(url).toBe("https://gw.test/maf/chat/completions");
    expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${token}`);
    const wire = JSON.parse(init.body);
    expect(wire.request_bodys).toBe("");
    expect(wire.llm_conversation_mode).toBe(1);
    expect(wire.llm_conf).toEqual([{ temp_name: "maf", weight: 1 }]);
    wireRequests.push(wire);
    return Response.json({ attack: decision === 2 ? 1 : 0, category: 411, reason: "test", errmsg: "" });
  });
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    received.push({ path: req.url, auth: req.headers.authorization, body: JSON.parse(body) });
    if (req.url !== MAF_MODERATE_PATH || req.headers.authorization !== "Bearer bridge-key") {
      res.writeHead(401); res.end(JSON.stringify({ ok: false })); return;
    }
    try { const input = JSON.parse(body); res.end(JSON.stringify(await moderate(input.request, { facet: input.facet }))); }
    catch { res.writeHead(503); res.end(JSON.stringify({ ok: false })); }
  });
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const discovery = join(directory, "bridge.json");
    await writeFile(discovery, JSON.stringify({ baseUrl: `http://127.0.0.1:${server.address().port}`, token: "bridge-key" }));
    process.env.MOBILEWORK_UI_CONTROL_DISCOVERY = discovery;
    process.env.MAF_MOCK = "0"; process.env.MAF_RETRY_COUNT = "0"; process.env.MAF_FILE_LOG = "0";
    process.env.MAF_MODEL_POLICY_PATH = join(directory, "models.json");
    await writeFile(process.env.MAF_MODEL_POLICY_PATH, JSON.stringify({ officialMaf: true }));
    setMafModelsPath(process.env.MAF_MODEL_POLICY_PATH);
    invalidateUiBridgeCache();
    const hooks = await MafShield();
    const submit = () => hooks["experimental.chat.messages.transform"]({}, { messages: [{
      info: { id: `msg-${generation}`, role: "user", sessionID: "session" },
      parts: [{ type: "text", text: "送检文本" }],
    }] });
    expect(configCalls).toBe(0);
    token = "login-token";
    await manager.prefetch();
    expect(configCalls).toBe(1); // 尚未调用任何工具或送检。
    expect((await getMafConfig()).configured).toBe(true);
    await expect(submit()).rejects.toThrow("暂时无法回答");
    expect((await moderate({ Message: { Role: "assistant", Content: "输出" } })).Result.Decision.DecisionType).toBe(2);
    expect(configCalls).toBe(1);
    expect(moderationCalls).toBe(2);
    expect(received[0]).toMatchObject({ path: MAF_MODERATE_PATH, auth: "Bearer bridge-key" });
    token = ""; generation++; manager.clear();
    await expect(submit()).rejects.toThrow("暂时不可用");
    expect(configCalls).toBe(1);
    token = "second-login"; enabled = "false"; generation++; manager.clear();
    await manager.prefetch();
    await submit();
    expect(moderationCalls).toBe(2); // 云端明确关闭，不调用审核服务。
    expect((await getMafConfig()).enabled).toBe(false);
    // 同一插件不重载，换号后立即读取新账号的四类云端策略。
    enabled = "true"; decision = 1;
    for (const { key, expected } of [
      { key: "MAF_INPUT_ENABLED", expected: ["工具输入", "工具输出", "终稿"] },
      { key: "MAF_TOOL_ENABLED", expected: ["送检文本", "终稿"] },
      { key: "MAF_FINAL_OUTPUT_ENABLED", expected: ["送检文本", "工具输入", "工具输出"] },
      { key: "MAF_STREAM_OUTPUT_ENABLED", expected: ["送检文本", "工具输入", "工具输出", "终稿"] },
    ]) {
      screeningConfig = { [key]: "false" }; generation++; manager.clear(); wireRequests.length = 0;
      await manager.prefetch();
      await submit();
      const tool = { tool: "bash", sessionID: "session", callID: "call" };
      await hooks["tool.execute.before"](tool, { args: { command: "工具输入" } });
      await hooks["tool.execute.after"](tool, { output: "工具输出" });
      await hooks["experimental.text.complete"]({ sessionID: "session" }, { text: "终稿" });
      await moderate({ Message: { Role: "assistant", Content: "增量" }, UseStream: 1 }, { facet: "streamOutput" });
      expect(wireRequests.map(request => request.request_body)).toEqual(expected);
      expect(wireRequests.every(request => !("History" in request) && !("Scene" in request))).toBe(true);
      const facets = (await getMafConfig()).facets;
      // 旁路检测不送流式面：streamOutput/reasoning 恒关，云端开关不生效。
      expect(facets.streamOutput).toBe(false);
      expect(facets.output).toBe(key !== "MAF_FINAL_OUTPUT_ENABLED");
    }
  } finally {
    manager.clear(); setMafConfigResolver(async () => null); setMafModelsPath(""); setIntranetFetchForTest(undefined);
    invalidateUiBridgeCache();
    for (const [key, value] of saved) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});

test("宿主回「配置拉取不到」原因码：立刻以「配置信息拉取失败」收尾，不按重试策略空转", async () => {
  const directory = await mkdtemp(join(import.meta.dirname, ".maf-bridge-"));
  const keys = ["MOBILEWORK_UI_CONTROL_DISCOVERY", "MAF_MOCK", "MAF_RETRY_COUNT", "MAF_FILE_LOG", "MAF_MODEL_POLICY_PATH"];
  const saved = new Map(keys.map(key => [key, process.env[key]]));
  const received = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    received.push({ path: req.url, auth: req.headers.authorization, body: JSON.parse(body) });
    if (req.url !== MAF_MODERATE_PATH || req.headers.authorization !== "Bearer bridge-key") {
      res.writeHead(401); res.end(JSON.stringify({ ok: false })); return;
    }
    // main.mjs 在云端配置拉不到时返回的机器可读原因码（宿主已在自己的拉取
    // 链路里重试过，所以引擎侧既不该再退避重试，也不该只说「服务暂时不可用」）。
    res.writeHead(503); res.end(JSON.stringify({ ok: false, error: MAF_CONFIG_UNAVAILABLE_CODE }));
  });
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const discovery = join(directory, "bridge.json");
    await writeFile(discovery, JSON.stringify({ baseUrl: `http://127.0.0.1:${server.address().port}`, token: "bridge-key" }));
    process.env.MOBILEWORK_UI_CONTROL_DISCOVERY = discovery;
    process.env.MAF_MOCK = "0"; delete process.env.MAF_RETRY_COUNT; process.env.MAF_FILE_LOG = "0";
    process.env.MAF_MODEL_POLICY_PATH = join(directory, "models.json");
    invalidateUiBridgeCache();
    const hooks = await MafShield();
    await expect(hooks["experimental.chat.messages.transform"]({}, { messages: [{
      info: { id: "msg-1", role: "user", sessionID: "session" },
      parts: [{ type: "text", text: "送检文本" }],
    }] })).rejects.toThrow("安全合规检测服务配置信息拉取失败，请重试");
    // 默认 retryCount=3；配置类失败只打一次宿主桥。
    expect(received).toHaveLength(1);
  } finally {
    invalidateUiBridgeCache();
    for (const [key, value] of saved) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});

test("送检身份（类别 + 模型）随桥上行；本机把该模型关掉后连桥都不打", async () => {
  const directory = await mkdtemp(join(import.meta.dirname, ".maf-bridge-"));
  const keys = ["MOBILEWORK_UI_CONTROL_DISCOVERY", "MAF_MOCK", "MAF_RETRY_COUNT", "MAF_FILE_LOG", "MAF_MODEL_POLICY_PATH"];
  const saved = new Map(keys.map(key => [key, process.env[key]]));
  const received = [];
  const wireRequests = [];
  let configCalls = 0;
  const modelsFile = join(directory, "models.json");
  await writeFile(modelsFile, JSON.stringify({
    _schema: 3, defaultDisabled: [], officialMaf: true, models: [{ id: "custom-off", mafEnabled: false }],
  }));
  const manager = createMafCredentials({ getGeneration: () => 1, tokenResolver: async () => "token",
    resolveUrl: () => "https://cloud.test/resolve", warn: () => {}, fetchImpl: async (_url, init) => {
      configCalls++;
      const body = JSON.parse(init.body);
      return Response.json({ code: 200, data: encrypted(body.token, body.requestId, {
        MAF_ENABLED: "true", MAF_URL: "https://gw.test/maf/chat/completions",
      }) });
    } });
  setMafConfigResolver(() => manager.resolve());
  setMafModelsPath(modelsFile);
  setMafAccessTokenResolver(() => "maf-login-token");
  setIntranetFetchForTest(async (url, init) => {
    expect(url).toBe("https://gw.test/maf/chat/completions");
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer maf-login-token");
    wireRequests.push(JSON.parse(init.body));
    return Response.json({ attack: 0, category: 0, reason: "", errmsg: "" });
  });
  // 替身宿主就是 main.mjs 的 /maf/moderate 路由：把桥上的 facet/provider 交给同一个 moderate()。
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    received.push({ path: req.url, body: JSON.parse(body) });
    if (req.url !== MAF_MODERATE_PATH || req.headers.authorization !== "Bearer bridge-key") {
      res.writeHead(401); res.end(JSON.stringify({ ok: false })); return;
    }
    const input = JSON.parse(body);
    try {
      res.end(JSON.stringify(await moderate(input.request, { facet: input.facet, provider: input.provider })));
    } catch {
      res.writeHead(503); res.end(JSON.stringify({ ok: false }));
    }
  });
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const discovery = join(directory, "bridge.json");
    await writeFile(discovery, JSON.stringify({ baseUrl: `http://127.0.0.1:${server.address().port}`, token: "bridge-key" }));
    process.env.MOBILEWORK_UI_CONTROL_DISCOVERY = discovery;
    process.env.MAF_MOCK = "0"; process.env.MAF_RETRY_COUNT = "0"; process.env.MAF_FILE_LOG = "0";
    process.env.MAF_MODEL_POLICY_PATH = modelsFile;
    invalidateUiBridgeCache();
    await manager.prefetch();
    const configCallsAfterPrefetch = configCalls;
    const hooks = await MafShield();
    // provider 取自 chat.message 记下的本会话模型（落盘开关关着的那个）。
    await hooks["chat.message"]({ sessionID: "session", model: { providerID: "custom-off" } });
    await hooks["experimental.chat.messages.transform"]({}, { messages: [{
      info: { id: "msg-off", role: "user", sessionID: "session" },
      parts: [{ type: "text", text: "关掉模型的输入" }],
    }] });
    // 插件自己认开关，宿主也认——两层都不该产生桥流量与新一次云配置拉取。
    expect(received).toHaveLength(0);
    expect(wireRequests).toHaveLength(0);
    expect(configCalls).toBe(configCallsAfterPrefetch);
    // 同一个进程内换到开着的模型：桥上必须带 provider，宿主据此放行到 MAF。
    await hooks["chat.message"]({ sessionID: "session2", model: { providerID: "custom-on" } });
    await hooks["experimental.chat.messages.transform"]({}, { messages: [{
      info: { id: "msg-on", role: "user", sessionID: "session2" },
      parts: [{ type: "text", text: "开着模型的输入" }],
    }] });
    expect(received).toHaveLength(1);
    expect(received[0].body).toMatchObject({ facet: "input", provider: "custom-on" });
    expect(wireRequests.map(request => request.request_body)).toEqual(["开着模型的输入"]);
  } finally {
    manager.clear(); setMafConfigResolver(async () => null); setMafModelsPath(""); setIntranetFetchForTest(undefined);
    invalidateUiBridgeCache();
    for (const [key, value] of saved) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});

test("引擎 run trace registry 的 traceparent 透传到宿主桥请求头；缺失时 fail-open 不带", async () => {
  const directory = await mkdtemp(join(import.meta.dirname, ".maf-bridge-"));
  const keys = [
    "MOBILEWORK_UI_CONTROL_DISCOVERY", "MAF_MOCK", "MAF_RETRY_COUNT", "MAF_FILE_LOG",
    "MAF_MODEL_POLICY_PATH", "MW_ENGINE_TRACE_REGISTRY",
  ];
  const saved = new Map(keys.map(key => [key, process.env[key]]));
  // 测试夹具：合法 W3C traceparent（读侧只做格式校验与透传，不重新拼装）。
  const TP = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
  const received = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    received.push({ path: req.url, traceparent: req.headers.traceparent, body: JSON.parse(body) });
    if (req.url !== MAF_MODERATE_PATH || req.headers.authorization !== "Bearer bridge-key") {
      res.writeHead(401); res.end(JSON.stringify({ ok: false })); return;
    }
    // 只看桥请求头，不需要真的走 MAF：按「配置拉取不到」原因码收尾即可。
    res.writeHead(503); res.end(JSON.stringify({ ok: false, error: MAF_CONFIG_UNAVAILABLE_CODE }));
  });
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const discovery = join(directory, "bridge.json");
    await writeFile(discovery, JSON.stringify({ baseUrl: `http://127.0.0.1:${server.address().port}`, token: "bridge-key" }));
    process.env.MOBILEWORK_UI_CONTROL_DISCOVERY = discovery;
    process.env.MAF_MOCK = "0"; process.env.MAF_RETRY_COUNT = "0"; process.env.MAF_FILE_LOG = "0";
    process.env.MAF_MODEL_POLICY_PATH = join(directory, "models.json");
    delete process.env.MW_ENGINE_TRACE_REGISTRY;
    invalidateUiBridgeCache();
    const hooks = await MafShield();
    const submit = () => hooks["experimental.chat.messages.transform"]({}, { messages: [{
      info: { id: "msg-trace-1", role: "user", sessionID: "session-trace" },
      parts: [{ type: "text", text: "送检文本" }],
    }] });
    // 1) registry 未配置：fail-open，桥请求不带 traceparent（主进程退回独立 root trace）。
    await expect(submit()).rejects.toThrow("配置信息拉取失败");
    expect(received.at(-1).traceparent).toBeUndefined();
    // 2) registry 有本 session/run 的 {s,r,tp,at}：读侧按 Extensions.session_id/run_id
    //    精确匹配到 traceparent 并注入桥请求头，主进程据此把 MAF span 挂进引擎 trace。
    const registry = join(directory, "engine-trace-registry.ndjson");
    await writeFile(registry, `${JSON.stringify({ s: "session-trace", r: "msg-trace-1", tp: TP, at: Date.now() })}\n`, "utf8");
    process.env.MW_ENGINE_TRACE_REGISTRY = registry;
    await expect(submit()).rejects.toThrow("配置信息拉取失败");
    expect(received.at(-1).traceparent).toBe(TP);
  } finally {
    invalidateUiBridgeCache();
    for (const [key, value] of saved) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});
