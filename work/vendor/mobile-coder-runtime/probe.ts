import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { createMobileCoderClient } from "@mobile-coder/sdk/v2/client";

const baseUrl = process.env.MC_BASE_URL;
assert(baseUrl, "MC_BASE_URL must point to the running SDK engine");
const headers = process.env.MC_OWNER_TOKEN ? {
  Authorization: `Bearer ${process.env.MC_OWNER_TOKEN}`,
} : process.env.MC_PASSWORD ? {
  Authorization: `Basic ${Buffer.from(`${process.env.MC_USERNAME ?? "mobile-coder"}:${process.env.MC_PASSWORD}`).toString("base64")}`,
} : undefined;
const directory = process.env.MC_DIRECTORY ?? resolve(import.meta.dir, "../../outputs/mc-sdk-chat-workspace");
const client = createMobileCoderClient({ baseUrl, ...(process.env.MC_OWNER_TOKEN ? {} : { directory }), headers, throwOnError: true });
const identityResponse = await fetch(`${baseUrl}/mc-sdk/identity`, { headers });
assert(identityResponse.ok, "Engine identity endpoint unavailable");
const identity = await identityResponse.json();
assert.equal(identity.engine, "@mobile-coder/engine");
assert.equal(identity.runtime, "bun");
console.log("PASS: supplied engine identity");
const { data: health } = await client.global.health();
assert.equal(health?.healthy, true);
console.log("PASS: SDK authenticated health");
const { data: config } = await client.config.get();
console.log("PASS: SDK instance config");
const modelName = process.env.MC_MODEL ?? config?.model;
assert(modelName, "Configure a real provider/model before running the chat probe");
const separator = modelName.indexOf("/");
assert(separator > 0 && separator < modelName.length - 1, "MC_MODEL must be providerID/modelID");
const model = { providerID: modelName.slice(0, separator), modelID: modelName.slice(separator + 1) };
const { data: session } = await client.session.create({
  title: "新引擎真实对话验证",
  permission: [{ permission: "*", pattern: "*", action: "deny" }],
});
assert(session?.id, "Session creation failed");
console.log("PASS: SDK session creation");
const marker = `MC_SDK_${randomBytes(6).toString("hex")}`;
const abort = new AbortController();
const timer = setTimeout(() => abort.abort(), 120_000);
const eventTypes = new Set<string>();
let completed = false;
const stream = await client.global.event({ signal: abort.signal });
const events = (async () => {
  try {
    for await (const frame of stream.stream) {
      const event = frame.payload;
      eventTypes.add(event.type);
      if (event.type === "session.idle" && event.properties.sessionID === session.id) break;
    }
  } catch (error) {
    if (!abort.signal.aborted) throw error;
  }
})();
try {
  await client.session.promptAsync({ sessionID: session.id, model, parts: [{ type: "text", text: `请仅回复这段字符串，不要使用任何工具：${marker}` }] });
  console.log("PASS: SDK prompt accepted; awaiting actual model completion");
  while (!abort.signal.aborted) {
    const { data: messages } = await client.session.messages({ sessionID: session.id });
    const reply = messages?.findLast((message) => message.info.role === "assistant");
    if (reply?.info.role === "assistant" && reply.info.error) throw new Error(JSON.stringify(reply.info.error));
    if (reply?.info.role === "assistant" && reply.info.time.completed) {
      const text = reply.parts.filter((part) => part.type === "text").map((part) => part.text).join("");
      assert(text.includes(marker), "Completed reply did not contain the unique marker");
      assert(reply.info.tokens.output > 0, "No model output tokens recorded");
      const report = { identity, sessionID: session.id, model, marker, reply: text, tokens: reply.info.tokens, events: [...eventTypes] };
      await Bun.write(process.env.MC_REPORT_FILE ?? resolve(import.meta.dir, "../../outputs/mc-sdk-chat-result.json"), JSON.stringify(report, null, 2));
      completed = true;
      console.log(JSON.stringify(report, null, 2));
      break;
    }
    await Bun.sleep(500);
  }
  assert(!abort.signal.aborted, "No completed model reply within 120 seconds");
} finally {
  clearTimeout(timer);
  if (!completed) abort.abort();
  await events;
}
