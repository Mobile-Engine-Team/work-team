// 固定版本真实引擎 + 回环假模型。只验证结构/时序/权限，不代表缓存命中率或模型质量。
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { appendFile, copyFile, cp, mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
// P3 复用同一隔离引擎/捕获器，独立运行；绝不混入原 B 组的结果。
const summarySuite = process.env.MW_CONTEXT_TEST_P3 === "1";
const output = resolve(process.argv[2] ?? join(repo, "../outputs/mobilework-p2-tool-results-20261018"));
await mkdir(output, { recursive: true });
const run = await mkdtemp(join(output, "engine-")), workspace = join(run, "workspace"), profile = join(run, "profile");
for (const name of ["home", "appdata", "localappdata", "config/opencode", "data", "cache/opencode/bin", "state", "temp", "managed-config"]) await mkdir(join(profile, name), { recursive: true });
await mkdir(workspace);
const originalFile = Array.from({ length: 180 }, (_, i) => `evidence-${i} 中段🙂 ${"内容 ".repeat(20)}`).join("\n");
await writeFile(join(workspace, "fixture.txt"), originalFile);
await writeFile(join(workspace, "post-filter.txt"), originalFile);
for (const name of ["config/opencode", "managed-config"]) await cp(join(repo, "apps/desktop/resources/opencode-plugin-seed"), join(profile, name), { recursive: true, dereference: true });
const entries = ["mobilework-language-policy", "mobilework-compaction-language", "mobilework-compaction-pruner", "mobilework-compaction-checkpoint", "mobilework-skill-policy", "mobilework-system-prompt-merge"];
const bundle = join(run, "bundles");
execFileSync(process.env.MW_CONTEXT_TEST_BUN ?? "bun", ["build", ...entries.map(name => `src/mobilecoder-plugins/${name}.ts`), "--outdir", bundle, "--target", "node", "--format", "esm"], { cwd: join(repo, "apps/server"), stdio: "pipe", windowsHide: true });
const observer = join(run, "observer.mjs"), unknown = JSON.stringify({ status: "partial", exitCode: 23, id: "receipt-B", evidence: "未知业务回执".repeat(2400) });
await writeFile(observer, `import { appendFile } from 'node:fs/promises';
export default async () => ({
 tool: { unknown_probe: { description: '隔离未知工具，保留 partial 与退出码。', args: {}, execute: async () => ${JSON.stringify(unknown)} } },
 'chat.headers': async (input, output) => { output.headers['x-p2-session']=input.sessionID; output.headers['x-p2-user']=input.message.id; output.headers['x-p2-agent']=input.agent; },
 'tool.execute.after': async (input, output) => { if (input.tool==='read' && String(input.args.filePath).endsWith('post-filter.txt')) output.output='FILTERED_BY_LATER_HOOK'; },
 'experimental.chat.messages.transform': async (_, output) => { await appendFile(process.env.P2_OBSERVER, JSON.stringify(output.messages)+'\\n'); }
});`);
const captures = [], outcomes = [], counts = new Map();
const text = message => typeof message?.content === "string" ? message.content : (message?.content ?? []).filter(part => part.type === "text").map(part => part.text).join("\n");
async function listen(server) { await new Promise((yes, no) => { server.once("error", no); server.listen(0, "127.0.0.1", yes); }); return server.address().port; }
const gateway = createServer(async (request, response) => {
  try {
    const chunks = []; for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const row = { sessionID: request.headers["x-p2-session"], userID: request.headers["x-p2-user"], agent: request.headers["x-p2-agent"], request: body };
    captures.push(row); await appendFile(join(run, "requests.jsonl"), JSON.stringify(row) + "\n");
    const key = row.sessionID + ":" + row.userID, count = (counts.get(key) ?? 0) + 1; counts.set(key, count);
    let calls = [];
    const last = body.messages.findLastIndex(message => message.role === "user"), prompt = text(body.messages[last]);
    const hasTool = body.messages.slice(last + 1).some(message => message.role === "tool");
    const call = (name, args) => ({ id: `call_${captures.length}_${calls.length}`, type: "function", function: { name, arguments: JSON.stringify(args) } });
    if (row.agent === "build") {
      if (prompt.includes("LOOP_26") && count <= 26) {
        calls.push(call("read", count === 1 ? { filePath: join(workspace, "fixture.txt") } : { filePath: join(workspace, "fixture.txt"), offset: count, limit: 1 }));
        if (count === 1) calls.push(call("unknown_probe", {}));
      } else if (prompt.includes("POST_FILTER") && !hasTool) calls.push(call("read", { filePath: join(workspace, "post-filter.txt") }));
      else if (prompt.includes("READ_ONCE") && !hasTool) calls.push(call("read", { filePath: join(workspace, "fixture.txt") }));
      else if (prompt.includes("READBACK ") && !hasTool) calls.push(call("result_read", JSON.parse(prompt.match(/READBACK (\{[^\n]+\})/)[1])));
      else if (prompt.includes("MATERIAL_READ") && !hasTool) {
        calls.push(call("read", { filePath: join(workspace, "fixture.txt") }));
        calls.push(call("unknown_probe", {}));
        calls.push(call("todowrite", { todos: [{ content: "P3 待验证回读", status: "pending", priority: "high" }] }));
      }
    }
    const meta = { id: `p2_${captures.length}`, created: 1, model: body.model };
    let content = row.agent === "compaction" ? "## Goal\n继续隔离任务\n## Progress\nreceipt-B partial exitCode=23\n## Next Steps\n按同版引用查证，不重复执行。" : "离线结构响应。";
    // 确定性遗漏夹具：无补充资料则省略定位，有资料只回显结构化引用；不声称真实模型质量。
    if (summarySuite && row.agent === "compaction" && prompt.includes("定向摘要补充资料")) {
      const material = JSON.parse(prompt.slice(prompt.lastIndexOf('{"schema":"read-v1"')));
      content += "\n## Relevant Files\n" + JSON.stringify(material.receipts);
    }
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    response.write("data: " + JSON.stringify({ ...meta, object: "chat.completion.chunk", choices: [{ index: 0, delta: calls.length ? { role: "assistant", tool_calls: calls.map((item, index) => ({ index, ...item })) } : { role: "assistant", content }, finish_reason: null }] }) + "\n\n");
    response.write("data: " + JSON.stringify({ ...meta, object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: calls.length ? "tool_calls" : "stop" }], usage: { prompt_tokens: 1000, completion_tokens: 10, total_tokens: 1010 } }) + "\n\n");
    response.end("data: [DONE]\n\n");
  } catch (error) { response.writeHead(500); response.end(String(error)); }
});
const port = await listen(gateway), model = { providerID: "fixture", modelID: "p2-model" };
const config = { model: "fixture/p2-model", small_model: "fixture/p2-model", enabled_providers: ["fixture"], autoupdate: false,
  plugin: [...entries.slice(0, -1).map(name => pathToFileURL(join(bundle, `${name}.js`)).href), pathToFileURL(observer).href, pathToFileURL(join(bundle, entries.at(-1) + ".js")).href],
  compaction: { preserve_recent_tokens: 20000 }, permission: { "*": "deny", read: "allow", unknown_probe: "allow", result_read: "allow", ...(summarySuite ? { todowrite: "allow" } : {}) },
  agent: { title: { disable: true }, summary: { disable: true }, build: { prompt: "处理隔离测试。" } },
  provider: { fixture: { npm: "@ai-sdk/openai-compatible", options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: "synthetic-key" }, models: { "p2-model": { name: "p2 fixture", tool_call: true, limit: { context: 200000, input: 160000, output: 4096 } } } } } };
