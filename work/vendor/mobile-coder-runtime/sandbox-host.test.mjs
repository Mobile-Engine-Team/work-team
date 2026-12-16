import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, readdirSync } from "node:fs";
import net from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

const runtime = resolve(process.env.MC_TEST_RUNTIME_ROOT || dirname(fileURLToPath(import.meta.url)));
const output = resolve(process.env.MC_TEST_OUTPUT || resolve(runtime, "../../outputs/mc-sdk-sandbox-host-tests"));
mkdirSync(output, { recursive: true });
const bun = process.env.MOBILEWORK_BUN_BIN || "bun";
// 期望版本从已安装的引擎包派生，避免升级 SDK 时多处手改（评审 2026-10-14）。
const engineVersion = JSON.parse(readFileSync(join(runtime, "node_modules/@mobile-coder/engine/package.json"), "utf8")).version;
function reachable() {
  return new Promise(resolve => {
    const socket = net.connect(34261, "127.0.0.1");
    socket.setTimeout(1000);
    const finish = value => { socket.destroy(); resolve(value); };
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
    socket.once("timeout", () => finish(false));
  });
}
function launch(name, sandbox, extra = {}, args = [], state = mkdtempSync(join(output, name + "-"))) {
  const env = { ...process.env, MC_SDK_ENGINE_STATE_ROOT: state, MOBILE_WORK_PUB_PROC: "1", MOBILE_CODER_SERVER_USERNAME: "test", MOBILE_CODER_SERVER_PASSWORD: "local-sandbox-host-test", MOBILE_CODER_CONFIG_CONTENT: '{"plugin":[]}', ...extra };
  for (const key of Object.keys(env)) {
    if (key.startsWith("OPENCODE_") || key === "MOBILE_CODER_CONFIG" || key === "MOBILE_CODER_CONFIG_DIR" || key === "MOBILE_CODER_DEV_PROC" || key === "MOBILE_WORK_DEV_PROC" || key === "MOBILE_WORKUAT_DEV_PROC") delete env[key];
  }
  for (const [key, folder] of Object.entries({ XDG_DATA_HOME: "data", XDG_CONFIG_HOME: "config", XDG_CACHE_HOME: "cache", XDG_STATE_HOME: "state" })) env[key] = join(state, folder);
  if (sandbox !== undefined) {
    const folder = join(state, "config/mobile-coder");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "mobile-coder.json"), JSON.stringify({ sandbox: { enabled: sandbox }, plugin: [] }));
  }
  const child = spawn(bun, [join(runtime, "serve.ts"), "--port", "0", ...args], { env, cwd: state, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  let timer;
  const outcome = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error("沙箱宿主测试启动超时")), 30_000);
    child.once("error", reject);
    child.once("exit", code => resolve({ code }));
    for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => {
      log += chunk;
      if (log.includes("Mobile Coder server listening on")) resolve({ identity: JSON.parse(readFileSync(join(state, "identity.json"), "utf8")) });
    });
  }).finally(() => clearTimeout(timer));
  return { child, state, outcome, async close() {
    if (child.exitCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
    writeFileSync(join(state, "process.log"), log);
  }, log: () => log };
}
for (const [name, setting] of [["default-required", undefined], ["explicit-required", true]]) {
  test(`Windows/Linux ${name}：服务缺失时拒绝启动，不公布健康入口`, async t => {
    if (!["win32", "linux"].includes(process.platform) || await reachable()) return t.skip("仅在 Windows/Linux 且真实本机服务不存在时执行；不停止共享服务");
    const run = launch(name, setting);
    try {
      const result = await run.outcome;
      assert.equal(result.identity, undefined);
      assert.notEqual(result.code, 0);
      assert.match(run.log(), /本机沙箱尚未就绪/);
      assert.doesNotMatch(run.log(), /Mobile Coder server listening on/);
    } finally { await run.close(); }
  });
}
test("用户显式关闭：保留关闭语义，并继续严格验证鉴权和 v2 身份", async () => {
  const run = launch("explicit-disabled", false);
  try {
    const result = await run.outcome;
    assert(result.identity, run.log());
    assert.equal(result.identity.version, engineVersion);
    const url = result.identity.url;
    assert.equal((await fetch(url + "global/health")).status, 401);
    const headers = { Authorization: "Basic " + Buffer.from("test:local-sandbox-host-test").toString("base64") };
    const response = await fetch(url + "sandbox/status", { headers });
    assert.equal(response.status, 200);
    const status = await response.json();
    assert.equal(status.enabled, false);
    assert.equal(status.effective, false);
    assert.equal(status.connection.state, "unavailable");
    const approvalDirectory = join(run.state, "data/mobile-coder/log/production/server/sdk/audit");
    const approvalFiles = readdirSync(approvalDirectory).filter(name => name.startsWith("approval--"));
    assert.ok(approvalFiles.length > 0, "主 SDK 进程必须初始化审批日志，而不只初始化 Worker 日志");
    const approvalRecords = approvalFiles.flatMap(name => readFileSync(join(approvalDirectory, name), "utf8").trim().split(/\r?\n/).map(line => JSON.parse(line)));
    assert.ok(approvalRecords.some(record => record.message === "approval logging initialized" && record.pid === result.identity.pid));
    writeFileSync(join(run.state, "status.json"), JSON.stringify(status, null, 2));
    // 审计历史端点（SDK 0.1.2 起由引擎提供）：沙箱未接入也可读，未鉴权请求被拒，空历史按空列表返回。
    assert.equal((await fetch(url + "global/sandbox/audit/records")).status, 401);
    const audit = await fetch(url + "global/sandbox/audit/records?limit=20", { headers }).then(response => response.json());
    assert.deepEqual(audit.items, []);
    assert.equal(audit.matched, 0);
    assert.deepEqual(audit.summary, { total: 0, allowed: 0, blocked: 0, pending: 0, unconfirmed: 0 });
    assert.equal(audit.incomplete, false);
    const permissionHeaders = { ...headers, "Content-Type": "application/json" };
    const ask = { permission: "bash", pattern: "*", action: "ask" };
    const allow = { ...ask, action: "allow" };
    const created = await fetch(url + "session", { method: "POST", headers: permissionHeaders, body: JSON.stringify({ title: "权限规则更新回归", permission: [ask] }) });
    assert.equal(created.status, 200);
    const session = await created.json();
    const sessionUrl = url + `session/${session.id}`;
    for (const [rule, expected] of [[allow, [ask, allow]], [ask, [ask, allow, ask]]]) {
      const updated = await fetch(sessionUrl, { method: "PATCH", headers: permissionHeaders, body: JSON.stringify({ permission: [rule] }) });
      assert.equal(updated.status, 200, "新版引擎必须支持原有规则更新接口");
      assert.deepEqual((await updated.json()).permission, expected);
      assert.deepEqual((await fetch(sessionUrl, { headers }).then(response => response.json())).permission, expected);
    }
    const invalid = await fetch(sessionUrl, { method: "PATCH", headers: permissionHeaders, body: JSON.stringify({ title: "不能部分写入", permission: [{ ...ask, action: "invalid" }] }) });
    assert.equal(invalid.status, 400);
    assert.equal((await fetch(sessionUrl, { headers }).then(response => response.json())).title, session.title);
    assert.equal((await fetch(sessionUrl, { method: "DELETE", headers })).status, 200);
    const save = await fetch(url + "sandbox/enabled", { method: "PUT", headers: { ...headers, "Content-Type": "application/json" }, body: '{"enabled":true}' });
    assert.equal(save.status, 200);
    const saved = await save.json();
    assert.deepEqual(saved, { saved: true, effective: false, restartRequired: true });
    const after = await fetch(url + "sandbox/status", { headers }).then(response => response.json());
    assert.equal(after.enabled, true);
    assert.equal(after.effective, false);
    writeFileSync(join(run.state, "saved-setting.json"), JSON.stringify({ saved, after }, null, 2));
  } finally { await run.close(); }
});

