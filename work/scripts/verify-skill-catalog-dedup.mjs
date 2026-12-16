// 真实引擎 + 本地假模型；只使用隔离技能与虚构凭据，保存最终请求用于复算。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import { cp, mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { REQUIRED_SYSTEM_SKILL_IDS } from "../apps/desktop/electron/mobilework/system-skill-policy.mjs";
import { encodeOpencodeDirectoryHeader } from "../packages/mobilework-paths/directory-identity.mjs";

const repo = fileURLToPath(new URL("../", import.meta.url));
const output = path.resolve(process.env.MOBILEWORK_PROMPT_TEST_OUTPUT ?? path.join(repo, "../outputs/skill-catalog-dedup-20261012"));
await mkdir(output, { recursive: true });
const root = await mkdtemp(path.join(output, "verify-"));
const workspace = path.join(root, "workspace");
const skills = path.join(root, "skills");
await mkdir(workspace);
await mkdir(skills);
await cp(path.join(repo, "apps/desktop/resources/opencode-plugin-seed"), path.join(root, "config/opencode"), { recursive: true });
const presetRoot = path.join(repo, "apps/desktop/resources/presets/skills");
const { parse } = createRequire(new URL("../apps/server/package.json", import.meta.url))("yaml");
const presetNames = [];
let presetCount = 0;
for (const entry of await readdir(presetRoot, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const source = path.join(presetRoot, entry.name, "SKILL.md");
  let sourceText;
  try { sourceText = await readFile(source, "utf8"); } catch { continue; }
  const frontmatter = sourceText.replace(/^\uFEFF/, "").match(/^---\s*\n([\s\S]*?)\n---/);
  assert(frontmatter, source);
  const nameLine = frontmatter[1].match(/^name:.*$/m);
  assert(nameLine, source);
  presetNames.push(parse(nameLine[0]).name);
  await mkdir(path.join(skills, entry.name));
  await cp(source, path.join(skills, entry.name, "SKILL.md"));
  presetCount++;
}
for (const name of ["probe", "probe-disabled"]) {
  await mkdir(path.join(skills, name, "references"), { recursive: true });
  await writeFile(path.join(skills, name, "SKILL.md"), `---\nname: ${name}\ndescription: 本地技能测试，请加载后阅读 references/example.txt。\n---\nSKILL_BODY_MARKER\n请阅读 references/example.txt。\n`);
  await writeFile(path.join(skills, name, "references/example.txt"), "RESOURCE_CONTENT_MARKER");
}
const bundle = path.join(root, "mobilework-system-prompt-merge.mjs");
const build = spawn("bun", ["build", path.join(repo, "apps/server/src/mobilecoder-plugins/mobilework-system-prompt-merge.ts"),
  "--outfile", bundle, "--target", "node"], { cwd: repo, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
let buildOutput = "";
build.stdout.on("data", chunk => { buildOutput += chunk; });
build.stderr.on("data", chunk => { buildOutput += chunk; });
assert.equal((await once(build, "exit"))[0], 0, buildOutput);

let mode = "off";
const captured = [];
const model = createServer(async (request, response) => {
  try {
    const chunks = []; for await (const chunk of request) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString("utf8");
    const body = JSON.parse(raw);
    const lastUser = body.messages.findLastIndex(message => message.role === "user");
    const text = JSON.stringify(body.messages[lastUser].content);
    const label = text.match(/CASE_[A-Z_]+/)?.[0];
    captured.push({ mode, label, raw, body });
    const results = body.messages.slice(lastUser + 1).filter(message => message.role === "tool");
    let tool;
    if (label === "CASE_LOAD" && results.length === 0) tool = { name: "skill", arguments: { name: "probe" } };
    if (label === "CASE_LOAD" && results.length === 1) {
      const loaded = JSON.stringify(results[0].content);
      const baseUrl = loaded.match(/Base directory for this skill: (file:[^\\"\s]+)/)?.[1];
      assert(baseUrl, loaded);
      tool = { name: "read", arguments: { filePath: path.join(fileURLToPath(baseUrl), "references/example.txt") } };
    }
    const calls = tool ? [{ index: 0, id: `call_${results.length}`, type: "function",
      function: { name: tool.name, arguments: JSON.stringify(tool.arguments) } }] : undefined;
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const [delta, finish] of [[calls ? { role: "assistant", tool_calls: calls } : { role: "assistant", content: "DONE" }, null],
      [{}, tool ? "tool_calls" : "stop"]]) {
      response.write(`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 1, model: body.model,
        choices: [{ index: 0, delta, finish_reason: finish }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })}\n\n`);
    }
    response.end("data: [DONE]\n\n");
  } catch (error) { response.writeHead(500); response.end(String(error)); }
});
await new Promise(resolve => model.listen(0, "127.0.0.1", resolve));
const similar = "<available_skills>\nEXPERT_CUSTOM_MARKER\n</available_skills>";
let child;
let logs = "";
const checks = [];
try {
  for (mode of ["off", "dedup"]) {
    const config = { skills: { paths: [skills] }, plugin: [pathToFileURL(bundle).href], model: "fixture/fixture", small_model: "fixture/fixture",
      enabled_providers: ["fixture"], autoupdate: false,
      provider: { fixture: { npm: "@ai-sdk/openai-compatible", options: { baseURL: `http://127.0.0.1:${model.address().port}/v1`, apiKey: "fixture" },
        models: { fixture: { name: "Fixture", limit: { context: 500000, output: 4096 } },
          tiny: { name: "Tiny", limit: { context: 1500, output: 128 } } } } },
      permission: { "*": "allow", skill: { "*": "allow", "probe-disabled": "deny" } },
      agent: { title: { disable: true }, summary: { disable: true }, expert: { mode: "primary", prompt: `专家规则\n${similar}` },
        bundled: { mode: "primary", permission: { skill: { "*": "deny", ...Object.fromEntries(presetNames.map(name => [name, "allow"])) } } },
        required: { mode: "primary", permission: { skill: { "*": "deny", ...Object.fromEntries(REQUIRED_SYSTEM_SKILL_IDS.map(id => [id, "allow"])) } } } } };
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|SYSTEMDRIVE|TEMP|TMP)$/i.test(key)));
    Object.assign(env, { HOME: path.join(root, "home"), USERPROFILE: path.join(root, "home"),
      XDG_CONFIG_HOME: path.join(root, "config"), XDG_DATA_HOME: path.join(root, "data"), XDG_CACHE_HOME: path.join(root, "cache"), XDG_STATE_HOME: path.join(root, "state"),
      MOBILE_CODER_CONFIG_CONTENT: JSON.stringify(config), MOBILE_CODER_DISABLE_PROJECT_CONFIG: "1", MOBILE_CODER_DISABLE_MODELS_FETCH: "1",
      MOBILE_CODER_DISABLE_DEFAULT_PLUGINS: "1", MOBILE_CODER_DISABLE_EXTERNAL_SKILLS: "1", MOBILE_CODER_DISABLE_CLAUDE_CODE: "1",
      MOBILE_CODER_EXPERIMENTAL_DISABLE_FILEWATCHER: "1", MOBILE_CODER_DISABLE_AUTOUPDATE: "1", MOBILE_CODER_SERVER_PASSWORD: "fixture-password", MW_PROMPT_POLICY: mode });
    const binary = process.env.MOBILEWORK_TEST_OPENCODE_BIN ?? path.join(repo, "apps/desktop/resources/sidecars", process.platform === "win32" ? "opencode.exe" : "opencode");
    child = spawn(binary, ["serve", "--hostname", "127.0.0.1", "--port", "0"], { cwd: workspace, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let engineLogs = "";
    const url = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error(engineLogs.slice(-3000))), 30000);
      const accept = chunk => { engineLogs += chunk; const match = engineLogs.match(/listening on (http:\/\/127\.0\.0\.1:\d+)/);
        if (match) { clearTimeout(timeout); resolve(match[1]); } };
      child.stdout.on("data", accept); child.stderr.on("data", accept);
      child.once("exit", code => { clearTimeout(timeout); reject(new Error(`引擎退出 ${code}: ${engineLogs.slice(-3000)}`)); });
    });
    const headers = { Authorization: "Basic " + Buffer.from("opencode:fixture-password").toString("base64"),
      "Content-Type": "application/json", "x-opencode-directory": encodeOpencodeDirectoryHeader(workspace) };
    const request = async (route, body) => {
      const response = await fetch(url + route, { method: body === undefined ? "GET" : "POST", headers,
        body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(45000) });
      assert(response.ok, await response.clone().text()); return response.json();
    };
    const prompt = async (label, options = {}, sessionOptions = {}) => {
      const session = await request("/session", { title: label, ...sessionOptions });
      const result = await request(`/session/${session.id}/message`, { agent: "build", model: { providerID: "fixture", modelID: "fixture" },
        parts: [{ type: "text", text: label }], ...options });
      return { session, result };
    };
    const first = await prompt("CASE_FIRST", { agent: "bundled" });
    assert(!first.result.info.error, JSON.stringify(first.result.info));
    await prompt("CASE_USER_TAG", { parts: [{ type: "text", text: `CASE_USER_TAG\n${similar}` }] });
    await prompt("CASE_TOOL_DENIED", { tools: { skill: false } });
    await prompt("CASE_SESSION_DENIED", {}, { permission: [{ permission: "skill", pattern: "*", action: "deny" }] });
    await prompt("CASE_EXPERT", { agent: "expert" });
    await prompt("CASE_USER_SYSTEM", { system: similar });
    await prompt("CASE_REQUIRED", { agent: "required" });
    const loaded = await prompt("CASE_LOAD");
    assert(!loaded.result.info.error, JSON.stringify(loaded.result.info));
    const transcript = await request(`/session/${loaded.session.id}/message`);
    const executions = transcript.flatMap(message => message.parts).filter(part => part.type === "tool");
    assert.deepEqual(executions.map(part => [part.tool, part.state.status]), [["skill", "completed"], ["read", "completed"]]);
    assert(executions[0].state.output.includes("SKILL_BODY_MARKER"));
    assert(executions[1].state.output.includes("RESOURCE_CONTENT_MARKER"));
    const beforeTiny = captured.length;
    const tiny = await prompt("CASE_TINY", { model: { providerID: "fixture", modelID: "tiny" }, tools: { skill: false } });
    assert(!tiny.result.info.error, JSON.stringify(tiny.result.info));
    assert(captured.slice(beforeTiny).some(entry => entry.label === "CASE_TINY" && entry.body.model === "tiny"),
      "小窗口回退请求必须到达假模型网关，去重层不得提前拒绝");
    checks.push({ mode, skillLoadAndRelativeResource: true, smallWindowRequestForwarded: true });
    child.kill(); await once(child, "exit"); child = undefined;
    logs += engineLogs;
    console.log(`${mode}: 请求捕获、技能加载、相对资源、小窗口请求转发通过`);
  }
  const firstCapture = (m, label) => captured.find(entry => entry.mode === m && entry.label === label);
  const systemText = entry => entry.body.messages.find(message => message.role === "system").content;
  const skillDefinition = entry => entry.body.tools.find(tool => tool.function.name === "skill")?.function;
  for (const label of ["CASE_FIRST", "CASE_REQUIRED", "CASE_USER_TAG", "CASE_LOAD"]) {
    const before = firstCapture("off", label); const after = firstCapture("dedup", label);
    assert(!systemText(after).includes("<available_skills>"), label);
    assert(skillDefinition(after).description.includes("## Available Skills"), label);
    assert.deepEqual(skillDefinition(after).parameters, skillDefinition(before).parameters);
    assert.deepEqual(after.body.tools.filter(tool => tool.function.name !== "skill"), before.body.tools.filter(tool => tool.function.name !== "skill"));
    assert(!skillDefinition(after).description.includes("listed in your system prompt"));
  }
  for (const label of ["CASE_TOOL_DENIED", "CASE_SESSION_DENIED", "CASE_EXPERT", "CASE_USER_SYSTEM", "CASE_TINY"]) {
    assert.deepEqual(firstCapture("dedup", label).body, firstCapture("off", label).body, `${label} 必须保留整个原请求`);
  }
  assert(JSON.stringify(firstCapture("dedup", "CASE_USER_TAG").body.messages.find(message => message.role === "user")).includes("EXPERT_CUSTOM_MARKER"));
  assert(!skillDefinition(firstCapture("dedup", "CASE_FIRST")).description.includes("**probe-disabled**"));
  const metrics = ["CASE_FIRST", "CASE_REQUIRED"].map(label => {
    const before = firstCapture("off", label); const after = firstCapture("dedup", label);
    const beforeBytes = Buffer.byteLength(before.raw); const afterBytes = Buffer.byteLength(after.raw);
    return { label, skillCount: (skillDefinition(after).description.match(/^- \*\*/gm) ?? []).length,
      beforeBytes, afterBytes, savedBytes: beforeBytes - afterBytes,
      systemBytesSaved: Buffer.byteLength(systemText(before)) - Buffer.byteLength(systemText(after)),
      historicalTokenEquivalent: Math.round((beforeBytes - afterBytes) / (154159 / 37290)),
      actualModelUsage: null, usageNote: "网关 usage 是虚构值；token 折算仅引用历史整体字节比值，不是本分支真实模型实测。" };
  });
  await writeFile(path.join(root, "requests.json"), JSON.stringify(captured, null, 2));
  await writeFile(path.join(root, "engine.log"), logs);
  const result = { passed: true, actualEngine: true, engineVersion: "1.16.2", presetCount, checks, metrics, evidenceDirectory: root };
  await writeFile(path.join(output, "result.json"), JSON.stringify(result, null, 2) + "\n");
  console.log(JSON.stringify(result, null, 2));
} finally {
  if (child && child.exitCode === null) { child.kill(); await once(child, "exit"); }
  await new Promise(resolve => model.close(resolve));
  console.log(`隔离请求证据：${root}`);
}
