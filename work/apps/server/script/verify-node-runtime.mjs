/**
 * Post-build check: the built server must load and work under plain Node.
 *
 * The desktop app imports `dist/embedded.js` straight into Electron's main
 * process (apps/desktop/electron/runtime.mjs) — that is what `src/serve-node.ts`
 * exists for. `bun test` cannot cover this by construction: it only ever
 * exercises the Bun driver, so a Node-only break (a static `bun:` import, a
 * driver API divergence) passes the whole suite and only surfaces when the app
 * refuses to start.
 *
 * Runs against `dist/`, so it must come after `pnpm --filter openwork-server build`.
 *
 *   node script/verify-node-runtime.mjs
 *
 * Deliberately plain Node with no test runner: the point is to execute under the
 * runtime being verified, with nothing in between.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";

const distArgIndex = process.argv.indexOf("--dist");
if (distArgIndex >= 0 && !process.argv[distArgIndex + 1]) {
  console.error("--dist 需要一个目录参数");
  process.exit(2);
}
const distDir = distArgIndex >= 0
  ? resolve(process.argv[distArgIndex + 1])
  : resolve(dirname(fileURLToPath(import.meta.url)), "..", "dist");
const checks = [];

function check(name, fn) {
  checks.push({ name, fn });
}


check("embedded server graph loads under Node", async () => {
  const mod = await import(pathToFileURL(join(distDir, "embedded.js")).href);
  assert.equal(typeof mod.startEmbeddedServer, "function");
});

// 插件入口清单的唯一事实源是 package.json scripts.build 的 bun build 参数
// （bundle.test.ts 的 PLUGIN_ENTRIES 镜像同一清单）。这里从 build 脚本解析，
// 新增插件入口时无需同步本文件。
function pluginEntryNames() {
  const pkg = JSON.parse(readFileSync(join(distDir, "..", "package.json"), "utf8"));
  const build = pkg.scripts?.build ?? "";
  const names = [...build.matchAll(/src\/mobilecoder-plugins\/([\w-]+)\.ts/g)].map((m) => m[1]);
  assert.ok(names.length > 0, "no plugin entries parsed from scripts.build");
  return names;
}

// 与 bundle.test.ts 同款的单页 PDF（含一段可提取文本），仅 ASCII/latin1。
function minimalPdfBuffer(text) {
  const objects = [
    "<</Type/Catalog/Pages 2 0 R>>",
    "<</Type/Pages/Kids[3 0 R]/Count 1>>",
    "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Resources<</Font<</F1 4 0 R>>>>/Contents 5 0 R>>",
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
  ];
  const stream = `BT /F1 24 Tf 100 700 Td (${text}) Tj ET`;
  objects.push(`<</Length ${stream.length}>>stream\n${stream}\nendstream`);

  let pdf = "%PDF-1.4\n";
  const offsets = [];
  objects.forEach((body, index) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefStart = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xrefStart}\n%%EOF`;
  return Buffer.from(pdf, "latin1");
}

check("opencode plugin entry bundles load under Node (no browser globals host)", async () => {
  // 打包引擎（opencode sidecar 的旧 bun 运行时）与纯 Node 一样没有 DOMMatrix
  // 等浏览器全局。2026-08-26 hotfix：pdf.mjs 顶层 `new DOMMatrix()` 曾让
  // mobilework-file-reader 在这种宿主 import 即抛，整个插件被引擎丢弃，
  // read_document 注册不上，且 bun test（bun 自带 DOMMatrix）覆盖不到。
  // 此门禁要求每个插件入口 bundle 在本进程（无浏览器全局）直接可加载——
  // 不得在此处替宿主 stub 任何浏览器全局，否则等于把盲区再搬回来。
  for (const name of pluginEntryNames()) {
    await import(pathToFileURL(join(distDir, "mobilecoder-plugins", `${name}.js`)).href);
  }
});

check("prompt enhancement entry bundle loads under Node", async () => {
  // L1 现在会压缩这个入口（L2 仍跳过）；必须能被 Node 直接 import，
  // 否则提示增强服务只在装上包后才会暴露加载失败。
  await import(pathToFileURL(join(distDir, "service", "prompt-enhancement-entry.js")).href);
});

check("read_document parses PDF under Node via lazy pdfjs with runtime-global placeholders", async () => {
  // 光 import 不够：占位安装 + pdf.mjs 懒加载发生在 read_document 执行路径上，
  // 必须在无 DOMMatrix 的本进程里真实解析一次 PDF 才算闭环。
  const { MobileWorkFileReader } = await import(
    pathToFileURL(join(distDir, "mobilecoder-plugins", "mobilework-file-reader.js")).href
  );
  const hooks = await MobileWorkFileReader();
  const dir = mkdtempSync(join(tmpdir(), "openwork-node-pdf-"));
  writeFileSync(join(dir, "fixture.pdf"), minimalPdfBuffer("Hello PDF Regression"));
  const parsed = await hooks.tool.read_document.execute(
    { file_path: "fixture.pdf" },
    { directory: dir, worktree: dir },
  );
  assert.ok(parsed.includes("Hello PDF Regression"), `unexpected parse output: ${parsed.slice(0, 200)}`);
});

check("公众版服务拒绝录制回调并保留普通鉴权路由", async () => {
  const { startEmbeddedServer } = await import(pathToFileURL(join(distDir, "embedded.js")).href);
  const { mkdirSync } = await import("node:fs");
  const scratch = resolve(import.meta.dirname, "../../../outputs/recorder-retirement-tests");
  mkdirSync(scratch, { recursive: true });
  const root = mkdtempSync(join(scratch, "node-"));
  const overrides = {
    MOBILEWORK_RUNTIME_DB: join(root, "runtime.sqlite"),
    MOBILEWORK_SKILLS_DIR: join(root, "skills"),
    MOBILEWORK_TOKEN_STORE: join(root, "tokens.json"),
    MOBILEWORK_ENV_STORE: join(root, "env.json"),
  };
  const previous = Object.fromEntries(Object.keys(overrides).map((key) => [key, process.env[key]]));
  Object.assign(process.env, overrides);
  let embedded;
  try {
    embedded = await startEmbeddedServer({
      host: "127.0.0.1", port: 0, workspaces: [root], configPath: join(root, "server.json"),
      token: "synthetic-client", hostToken: "synthetic-host", manageOpencode: false, logRequests: false,
    });
    for (const headers of [{}, { Authorization: "Bearer synthetic-client" }, { "x-openwork-host-token": "synthetic-host" }]) {
      const response = await fetch(`${embedded.url}/recordings/rec_retired/events`, {
        method: "POST", headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ callbackToken: "retired", event: "finish", idempotencyKey: "finish" }),
      });
      assert.equal(response.status, 404);
    }
    assert.equal((await fetch(`${embedded.url}/health`)).status, 200);
    assert.equal((await fetch(`${embedded.url}/workspaces`)).status, 401);
    assert.equal((await fetch(`${embedded.url}/workspaces`, { headers: { Authorization: "Bearer synthetic-client" } })).status, 200);
    for (const name of ["attestRecordingInvocation", "createAttestedRecording", "getAttestedRecording", "abortAttestedRecording", "recordArtifactObservation", "invalidateAttestedRecordings"]) {
      assert.equal(Object.hasOwn(embedded, name), false, name);
    }
  } finally {
    try { await embedded?.stop(); }
    finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
      rmSync(root, { recursive: true, force: true });
    }
  }
});

check("P2-B 与 P3 bundle 首次固定、摘要材料、回退和同版回读在 Node 下可用", async () => {
  // 打包期的基线（混淆合入前）从不执行本脚本。P2-B 适配器按设计不接管符号链接路径
  // （见 tool-result-core 的路径核验），而 macOS 的 tmpdir 天生在 /var 软链下、Windows 的
  // TEMP 常带 8.3 短名或联接点（同文件 :418 的既有先例），夹具必然落进不受支持的形态。
  // 这两个平台先按平台跳过，别让打包被误报挡住；Linux 照常执行。
  // TODO(2026-11-30): 产品支持软链路径后删除本跳过，恢复 macOS / Windows 覆盖。
  if (process.platform === "darwin" || process.platform === "win32") {
    console.log(`     skip: ${process.platform} 的临时目录不是规范路径（软链 / 8.3 短名），P2-B 按设计不接管`);
    return;
  }
  const root = mkdtempSync(join(tmpdir(), "tool-results-node-"));
  const env = { HOME: root, USERPROFILE: root, MW_CONTEXT_TOOL_RESULTS: "B-L", MW_CONTEXT_COMPACTION_MATERIALS: "1",
    MOBILEWORK_CURRENT_ACCOUNT_PATH: join(root, "account.json"), MOBILEWORK_REPORT_TOKEN_PATH: join(root, "token.json") };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  try {
    const subject = "node-fixture", authSessionId = "a".repeat(32);
    writeFileSync(env.MOBILEWORK_CURRENT_ACCOUNT_PATH, JSON.stringify({ authSessionId, account: { id: createHash("sha1").update(subject).digest("hex").slice(0, 12), authType: "oidc" } }));
    writeFileSync(env.MOBILEWORK_REPORT_TOKEN_PATH, JSON.stringify({ token: "protected..iv.fixture.tag", subject, authSessionId, accessTokenExpiresAt: Date.now() + 600000 }));
    const path = join(root, "fixture.txt"), lines = Array.from({ length: 180 }, (_, index) => `证据-${index}🙂 ${"正文".repeat(32)}`), text = lines.join("\n");
    writeFileSync(path, text);
    const rows = [], context = { directory: root, worktree: root, client: { session: {
      async get() { assert.equal(this, context.client.session); return { data: { id: "s1", directory: root } }; },
      async messages() { assert.equal(this, context.client.session); return { data: structuredClone(rows) }; },
      todo: async () => ({ data: [{ content: "继续验收", status: "pending" }] }),
    }, config: { get: async () => ({ data: { permission: { read: "allow", result_read: "allow" } } }) } } };
    const { default: Plugin } = await import(pathToFileURL(join(distDir, "mobilecoder-plugins/mobilework-compaction-pruner.js")).href);
    let plugin = await Plugin(context);
    const first = { info: { id: "u1", sessionID: "s1", role: "user", agent: "build" }, parts: [{ id: "p-u1", messageID: "u1", sessionID: "s1", type: "text", text: "核验" }] };
    await plugin["chat.message"]({}, { message: first.info, parts: first.parts }); rows.push(first);
    const part = { id: "p1", sessionID: "s1", messageID: "m1", callID: "c1", type: "tool", tool: "read", state: { status: "running", input: { filePath: path } } };
    rows.push({ info: { id: "m1", sessionID: "s1", role: "assistant" }, parts: [part] });
    const call = { tool: "read", sessionID: "s1", callID: "c1", args: part.state.input };
    await plugin["tool.execute.before"](call, { args: call.args });
    const result = { title: "fixture.txt", output: `<path>${path}</path>\n<type>file</type>\n<content>\n${lines.map((line, index) => `${index + 1}: ${line}`).join("\n")}\n\n(End of file - total 180 lines)\n</content>`,
      metadata: { loaded: [], truncated: false, display: { type: "file", path, text, lineStart: 1, lineEnd: 180, totalLines: 180, truncated: false } } };
    await plugin["tool.execute.after"](call, result); part.state = { ...part.state, ...result, status: "completed", time: { start: Date.now(), end: Date.now() } };
    const view = structuredClone(rows); await plugin["experimental.chat.messages.transform"]({}, { messages: view });
    const fixed = view[1].parts[0].state.output; assert(fixed.includes("固定 read")); assert(Buffer.byteLength(fixed) <= 16 * 1024);
    assert.equal(part.state.output, result.output);
    const { default: Checkpoint } = await import(pathToFileURL(join(distDir, "mobilecoder-plugins/mobilework-compaction-checkpoint.js")).href);
    const checkpoint = await Checkpoint(context), compacting = { context: [] };
    await checkpoint["experimental.session.compacting"]({ sessionID: "s1" }, compacting);
    assert.equal(compacting.context.length, 3); assert(compacting.context[1].includes("继续验收"));
    assert(compacting.context[2].includes('"schema":"read-v1"')); assert(!compacting.context[2].includes("证据-0"));
    assert(Buffer.byteLength(compacting.context[2]) <= 4096);
    process.env.MW_CONTEXT_COMPACTION_MATERIALS = "";
    const off = { context: [] }; await checkpoint["experimental.session.compacting"]({ sessionID: "s1" }, off);
    assert.equal(off.context.length, 2);
    process.env.MW_CONTEXT_TOOL_RESULTS = ""; plugin = await Plugin(context);
    const reload = structuredClone(rows); await plugin["experimental.chat.messages.transform"]({}, { messages: reload }); assert.equal(reload[1].parts[0].state.output, fixed);
    const reference = JSON.parse(fixed.match(/result_read\((\{[^\n]+\})\)/)[1]), asked = [];
    const page = JSON.parse(await plugin.tool.result_read.execute(reference, { sessionID: "s1", ask: async input => { asked.push(input.permission); } }));
    assert(page.text.includes("证据-0")); assert.equal(page.source_complete, "unknown"); assert.deepEqual(asked, ["result_read", "read"]);
  } finally {
    for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    rmSync(root, { recursive: true, force: true });
  }
});

let failed = 0;
for (const { name, fn } of checks) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`FAIL ${name}`);
    console.error(`     ${error instanceof Error ? error.message : String(error)}`);
  }
}

console.log(`\n${checks.length - failed}/${checks.length} node-runtime checks passed on node ${process.versions.node}`);
if (failed > 0) process.exitCode = 1;
