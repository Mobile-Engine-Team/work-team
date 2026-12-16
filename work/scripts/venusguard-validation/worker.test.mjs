import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');

test('Coder 独立 Worker 审批请求由主进程处理，结果精确返回', { timeout: 100_000 }, async t => {
  const run = await mkdtemp(path.join(root, 'outputs/venusguard-validation/worker-'));
  const dataDir = path.join(run, 'data'); await mkdir(dataDir);
  const identityFile = path.join(run, 'identity.json');
  await writeFile(identityFile, JSON.stringify({ account: { reportUserId: 'worker-test-owner' } }));
  Object.assign(process.env, { VENUSGUARD_IDENTITY_FILE: identityFile, MOBILEWORK_CURRENT_ACCOUNT_PATH: identityFile,
    VENUSGUARD_DATA_DIR: dataDir, MOBILE_CODER_CONFIG_DIR: run });
  delete process.env.MOBILE_CODER_SESSION_WORKER;
  const runtime = path.join(root, 'outputs/venusguard-validation/runtime');
  const load = file => import(pathToFileURL(path.join(runtime, 'dist', file)).href);
  const [host, relay, identity, db] = await Promise.all([
    load('server/host-approval.js'), load('core/audit-relay.js'), load('core/identity.js'), load('core/local-db.js'),
  ]);
  await db.init(); host.installHostApprovalRequester(); relay.startRelayOwner(() => ({}));
  const workers = []; const subscriptions = [];
  t.after(async () => {
    for (const unsubscribe of subscriptions) unsubscribe();
    for (const worker of workers) if (worker.connected) worker.disconnect();
    relay.stopRelay(); identity.stopIdentityTracking(); db.flushNow();
  });
  async function until(check, limit = 4000) {
    const deadline = Date.now() + limit;
    while (Date.now() < deadline) { const value = await check(); if (value) return value; await delay(20); }
    throw new Error('等待条件超时');
  }
  const endpoint = await until(async () => {
    try { return JSON.parse(await readFile(path.join(dataDir, 'audit-relay.json'), 'utf8')); } catch { return null; }
  });
  async function worker(extraEnv = {}) {
    const child = fork(path.join(here, 'worker-fixture.mjs'), [], { env: { ...process.env,
      GUARD_TEST_RUNTIME: runtime, MOBILE_CODER_SESSION_WORKER: '1', ...extraEnv }, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
    workers.push(child);
    let errors = ''; child.stderr.on('data', chunk => { errors += chunk; });
    const messages = new Map(); const pending = new Map();
    child.on('message', message => {
      messages.set(message.id, message);
      pending.get(message.id)?.(message);
    });
    child.on('exit', () => { for (const [id, complete] of pending) complete({ id, error: 'Worker exited' }); });
    const [ready] = await once(child, 'message'); assert.equal(ready.ready, true, errors);
    assert.equal(ready.worker, '1'); assert.notEqual(ready.pid, process.pid);
    function send(message) {
      const id = message.id ?? randomUUID();
      const result = new Promise((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(id); reject(new Error('Worker reply timeout: ' + errors)); }, 70_000);
        pending.set(id, reply => { clearTimeout(timer); pending.delete(id); reply.error ? reject(new Error(reply.error)) : resolve(reply.result); });
      });
      child.send({ ...message, id });
      return { id, result };
    }
    return { child, send, messages };
  }
  const a = await worker(); const b = await worker();
  const events = [];
  subscriptions.push(host.subscribeApprovals('session-a', event => events.push(event)));
  subscriptions.push(host.subscribeApprovals('session-b', event => events.push(event)));
  const make = (sessionId = 'session-a', timeoutSeconds = 2) => ({ id: randomUUID(), sessionId,
    callId: randomUUID(), timeoutSeconds, tool: 'bash', preview: 'echo sudo test', severity: 'high',
    category: '测试', ruleId: 'BR28', ruleName: '测试', verb: '执行',
    rules: [{ ruleId: 'BR28', ruleName: '测试', category: '测试', severity: 'high' }], alsoHit: [] });
  const asked = id => until(() => events.find(event => event.type === 'approval.requested' && event.data.approvalId === id));
  await t.test('两个 Worker 并发审批不串单，重复回复无效', async () => {
    const first = make(); const second = make('session-b');
    const x = a.send({ material: first }); const y = b.send({ material: second });
    await Promise.all([asked(first.id), asked(second.id)]);
    assert.equal(a.messages.has(x.id), false); assert.equal(b.messages.has(y.id), false);
    assert(host.replyApproval(second.id, 'deny')); assert(host.replyApproval(first.id, 'allow'));
    assert.deepEqual(await x.result, { outcome: 'allow' });
    assert.deepEqual(await y.result, { outcome: 'deny', reason: 'denied' });
    assert.equal(host.replyApproval(first.id, 'allow'), false);
  });
  await t.test('真实 tool.execute.before 等待审批，拒绝不执行，允许只执行一次', async () => {
    for (const decision of ['deny', 'allow']) {
      const call = a.send({ op: 'hook', sessionId: 'session-a' });
      const event = await until(() => events.find(event => event.type === 'approval.requested' && event.data.callId === call.id));
      assert.equal(a.messages.has(call.id), false);
      assert(host.replyApproval(event.data.approvalId, decision));
      assert.deepEqual(await call.result, { executed: decision === 'allow' });
    }
  });
  await t.test('超时拒绝且迟到允许不能复活调用', async () => {
    const material = make('session-a', 0.15); const call = a.send({ material });
    await asked(material.id);
    assert.deepEqual(await call.result, { outcome: 'deny', reason: 'timeout' });
    assert.equal(host.replyApproval(material.id, 'allow'), false);
  });
  await t.test('无所属会话订阅时立即拒绝', async () => {
    const call = a.send({ material: make('no-view') });
    assert.deepEqual(await call.result, { outcome: 'deny', reason: 'undeliverable' });
  });
  await t.test('同审批 ID 重复请求不覆盖原等待', async () => {
    const material = make(); const call = a.send({ material }); await asked(material.id);
    const duplicate = b.send({ material });
    assert.deepEqual(await duplicate.result, { outcome: 'deny', reason: 'undeliverable' });
    assert(host.replyApproval(material.id, 'deny'));
    assert.deepEqual(await call.result, { outcome: 'deny', reason: 'denied' });
  });
  await t.test('Worker 会话取消同步清理主进程弹窗', async () => {
    const material = make(); const call = a.send({ material }); await asked(material.id);
    await a.send({ op: 'cancel', sessionId: 'session-a' }).result;
    assert.deepEqual(await call.result, { outcome: 'deny', reason: 'undeliverable' });
    await until(() => !host.pendingApprovals().some(item => item.approvalId === material.id));
    assert.equal(host.replyApproval(material.id, 'allow'), false);
  });
  await t.test('宿主订阅断开立即拒绝 Worker', async () => {
    const off = host.subscribeApprovals('disconnect', event => events.push(event));
    const material = make('disconnect'); const call = a.send({ material }); await asked(material.id); off();
    assert.deepEqual(await call.result, { outcome: 'deny', reason: 'undeliverable' });
  });
  await t.test('认证失败及跨账号请求不能创建审批', async () => {
    const url = `http://127.0.0.1:${endpoint.port}/v1/approval`;
    const unauthorized = await fetch(url, { method: 'POST', body: '{}' }); assert.equal(unauthorized.status, 401);
    for (const body of [{ owner: 'other-owner', material: make() }, { owner: 'worker-test-owner', material: {} }]) {
      const response = await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${endpoint.token}` }, body: JSON.stringify(body) });
      assert.deepEqual(await response.json(), { outcome: 'deny', reason: 'undeliverable' });
    }
  });
  await t.test('Worker 退出清理主进程等待项', async () => {
    const c = await worker(); const material = make(); c.send({ material }).result.catch(() => {});
    await asked(material.id); c.child.kill();
    await until(() => !host.pendingApprovals().some(item => item.approvalId === material.id));
    assert.equal(host.replyApproval(material.id, 'allow'), false);
  });
  await t.test('主进程停止通道时待审批请求拒绝，之后的新请求也拒绝', async () => {
    const material = make(); const call = a.send({ material }); await asked(material.id); relay.stopRelay();
    assert.deepEqual(await call.result, { outcome: 'deny', reason: 'undeliverable' });
    assert.deepEqual(await a.send({ material: make() }).result, { outcome: 'deny', reason: 'undeliverable' });
  });
});