test("日志路径不可写时拒绝公布健康入口，不能静默丢失审批日志", async () => {
  const fixture = mkdtempSync(join(output, "unwritable-"));
  const blocked = join(fixture, "logs-file");
  writeFileSync(blocked, "这里是文件，不能作为日志目录");
  const run = launch("unwritable-log", false, { MAF_LOG_DIR: blocked });
  try {
    const result = await run.outcome;
    assert.equal(result.identity, undefined);
    assert.notEqual(result.code, 0);
    assert.match(run.log(), /无法写入沙箱审批日志/);
    assert.doesNotMatch(run.log(), /Mobile Coder server listening on/);
  } finally { await run.close(); }
});

test("宿主运行目录改走官方启动参数：引擎冻结清单，Worker 不再依赖预载", { timeout: 45000 }, async () => {
  const fixture = mkdtempSync(join(output, "runtime-dirs-"));
  const marker = join(fixture, "worker-paths.json");
  const logs = join(fixture, "logs");
  const reporting = join(fixture, "plugin-reporting");
  const workspace = join(fixture, "workspace");
  const plugin = join(fixture, "paths-plugin.mjs");
  writeFileSync(plugin, `
    import { SandboxPaths } from ${JSON.stringify(pathToFileURL(join(runtime, "node_modules/@mobile-coder/engine/src/sandbox/paths.ts")).href)};
    export default async ({ directory }) => {
      if (process.env.MOBILE_CODER_SESSION_WORKER === "1") {
        const roots = await SandboxPaths.collect({ directory });
        await Bun.write(${JSON.stringify(marker)}, JSON.stringify({ roots, argv: process.execArgv, pub: process.env.MOBILE_WORK_PUB_PROC, enterprise: process.env.MOBILE_WORK_DEV_PROC, coder: process.env.MOBILE_CODER_DEV_PROC }));
      }
      return {};
    };
  `);
  const run = launch("worker-runtime-dirs", false, { MAF_LOG_DIR: logs,
    MOBILE_CODER_CONFIG_CONTENT: JSON.stringify({ plugin: [pathToFileURL(plugin).href] }) },
    ["--sandbox-runtime-dir", reporting, "--sandbox-workspace-dir", workspace]);
  try {
    const result = await run.outcome;
    assert(result.identity, run.log());
    // 身份端点回报引擎实际冻结的宿主运行目录，宿主不必回读引擎日志确认声明生效。
    assert.deepEqual(result.identity.sandboxRuntimeDirs, [reporting]);
    assert.deepEqual(result.identity.sandboxWorkspaceDirs, [workspace]);
    const headers = { Authorization: "Basic " + Buffer.from("test:local-sandbox-host-test").toString("base64"), "Content-Type": "application/json" };
    const sessionResponse = await fetch(result.identity.url + "session", { method: "POST", headers, body: '{}' });
    assert.equal(sessionResponse.status, 200);
    const session = await sessionResponse.json();
    const prompt = await fetch(result.identity.url + `session/${session.id}/prompt_async`, { method: "POST", headers,
      body: JSON.stringify({ parts: [{ type: "text", text: "仅验证 Worker 目录继承" }], model: { providerID: "fixture-unconfigured", modelID: "fixture" } }) });
    assert.equal(prompt.status, 204);
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      try {
        const actual = JSON.parse(readFileSync(marker, "utf8"));
        // Worker 侧只收集引擎自己的目录；宿主目录由主进程按冻结清单并入提交给沙箱的 workDirs。
        assert.ok(actual.roots.includes(logs));
        assert.equal(actual.pub, "1");
        assert.equal(actual.enterprise, undefined);
        assert.equal(actual.coder, undefined);
        assert.ok(!actual.argv.includes(join(runtime, "sandbox-runtime-paths.mjs")));
        return;
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error("真实 Worker 没有返回目录继承证据");
  } finally { await run.close(); }
});


test("入口拒绝缺失 Work 身份，不能误连 Coder 沙箱", async t => {
  if (!["win32", "linux"].includes(process.platform)) return t.skip("仅 Windows/Linux 需要本机沙箱身份");
  const run = launch("missing-work-identity", false, { MOBILE_WORK_PUB_PROC: "0" });
  try {
    const result = await run.outcome;
    assert.equal(result.identity, undefined);
    assert.notEqual(result.code, 0);
    assert.match(run.log(), /创建引擎子进程前设置 MOBILE_WORK_PUB_PROC=1/);
    assert.doesNotMatch(run.log(), /Mobile Coder server listening on/);
  } finally { await run.close(); }
});

  test("身份冲突：不公布健康入口、不误连其他环境", async t => {
    if (!["win32", "linux"].includes(process.platform)) return t.skip("仅 Windows/Linux 使用原生沙箱身份");
    const run = launch("work-identity-conflict", false, { MOBILE_WORK_PUB_PROC: "1", MOBILE_WORKUAT_PUB_PROC: "1" });
    try {
      const result = await run.outcome;
      assert.equal(result.identity, undefined);
      assert.notEqual(result.code, 0);
      assert.match(run.log(), /只能启用其中一个/);
      assert.doesNotMatch(run.log(), /Mobile Coder server listening on/);
    } finally { await run.close(); }
  });


for (const environment of ['prod', 'uat']) {
test(`${environment} 新 Coder 创建的任务在重启后仍能按原目录列出`, { timeout: 45000 }, async () => {
  const identity = environment === 'prod'
    ? { MOBILE_WORK_PUB_PROC: '1', MOBILE_WORKUAT_PUB_PROC: '0' }
    : { MOBILE_WORK_PUB_PROC: '0', MOBILE_WORKUAT_PUB_PROC: '1' };
  let run = launch("session-history", false, identity);
  const state = run.state;
  const workspace = join(state, "workspace");
  mkdirSync(workspace);
  const headers = { Authorization: "Basic " + Buffer.from("test:local-sandbox-host-test").toString("base64"), "Content-Type": "application/json", "x-mobile-coder-directory": workspace };
  try {
    const first = await run.outcome;
    assert(first.identity, run.log());
    const created = await fetch(first.identity.url + "session", { method: "POST", headers, body: JSON.stringify({ title: "重启后历史任务" }) });
    assert.equal(created.status, 200);
    const session = await created.json();
    assert.ok(session.id);
    const query = "session?directory=" + encodeURIComponent(workspace);
    const before = await fetch(first.identity.url + query, { headers }).then(response => response.json());
    assert.ok(before.some(item => item.id === session.id));
    await run.close();
    run = launch("session-history-restart", false, identity, [], state);
    const restarted = await run.outcome;
    assert(restarted.identity, run.log());
    const after = await fetch(restarted.identity.url + query, { headers }).then(response => response.json());
    assert.ok(after.some(item => item.id === session.id), "SDK 重启后丢失已创建任务");
  } finally { await run.close(); }
});
}
