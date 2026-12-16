// 固定版本真实引擎 + 本地假模型；只验证结构，不测真实缓存收益或模型质量。
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { appendFile, copyFile, cp, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const output = resolve(process.argv[2] ?? join(repo, "../outputs/mobilework-p1-context-20261018"));
await mkdir(output, { recursive: true });
const run = await mkdtemp(join(output, "engine-"));
const workspace = join(run, "workspace");
const profile = join(run, "profile");
for (const name of ["home", "appdata", "localappdata", "config/opencode", "data", "cache/opencode/bin", "state", "temp", "managed-config"]) {
  await mkdir(join(profile, name), { recursive: true });
}
await mkdir(workspace);
await writeFile(join(workspace, "fixture.txt"), "固定工具输出，保留业务回执 ID=receipt-018。");
for (const name of ["config/opencode", "managed-config"]) await cp(join(repo, "apps/desktop/resources/opencode-plugin-seed"), join(profile, name), { recursive: true, dereference: true });
const entries = ["mobilework-language-policy", "mobilework-compaction-language", "mobilework-compaction-pruner", "mobilework-compaction-checkpoint", "mobilework-skill-policy", "mobilework-system-prompt-merge"];
const bundle = join(run, "bundles");
execFileSync(process.env.MW_CONTEXT_TEST_BUN ?? "bun", ["build", ...entries.map(name => `src/mobilecoder-plugins/${name}.ts`), "--outdir", bundle, "--target", "node", "--format", "esm"], { cwd: join(repo, "apps/server"), stdio: "pipe", windowsHide: true });
const observer = join(run, "observer.mjs");
await writeFile(observer, `import { appendFile } from 'node:fs/promises';
import Language from ${JSON.stringify(pathToFileURL(join(bundle, "mobilework-language-policy.js")).href)};
import CompactionLanguage from ${JSON.stringify(pathToFileURL(join(bundle, "mobilework-compaction-language.js")).href)};
export default async (ctx) => {
 const warmed = new Set(), blocked = new Set();
 const language = await Language({client: ctx.client}), compaction = await CompactionLanguage({client: ctx.client});
 return {
 'chat.message': async (_, output) => { if (output.parts.some(part => part.text === 'CANCEL_BEFORE_SAVE')) throw new Error('fixture cancellation before save'); },
 'chat.headers': async (input, output) => { output.headers['x-p1-session'] = input.sessionID; output.headers['x-p1-user'] = input.message.id; output.headers['x-p1-agent'] = input.agent; },
 'experimental.chat.system.transform': async (input, output) => {
   if (output.system.some(text => text.includes('重要语言要求')) && !warmed.has(input.sessionID)) {
     warmed.add(input.sessionID);
     // 故障夹具：预热同一 bundle 的旧语言缓存，结果不进入模型请求。
     const a = {system:['warm legacy cache']}, b = {system:['warm legacy cache']};
     await language['experimental.chat.system.transform'](input, a);
     await compaction['experimental.chat.system.transform'](input, b);
     await appendFile(process.env.P1_CACHE_OBSERVER, JSON.stringify({sessionID:input.sessionID, language:a.system, compaction:b.system}) + '\\n');
   }
   if (output.system.some(text => text.includes('P1_VENDOR_WITHHOLD'))) output.system.push('<venusguard-withhold>VENDOR_ONLY</venusguard-withhold>');
   if (output.system.some(text => text.includes('P1_VENDOR_GENERAL'))) output.system.push('<venusguard-general>VENDOR_GENERAL</venusguard-general>');
 },
 'experimental.chat.messages.transform': async (_, output) => {
   await appendFile(process.env.P1_OBSERVER, JSON.stringify(output.messages) + '\\n');
   const id = output.messages[0]?.info?.sessionID;
   if (id && !blocked.has(id) && output.messages.some(message => message.parts.some(part => part.text?.includes('CONCURRENT_OLD')))) {
     blocked.add(id); await fetch(process.env.P1_BARRIER, {method:'POST', body:JSON.stringify({id})});
   }
 }
}; };`);
const captures = [];
const outcomes = [];
const loops = new Map(), continuationTools = new Set(), overflowed = new Set();
let enteredBarrier, releaseBarrier;
const barrier = new Promise(resolve => { enteredBarrier = resolve; });
const text = message => typeof message?.content === "string" ? message.content : (message?.content ?? []).map(part => part.text ?? "").join("\n");
const system = record => record.request.messages.filter(message => message.role === "system").map(text).join("\n");
const reminder = 'source="mobilework-skill-policy"';
const listen = server => new Promise((yes, no) => { server.once("error", no); server.listen(0, "127.0.0.1", () => yes(server.address().port)); });
const gateway = createServer(async (request, response) => {
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (request.url === "/barrier") {
      enteredBarrier(body.id);
      releaseBarrier = () => { response.writeHead(200); response.end("ok"); };
      return;
    }
    const record = { sessionID: request.headers["x-p1-session"], userID: request.headers["x-p1-user"], agent: request.headers["x-p1-agent"], request: body };
    captures.push(record);
    const last = body.messages.findLastIndex(message => message.role === "user");
    const key = `${record.sessionID}/${record.userID}`;
    const count = (loops.get(key) ?? 0) + 1; loops.set(key, count);
    if (record.agent === "build" && body.messages.some(message => text(message).includes("FORCE_OVERFLOW")) && !overflowed.has(record.sessionID)) {
      overflowed.add(record.sessionID); record.fixtureError = "context_length_exceeded";
      response.writeHead(400, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ error: { message: "This request exceeds the maximum context length. context_length_exceeded", type: "invalid_request_error", code: "context_length_exceeded" } }));
      return;
    }
    const needsTool = record.agent !== "compaction" && (
      (text(body.messages[last]).includes("LOOP_100") && count <= 100) ||
      (continuationTools.has(record.sessionID) && count <= 2) ||
      (text(body.messages[last]).includes("READ_ONCE") && !body.messages.slice(last + 1).some(message => message.role === "tool")));
    const call = needsTool ? { id: `call_${captures.length}`, type: "function", function: { name: "read", arguments: JSON.stringify({ filePath: join(workspace, "fixture.txt") }) } } : undefined;
    const content = record.agent === "compaction" ? "## Goal\n完成隔离任务。\n## Progress\n已保存 receipt-018。\n## Next Steps\n继续已有任务。" : "隔离响应完成，不代表真实模型质量。";
    const meta = { id: `p1_${captures.length}`, created: 1, model: body.model };
    const usage = { prompt_tokens: 1000, completion_tokens: 10, total_tokens: 1010, prompt_tokens_details: { cached_tokens: 600 } };
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    response.write("data: " + JSON.stringify({ ...meta, object: "chat.completion.chunk", choices: [{ index: 0, delta: call ? { role: "assistant", tool_calls: [{ index: 0, ...call }] } : { role: "assistant", content }, finish_reason: null }] }) + "\n\n");
    response.write("data: " + JSON.stringify({ ...meta, object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: call ? "tool_calls" : "stop" }], usage }) + "\n\n");
    response.end("data: [DONE]\n\n");
  } catch (error) { response.writeHead(500); response.end(String(error)); }
});
const port = await listen(gateway);
const model = { providerID: "fixture", modelID: "p1-model" };
const config = {
  model: "fixture/p1-model", small_model: "fixture/p1-model", enabled_providers: ["fixture"], autoupdate: false,
  plugin: [...entries.slice(0, -1).map(name => pathToFileURL(join(bundle, `${name}.js`)).href), pathToFileURL(observer).href, pathToFileURL(join(bundle, entries.at(-1) + ".js")).href],
  compaction: { preserve_recent_tokens: 20000 },
  permission: { "*": "deny", read: "allow" },
  agent: { title: { disable: true }, summary: { disable: true }, build: { prompt: "P1_STATIC：处理隔离测试。" } },
  provider: { fixture: { npm: "@ai-sdk/openai-compatible", options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: "synthetic-key" }, models: { "p1-model": { name: "p1 fixture", tool_call: true, limit: { context: 200000, input: 160000, output: 4096 } } } } },
};
const env = {};
for (const key of ["SystemRoot", "WINDIR", "ComSpec", "PATHEXT", "PATH"]) {
  const found = Object.entries(process.env).find(([name]) => name.toLowerCase() === key.toLowerCase());
  if (found) env[key] = found[1];
}
Object.assign(env, {
  HOME: join(profile, "home"), USERPROFILE: join(profile, "home"), APPDATA: join(profile, "appdata"), LOCALAPPDATA: join(profile, "localappdata"),
  XDG_CONFIG_HOME: join(profile, "config"), XDG_DATA_HOME: join(profile, "data"), XDG_CACHE_HOME: join(profile, "cache"), XDG_STATE_HOME: join(profile, "state"), TEMP: join(profile, "temp"), TMP: join(profile, "temp"),
  GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(profile, "empty-gitconfig"),
  MOBILE_CODER_CONFIG_DIR: join(profile, "managed-config"), MOBILE_CODER_CONFIG_CONTENT: JSON.stringify(config), MOBILE_CODER_DISABLE_PROJECT_CONFIG: "1", MOBILE_CODER_DISABLE_MODELS_FETCH: "1", MOBILE_CODER_DISABLE_DEFAULT_PLUGINS: "1",
  MOBILE_CODER_DISABLE_EXTERNAL_SKILLS: "1", MOBILE_CODER_DISABLE_CLAUDE_CODE: "1", MOBILE_CODER_DISABLE_AUTOUPDATE: "1", MOBILE_CODER_EXPERIMENTAL_DISABLE_FILEWATCHER: "1", MOBILE_CODER_SERVER_PASSWORD: "fixture-password",
  MOBILEWORK_SKILL_POLICY_PATH: join(run, "policy.json"), P1_OBSERVER: join(run, "messages.jsonl"),
  P1_BARRIER: `http://127.0.0.1:${port}/barrier`,
  P1_CACHE_OBSERVER: join(run, "language-cache.jsonl"),
});
if (process.platform === "win32") {
  const rg = execFileSync("where.exe", ["rg"], { encoding: "utf8", windowsHide: true }).trim().split(/\r?\n/)[0];
  await copyFile(rg, join(profile, "cache/opencode/bin/rg.exe")); env.RIPGREP_BIN = rg;
}
const snapshot = { enabled: { probe: true }, revision: createHash("sha256").update(JSON.stringify({ probe: true })).digest("hex") };
await writeFile(env.MOBILEWORK_SKILL_POLICY_PATH, JSON.stringify({ version: 1, desired: snapshot, published: snapshot }));
let engine, exit, url;
let logs = "";
async function api(route, body) {
  const result = await fetch(url + route, { method: body === undefined ? "GET" : "POST", headers: { Authorization: "Basic " + Buffer.from("opencode:fixture-password").toString("base64"), "Content-Type": "application/json", "x-opencode-directory": encodeURIComponent(workspace) }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(180000) }).catch(error => { throw new Error(`${route}: ${error}; cause=${error.cause}`, { cause: error }); });
  const raw = await result.text();
  if (!result.ok) throw new Error(`${route}: ${result.status} ${raw.slice(0, 500)}`);
  return raw ? JSON.parse(raw) : null;
}
async function start(skills, inherit) {
  const allocator = createServer(); const enginePort = await listen(allocator); await new Promise(resolve => allocator.close(resolve));
  url = `http://127.0.0.1:${enginePort}`;
  engine = spawn(process.env.MW_CONTEXT_TEST_ENGINE ?? join(repo, "apps/desktop/resources/sidecars", process.platform === "win32" ? "opencode.exe" : "opencode"), ["serve", "--hostname", "127.0.0.1", "--port", String(enginePort)], { cwd: workspace, env: { ...env, MW_CONTEXT_SKILL_ANCHOR: skills ? "1" : "0", MW_CONTEXT_SYSTEM_INHERIT: inherit ? "1" : "0" }, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  exit = once(engine, "exit");
  const log = data => { logs += data; void appendFile(join(run, "engine.log"), data); };
  engine.stdout.on("data", log); engine.stderr.on("data", log);
  // 使用 stdout 的就绪事实，无额外轮询/等待循环。
  await Promise.race([
    new Promise((yes, no) => {
      const timer = setTimeout(() => no(new Error("engine startup timeout")), 30000);
      const ready = data => { if (String(data).includes("server listening")) { clearTimeout(timer); engine.stdout.off("data", ready); yes(); } };
      engine.stdout.on("data", ready);
      exit.then(() => { clearTimeout(timer); no(new Error("engine exited before startup")); });
    }),
    exit.then(() => { throw new Error("engine exited"); }),
  ]);
  assert.equal((await api("/global/health")).version, "1.16.2");
}
async function stop() { if (engine && engine.exitCode === null) { engine.kill(); await exit; } engine = undefined; }
const originalSystem = "P1_USER_SYSTEM_KEEP\n\n重要语言要求\n保持中文输出。";
async function prompt(id, content, systemText = originalSystem, extra = {}) {
  const before = captures.length;
  const result = await api(`/session/${id}/message`, { agent: "build", model, system: systemText, parts: [{ type: "text", text: content }], ...extra });
  assert(!result?.info?.error, JSON.stringify(result?.info?.error));
  return captures.slice(before).filter(record => record.agent === "build");
}
async function compact(id) {
  const before = captures.length;
  await api(`/session/${id}/summarize`, { ...model, auto: true });
  const saved = await api(`/session/${id}/message`);
  const next = saved.findLast(message => message.parts.some(part => part.synthetic && part.metadata?.compaction_continue));
  return { saved, next, rows: captures.slice(before) };
}
const reminderCount = record => record.request.messages.filter(message => message.role === "user" && text(message).includes(reminder)).length;
async function waitFor(check, label) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const value = await check(); if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`timeout: ${label}`);
}
async function scenario(name, action) {
  if (process.env.MW_CONTEXT_SCENARIO && !name.includes(process.env.MW_CONTEXT_SCENARIO)) return;
  const start = captures.length, began = performance.now();
  try { await action(); outcomes.push({ name, passed: true, firstRequest: start, requestCount: captures.length - start, durationMs: Math.round(performance.now() - began) }); console.log(name + ": passed"); }
  catch (error) { outcomes.push({ name, passed: false, firstRequest: start, requestCount: captures.length - start, error: String(error), stack: error.stack }); console.log(name + ": " + error); }
}
try {
  await start(false, false);
  await scenario("默认关闭保持最后 user 提醒", async () => {
    const session = await api("/session", { title: "C0" });
    await prompt(session.id, "FIRST"); const [row] = await prompt(session.id, "SECOND");
    assert(!text(row.request.messages.find(message => message.role === "user")).includes(reminder));
    assert(text(row.request.messages.findLast(message => message.role === "user")).includes(reminder));
  });
  await scenario("C0 显式 format=text 的保存历史读取兼容性限制", async () => {
    const id = (await api("/session", { title: "format-compatibility" })).id;
    await prompt(id, "FORMAT_PROBE", originalSystem, { format: { type: "text" } });
    await assert.rejects(api(`/session/${id}/message`), /Expected OutputFormatText/);
  });
  for (const [name, skills, inherit] of [["C-S", true, false], ["C-A", false, true], ["C-SA", true, true]]) {
    await stop(); await start(skills, inherit);
    await scenario(`${name} 独立开关、跨提交及正式压缩字段差异`, async () => {
      const id = (await api("/session", { title: name })).id;
      await prompt(id, "FIRST"); const [row] = await prompt(id, "SECOND");
      assert.equal(text(row.request.messages.find(message => message.role === "user")).includes(reminder), skills);
      assert.equal(text(row.request.messages.findLast(message => message.role === "user")).includes(reminder), !skills);
      const { next, rows } = await compact(id);
      const continued = rows.find(row => row.agent === "build" && row.userID === next?.info.id);
      assert(continued); assert.equal(system(continued).includes("P1_USER_SYSTEM_KEEP"), inherit);
      assert.equal(next.info.system, undefined); assert.equal(reminderCount(continued), 1);
      assert(rows.filter(row => row.agent === "compaction").every(row => !system(row).includes("P1_USER_SYSTEM_KEEP")), "摘要实际 user 不得被 head 的 A 补值污染");
    });
  }
  await stop(); await start(true, true);
  let stableID;
  await scenario("新会话跨提交、工具循环固定提醒，保存历史无新增提示", async () => {
    stableID = (await api("/session", { title: "C-SA" })).id;
    const [first] = await prompt(stableID, "FIRST");
    const rows = await prompt(stableID, "SECOND READ_ONCE");
    assert(rows.length >= 2);
    for (const row of rows) {
      assert(text(row.request.messages.find(message => message.role === "user")).includes(reminder));
      assert(!text(row.request.messages.findLast(message => message.role === "user")).includes(reminder));
      assert.equal(system(row), system(first));
    }
    const saved = await api(`/session/${stableID}/message`);
    assert(!saved.some(message => message.parts.some(part => part.text?.includes(reminder))));
  });
  await scenario("重启及停止新入组后仍重放已有锚点", async () => {
    await stop(); await start(false, false);
    const [row] = await prompt(stableID, "THIRD");
    assert(text(row.request.messages.find(message => message.role === "user")).includes(reminder));
    assert(!text(row.request.messages.findLast(message => message.role === "user")).includes(reminder));
  });
  await stop(); await start(true, true);
  await scenario("单次输入连续五次自动压缩，每次实际续跑 system 恢复且历史不写回", async () => {
    const id = (await api("/session", { title: "five-compactions" })).id;
    // 足够长的单次输入使原输入退出保留尾部；不改变产品尾部预算。
    const initial = await prompt(id, "LONG_TASK LOOP_100 " + "固定背景。".repeat(24000));
    assert.equal(initial.length, 101);
    assert.equal(new Set(initial.map(row => row.userID)).size, 1);
    assert(initial.every(row => reminderCount(row) === 1));
    continuationTools.add(id);
    for (let index = 0; index < 5; index++) {
      const before = captures.length;
      await api(`/session/${id}/summarize`, { ...model, auto: true });
      const rows = captures.slice(before);
      const saved = await api(`/session/${id}/message`);
      const next = saved.findLast(message => message.parts.some(part => part.synthetic && part.metadata?.compaction_continue));
      assert(next, "引擎应生成 continue");
      const continued = rows.find(row => row.agent === "build" && row.userID === next.info.id);
      assert(continued, "应捕获实际续跑请求");
      assert(system(continued).includes("P1_USER_SYSTEM_KEEP"), "实际续跑应继承原 system");
      assert.equal(next.info.system, undefined, "保存记录不能被修改");
      assert.equal(continued.request.messages.filter(message => message.role === "user" && text(message).includes(reminder)).length, 1);
      const main = rows.filter(row => row.agent === "build" && row.userID === next.info.id);
      assert.equal(main.length, 3, "每次续跑有两次工具结果重新读库");
      assert(main.every(row => system(row).includes("P1_USER_SYSTEM_KEEP") && reminderCount(row) === 1));
      await writeFile(join(run, `compaction-${index + 1}-transcript.json`), JSON.stringify(saved, null, 2));
      await stop(); await start(true, true);
    }
    const saved = await api(`/session/${id}/message`);
    assert.equal(saved.filter(message => message.info.role === "user" && message.parts.some(part => part.type === "text" && !part.synthetic)).length, 1);
    await writeFile(join(run, "long-task-counts.json"), JSON.stringify({ sessionID: id, submittedInputs: 1, initialMainRequests: initial.length, mainRequests: captures.filter(row => row.sessionID === id && row.agent === "build").length, summaries: 5, continueMessages: 5 }, null, 2));
  });
  await scenario("旧中文缓存下切换英文、显式清空、空白与缺失，摘要和续跑均检查最终请求", async () => {
    const id = (await api("/session", { title: "language-switch" })).id;
    await prompt(id, "CHINESE");
    const warmed = (await readFile(env.P1_CACHE_OBSERVER, "utf8")).trim().split(/\r?\n/).map(JSON.parse).find(row => row.sessionID === id);
    assert(warmed?.language.some(text => text.includes("重要语言要求")) && warmed.compaction.some(text => text.includes("重要语言要求")), "夹具确实预热两个旧缓存");
    for (const value of ["P1_ENGLISH: Answer in English.", "", "   ", null]) {
      const [sent] = await prompt(id, `LANGUAGE_${JSON.stringify(value)}`, originalSystem, { system: value === null ? undefined : value });
      assert(!system(sent).includes("重要语言要求") && !system(sent).includes("再次强调"));
      if (value?.trim()) assert(system(sent).includes(value));
      const { rows, next, saved } = await compact(id);
      const continued = rows.find(row => row.agent === "build" && row.userID === next?.info.id);
      assert(continued && !system(continued).includes("重要语言要求") && !system(continued).includes("P1_USER_SYSTEM_KEEP"));
      assert.equal(system(continued).includes("P1_ENGLISH"), Boolean(value?.includes("P1_ENGLISH")));
      assert(rows.filter(row => row.agent === "compaction").every(row => !system(row).includes("重要语言要求") && !row.request.messages.some(message => text(message).includes("摘要的全部正文内容必须使用简体中文"))));
      assert.equal(next.info.system, undefined);
      await writeFile(join(run, `language-${value === null ? "missing" : value.length}-transcript.json`), JSON.stringify(saved, null, 2));
    }
  });
  await scenario("在 messages 与 system hook 之间并发补充，不把未来语言和正文带回旧请求", async () => {
    const id = (await api("/session", { title: "concurrent-input" })).id;
    await prompt(id, "CHINESE_CACHE");
    const before = captures.length;
    const running = prompt(id, "CONCURRENT_OLD", "P1_OLD_ENGLISH: Answer in English.");
    try {
      const barrierID = await Promise.race([barrier, new Promise((_, reject) => setTimeout(() => reject(new Error("barrier timeout")), 15000))]);
      assert.equal(barrierID, id);
      await api(`/session/${id}/prompt_async`, { agent: "build", model, system: "P1_FUTURE_ZH\n\n重要语言要求\n保持中文输出。", parts: [{ type: "text", text: "FUTURE_INPUT" }] });
      const future = await waitFor(async () => (await api(`/session/${id}/message`)).find(message => message.parts.some(part => part.text === "FUTURE_INPUT")), "supplement saved");
      releaseBarrier(); releaseBarrier = undefined;
      await running;
      await waitFor(() => captures.slice(before).find(row => row.agent === "build" && row.userID === future.info.id), "supplement processed");
      const rows = captures.slice(before).filter(row => row.agent === "build");
      assert(system(rows[0]).includes("P1_OLD_ENGLISH"));
      assert(!system(rows[0]).includes("P1_FUTURE_ZH") && !system(rows[0]).includes("重要语言要求"));
      assert(!rows[0].request.messages.some(message => text(message).includes("FUTURE_INPUT")));
      assert(rows.some(row => row.userID === future.info.id && system(row).includes("P1_FUTURE_ZH")));
      assert(rows.every(row => reminderCount(row) === 1));
    } finally { releaseBarrier?.(); await running.catch(() => {}); }
  });
  await scenario("同名标签、混合附件及手写续跑文本不冒充生成来源", async () => {
    const id = (await api("/session", { title: "mixed-parts" })).id;
    const tag = `<system-reminder ${reminder}>用户原文</system-reminder>`;
    const parts = [{ type: "text", text: `Continue if you have next steps\n${tag}` }, { type: "file", mime: "text/plain", filename: "fixture.txt", url: pathToFileURL(join(workspace, "fixture.txt")).href }, { type: "text", text: "OTHER_PLUGIN_REMINDER", synthetic: true }];
    await prompt(id, "unused", originalSystem, { parts });
    const saved = await api(`/session/${id}/message`);
    const input = saved.find(message => message.info.role === "user");
    assert(input.parts.some(part => part.text?.includes(tag)));
    assert(input.parts.some(part => part.text === "OTHER_PLUGIN_REMINDER"));
    assert(input.parts.some(part => part.type === "file"));
    const [row] = await prompt(id, "SECOND_MIXED");
    assert(row.request.messages.some(message => text(message).includes(tag)));
    assert(row.request.messages.some(message => text(message).includes("OTHER_PLUGIN_REMINDER")));
    const fake = { type: "text", text: "Continue if you have next steps", synthetic: true, metadata: { compaction_continue: true } };
    const [spoof] = await prompt(id, "unused", originalSystem, { system: undefined, parts: [fake] });
    assert(!system(spoof).includes("P1_USER_SYSTEM_KEEP"));
    await writeFile(join(run, "mixed-transcript.json"), JSON.stringify(await api(`/session/${id}/message`), null, 2));
  });
  await scenario("保存前取消不激活固定策略，后续入口维持 C0", async () => {
    const id = (await api("/session", { title: "cancel-before-save" })).id;
    const before = captures.length;
    await assert.rejects(prompt(id, "CANCEL_BEFORE_SAVE"));
    assert.equal(captures.length, before);
    assert.equal((await api(`/session/${id}/message`)).length, 0);
    await prompt(id, "AFTER_CANCEL"); const [row] = await prompt(id, "SECOND_AFTER_CANCEL");
    assert(!text(row.request.messages.find(message => message.role === "user")).includes(reminder));
    assert(text(row.request.messages.findLast(message => message.role === "user")).includes(reminder));
  });
  await scenario("手动压缩不生成续跑，成功边界后在新提交上重新固定提醒", async () => {
    const id = (await api("/session", { title: "manual-compaction" })).id;
    await prompt(id, "MANUAL_TASK " + "固定背景。".repeat(24000));
    const before = captures.length;
    await api(`/session/${id}/summarize`, { ...model, auto: false });
    assert(captures.slice(before).every(row => row.agent === "compaction"));
    const [row] = await prompt(id, "AFTER_MANUAL", "P1_MANUAL_SYSTEM");
    assert.equal(reminderCount(row), 1);
    assert(text(row.request.messages.findLast(message => message.role === "user")).includes(reminder));
    assert(system(row).includes("P1_MANUAL_SYSTEM"));
  });
  await scenario("厂商 general 与 withhold 保留最终合并契约，摘要不继承主 user.system", async () => {
    for (const mode of ["GENERAL", "WITHHOLD"]) {
      const id = (await api("/session", { title: `vendor-${mode}` })).id;
      await prompt(id, "VENDOR_FIRST", `P1_VENDOR_${mode}\n\n重要语言要求\n保持中文输出。`);
      const { rows, next } = await compact(id);
      const continued = rows.find(row => row.agent === "build" && row.userID === next?.info.id);
      assert(continued);
      if (mode === "WITHHOLD") assert.equal(system(continued), "VENDOR_ONLY");
      else assert(system(continued).includes("P1_VENDOR_GENERAL") && system(continued).includes("VENDOR_GENERAL"));
      assert.equal(continued.request.messages.filter(message => message.role === "system").length, 1);
      assert(rows.filter(row => row.agent === "compaction").every(row => !system(row).includes("P1_VENDOR_")));
    }
  });
  await scenario("溢出重放保留引擎已复制字段，不认作新增提交或普通 continue", async () => {
    const id = (await api("/session", { title: "overflow-copy" })).id;
    await prompt(id, "OVERFLOW_HISTORY " + "固定背景。".repeat(24000));
    await prompt(id, "FORCE_OVERFLOW", originalSystem, { tools: { read: false } });
    const saved = await api(`/session/${id}/message`);
    const inputs = saved.filter(message => message.info.role === "user" && message.parts.some(part => part.text?.includes("FORCE_OVERFLOW")));
    assert.equal(inputs.length, 2);
    assert.notEqual(inputs[0].info.id, inputs[1].info.id);
    assert.equal(inputs[1].info.system, inputs[0].info.system);
    assert.deepEqual(inputs[1].info.tools, inputs[0].info.tools); assert.deepEqual(inputs[1].info.format, inputs[0].info.format);
    const replay = captures.find(row => row.userID === inputs[1].info.id && row.agent === "build");
    assert(replay && system(replay).includes("P1_USER_SYSTEM_KEEP"));
    await writeFile(join(run, "overflow-transcript.json"), JSON.stringify(saved, null, 2));
  });
  await scenario("无新人工输入时重载技能及模块策略，连续压缩使用新策略并记录新代次", async () => {
    const id = (await api("/session", { title: "policy-reload" })).id;
    await prompt(id, "POLICY_TASK " + "固定背景。".repeat(24000)); await compact(id);
    for (const enabled of [{ probe: false }, { probe: true }]) {
      const revision = createHash("sha256").update(JSON.stringify(enabled)).digest("hex");
      const published = { enabled, revision };
      await writeFile(env.MOBILEWORK_SKILL_POLICY_PATH, JSON.stringify({ version: 1, desired: published, published }));
      await stop(); await start(true, true);
      const { rows, next } = await compact(id);
      const continued = rows.find(row => row.agent === "build" && row.userID === next?.info.id);
      assert(continued && system(continued).includes(revision));
      assert.equal(reminderCount(continued), 1);
      assert(continued.request.messages.some(message => message.role === "user" && text(message).includes(`当前技能状态版本：${revision}`)));
    }
    const saved = await api(`/session/${id}/message`);
    assert.equal(saved.filter(message => message.info.role === "user" && message.parts.some(part => part.type === "text" && !part.synthetic)).length, 1);
    await writeFile(join(run, "policy-transcript.json"), JSON.stringify(saved, null, 2));
  });
  await scenario("分叉保持 C0，撤回不复活旧固定提醒或 system 来源", async () => {
    const id = (await api("/session", { title: "fork-revert" })).id;
    await prompt(id, "FORK_FIRST"); await prompt(id, "FORK_SECOND");
    const child = await api(`/session/${id}/fork`, {});
    const [fork] = await prompt(child.id, "CHILD_INPUT", "Answer in English");
    assert(!text(fork.request.messages.find(message => message.role === "user")).includes(reminder));
    assert(text(fork.request.messages.findLast(message => message.role === "user")).includes(reminder));
    const saved = await api(`/session/${id}/message`);
    const second = saved.find(message => message.parts.some(part => part.text === "FORK_SECOND"));
    await api(`/session/${id}/revert`, { messageID: second.info.id });
    const [reverted] = await prompt(id, "AFTER_REVERT", "Answer in English");
    assert.equal(reminderCount(reverted), 0, "已发布会话撤回后暂停，不回退最后 user");
    assert(!system(reverted).includes("P1_USER_SYSTEM_KEEP"));
  });
} catch (error) { outcomes.push({ name: "环境及启动", passed: false, error: String(error), stack: error.stack }); }
finally {
  await stop(); gateway.closeAllConnections(); await new Promise(resolve => gateway.close(resolve));
  await writeFile(join(run, "requests.json"), JSON.stringify(captures, null, 2));
  await writeFile(join(run, "config.json"), JSON.stringify(config, null, 2));
  const result = { run, baseline: execFileSync("git", ["rev-parse", "develop"], { cwd: repo, encoding: "utf8" }).trim(), engine: "1.16.2", outcomes, passed: outcomes.length > 0 && outcomes.every(item => item.passed), completeSuite: !process.env.MW_CONTEXT_SCENARIO, selection: process.env.MW_CONTEXT_SCENARIO ?? null, modelHttpCalls: captures.length, realModelCalls: 0,
    limitations: ["直接驱动固定版本引擎，未经过登录、UI、完整生产插件与真实模型链路", "合成 usage 不用于缓存命中率、质量、费用或耗时结论", "厂商仅验证 general/withhold 合并契约，真实 OAuth/workflow/厂商接管待内网", "未知命令/插件来源、溢出 S 复制映射及分叉映射不启用候选", "此版本在 C0 下读取显式 format=text 的保存历史失败；format 不继承/不覆盖仅有单元断言"] };
  await writeFile(join(run, "result.json"), JSON.stringify(result, null, 2));
  await writeFile(join(output, "latest.json"), JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ run, passed: result.passed, calls: captures.length }));
  if (!result.passed) process.exitCode = 1;
}
