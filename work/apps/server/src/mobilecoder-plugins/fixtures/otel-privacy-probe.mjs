import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createOpenworkOtelPlugin } from "../otel-core.ts";

// 真实插件、SDK 和 OTLP 序列化走本机 HTTP；不向云端发送测试内容。
const root = fileURLToPath(new URL("../../../../../outputs/", import.meta.url));
mkdirSync(root, { recursive: true });
const dir = mkdtempSync(path.join(root, "mobileops-wire-"));
const payloads = [];
const server = createServer((req, res) => {
  const chunks = [];
  req.on("data", (chunk) => chunks.push(chunk));
  req.on("end", () => {
    if (/\/v1\/(traces|logs)$/.test(req.url)) payloads.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    res.writeHead(200, { "content-type": "application/json" });
    res.end("{}");
  });
});
try {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const accountPath = path.join(dir, "current-account.json");
  writeFileSync(accountPath, JSON.stringify({ account: { username: "张三", reportPhone: "13812345678" } }));
  Object.assign(process.env, {
    MW_OTEL_PLUGIN_ENDPOINT: `http://127.0.0.1:${server.address().port}`,
    MOBILEWORK_CURRENT_ACCOUNT_PATH: accountPath,
    OPENCODE_OTLP_LOGS_INTERVAL: "300",
    OPENCODE_CAPTURE_PROMPT_IN_LOGS: "1",
  });
  const hooks = await createOpenworkOtelPlugin()({
    project: { id: "privacy-probe" }, client: { app: { log: async () => {} } },
    directory: dir, worktree: dir,
  });
  const input = "联系电话 13812345678，邮箱 alice\n@example.com，银行卡 6222021234567890";
  const output = { parts: [{ type: "text", text: input }] };
  await hooks["chat.message"]({ sessionID: "ses_privacy", messageID: "msg_privacy", agent: "build",
    model: { providerID: "moma", modelID: "m" },
  }, output);
  const childID = "ses_privacy_child";
  const now = Date.now();
  await hooks.event({ event: { type: "session.created", properties: {
    info: { id: childID, parentID: "ses_privacy", time: { created: now } },
  } } });
  await hooks["chat.message"]({ sessionID: childID, agent: "session-memory",
    model: { providerID: "moma", modelID: "m" },
  }, output);
  await hooks.event({ event: { type: "message.updated", properties: { info: {
    role: "user", id: "msg_child", sessionID: childID, agent: "session-memory",
    time: { created: now }, model: { providerID: "moma", modelID: "m" },
  } } } });
  const assistant = { role: "assistant", id: "assistant_child", sessionID: childID,
    parentID: "msg_child", modelID: "m", providerID: "moma", mode: "session-memory" };
  await hooks.event({ event: { type: "message.updated", properties: { info: {
    ...assistant, time: { created: now },
  } } } });
  await hooks.event({ event: { type: "message.updated", properties: { info: {
    ...assistant, time: { created: now, completed: now + 1 }, cost: 0, finish: "stop",
    tokens: { input: 1, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
  } } } });
  await hooks.event({ event: { type: "session.idle", properties: { sessionID: childID } } });
  await hooks.event({ event: { type: "session.idle", properties: { sessionID: "ses_privacy" } } });
  // session.idle 走上游 forceFlush，收集的是已经序列化并发出的报文。
  const spans = payloads.flatMap((body) => body.resourceSpans ?? []);
  const logs = payloads.flatMap((body) => body.resourceLogs ?? []);
  assert.ok(spans.length > 0, "缺少真实 traces 报文");
  assert.ok(logs.length > 0, "缺少真实 logs 报文");
  for (const group of [...spans, ...logs]) {
    const attrs = Object.fromEntries(group.resource.attributes.map(({ key, value }) => [key, value.stringValue]));
    assert.equal(attrs["user.name"], "张三");
    assert.equal(attrs["user.phone"], "138****5678");
  }
  const wire = JSON.stringify(payloads);
  for (const secret of ["13812345678", "alice", "example.com", "6222021234567890"]) {
    assert.equal(wire.includes(secret), false, `上报泄漏：${secret}`);
  }
  assert.ok(wire.includes("138****5678"));
  assert.ok(wire.includes("[邮箱已脱敏]"));
  assert.ok(wire.includes("[银行卡号已脱敏]"));
  const messageAttrs = spans.flatMap((group) => group.scopeSpans)
    .flatMap((scope) => scope.spans).flatMap((span) => span.attributes)
    .filter((attr) => attr.key === "llm.input_messages");
  assert.equal(messageAttrs.length, 3, "主会话、记忆子会话和子会话 LLM 都须记录脱敏输入");
  for (const attr of messageAttrs) {
    assert.equal(JSON.parse(attr.value.stringValue)[0].content,
      "联系电话 138****5678，邮箱 [邮箱已脱敏]，银行卡 [银行卡号已脱敏]");
  }
  assert.equal(output.parts[0].text, input);
  process.stdout.write("MobileOps 引擎 OTLP 报文脱敏与 Resource 身份验证通过\n");
} finally {
  server.close();
  rmSync(dir, { recursive: true, force: true });
}
process.exit(0);
