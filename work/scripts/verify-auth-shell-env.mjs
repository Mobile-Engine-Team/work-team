// 仓库引擎 + 本地模型 + 虚构云配置；不启动客户端、不访问 UAT、不读取真实凭据。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repo = fileURLToPath(new URL("../", import.meta.url));
const outputRoot = path.resolve(repo, "../outputs/auth-shell-env-verification");
await mkdir(outputRoot, { recursive: true });
const root = await mkdtemp(path.join(outputRoot, "run-"));
const workspace = path.join(root, "workspace");
const home = path.join(root, "home");
const configDir = path.join(root, "config/opencode");
await Promise.all([
  mkdir(workspace), mkdir(home),
  cp(path.join(repo, "apps/desktop/resources/opencode-plugin-seed"), configDir, { recursive: true }),
]);
const subject = "local-fixture";
const authSessionId = "a".repeat(32);
const accountId = createHash("sha1").update(subject).digest("hex").slice(0, 12);
const tokenFile = path.join(root, "report-token.json");
const accountFile = path.join(root, "current-account.json");
await writeFile(tokenFile, JSON.stringify({ token: "protected..iv.fixture.tag", subject, authSessionId, accessTokenExpiresAt: Date.now() + 3600000 }));
await writeFile(accountFile, JSON.stringify({ authSessionId, account: { id: accountId, username: "fixture", authType: "oidc" } }));
const entry = path.join(root, "auth-entry.ts");
const bundle = path.join(root, "auth-plugin.mjs");
const sourcePath = (relative) => JSON.stringify(path.join(repo, relative).replaceAll("\\", "/"));
await writeFile(entry, `import MobileworkAuth from ${sourcePath("apps/server/dist/mobilecoder-plugins/mobilework-auth.js")};
import { configRequest, configResponse } from ${sourcePath("packages/mobilework-auth/src/test-support/config-response.ts")};
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (String(url) !== "https://gateway.example.test/ota/management/api/v1/api/mobilework/client-config/v1/resolve") return originalFetch(url, init);
  if (configRequest(init).configKey.includes("NEW_BIZ_DENIED")) return new Response(null, { status: 403 });
  return configResponse(init);
};
export default MobileworkAuth;\n`);
const build = spawn("bun", ["build", entry, "--outfile", bundle, "--target", "node"], { cwd: repo, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
let buildOutput = "";
build.stdout.on("data", data => { buildOutput += data; });
build.stderr.on("data", data => { buildOutput += data; });
const [buildCode] = await once(build, "exit");
assert.equal(buildCode, 0, buildOutput);
const childProbe = path.join(root, "child-probe.mjs");
const identityFields = { MOBILEWORK_DEPUTY_NUMBER: "fixture-oa", MOBILEWORK_STAFF_CODE: "fixture-staff", MOBILEWORK_LOGIN_EMAIL: "fixture@example.test", MOBILEWORK_PHONE_NUMBER: "13800000000", MOBILEWORK_DIGITAL_EMPLOYEE_DID: "did:example:123" };
const checked = ["MOBILEWORK_SKILL_CLOUD_CONFIG_ENABLED", "MOBILEWORK_CALL_ASSISTANT_PID_AES_KEY_HEX", "MOBILEWORK_PACKAGED_DEFAULTS_PAYLOAD_PATH", "MOBILEWORK_AUTH_IDENTITY_GENERATION", "MOBILEWORK_ENV_NAME", "MOBILEWORK_GATEWAY_BASE", "MAIL139_AES_KEY", "NEW_BIZ_API_KEY", "NEW_BIZ_DENIED", ...Object.keys(identityFields)];
await writeFile(childProbe, `console.log(JSON.stringify(Object.fromEntries(${JSON.stringify(checked)}.filter(key => Object.hasOwn(process.env, key)).map(key => [key, process.env[key]]))));\n`);
const command = process.platform === "win32"
  ? `& '${process.execPath}' '${childProbe}'`
  : `'${process.execPath.replaceAll("'", "'\\''")}' '${childProbe.replaceAll("'", "'\\''")}'`;
const steps = [
  { name: "bash", arguments: { command, description: "未授权环境检查" } },
  { name: "mobilework_auth_request", arguments: { skill_id: "new-business", env: ["NEW_BIZ_API_KEY", ...Object.keys(identityFields)] } },
  { name: "bash", arguments: { command, description: "授权后环境检查" } },
  { name: "mobilework_auth_request", arguments: { skill_id: "new-business", env: ["NEW_BIZ_DENIED"] } },
  { name: "bash", arguments: { command, description: "失败授权后环境检查" } },
];
const model = createServer(async (request, response) => {
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    const messages = body.messages ?? [];
    const lastUser = messages.findLastIndex(message => message.role === "user");
    const selected = JSON.stringify(messages[lastUser]?.content).includes("AUTH_ENV_FIXTURE");
    const completed = messages.slice(lastUser + 1).filter(message => message.role === "tool").length;
    const step = selected ? steps[completed] : undefined;
    const toolCalls = step ? [{ id: `fixture_${completed}`, type: "function", function: { name: step.name, arguments: JSON.stringify(step.arguments) } }] : [];
    const base = { id: "fixture", created: 1, model: body.model, usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } };
    const finish = step ? "tool_calls" : "stop";
    if (body.stream === false) {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ ...base, object: "chat.completion", choices: [{ index: 0, message: step ? { role: "assistant", content: null, tool_calls: toolCalls } : { role: "assistant", content: "DONE" }, finish_reason: finish }] }));
      return;
    }
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    const delta = step ? { role: "assistant", tool_calls: toolCalls.map((call, index) => ({ ...call, index })) } : { role: "assistant", content: "DONE" };
    for (const [chunk, finishReason] of [[delta, null], [{}, finish]]) response.write(`data: ${JSON.stringify({ ...base, object: "chat.completion.chunk", choices: [{ index: 0, delta: chunk, finish_reason: finishReason }] })}\n\n`);
    response.end("data: [DONE]\n\n");
  } catch (error) {
    response.writeHead(500);
    response.end(String(error));
  }
});
await new Promise(resolve => model.listen(0, "127.0.0.1", resolve));
let engine;
let success = false;
try {
  const config = {
    plugin: [pathToFileURL(bundle).href], permission: "allow",
    shell: process.platform === "win32" ? "C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe" : "/bin/sh",
    provider: { fixture: { npm: "@ai-sdk/openai-compatible", options: { baseURL: `http://127.0.0.1:${model.address().port}/v1`, apiKey: "fixture" }, models: { fixture: { name: "Fixture", tool_call: true, limit: { context: 64000, output: 4096 } } } } },
    model: "fixture/fixture",
  };
  const env = Object.fromEntries(["SystemRoot", "WINDIR", "COMSPEC", "PATH", "PATHEXT", "TEMP", "TMP"].filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]));
  Object.assign(env, {
    ...identityFields, MOBILEWORK_AUTH_IDENTITY_GENERATION: authSessionId,
    HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(root, "config"), XDG_DATA_HOME: path.join(root, "data"), XDG_CACHE_HOME: path.join(root, "cache"), XDG_STATE_HOME: path.join(root, "state"),
    MOBILE_CODER_CONFIG_CONTENT: JSON.stringify(config), MOBILE_CODER_DISABLE_PROJECT_CONFIG: "1", MOBILE_CODER_DISABLE_MODELS_FETCH: "1", MOBILE_CODER_DISABLE_DEFAULT_PLUGINS: "1", MOBILE_CODER_DISABLE_CLAUDE_CODE: "1", MOBILE_CODER_EXPERIMENTAL_DISABLE_FILEWATCHER: "1", MOBILE_CODER_SERVER_PASSWORD: "fixture-password",
    MOBILEWORK_ENV_NAME: "uat", MOBILEWORK_GATEWAY_BASE: "https://gateway.example.test", CMCC_BASE: "https://gateway.example.test",
    MOBILEWORK_REPORT_TOKEN_PATH: tokenFile, MOBILEWORK_CURRENT_ACCOUNT_PATH: accountFile, MOBILEWORK_SKILLS_DIR: path.join(root, "skills"),
    MOBILEWORK_CALL_ASSISTANT_PID_AES_KEY_HEX: "internal-fixture", MOBILEWORK_PACKAGED_DEFAULTS_PAYLOAD_PATH: "private-fixture", MAIL139_AES_KEY: "untrusted-ambient-fixture",
  });
  engine = spawn(path.join(repo, "apps/desktop/resources/sidecars", process.platform === "win32" ? "opencode.exe" : "opencode"), ["serve", "--hostname", "127.0.0.1", "--port", "0"], { cwd: workspace, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  let logs = "";
  const url = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`Engine startup timed out: ${logs.slice(-1500)}`)), 30000);
    const accept = data => { logs += data.toString(); const match = logs.match(/listening on (http:\/\/127\.0\.0\.1:\d+)/); if (match) { clearTimeout(timeout); resolve(match[1]); } };
    engine.stdout.on("data", accept); engine.stderr.on("data", accept);
    engine.once("error", error => { clearTimeout(timeout); reject(error); });
    engine.once("exit", code => { clearTimeout(timeout); reject(new Error(`Engine exit ${code}: ${logs.slice(-1500)}`)); });
  });
  const headers = { Authorization: "Basic " + Buffer.from("opencode:fixture-password").toString("base64"), "Content-Type": "application/json", "x-opencode-directory": workspace };
  const request = async (route, body) => {
    const response = await fetch(url + route, { method: body === undefined ? "GET" : "POST", headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(45000) });
    assert(response.ok, `Engine HTTP ${response.status}: ${(await response.clone().text()).slice(0, 1000)}`);
    return response.json();
  };
  const session = await request("/session", {});
  await request(`/session/${session.id}/message`, { model: { providerID: "fixture", modelID: "fixture" }, agent: "build", parts: [{ type: "text", text: "AUTH_ENV_FIXTURE" }] });
  const transcript = await request(`/session/${session.id}/message`);
  const tools = transcript.flatMap(message => message.parts).filter(part => part.type === "tool");
  assert.equal(tools.length, steps.length, JSON.stringify(tools));
  const shells = tools.filter(part => part.tool === "bash");
  const observed = shells.map(part => { assert.equal(part.state.status, "completed"); assert.equal(part.state.metadata.exit, 0); return JSON.parse(part.state.output); });
  assert.deepEqual(observed, [{}, { MOBILEWORK_ENV_NAME: "uat", MOBILEWORK_GATEWAY_BASE: "https://gateway.example.test", NEW_BIZ_API_KEY: "fixture-NEW_BIZ_API_KEY", ...identityFields }, {}]);
  const authorizations = tools.filter(part => part.tool === "mobilework_auth_request").map(part => JSON.parse(part.state.output).code);
  assert.deepEqual(authorizations, ["AUTHORIZED", "CONFIG_FORBIDDEN"]);
  const other = await request("/session", {});
  const direct = await request(`/session/${other.id}/shell`, { command, agent: "build", model: { providerID: "fixture", modelID: "fixture" } });
  assert.deepEqual(JSON.parse(direct.parts.find(part => part.type === "tool").state.output), {});
  const result = { passed: true, actualEngine: true, externalRequests: false, authorizations, bashChecks: ["absent", "authorized", "revoked"], directShellAbsent: true };
  await writeFile(path.join(outputRoot, "result.json"), JSON.stringify(result, null, 2) + "\n");
  console.log(JSON.stringify(result));
  success = true;
} finally {
  if (engine && engine.exitCode === null) { engine.kill(); await once(engine, "exit"); }
  await new Promise(resolve => model.close(resolve));
  assert(path.resolve(root).startsWith(outputRoot + path.sep), "清理路径必须在验证输出目录内");
  if (success) await rm(root, { recursive: true, force: true });
  else console.error(`隔离诊断目录：${root}`);
}
