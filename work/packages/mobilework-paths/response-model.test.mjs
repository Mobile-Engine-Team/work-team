import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createResponseModelStore, responseModelTurnId } from "./response-model.mjs";
const workspace = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const testRoot = path.join(workspace, "outputs/requirements-review/store-tests");
mkdirSync(testRoot, { recursive: true });

test("正常任务及自定义专家有回复归属，内部 agent 与缺失身份没有归属", () => {
  for (const agent of ["mobilework", "build", "plan", "custom-expert"]) {
    assert.equal(responseModelTurnId(agent, "turn-1"), "turn-1");
  }
  for (const agent of ["title", "summary", "compaction", "", undefined, null, 42]) {
    assert.equal(responseModelTurnId(agent, "turn-1"), "");
  }
  assert.equal(responseModelTurnId("mobilework", undefined), "");
});
test("模型记录跨实例恢复、轮次隔离、最后一次调用更新和会话删除", () => {
  const directory = mkdtempSync(path.join(testRoot, "models-"));
  try {
    const store = createResponseModelStore(directory);
    store.write("session", "turn1", "deepseek-v4-flash");
    store.write("session", "turn2", "GLM-5");
    const reopened = createResponseModelStore(directory);
    assert.equal(reopened.read("session", "turn1"), "deepseek-v4-flash");
    assert.equal(reopened.read("session", "turn2"), "GLM-5");
    assert.equal(reopened.read("other", "turn1"), null);
    store.write("session", "turn1", "next-model");
    assert.equal(reopened.read("session", "turn1"), "next-model");
    assert.equal(readdirSync(path.join(directory, "session")).some((name) => name.endsWith(".tmp")), false);
    store.remove("session");
    assert.equal(reopened.read("session", "turn1"), null);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
test("拒绝路径穿越、地址和异常模型字段，坏记录友好降级", () => {
  const directory = mkdtempSync(path.join(testRoot, "invalid-"));
  try {
    const store = createResponseModelStore(directory);
    for (const model of [null, 42, "", "https://private/model", "model\nkey", "user@host"]) store.write("session", "turn", model);
    store.write("../escape", "turn", "model");
    store.write("session", "../../escape", "model");
    store.remove("../escape");
    assert.deepEqual(readdirSync(directory), []);
    store.write("session", "turn", "model");
    writeFileSync(path.join(directory, "session/turn.json"), "{broken");
    assert.equal(store.read("session", "turn"), null);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
