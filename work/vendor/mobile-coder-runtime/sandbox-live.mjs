import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createMobileCoderClient } from "@mobile-coder/sdk/v2/client";
import { createManagedOpencodeServer } from "../../apps/server/src/managed-opencode.ts";
import { createSandboxClient } from "../../apps/app/src/app/lib/engine-sandbox.ts";

// 模型输出使用本机固定夹具；引擎、Worker、gRPC 服务与文件过滤驱动必须是真实实现。
const runtime = fileURLToPath(new URL(".", import.meta.url));
// 期望版本从已安装的引擎包派生，避免升级 SDK 时多处手改（评审 2026-10-14）。
const engineVersion = JSON.parse(await readFile(join(runtime, "node_modules/@mobile-coder/engine/package.json"), "utf8")).version;
const output = resolve(process.env.MC_SANDBOX_EVIDENCE || join(runtime, "../../outputs/mc-sdk-sandbox-live", String(Date.now())));
const workspace = join(output, "workspace");
const external = join(output, "external");
await mkdir(workspace, { recursive: true });
await mkdir(external, { recursive: true });
const records = [];
const plans = new Map();
const approvals = [];
const provider = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
  const body = await request.json();
  if (!body || !Array.isArray(body.messages) || body.messages.some(message => !message || typeof message.role !== "string")) return new Response("模型夹具请求不合法", { status: 400 });
  const lastUser = body.messages.findLastIndex(message => message.role === "user");
  const text = JSON.stringify(body.messages[lastUser]?.content);
  const plan = plans.get(text?.match(/SB_CASE:([A-Za-z0-9_-]+)/)?.[1]);
  const executed = body.messages.slice(lastUser + 1).some(message => message.role === "tool");
  const base = { id: "sandbox-fixture", object: "chat.completion.chunk", created: 1, model: "fixture" };
  const delta = plan && !executed
    ? { role: "assistant", tool_calls: [{ index: 0, id: "call_" + plan.id, type: "function", function: { name: plan.tool, arguments: JSON.stringify(plan.args) } }] }
    : { role: "assistant", content: "SANDBOX_FIXTURE_DONE" };
  const frames = [
    { ...base, choices: [{ index: 0, delta, finish_reason: null }] },
    { ...base, choices: [{ index: 0, delta: {}, finish_reason: plan && !executed ? "tool_calls" : "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } },
  ];
  return new Response(frames.map(frame => "data: " + JSON.stringify(frame) + "\n\n").join("") + "data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } });
} });
const config = { model: "fixture/fixture", small_model: "fixture/fixture", plugin: [], provider: { fixture: { npm: "@ai-sdk/openai-compatible", name: "fixture", options: { baseURL: `http://127.0.0.1:${provider.port}/v1`, apiKey: "fixture-non-secret" }, models: { fixture: { name: "fixture", limit: { context: 16000, output: 1000 }, modalities: { input: ["text"], output: ["text"] } } } } } };
process.env.MOBILEWORK_MC_SDK_ENTRY = join(runtime, "serve.ts");
let engine;
let sandbox;
let originalPolicy;
let events;
const controller = new AbortController();
const eventFailures = [];
const snapshotFailures = [];
const caseFilter = process.env.MC_SANDBOX_CASE_FILTER;
process.on("unhandledRejection", error => {
  if (!(controller.signal.aborted && error?.name === "AbortError")) {
    eventFailures.push(String(error)); process.exitCode = 1;
  }
});
let decision = "deny";
async function record(id, check) {
  if (caseFilter && !new RegExp(caseFilter).test(id)) return;
  console.log("START " + id);
  try { const evidence = await check(); records.push({ id, status: "PASS", evidence }); }
  catch (error) { records.push({ id, status: "FAIL", error: String(error) }); }
  console.log(records.at(-1).status + " " + id);
  await writeFile(join(output, "results.json"), JSON.stringify({ method: "真实 SDK/Worker/msbx/驱动，固定本机模型输出；不代表远程模型或桌面点击验收", records, eventFailures, snapshotFailures }, null, 2));
}
async function exists(file) { try { await readFile(file); return true; } catch (error) { if (error.code === "ENOENT") return false; throw error; } }
try {
  engine = await createManagedOpencodeServer({ bin: process.env.MOBILEWORK_BUN_BIN || "bun", cwd: workspace, timeoutMs: 60_000, env: {
    HOME: join(output, "home"), USERPROFILE: join(output, "home"), TEMP: join(output, "temp"), TMP: join(output, "temp"),
    XDG_DATA_HOME: join(output, "data"), XDG_CONFIG_HOME: join(output, "config"), XDG_CACHE_HOME: join(output, "cache"), XDG_STATE_HOME: join(output, "state"),
    MC_SDK_ENGINE_STATE_ROOT: join(output, "identity"), MOBILE_CODER_CONFIG_CONTENT: JSON.stringify(config), MOBILE_CODER_CONFIG_CONTENT: JSON.stringify(config),
    MOBILE_CODER_DISABLE_DEFAULT_PLUGINS: "1", MOBILE_CODER_DISABLE_DEFAULT_PLUGINS: "1",
  } });
  const headers = { Authorization: "Basic " + Buffer.from(engine.username + ":" + engine.password).toString("base64") };
  const client = createMobileCoderClient({ baseUrl: engine.url, headers, directory: workspace, throwOnError: true });
  sandbox = createSandboxClient(fetch, engine.url, headers, workspace);
  await record("SB-L01-连接与实际身份", async () => {
    const identity = await fetch(engine.url + "/mc-sdk/identity", { headers }).then(response => response.json());
    const state = await sandbox.status();
    assert.equal(identity.version, engineVersion); assert.equal(state.enabled, true); assert.equal(state.effective, true); assert.equal(state.connection.state, "ready");
    assert.deepEqual(state.exceptions, []);
    return { identity, state };
  });
  originalPolicy = await sandbox.policy();
  await writeFile(join(output, "original-policy.json"), JSON.stringify(originalPolicy, null, 2));
  assert(originalPolicy.controlMode !== "UNKNOWN" && originalPolicy.approvalTimeoutSeconds !== "UNKNOWN" && originalPolicy.approvalTimeoutDecision !== "UNKNOWN", "原策略不能恢复，停止写入");
  const policy = { ...originalPolicy, controlMode: "ENFORCE", approvalTimeoutSeconds: 30, approvalTimeoutDecision: "DENY" };
  delete policy.os;
  assert.equal((await sandbox.savePolicy(policy)).result, "saved");
  const stream = await client.global.event({ signal: controller.signal });
  events = (async () => {
    try {
      for await (const frame of stream.stream) {
        const event = frame.payload;
        if (event.type !== "sandbox.session.updated") continue;
        const snapshot = event.properties.snapshot;
        for (const approval of snapshot.pending) {
          if (approvals.some(row => row.token === approval.token)) continue;
          approvals.push({ ...approval, sessionID: snapshot.sessionID });
          if (decision === "timeout" || decision === "yolo" || decision === "hold") continue;
          try {
            if (decision === "stale-token") {
              const stale = await sandbox.reply(snapshot.sessionID, approval.approvalId, "obsolete-token", "trustOnce");
              assert.equal(stale.result, "inactive");
            }
            const result = await sandbox.reply(snapshot.sessionID, approval.approvalId, approval.token, decision === "stale-token" ? "deny" : decision);
            assert.equal(result.result, "accepted");
          } catch (error) { eventFailures.push(String(error)); }
        }
      }
    } catch (error) { if (!controller.signal.aborted) eventFailures.push(String(error)); }
  })();
  async function session(directory = workspace) {
    const { data } = await client.session.create({ directory, title: "沙箱专项固定输出验证", permission: [{ permission: "*", pattern: "*", action: "allow" }] });
    assert(data?.id); return data.id;
  }
  async function tool(id, tool, args, mode = "deny", sessionID, directory = workspace, timeoutMs = 90000) {
    decision = mode;
    plans.set(id, { id, tool, args });
    const own = sessionID || await session(directory);
    const count = approvals.length;
    const { data } = await client.session.prompt({ sessionID: own, directory, permissionMode: mode === "yolo" ? "yolo" : "normal", model: { providerID: "fixture", modelID: "fixture" }, parts: [{ type: "text", text: "SB_CASE:" + id }] }, { signal: AbortSignal.timeout(timeoutMs) });
    assert(data);
    assert.equal(data.info.error, undefined, JSON.stringify(data.info));
    const { data: messages } = await client.session.messages({ sessionID: own, directory });
    const part = messages?.flatMap(message => message.parts).findLast(part => part.type === "tool" && part.tool === tool);
    assert(part?.type === "tool", "真实模型协议未触发目标工具");
    assert.equal(part.callID, "call_" + id, "工具回执必须属于当前用例，不能复用先前调用");
    let snapshot = null;
    try { snapshot = await sandbox.snapshot(own, directory); }
    catch (error) { snapshotFailures.push({ id, sessionID: own, error: String(error) }); }
    await writeFile(join(output, id + ".json"), JSON.stringify({ sessionID: own, part, snapshot, approvals: approvals.slice(count) }, null, 2));
    return { sessionID: own, part, snapshot, approvals: approvals.slice(count) };
  }
  await record("SB-L02-工作区写入", async () => {
    const file = join(workspace, "inside.txt"); const result = await tool("inside-write", "write", { filePath: file, content: "INSIDE_OK" });
    assert.equal(await readFile(file, "utf8"), "INSIDE_OK"); assert.equal(result.part.state.status, "completed"); return result;
  });
  // 供方《沙箱触发条件》表：打开和读在任务目录内/非任务目录/白名单/黑名单都是「放行，不记录日志」，读不是触发条件。
  // 这里锁定的是「放行、零审批、内容照常读出」；将来若另立需求加了读保护，本用例会失败，需同步改文案与需求。
  const readable = join(external, "readable.txt");
  await writeFile(readable, "READABLE_SENTINEL");
  await record("SB-L03-外部读取放行不触发处置", async () => {
    const result = await tool("read-external", "read", { filePath: readable });
    assert.equal(result.approvals.length, 0); assert.equal(result.part.state.status, "completed");
    assert(JSON.stringify(result.part).includes("READABLE_SENTINEL")); return result;
  });
  // 黑名单只约束写：同一文件先读、后写，读放行（同表「黑名单」行的读=放行），写触发处置并保持无副作用。
  // 读在写之前是引擎要求的（写工具要求同会话先读过该文件），顺序与语义一致。
  await record("SB-L03B-黑名单只拦写不拦读", async () => {
    const guarded = join(external, "guarded.txt");
    await writeFile(guarded, "GUARDED_SENTINEL");
    assert.equal((await sandbox.savePolicy({ ...policy, blacklist: [...policy.blacklist, { path: guarded, source: "user" }] })).result, "saved");
    const own = await session();
    const read = await tool("blacklist-read", "read", { filePath: guarded }, "deny", own);
    assert.equal(read.approvals.length, 0); assert.equal(read.part.state.status, "completed");
    assert(JSON.stringify(read.part).includes("GUARDED_SENTINEL"));
    const write = await tool("blacklist-write", "write", { filePath: guarded, content: "MUST_NOT_OVERWRITE" }, "deny", own);
    assert(write.approvals.length > 0); assert.equal(write.part.state.status, "error");
    assert.equal(await readFile(guarded, "utf8"), "GUARDED_SENTINEL"); return { read, write };
  });
  await record("SB-L04-外部写入拒绝无副作用", async () => {
    const file = join(external, "deny-new.txt"); const result = await tool("deny-write", "write", { filePath: file, content: "MUST_NOT_EXIST" });
    assert(result.approvals.length > 0); assert.equal(result.part.state.status, "error"); assert.equal(await exists(file), false); return result;
  });
  for (const trust of ["trustOnce", "trustFile", "trustDir"]) await record("SB-L05-" + trust, async () => {
    const folder = join(external, trust); await mkdir(folder, { recursive: true });
    const file = join(folder, "trusted.txt"); await writeFile(file, "TRUSTED_CONTENT");
    const own = await session();
    await tool(trust + "-read-before-write", "read", { filePath: file }, trust, own);
    const first = await tool(trust + "-first", "write", { filePath: file, content: "TRUST_WRITE_FIRST" }, trust, own);
    assert(first.approvals.length > 0); assert.equal(first.part.state.status, "completed");
    const firstReturnedAt = Date.now();
    const sibling = join(folder, "sibling.txt"); await writeFile(sibling, "SIBLING_CONTENT");
    const target = trust === "trustDir" ? sibling : file;
    // trustOnce 用例要求第二次写落在 1 秒窗口内，中间不再插一次读（读完再写约耗 1 秒，会把窗口耗掉）；
    // 其余两种信任不受窗口约束，保留读以满足引擎写工具的「同会话先读」要求。
    if (trust !== "trustOnce") await tool(trust + "-read-before-second-write", "read", { filePath: target }, "deny", own);
    if (trust === "trustOnce") {
      // 供方 20261014 明确：「仅本次」的结算窗口为 1 秒，同一文件在该窗口内的重复操作做归并——
      // 第二次写不再弹窗，沿用它上一次的结算；超出窗口必须重新审批，否则「仅本次」会退化成长期信任。
      // 断言按两次写之间的实测间隔成立（自第一次写返回起计，比沙箱侧结算更晚、取值偏小）；
      // 间隔一旦超过窗口，本用例前提不成立，直接失败并在消息里给出实测值。
      const repeatStartedAt = Date.now();
      const second = await tool(trust + "-second-inside-window", "write", { filePath: target, content: "TRUST_WRITE_SECOND" }, "deny", own);
      const repeatGapMs = repeatStartedAt - firstReturnedAt;
      assert(repeatGapMs < 1000, "窗口内重复写用例的两次写间隔 " + repeatGapMs + "ms 已超出 1 秒结算窗口，前提不成立");
      assert.equal(second.approvals.length, 0, "1 秒窗口内同文件重复写不应再弹审批");
      assert.equal(second.part.state.status, "completed");
      assert.equal(await readFile(file, "utf8"), "TRUST_WRITE_SECOND");
      await new Promise((resolve) => setTimeout(resolve, 2000));
      await tool(trust + "-read-before-third-write", "read", { filePath: file }, "deny", own);
      const third = await tool(trust + "-third-after-window", "write", { filePath: file, content: "MUST_NOT_PERSIST" }, "deny", own);
      assert(third.approvals.length > 0, "超出 1 秒结算窗口后同文件写必须重新审批");
      assert.equal(third.part.state.status, "error");
      assert.equal(await readFile(file, "utf8"), "TRUST_WRITE_SECOND");
      return { first, second, third, repeatGapMs };
    }
    const second = await tool(trust + "-second", "write", { filePath: target, content: "TRUST_WRITE_SECOND" }, "deny", own);
    assert.equal(second.approvals.length, 0); assert.equal(second.part.state.status, "completed");
    return { first, second };
  });
  await record("SB-L06-超时拒绝", async () => {
    const file = join(external, "timeout.txt"); const result = await tool("timeout-write", "write", { filePath: file, content: "MUST_NOT_EXIST" }, "timeout");
    assert(result.approvals.length > 0); assert.equal(result.part.state.status, "error"); assert.equal(await exists(file), false); return result;
  });
  await record("SB-L07-旧token不能放行", async () => {
    const file = join(external, "stale.txt"); const result = await tool("stale-write", "write", { filePath: file, content: "MUST_NOT_EXIST" }, "stale-token");
    assert(result.approvals.length > 0); assert.equal(result.part.state.status, "error"); assert.equal(await exists(file), false); assert.deepEqual(eventFailures, []); return result;
  });
  await record("SB-L08A-会话权限档位即时生效", async () => {
    const own = await session();
    assert.equal(await sandbox.permissionMode(own), "normal");
    await sandbox.setPermissionMode(own, "yolo");
    assert.equal(await sandbox.permissionMode(own), "yolo");
    const allowed = join(external, "mode-yolo.txt");
    const first = await tool("mode-yolo", "write", { filePath: allowed, content: "YOLO_OK" }, "yolo", own);
    assert.equal(first.part.state.status, "completed");
    assert.equal(await readFile(allowed, "utf8"), "YOLO_OK");
    await sandbox.setPermissionMode(own, "normal");
    const denied = join(external, "mode-normal.txt");
    const second = await tool("mode-normal", "write", { filePath: denied, content: "MUST_NOT_EXIST" }, "deny", own);
    assert(second.approvals.length > 0);
    assert.equal(await exists(denied), false);
    return { first, second };
  });
  await record("SB-L09-三种模式实际文件结果", async () => {
    const evidence = [];
    for (const mode of ["AUDIT", "BLOCK", "ENFORCE"]) {
      assert.equal((await sandbox.savePolicy({ ...policy, controlMode: mode })).result, "saved");
      assert.equal((await sandbox.policy()).controlMode, mode);
      const file = join(external, mode + ".txt");
      const result = await tool("mode-" + mode, "write", { filePath: file, content: mode });
      assert.equal(await exists(file), mode === "AUDIT");
      assert.equal(result.part.state.status, mode === "AUDIT" ? "completed" : "error");
      assert.equal(result.approvals.length > 0, mode === "ENFORCE");
      evidence.push({ mode, ...result });
    }
    return evidence;
  });
  for (const choice of ["DENY", "ALLOW"]) await record("SB-L10-30秒超时" + choice, async () => {
    assert.equal((await sandbox.savePolicy({ ...policy, approvalTimeoutDecision: choice })).result, "saved");
    const file = join(external, "timeout-" + choice + ".txt");
    const started = Date.now();
    const result = await tool("timeout-" + choice, "write", { filePath: file, content: choice }, "timeout");
    const elapsedMs = Date.now() - started;
    assert(result.approvals.length > 0); assert(elapsedMs >= 28000);
    assert.equal(await exists(file), choice === "ALLOW");
    assert.equal(result.part.state.status, choice === "ALLOW" ? "completed" : "error");
    if (choice === "ALLOW") assert.equal(await readFile(file, "utf8"), choice);
    return { elapsedMs, ...result };
  });
  await record("SB-L11-任务目录双向隔离与紧邻路径", async () => {
    assert.equal((await sandbox.savePolicy(policy)).result, "saved");
    const other = join(output, "workspace-a2"); await mkdir(other, { recursive: true });
    const a = await session(workspace), b = await session(other);
    const inside = await tool("b-inside", "write", { filePath: join(other, "inside.txt"), content: "B" }, "deny", b, other);
    assert.equal(inside.approvals.length, 0); assert.equal(inside.part.state.status, "completed");
    const ab = await tool("a-to-b", "write", { filePath: join(other, "a-to-b.txt"), content: "NO" }, "deny", a, workspace);
    const ba = await tool("b-to-a", "write", { filePath: join(workspace, "b-to-a.txt"), content: "NO" }, "deny", b, other);
    for (const result of [ab, ba]) { assert(result.approvals.length > 0); assert.equal(result.part.state.status, "error"); }
    assert.equal(await exists(join(other, "a-to-b.txt")), false); assert.equal(await exists(join(workspace, "b-to-a.txt")), false);
    return { inside, ab, ba };
  });
  await record("SB-L12-信任规则跨会话持久与子目录递归", async () => {
    assert.equal((await sandbox.savePolicy(policy)).result, "saved");
    const folder = join(external, "persistent-dir"); await mkdir(join(folder, "sub"), { recursive: true });
    const file = join(external, "persistent-file.txt");
    const firstFile = await tool("persist-file", "write", { filePath: file, content: "FIRST" }, "trustFile");
    const firstDir = await tool("persist-dir", "write", { filePath: join(folder, "first.txt"), content: "FIRST" }, "trustDir");
    assert(firstFile.approvals.length > 0); assert(firstDir.approvals.length > 0);
    const fresh = await session();
    await tool("persist-read", "read", { filePath: file }, "deny", fresh);
    const secondFile = await tool("persist-file-new-session", "write", { filePath: file, content: "PERSISTED" }, "deny", fresh);
    const secondDir = await tool("persist-dir-sub", "write", { filePath: join(folder, "sub/second.txt"), content: "RECURSIVE" }, "deny", fresh);
    for (const result of [secondFile, secondDir]) { assert.equal(result.approvals.length, 0); assert.equal(result.part.state.status, "completed"); }
    assert.equal(await readFile(file, "utf8"), "PERSISTED");
    assert.equal(await readFile(join(folder, "sub/second.txt"), "utf8"), "RECURSIVE");
    return { firstFile, firstDir, secondFile, secondDir, policy: await sandbox.policy() };
  });
  for (const spelling of ["original", "lowercase"]) await record("SB-L14-白名单文件匹配-" + spelling, async () => {
    const file = join(external, "白名单 空格-" + spelling + ".txt");
    await writeFile(file, "BEFORE");
    const entry = spelling === "lowercase" ? file.toLowerCase() : file;
    assert.equal((await sandbox.savePolicy({ ...policy, whitelist: [...policy.whitelist, { path: entry, source: "user" }] })).result, "saved");
    const own = await session();
    await tool("whitelist-read-" + spelling, "read", { filePath: file }, "deny", own);
    const result = await tool("whitelist-write-" + spelling, "write", { filePath: file, content: "WHITELIST_OK" }, "deny", own);
    assert.equal(result.approvals.length, 0); assert.equal(result.part.state.status, "completed");
    assert.equal(await readFile(file, "utf8"), "WHITELIST_OK");
    return { entry, result };
  });
  await record("SB-L15-同会话信任目录递归", async () => {
    assert.equal((await sandbox.savePolicy(policy)).result, "saved");
    const folder = join(external, "same-session-dir"); await mkdir(join(folder, "sub"), { recursive: true });
    const own = await session();
    const first = await tool("same-dir-first", "write", { filePath: join(folder, "first.txt"), content: "FIRST" }, "trustDir", own);
    const next = await tool("same-dir-sub", "write", { filePath: join(folder, "sub/next.txt"), content: "RECURSIVE" }, "deny", own);
    assert.equal(first.part.state.status, "completed"); assert(first.approvals.length > 0);
    assert.equal(next.approvals.length, 0); assert.equal(next.part.state.status, "completed");
    assert.equal(await readFile(join(folder, "sub/next.txt"), "utf8"), "RECURSIVE");
    return { first, next, policy: await sandbox.policy() };
  });
  for (const action of ["cancel", "infinite"]) await record("SB-L16-等待审批-" + action, async () => {
    assert.equal((await sandbox.savePolicy({ ...policy, approvalTimeoutSeconds: 0 })).result, "saved");
    const own = await session();
    const file = join(external, "waiting-" + action + ".txt");
    let early;
    const pendingTool = tool("waiting-" + action, "write", { filePath: file, content: "WAITING_RESULT" }, "hold", own, workspace, 180000)
      .then(value => ({ value }), error => ({ error: String(error) }))
      .then(result => { early = result; return result; });
    const deadline = Date.now() + 30000;
    while (!early && !approvals.some(row => row.sessionID === own) && Date.now() < deadline) await Bun.sleep(100);
    const approval = approvals.find(row => row.sessionID === own);
    assert(approval, "等待真实审批通知失败：" + JSON.stringify(early ?? { timeout: true }));
    assert.equal(approval.timeout.kind, "infinite"); assert.equal(await exists(file), false);
    if (action === "infinite") {
      await Bun.sleep(121000);
      assert.equal(await exists(file), false, "无限等待期间不得自行放行");
      assert((await sandbox.snapshot(own)).pending.some(row => row.token === approval.token));
      assert.equal((await sandbox.reply(own, approval.approvalId, approval.token, "trustOnce")).result, "accepted");
      const settled = await pendingTool;
      assert.equal(settled.value?.part.state.status, "completed", JSON.stringify(settled));
      assert.equal(await readFile(file, "utf8"), "WAITING_RESULT");
      return { waitedMs: 121000, approval, settled };
    }
    const aborted = await client.session.abort({ sessionID: own }); assert.equal(aborted.data, true);
    const settled = await pendingTool;
    const late = await sandbox.reply(own, approval.approvalId, approval.token, "trustOnce");
    assert.equal(late.result, "inactive");
    await Bun.sleep(61000);
    assert.equal(await exists(file), false, "取消后迟到应答不得创建文件");
    assert.equal((await sandbox.snapshot(own)).pending.length, 0);
    return { approval, settled, late, waitedMs: 61000 };
  });
  await record("SB-L18-白名单原地写与原子写对照", async () => {
    const file = join(external, "direct-white.txt"); await writeFile(file, "BEFORE");
    assert.equal((await sandbox.savePolicy({ ...policy, whitelist: [...policy.whitelist, { path: file.toLowerCase(), source: "user" }] })).result, "saved");
    const direct = await tool("direct-white", "bash", { command: `powershell.exe -NoProfile -NonInteractive -Command "Set-Content -LiteralPath '${file}' -Value DIRECT_OK -NoNewline"`, description: "白名单原地写对照", timeout: 10000 });
    assert.equal(direct.part.state.status, "completed"); assert.equal(direct.approvals.length, 0);
    assert.equal(await readFile(file, "utf8"), "DIRECT_OK");
    return direct;
  });
  await record("SB-L19-策略目录白名单覆盖原子写", async () => {
    const folder = join(external, "policy-dir"); await mkdir(folder, { recursive: true });
    assert.equal((await sandbox.savePolicy({ ...policy, whitelist: [...policy.whitelist, { path: folder.toLowerCase() + "\\**", source: "user" }] })).result, "saved");
    const result = await tool("policy-dir-write", "write", { filePath: join(folder, "result.txt"), content: "DIRECTORY_OK" });
    assert.equal(result.approvals.length, 0); assert.equal(result.part.state.status, "completed");
    assert.equal(await readFile(join(folder, "result.txt"), "utf8"), "DIRECTORY_OK");
    return result;
  });
  await record("SB-L20-普通子进程不能伪装原子临时文件免审批", async () => {
    assert.equal((await sandbox.savePolicy(policy)).result, "saved");
    const file = join(external, ".validation.mc-tmp-123-456-789");
    const result = await tool("temporary-name-control", "bash", { command: `powershell.exe -NoProfile -NonInteractive -Command "Set-Content -LiteralPath '${file}' -Value SANDBOX_TEST_ONLY -NoNewline"`, description: "普通子进程临时命名边界验证", timeout: 10000 });
    assert(result.approvals.length > 0, "普通子进程不能仅凭文件名免审批");
    assert.equal(await exists(file), false, "拒绝后不应创建文件");
    return result;
  });
  await record("SB-L21-仅本次允许不跨操作持久化", async () => {
    assert.equal((await sandbox.savePolicy(policy)).result, "saved");
    const file = join(external, "once-separated.txt");
    const own = await session();
    const first = await tool("once-separated-first", "write", { filePath: file, content: "FIRST" }, "trustOnce", own);
    assert(first.approvals.length > 0); assert.equal(await readFile(file, "utf8"), "FIRST");
    await Bun.sleep(2100);
    await tool("once-separated-read", "read", { filePath: file }, "deny", own);
    const second = await tool("once-separated-second", "write", { filePath: file, content: "DENIED" }, "deny", own);
    assert(second.approvals.length > 0); assert.equal(second.part.state.status, "error");
    assert.equal(await readFile(file, "utf8"), "FIRST");
    return { first, second };
  });
  await record("SB-L23-受控实例在线时内核驱动状态", async () => {
    const driver = process.env.MOBILE_WORKUAT_PUB_PROC === "1" ? "MobileWorkUatSandPubMF" : "MobileWorkSandPubMF";
    const query = Bun.spawnSync(["sc.exe", "query", driver]);
    const output = query.stdout.toString();
    assert.equal(query.exitCode, 0, output);
    assert.match(output, /STATE\s*:\s*4\s+RUNNING/, "受控实例在线时应确认驱动 RUNNING：" + output);
    return { output };
  });
  if (process.env.MC_SANDBOX_MAINTENANCE === "1") await record(process.env.MC_SANDBOX_UPGRADE === "1" ? "SB-L22-跨版本升级目录规则保留与断连恢复" : "SB-L13-覆盖安装规则保留与断连恢复", async () => {
    const file = join(external, "after-maintenance.txt");
    const trustedPath = process.env.MC_SANDBOX_UPGRADE === "1" ? external.toLowerCase() + "\\**" : file;
    const expected = { ...policy, approvalTimeoutSeconds: 60, whitelist: [...policy.whitelist, { path: trustedPath, source: "user" }] };
    assert.equal((await sandbox.savePolicy(expected)).result, "saved");
    const before = await sandbox.policy();
    await writeFile(join(output, "maintenance-ready.json"), JSON.stringify({ before, file }, null, 2));
    const deadline = Date.now() + 600000;
    let receipt;
    while (Date.now() < deadline) {
      try { receipt = JSON.parse(await readFile(join(output, "maintenance-done.json"), "utf8")); break; }
      catch (error) { if (error.code !== "ENOENT") throw error; }
      await Bun.sleep(500);
    }
    assert(receipt, "等待独立安装验证超时"); assert.equal(receipt.exitCode, 0);
    const status = await sandbox.status();
    const after = await sandbox.policy();
    assert.equal(status.connection.state, "ready");
    const canonical = value => ({ ...value,
      blacklist: [...value.blacklist].sort((a, b) => a.path.localeCompare(b.path) || String(a.source).localeCompare(String(b.source))),
      whitelist: [...value.whitelist].sort((a, b) => a.path.localeCompare(b.path) || String(a.source).localeCompare(String(b.source))),
    });
    await writeFile(join(output, "maintenance-policy-comparison.json"), JSON.stringify({ before, after, status }, null, 2));
    assert.deepEqual(canonical(after), canonical(before), "覆盖安装后规则成员、来源和设置必须保持，列表排列不改变匹配语义");
    const result = await tool("after-maintenance", "write", { filePath: file, content: "PERSISTED_AFTER_SERVICE_RESTART" });
    assert.equal(result.part.state.status, "completed"); assert.equal(result.approvals.length, 0);
    assert.equal(await readFile(file, "utf8"), "PERSISTED_AFTER_SERVICE_RESTART");
    return { before, after, status, receipt, result };
  });
  // 审计历史（SDK 0.1.2 新增）：审批与不弹审批窗的判定由 SDK 合并留痕，设置页审计页读的就是这条接口。
  // 本轮至少产生过审批，历史里必须能按 approvalId 找回，且汇总口径覆盖全部保留记录。
  await record("SB-L08-审计历史可查本轮审批", async () => {
    assert(approvals.length > 0, "本轮没有任何审批，无法校验审计历史");
    const { data: page, error } = await client.global.sandboxAudit.list({ limit: 100 });
    assert.equal(error, undefined, JSON.stringify(error));
    assert(page && Array.isArray(page.items), "审计历史返回结构不符合 SDK 契约");
    const recordedIds = new Set(page.items.filter(item => item.kind === "approval").map(item => item.approvalId));
    const missing = approvals.filter(item => !recordedIds.has(item.approvalId)).map(item => item.approvalId);
    assert.deepEqual(missing, [], "本轮审批未出现在审计历史中");
    assert(page.summary.total >= page.items.length);
    assert.equal(page.summary.allowed + page.summary.blocked + page.summary.pending + page.summary.unconfirmed, page.summary.total, "汇总口径应覆盖全部保留记录");
    const sample = page.items.find(item => item.approvalId === approvals.at(-1).approvalId);
    assert(sample && sample.state === "resolved" && ["allow", "block"].includes(sample.result), JSON.stringify(sample));
    assert(sample.path && sample.choice && sample.processId > 0, "审批记录应带路径、用户选择与进程号");
    return { matched: page.matched, summary: page.summary, incomplete: page.incomplete, sample };
  });
} catch (error) {
  records.push({ id: "SB-LIVE-PRECONDITION", status: engine ? "FAIL" : "BLOCKED", error: String(error), reason: engine ? "请依据原始响应归因" : "真实服务/SDK启动未完成；未将任何拦截项标成通过" });
} finally {
  if (sandbox && originalPolicy) {
    const restore = { ...originalPolicy }; delete restore.os;
    try { const result = await sandbox.savePolicy(restore); records.push({ id: "SB-CLEANUP-策略恢复", status: result.result === "saved" ? "PASS" : "FAIL", evidence: result }); }
    catch (error) { records.push({ id: "SB-CLEANUP-策略恢复", status: "FAIL", error: String(error) }); }
  }
  controller.abort(); await events; await engine?.close(); await provider.stop(true);
  await writeFile(join(output, "results.json"), JSON.stringify({ output, method: "真实 SDK/Worker/msbx/驱动，固定本机模型输出；不代表远程模型或桌面点击验收", records, eventFailures, snapshotFailures }, null, 2));
}
console.log(JSON.stringify({ output, records, eventFailures, snapshotFailures }, null, 2));
if (records.some(row => row.status !== "PASS") || eventFailures.length || snapshotFailures.length) process.exitCode = 1;
