import assert from "node:assert/strict";
import test from "node:test";
import { createShellDocumentLifecycle, SHELL_RECOVERY_RETRY_DELAYS_MS } from "./shell-document-lifecycle.mjs";

function deferred() {
  /** @type {(value?: unknown) => void} */
  let resolve = () => {};
  let reject = (_error) => {};
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
const tick = () => new Promise((resolve) => setImmediate(resolve));
function harness() {
  const loads = []; const waits = []; const errors = []; const prompts = []; const actions = [];
  let trusted = true;
  const lifecycle = createShellDocumentLifecycle({
    canLoad: () => true,
    loadDocument: () => { const load = deferred(); loads.push(load); lifecycle.navigationStarted(); return load.promise; },
    isTrustedDocument: () => trusted,
    beforeRecovery: () => actions.push("before"), afterRecovery: () => actions.push("after"),
    onRecoveryError: (error) => { throw error; },
    onAttemptFailed: (error, attempt) => errors.push({ error, attempt }),
    onExhausted: (details) => { const prompt = deferred(); prompts.push({ ...prompt, details }); return prompt.promise; },
    wait: async (ms) => { waits.push(ms); },
  });
  return { lifecycle, loads, waits, errors, prompts, actions, untrust: () => { trusted = false; } };
}

test("单一首文档加载，完成后进入 ready", async () => {
  const h = harness(); const a = h.lifecycle.loadInitialDocument();
  assert.equal(a, h.lifecycle.loadInitialDocument());
  await tick(); assert.equal(h.loads.length, 1);
  h.loads[0].resolve(); assert.equal(await a, true);
  assert.equal(h.lifecycle.phase, "ready"); assert.equal(h.lifecycle.initialDocumentLoaded, true);
});

test("可信导航接手后旧取消或失败不触发第三次导航，等待接手文档完成", async () => {
  for (const code of ["ERR_ABORTED", "ERR_FAILED"]) {
    const h = harness(); const a = h.lifecycle.loadInitialDocument(); await tick();
    h.lifecycle.navigationStarted();
    h.loads[0].reject(Object.assign(new Error(code), { code }));
    h.lifecycle.documentFailed(-3);
    await tick(); assert.equal(h.loads.length, 1); assert.equal(h.lifecycle.phase, "loading");
    h.lifecycle.documentLoaded(); assert.equal(await a, true); assert.equal(h.loads.length, 1);
  }
});

test("无导航接手的取消不能永久悬挂，进入有预算的恢复", async () => {
  const h = harness(); const a = h.lifecycle.loadInitialDocument(); await tick();
  h.loads[0].reject(Object.assign(new Error("cancelled"), { code: "ERR_ABORTED" }));
  await tick(); assert.equal(h.loads.length, 2); h.loads[1].resolve();
  assert.equal(await a, true); assert.deepEqual(h.actions, ["before", "after"]);
});

test("网络服务退出解除没有回执的首文档等待，重复故障不另开预算", async () => {
  const h = harness(); const a = h.lifecycle.loadInitialDocument(); await tick();
  h.lifecycle.networkServiceGone(); h.lifecycle.networkServiceGone(); await tick();
  assert.equal(h.loads.length, 2);
  h.lifecycle.networkServiceGone(); await tick(); assert.equal(h.loads.length, 3);
  h.loads[2].resolve(); assert.equal(await a, true);
  h.loads[0].reject(new Error("late")); h.loads[1].resolve(); await tick();
  assert.equal(h.loads.length, 3); assert.deepEqual(h.waits, [0, 100]);
  h.lifecycle.networkServiceGone(); await tick(); assert.equal(h.loads.length, 3);
});

test("恢复耗尽保留原预算，仅用户重试再开一轮；新轮成功接回首文档等待", async () => {
  const h = harness(); const a = h.lifecycle.loadInitialDocument(); await tick();
  for (let i = 0; i < 5; i++) { h.loads[i].reject(new Error("offline")); await tick(); }
  assert.deepEqual(h.waits, SHELL_RECOVERY_RETRY_DELAYS_MS);
  assert.equal(h.lifecycle.phase, "failed"); assert.equal(h.prompts.length, 1);
  h.prompts[0].resolve("retry"); await tick(); assert.equal(h.loads.length, 6);
  h.loads[5].resolve(); assert.equal(await a, true); assert.deepEqual(h.waits, [0, 100, 500, 1500, 0]);
});

test("安全恢复与首文档共用操作；不能把不可信地址当作成功", async () => {
  const h = harness(); const a = h.lifecycle.loadInitialDocument(); await tick();
  const b = h.lifecycle.recover("request-guard", true);
  assert.equal(b, h.lifecycle.recover("preload", true)); await tick();
  h.untrust();
  for (let i = 1; i < 5; i++) { h.loads[i].resolve(); await tick(); }
  assert.equal(h.prompts[0].details.securityFailure, true);
  h.prompts[0].resolve("quit"); assert.equal(await a, false); assert.equal(await b, false);
});

test("关闭终结加载或原生选择等待，旧结果不能反转终态或影响新窗口", async () => {
  const h = harness(); const a = h.lifecycle.loadInitialDocument(); await tick();
  h.lifecycle.close(); assert.equal(await a, false); h.loads[0].resolve(); await tick();
  assert.equal(h.lifecycle.phase, "closed"); assert.equal(h.lifecycle.initialDocumentLoaded, false);
  assert.equal(await h.lifecycle.recover("late"), false);
  const next = harness(); const b = next.lifecycle.loadInitialDocument(); await tick();
  next.loads[0].resolve(); assert.equal(await b, true);
  const failed = harness(); const c = failed.lifecycle.loadInitialDocument(); await tick();
  for (let i = 0; i < 5; i++) { failed.loads[i].reject(new Error("offline")); await tick(); }
  failed.lifecycle.close(); assert.equal(await c, false);
  failed.prompts[0].resolve("retry"); await tick(); assert.equal(failed.loads.length, 5);
});

test("非取消加载失败事件也能解除悬挂的回执，重复通知共用恢复", async () => {
  const h = harness(); const initial = h.lifecycle.loadInitialDocument(); await tick();
  h.lifecycle.documentFailed(-105); h.lifecycle.documentFailed(-105); await tick();
  assert.equal(h.loads.length, 2);
  h.loads[1].resolve(); assert.equal(await initial, true);
  h.loads[0].reject(new Error("late receipt")); await tick(); assert.equal(h.loads.length, 2);
});

test("已就绪页面忽略无在途导航的迟到失败，真实的新导航失败仍恢复", async () => {
  const h = harness(); const first = h.lifecycle.loadInitialDocument(); await tick();
  h.loads[0].resolve(); await first;
  h.lifecycle.documentFailed(-105); await tick(); assert.equal(h.loads.length, 1);
  h.lifecycle.navigationStarted(); assert.equal(h.lifecycle.phase, "navigating");
  h.lifecycle.documentFailed(-105); await tick(); assert.equal(h.loads.length, 2);
  h.loads[1].resolve(); await tick(); assert.equal(h.lifecycle.phase, "ready");
});