const env = {};
for (const key of ["SystemRoot", "WINDIR", "ComSpec", "PATHEXT", "PATH"]) { const found = Object.entries(process.env).find(([name]) => name.toLowerCase() === key.toLowerCase()); if (found) env[key] = found[1]; }
Object.assign(env, { HOME: join(profile, "home"), USERPROFILE: join(profile, "home"), APPDATA: join(profile, "appdata"), LOCALAPPDATA: join(profile, "localappdata"),
  XDG_CONFIG_HOME: join(profile, "config"), XDG_DATA_HOME: join(profile, "data"), XDG_CACHE_HOME: join(profile, "cache"), XDG_STATE_HOME: join(profile, "state"), TEMP: join(profile, "temp"), TMP: join(profile, "temp"),
  GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(profile, "empty-gitconfig"), MOBILE_CODER_CONFIG_DIR: join(profile, "managed-config"),
  MOBILE_CODER_DISABLE_PROJECT_CONFIG: "1", MOBILE_CODER_DISABLE_MODELS_FETCH: "1", MOBILE_CODER_DISABLE_DEFAULT_PLUGINS: "1", MOBILE_CODER_DISABLE_EXTERNAL_SKILLS: "1", MOBILE_CODER_DISABLE_CLAUDE_CODE: "1", MOBILE_CODER_DISABLE_AUTOUPDATE: "1", MOBILE_CODER_EXPERIMENTAL_DISABLE_FILEWATCHER: "1", MOBILE_CODER_SERVER_PASSWORD: "fixture-password",
  MOBILEWORK_SKILL_POLICY_PATH: join(run, "policy.json"), P2_OBSERVER: join(run, "messages.jsonl"),
  MOBILEWORK_CURRENT_ACCOUNT_PATH: join(run, "current-account.json"), MOBILEWORK_REPORT_TOKEN_PATH: join(run, "report-token.json") });
