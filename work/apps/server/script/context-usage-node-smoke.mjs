// 先运行服务端 tsc，再用 Node 验证桌面主进程与真实 SQLite 的恢复链路。
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { openContextUsageStore } from "../dist/context-usage-store.js";
import { prepareContextRequest, recordContextRequest as saveContextRequest, readContextUsage, setContextUsagePersistence } from "../../desktop/electron/mobilework/context-usage.mjs";
import { recordPromptCalibration, clearPromptCalibration } from "../../desktop/electron/mobilework/prompt-token-estimator.mjs";

const recordContextRequest = input => saveContextRequest(prepareContextRequest(input));

const root = fileURLToPath(new URL("../../../out/", import.meta.url));
await mkdir(root, { recursive: true });
const directory = await mkdtemp(join(root, "context-usage-node-"));
const path = join(directory, "runtime.sqlite");
let store = await openContextUsageStore(path);
const model = { id: "moma-coding-auto", modelId: "moma/coding-auto", officialRemote: true, limit: { input: 163840, output: 32768 } };
const message = { info: { id: "02", parentID: "01", role: "assistant", providerID: model.id, modelID: model.modelId, time: { created: 2, completed: 3 }, finish: "stop", tokens: { input: 20000, output: 200 } }, parts: [{ type: "text", text: "回答" }] };
const read = (messages) => readContextUsage({ sessionId: "main", messages, models: [model] });
async function restart() {
  setContextUsagePersistence(null);
  store.close();
  clearPromptCalibration();
  store = await openContextUsageStore(path);
  setContextUsagePersistence(store);
}
try {
  setContextUsagePersistence(store);
  recordContextRequest({ sessionId: "main", messageId: "01", agent: "mobilework", providerId: model.id, modelId: model.modelId, startedAt: 1,
    payload: { messages: [{ role: "system", content: "系统说明" }, { role: "user", content: "请求" }], tools: [{ type: "function", function: { name: "skill", description: "加载技能\n\n## Available Skills\n- **report**: 报告写作" } }] },
  });
  const initial = read([message]);
  assert.equal(initial.used, 20200);
  assert.ok(initial.breakdown.some((item) => item.source === "skills"));
  await restart();
  assert.deepEqual(read([message]), initial);
  recordPromptCalibration(model.modelId, 10000, 2000);
  const summary = { ...message, info: { ...message.info, id: "04", summary: true, parentID: "03", time: { created: 4, completed: 5 } } };
  const compacted = read([message, summary]);
  assert.equal(compacted.source, "compaction");
  await restart();
  assert.deepEqual(read([message, summary]), compacted);
  store.remove("main");
  await restart();
  assert.equal(read([message, summary]), null);
  console.log("Node + SQLite：真实用量分类、压缩快照重启恢复及删除清理通过");
} finally {
  setContextUsagePersistence(null);
  store.close();
  await rm(directory, { recursive: true, force: true });
}