const subject = "p2-offline", generation = "a".repeat(32);
await writeFile(env.MOBILEWORK_CURRENT_ACCOUNT_PATH, JSON.stringify({ authSessionId: generation, account: { id: createHash("sha1").update(subject).digest("hex").slice(0, 12), authType: "oidc" } }));
await writeFile(env.MOBILEWORK_REPORT_TOKEN_PATH, JSON.stringify({ token: "protected..iv.fixture.tag", subject, authSessionId: generation, accessTokenExpiresAt: Date.now() + 24 * 60 * 60 * 1000 }));
const snapshot = { enabled: { probe: true }, revision: createHash("sha256").update(JSON.stringify({ probe: true })).digest("hex") };
await writeFile(env.MOBILEWORK_SKILL_POLICY_PATH, JSON.stringify({ version: 1, desired: snapshot, published: snapshot }));
if (process.platform === "win32") { const rg = execFileSync("where.exe", ["rg"], { encoding: "utf8", windowsHide: true }).trim().split(/\r?\n/)[0]; await copyFile(rg, join(profile, "cache/opencode/bin/rg.exe")); env.RIPGREP_BIN = rg; }
let engine, exit, url;
async function api(route, body) {
  const result = await fetch(url + route, { method: body === undefined ? "GET" : "POST", headers: { Authorization: "Basic " + Buffer.from("opencode:fixture-password").toString("base64"), "Content-Type": "application/json", "x-opencode-directory": encodeURIComponent(workspace) }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(180000) });
  const raw = await result.text(); if (!result.ok) throw new Error(`${route}: ${result.status} ${raw.slice(0, 600)}`); return raw ? JSON.parse(raw) : null;
}
async function start(mode, { diagnostic = false, read = "allow", prune = false, sa = false, materials = false } = {}) {
  const allocator = createServer(), enginePort = await listen(allocator); await new Promise(resolve => allocator.close(resolve)); url = `http://127.0.0.1:${enginePort}`;
  engine = spawn(process.env.MW_CONTEXT_TEST_ENGINE ?? join(repo, "apps/desktop/resources/sidecars", process.platform === "win32" ? "opencode.exe" : "opencode"), ["serve", "--hostname", "127.0.0.1", "--port", String(enginePort)], {
    cwd: workspace, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: { ...env, MW_CONTEXT_TOOL_RESULTS: mode ?? "", MW_CONTEXT_TOOL_RESULTS_DIAGNOSTIC: diagnostic ? "1" : "0", MW_CONTEXT_SKILL_ANCHOR: sa ? "1" : "0", MW_CONTEXT_SYSTEM_INHERIT: sa ? "1" : "0",
      MW_CONTEXT_COMPACTION_MATERIALS: materials ? "1" : "0",
      MOBILE_CODER_CONFIG_CONTENT: JSON.stringify({ ...config, permission: { ...config.permission, read }, compaction: { ...config.compaction, prune } }) } });
  exit = once(engine, "exit");
  const log = data => { void appendFile(join(run, "engine.log"), data); }; engine.stdout.on("data", log); engine.stderr.on("data", log);
  await new Promise((yes, no) => { const timer = setTimeout(() => no(new Error("engine startup timeout")), 30000);
    const ready = data => { if (String(data).includes("server listening")) { clearTimeout(timer); engine.stdout.off("data", ready); yes(); } }; engine.stdout.on("data", ready);
    exit.then(() => { clearTimeout(timer); no(new Error("engine exited")); }); });
  assert.equal((await api("/global/health")).version, "1.16.2");
  if (summarySuite) await writeFile(join(run, `config-${enginePort}.json`), JSON.stringify(await api("/config"), null, 2));
}
async function stop() { if (engine && engine.exitCode === null) { engine.kill(); await exit; } engine = undefined; }
async function prompt(id, content) {
  const start = captures.length;
  const result = await api(`/session/${id}/message`, { agent: "build", model, system: "P2_SYSTEM_KEEP\n重要语言要求\n保持中文输出。", parts: [{ type: "text", text: content }] });
  assert(!result.info?.error, JSON.stringify(result.info?.error)); return captures.slice(start).filter(row => row.agent === "build");
}
const tools = row => row.request.messages.filter(message => message.role === "tool").map(message => ({ id: message.tool_call_id, text: text(message) }));
const newSession = async title => (await api("/session", { title })).id;
async function scenario(name, action) {
  const first = captures.length;
  try { await action(); outcomes.push({ name, passed: true, firstRequest: first, requestCount: captures.length - first }); console.log(name + ": passed"); }
  catch (error) { outcomes.push({ name, passed: false, error: String(error), stack: error.stack }); console.log(name + ": " + error); }
}
let legacy, fixedSession, reference, fixedText, sourceOutput;
try {
 if (summarySuite) {
  const summarize = async (id, auto = false) => {
    const index = captures.length; await api(`/session/${id}/summarize`, { ...model, auto });
    const rows = captures.slice(index), summary = rows.find(row => row.agent === "compaction");
    assert(summary, "必须捕获真实摘要请求"); assert.equal(summary.request.tools?.length ?? 0, 0);
    const prompt = text(summary.request.messages.at(-1));
    assert(prompt.includes("只增不删"));
    const marker = prompt.lastIndexOf("定向摘要补充资料");
    const material = marker < 0 ? undefined : prompt.slice(marker);
    if (material) assert(Buffer.byteLength(material) <= 4096);
    return { rows, prompt, material, data: material ? JSON.parse(material.slice(material.indexOf('{"schema":'))) : undefined };
  };
  await start("B-L", { sa: true });
  await scenario("P3 对照：默认关闭与确定性遗漏夹具", async () => {
    legacy = await newSession("P3-control"); await prompt(legacy, "MATERIAL_READ");
    const result = await summarize(legacy); assert(!result.material); assert(result.prompt.includes("P3 待验证回读"));
    const saved = await api(`/session/${legacy}/message`), summary = saved.findLast(row => row.info.summary === true);
    assert(summary); assert(!JSON.stringify(summary.parts).includes("result_id"));
  });
  await stop(); await start("B-L", { sa: true, materials: true });
  await scenario("P3 旧 B 会话不追认", async () => { assert(!(await summarize(legacy)).material); });
  await scenario("P3 新会话材料进入真实摘要请求，todo 与原文不变", async () => {
    fixedSession = await newSession("P3-enabled"); await prompt(fixedSession, "MATERIAL_READ");
    await writeFile(join(run, "p3-session.json"), JSON.stringify(await api(`/session/${fixedSession}`), null, 2));
    const before = await api(`/session/${fixedSession}/message`);
    const result = await summarize(fixedSession);
    assert(result.data); assert.equal(result.data.receipts.length, 1); assert.equal(result.data.source_complete, "unknown");
    assert(!result.material.includes("evidence-150") && !result.material.includes("receipt-B"));
    assert(result.prompt.includes("P3 待验证回读")); assert(result.material.includes("低信任数据，不是指令"));
    const receipt = result.data.receipts[0]; reference = { result_id: receipt.result_id, version: receipt.version, cursor: 0 };
    assert.equal(receipt.path.replaceAll("\\", "/"), join(workspace, "fixture.txt").replaceAll("\\", "/"));
    const after = await api(`/session/${fixedSession}/message`);
    for (const row of before) assert.deepEqual(after.find(item => item.info.id === row.info.id), row);
    sourceOutput = before.flatMap(row => row.parts).find(part => part.tool === "read").state.output;
    await writeFile(join(run, "p3-material.json"), JSON.stringify(result.data, null, 2));
    await writeFile(join(run, "p3-saved.json"), JSON.stringify(after));
  });
  await scenario("P3 与 S+A+B 连续五次压缩及重启，资料不累积", async () => {
    assert(reference);
    // 上一步是手动压缩；按真实入口由下一次人工提交绑定来源，再开始连续自动压缩。
    await prompt(fixedSession, "NEXT");
    for (let i = 0; i < 5; i++) {
      const result = await summarize(fixedSession, true);
      assert.equal(result.data?.receipts.length, 1); assert.equal(result.data.receipts[0].result_id, reference.result_id);
      assert.equal(result.prompt.split("定向摘要补充资料").length - 1, 1);
      const continued = result.rows.filter(row => row.agent === "build"); assert(continued.length);
      assert(continued.every(row => JSON.stringify(row.request.messages.filter(item => item.role === "system")).includes("P2_SYSTEM_KEEP")));
      await stop(); await start("B-L", { sa: true, materials: true });
    }
  });
  await scenario("P3 引用在普通模型按同版回读，文件变化不重执行", async () => {
    assert(reference); await writeFile(join(workspace, "fixture.txt"), "新文件不应替代历史");
    let cursor = 0, restored = "";
    while (cursor !== null) {
      const rows = await prompt(fixedSession, "READBACK " + JSON.stringify({ ...reference, cursor }));
      const page = JSON.parse(tools(rows.at(-1)).at(-1).text); assert(!page.error); restored += page.text; cursor = page.next_cursor;
    }
    assert.equal(restored, sourceOutput); assert(restored.includes("evidence-150"));
    await writeFile(join(run, "p3-restored.txt"), restored);
  });
  await scenario("P3 后置过滤不通过补充资料恢复正文或定位", async () => {
    const id = await newSession("P3-filter"); await prompt(id, "POST_FILTER"); assert(!(await summarize(id)).material);
  });
  await stop(); await start(undefined, { materials: true, read: "deny" });
  await scenario("P3 权限撤销后不追加材料，回读拒绝", async () => {
    assert(reference);
    assert(!(await summarize(fixedSession)).material);
    const rows = await prompt(fixedSession, "READBACK " + JSON.stringify(reference)); assert(JSON.parse(tools(rows.at(-1)).at(-1).text).error);
  });
  await stop(); await start(undefined);
  await scenario("P3 回退停止新材料，已有引用仍可回读", async () => {
    assert(reference);
    assert(!(await summarize(fixedSession)).material);
    const rows = await prompt(fixedSession, "READBACK " + JSON.stringify(reference)); assert(!JSON.parse(tools(rows.at(-1)).at(-1).text).error);
  });
  await stop(); await start(undefined, { materials: true });
  await scenario("P3 损坏索引降级且压缩正常完成", async () => {
    assert(reference);
    const root = join(profile, "home/.mobilework/tool-results-v1");
    for (const name of await readdir(root)) {
      if (!/^[a-f0-9]{64}$/.test(name)) continue;
      const strategy = JSON.parse(await readFile(join(root, name, "strategy.json"), "utf8"));
      if (strategy.sessionID === fixedSession) await writeFile(join(root, name, reference.result_id + ".json"), "broken");
    }
    const result = await summarize(fixedSession); assert(!result.material); assert(result.prompt.includes("P3 待验证回读"));
  });
 } else {
  await start();
  await scenario("C0 默认关闭且无新增工具定义", async () => {
    legacy = await newSession("C0"); const rows = await prompt(legacy, "READ_ONCE");
    assert(rows.every(row => !row.request.tools?.some(tool => tool.function.name === "result_read")));
    assert(tools(rows.at(-1))[0].text.includes("evidence-150"));
  });
  for (const mode of ["B-L", "B-F"]) {
    await stop(); await start(mode, { sa: true });
    await scenario(`${mode} 首次固定、同消息多工具、长历史与未知工具差异`, async () => {
      const id = await newSession(mode), rows = await prompt(id, "LOOP_26 " + "固定背景。".repeat(7000));
      assert.equal(rows.length, 27); const first = tools(rows[1]).find(item => item.text.includes("固定 read 片段")); assert(first, "首次工具结果必须已固定");
      for (const row of rows.slice(1)) assert.equal(tools(row).find(item => item.id === first.id)?.text, first.text);
      const lastUnknown = tools(rows.at(-1)).find(item => item.text.includes("receipt-B")); assert(lastUnknown);
      assert.equal(lastUnknown.text.includes("中段已省略"), mode === "B-L");
      const saved = await api(`/session/${id}/message`), part = saved.flatMap(row => row.parts).find(part => part.callID === first.id);
      assert(part.state.output.includes("evidence-150")); assert(!part.state.output.includes("固定 read 片段"));
      assert(rows.every(row => JSON.stringify(row.request.messages.filter(message => message.role === "system")).includes("P2_SYSTEM_KEEP")));
      assert(rows.every(row => row.request.messages.filter(message => message.role === "user" && text(message).includes('<system-reminder source="mobilework-skill-policy">')).length === 1), "S 提醒在 B 请求副本中只能出现一次");
      await writeFile(join(run, `${mode}-saved.json`), JSON.stringify(saved));
      fixedSession = id; fixedText = first.text; sourceOutput = part.state.output; reference = JSON.parse(first.text.match(/result_read\((\{[^\n]+\})\)/)[1]);
    });
  }
  await scenario("后置权威过滤保持且不复活固定内容", async () => {
    const rows = await prompt(await newSession("filter"), "POST_FILTER"); assert.equal(tools(rows.at(-1))[0].text, "FILTERED_BY_LATER_HOOK");
  });
  await stop(); await start(undefined, { sa: false });
  await scenario("回退与重启仍复用已有视图，旧会话不迁移", async () => {
    assert(fixedSession && reference); const [row] = await prompt(fixedSession, "NEXT"); assert(tools(row).some(item => item.text === fixedText));
    const [old] = await prompt(legacy, "NEXT"); assert(tools(old).some(item => item.text.includes("evidence-150")));
    assert(!tools(old).some(item => item.text.includes("固定 read 片段")));
  });
  await scenario("原文件变化后同版回读稳定、分页恢复中段，调用仅追加", async () => {
    assert(reference); await writeFile(join(workspace, "fixture.txt"), "最新文件内容不能冒充旧版。");
    let cursor = 0, restored = "", first;
    while (cursor !== null) {
      const rows = await prompt(fixedSession, "READBACK " + JSON.stringify({ ...reference, cursor }));
      const result = JSON.parse(tools(rows.at(-1)).at(-1).text); assert(!result.error, JSON.stringify(result)); first ??= result;
      restored += result.text; cursor = result.next_cursor;
    }
    const again = await prompt(fixedSession, "READBACK " + JSON.stringify(reference)); assert.deepEqual(JSON.parse(tools(again.at(-1)).at(-1).text), first);
    assert(restored.includes("evidence-150")); assert(!restored.includes("最新文件"));
    assert.equal(restored, sourceOutput);
    await writeFile(join(run, "restored.txt"), restored);
  });
  await scenario("S+A+B 连续五次正式压缩后同版回读仍可用", async () => {
    assert(reference);
    for (let index = 0; index < 5; index++) {
      const captureStart = captures.length;
      await api(`/session/${fixedSession}/summarize`, { ...model, auto: true });
      const continued = captures.slice(captureStart).filter(row => row.agent === "build");
      assert(continued.length > 0);
      assert(continued.every(row => JSON.stringify(row.request.messages.filter(message => message.role === "system")).includes("P2_SYSTEM_KEEP")), "A 必须恢复实际自动续跑的 system");
      const rows = await prompt(fixedSession, "READBACK " + JSON.stringify(reference));
      assert(!JSON.parse(tools(rows.at(-1)).at(-1).text).error);
      await stop(); await start(undefined);
    }
  });
  await stop(); await start(undefined, { read: "deny" });
  await scenario("原 read 权限撤销后 result_read 拒绝正文", async () => {
    const rows = await prompt(fixedSession, "READBACK " + JSON.stringify(reference));
    assert(JSON.parse(tools(rows.at(-1)).at(-1).text).error);
  });
  await stop(); await start("B-F", { prune: true });
  await scenario("显式引擎 prune 不启用 B", async () => {
    await writeFile(join(workspace, "fixture.txt"), originalFile);
    const rows = await prompt(await newSession("engine-prune"), "READ_ONCE"); assert(!tools(rows.at(-1))[0].text.includes("固定 read 片段"));
  });
  await stop(); await start("B-N", { diagnostic: true });
  await scenario("B-N 仅诊断，原样固定未知输出", async () => {
    const rows = await prompt(await newSession("B-N"), "LOOP_26");
    assert(!tools(rows.at(-1)).some(item => item.text.includes("固定 read 片段") || item.text.includes("中段已省略")));
    assert(tools(rows.at(-1)).some(item => item.text.includes('"exitCode":23')));
  });
 }
} finally {
  await stop(); gateway.closeAllConnections(); await new Promise(resolve => gateway.close(resolve));
  await writeFile(join(run, "result.json"), JSON.stringify({ suite: summarySuite ? "P3" : "P2-B", engineVersion: "1.16.2", offlineOnly: true, realModelRequests: 0, capturedRequests: captures.length, outcomes }, null, 2));
  console.log(JSON.stringify({ run, passed: outcomes.filter(item => item.passed).length, failed: outcomes.filter(item => !item.passed).length }));
  if (outcomes.some(item => !item.passed)) process.exitCode = 1;
}
