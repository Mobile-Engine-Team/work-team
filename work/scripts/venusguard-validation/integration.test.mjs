import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile, appendFile, cp, access, mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { ensureVenusguard } from '../../apps/desktop/electron/mobilework/venusguard-install.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const output = path.join(root, 'outputs/venusguard-validation');

test('Coder 专用运行包经真实安装器、HTTP/SSE、MobileWork 代理和原有 hook 验证审批', { timeout: 120_000 }, async t => {
  const run = await mkdtemp(path.join(output, 'test-'));
  const resourcesPath = path.join(run, 'resources');
  await cp(path.join(output, 'bundle'), path.join(resourcesPath, 'plugins'), { recursive: true });
  const targetDir = path.join(run, 'installed');
  const deployConfig = { baseUrl: 'http://127.0.0.1:1/validation-only', behaviorLogQuiet: true };
  const installed = await ensureVenusguard({ targetDir, resourcesPath, deployConfig });
  assert.equal(installed.status, 'installed');
  assert.equal((await ensureVenusguard({ targetDir, resourcesPath, deployConfig })).status, 'current');
  await assert.rejects(access(path.join(targetDir, 'src')));
  await assert.rejects(access(path.join(targetDir, 'node_modules/@opencode-ai')));
  const configFile = JSON.parse(await readFile(path.join(targetDir, 'venusguard.json'), 'utf8'));
  assert.equal(configFile.server.baseUrl, deployConfig.baseUrl);

  const identityFile = path.join(run, 'identity.json');
  await writeFile(identityFile, JSON.stringify({ account: { reportUserId: 'approval-test-user' } }));
  const environment = {
    VENUSGUARD_IDENTITY_FILE: identityFile,
    MOBILEWORK_CURRENT_ACCOUNT_PATH: identityFile,
    VENUSGUARD_DATA_DIR: path.join(run, 'data'),
    MOBILE_CODER_CONFIG_DIR: path.join(run, 'host'),
    MOBILEWORK_HOST_ROOT: path.join(run, 'cmcc/.mobilework_dev'),
    VENUSGUARD_RUNTIME_FILE: '',
  };
  const previous = Object.fromEntries(Object.keys(environment).map(key => [key, process.env[key]]));
  Object.assign(process.env, environment);
  const load = relative => import(pathToFileURL(path.join(targetDir, 'dist', relative)).href);
  const [{ createDashboardApp }, rules, config, { createHooks }, identity, db, handshake] = await Promise.all([
    load('dashboard/index.js'), load('core/rule-engine.js'), load('core/config.js'),
    load('server/hooks.js'), load('core/identity.js'), load('core/local-db.js'), load('server/host-runtime.js'),
  ]);
  const { proxyVenusguardRequest } = await import('../../apps/server/src/venusguard-proxy.ts');
  const token = randomUUID();
  const app = await createDashboardApp({ embedded: true, hostToken: token });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address === 'object');
  handshake.publish({ port: address.port, token, pluginVersion: installed.version });
  assert.equal(handshake.getHandshakePath(), path.join(environment.MOBILEWORK_HOST_ROOT, 'venusguard-runtime.json'));
  const hooks = createHooks();
  const auditRecords = [];
  const offAudit = (await load('core/audit-bus.js')).onAudit(record => auditRecords.push(record));
  t.after(offAudit);
  let stream;
  t.after(async () => {
    await stream?.reader.cancel().catch(() => {});
    await hooks.dispose();
    handshake.retract();
    identity.stopIdentityTracking();
    db.flushNow();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  const api = (suffix, body, serverHost = '127.0.0.1', signal) => {
    const url = new URL(`http://127.0.0.1/venusguard/api/v1/host/${suffix}`);
    const request = new Request(url, body === undefined ? { signal } : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return proxyVenusguardRequest({ request, url, serverHost });
  };
  await t.test('安全开关通过新渠道根读取握手并可关闭、重新开启', async () => {
    const current = await api('guard');
    assert.equal(current.status, 200);
    const initial = (await current.json()).data;
    assert.equal(initial.lock.locked, false);
    assert.equal(typeof initial.enabled, 'boolean');
    for (const enabled of [false, true]) {
      const url = new URL('http://127.0.0.1/venusguard/api/v1/host/guard');
      const request = new Request(url, { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled }) });
      const response = await proxyVenusguardRequest({ request, url, serverHost: '127.0.0.1' });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).data.enabled, enabled);
      assert.equal((await (await api('guard')).json()).data.enabled, enabled);
    }
  });
  const reply = (id, decision) => api(`approvals/${id}/reply`, { decision });
  const pending = async () => (await (await api('approvals')).json()).data;

  function makeRule(action = 'approve', id = 'test-approval') {
    return { id, ruleId: id, name: id, nameZh: '无害文件写入验证', category: 'test', categoryZh: '验证',
      severity: 'high', toolScope: 'exact_tool', toolName: ['approval_probe'],
      matchMode: 'keyword', pattern: 'approval-marker', action, isEnabled: true };
  }
  function reset(action = 'approve') {
    config.load(); config.setEnforcement('enforce', 'isolated validation');
    config.setApproveAction('block', 'isolated validation');
    rules.loadDynamicRules([makeRule(action)]);
  }
  const marker = path.join(run, 'execution.txt');
  await writeFile(marker, '');
  let executions = 0;
  function invoke(sessionID = 'test-session', args = { value: 'approval-marker' }) {
    const input = { tool: 'approval_probe', sessionID, callID: randomUUID() };
    const result = (async () => {
      try {
        await hooks['tool.execute.before'](input, { args });
        await appendFile(marker, `${input.callID}\n`);
        executions += 1;
        return 'executed';
      } catch (error) {
        assert.equal(error.venusguardBlocked, true, '拒绝必须穿透原有 hook 异常兜底');
        return 'blocked';
      }
    })();
    return { input, result };
  }
  async function connect(sessionId = 'test-session', signal) {
    const response = await api(`stream?approvalSession=${encodeURIComponent(sessionId)}`, undefined, "127.0.0.1", signal);
    assert.equal(response.status, 200);
    const reader = response.body.getReader();
    const events = [];
    const waiters = new Set();
    const consumed = new Set();
    let buffer = '';
    const decoder = new TextDecoder();
    const reading = (async () => {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let boundary;
        while ((boundary = buffer.indexOf('\n\n')) >= 0) {
          const frame = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2);
          const type = frame.split('\n').find(line => line.startsWith('event: '))?.slice(7);
          const raw = frame.split('\n').find(line => line.startsWith('data: '))?.slice(6);
          if (!type || !raw) continue;
          const event = { type, data: JSON.parse(raw) };
          events.push(event);
          for (const waiter of [...waiters]) waiter(event);
        }
      }
    })();
    reading.catch(() => {});
    const next = (type, sessionId) => new Promise((resolve, reject) => {
      const matches = event => !consumed.has(event) && event.type === type && (!sessionId || event.data.sessionId === sessionId);
      const existing = events.find(matches);
      if (existing) { consumed.add(existing); resolve(existing.data); return; }
      const timer = setTimeout(() => { waiters.delete(listener); reject(new Error(`事件超时 ${type}`)); }, 4000);
      const listener = event => { if (matches(event)) { clearTimeout(timer); waiters.delete(listener); consumed.add(event); resolve(event.data); } };
      waiters.add(listener);
    });
    await next('hello');
    return { reader, events, next, reading };
  }
  stream = await connect();

  await t.test('等待时不执行；允许后一次执行；重复回复不再次执行', async () => {
    reset();
    const call = invoke('test-session', { value: 'approval-marker', command: 'echo 中文' });
    const approval = await stream.next('approval.requested', call.input.sessionID);
    assert.equal(approval.callId, call.input.callID);
    assert.equal(approval.preview, "approval-marker echo 中文");
    assert.equal(approval.rules[0].categoryZh, "验证");
    assert.equal(approval.operation, "execute");
    assert.equal(executions, 0);
    assert.equal(await readFile(marker, 'utf8'), '');
    assert.equal((await pending()).length, 1);
    const accepted = await reply(approval.approvalId, 'allow');
    assert.equal(accepted.status, 200);
    assert.deepEqual((await accepted.json()).data, {approvalId: approval.approvalId, decision: 'allow'});
    assert.equal(await call.result, 'executed');
    assert.equal(executions, 1);
    assert.equal((await reply(approval.approvalId, 'allow')).status, 404);
    assert.equal(executions, 1);
    assert.equal((await stream.next('approval.resolved', call.input.sessionID)).decision, 'allow');
    assert.deepEqual(auditRecords.filter(record => record.metadata?.approvalId === approval.approvalId).map(record => [record.type, record.metadata.callID]), [['approval.requested', call.input.callID], ['approval.resolved', call.input.callID]]);
    assert.equal((await pending()).length, 0);
  });
  await t.test('拒绝、超时均阻断，超时后不能再允许', async () => {
    for (const decision of ['deny', 'timeout']) {
      reset(); const call = invoke();
      const approval = await stream.next('approval.requested', call.input.sessionID);
      if (decision === 'deny') assert.equal((await reply(approval.approvalId, 'deny')).status, 200);
      assert.equal(await call.result, 'blocked');
      assert.equal((await stream.next('approval.resolved', call.input.sessionID)).decision, decision);
      assert.equal((await reply(approval.approvalId, 'allow')).status, 404);
    }
    assert.equal(executions, 1);
  });
  await t.test('普通调用、warn、monitor、审批关闭不发起审批', async () => {
    for (const mode of ['ordinary', 'warn', 'monitor', 'disabled']) {
      reset(mode === 'warn' ? 'warn' : 'approve');
      if (mode === 'monitor') config.setEnforcement('monitor', 'test');
      if (mode === 'disabled') config.setApproveAction('warn', 'test');
      const count = stream.events.filter(event => event.type === 'approval.requested').length;
      const call = invoke(undefined, { value: mode === 'ordinary' ? 'safe-value' : 'approval-marker' });
      assert.equal(await call.result, 'executed');
      assert.equal(stream.events.filter(event => event.type === 'approval.requested').length, count);
      assert.equal((await pending()).length, 0);
    }
  });
  await t.test('直接 block 优先于 approve；多个 approve 合并一条', async () => {
    reset(); rules.loadDynamicRules([makeRule(), makeRule('block', 'direct-block')]);
    assert.equal(await invoke().result, 'blocked');
    assert.equal((await pending()).length, 0);
    reset(); rules.loadDynamicRules([makeRule(), makeRule('approve', 'second-approval')]);
    const call = invoke(); const approval = await stream.next('approval.requested', call.input.sessionID);
    assert.equal(approval.rules.length, 2);
    assert.deepEqual(approval.rules.map(rule => rule.ruleId), ['second-approval', 'test-approval']); assert.equal((await pending()).length, 1);
    await reply(approval.approvalId, 'deny'); assert.equal(await call.result, 'blocked');
  });
  await t.test('并行会话不串单；非法决定和远程写入不放行', async () => {
    reset(); const otherStream = await connect('other-session');
    const left = invoke(); const right = invoke('other-session');
    const a = await stream.next('approval.requested', left.input.sessionID);
    const b = await otherStream.next('approval.requested', right.input.sessionID);
    assert(!stream.events.some(event => event.type === 'approval.requested' && event.data.sessionId === 'other-session'));
    assert.equal((await reply(a.approvalId, 'always')).status, 400);
    assert.equal((await api(`approvals/${a.approvalId}/reply`, { decision: 'allow' }, '0.0.0.0')).status, 403);
    assert.equal((await pending()).length, 2);
    await reply(a.approvalId, 'allow'); assert.equal(await left.result, 'executed');
    assert.equal((await pending())[0].approvalId, b.approvalId);
    await reply(b.approvalId, 'deny'); assert.equal(await right.result, 'blocked');
    await otherStream.reader.cancel(); await otherStream.reading;
    assert.equal((await fetch(`http://127.0.0.1:${address.port}/api/v1/host/approvals`)).status, 401);
  });
  await t.test('会话取消和实例释放清理等待，包括同一会话并行调用', async () => {
    reset(); const call = invoke(); await stream.next('approval.requested', call.input.sessionID);
    await hooks.event({ event: { type: 'session.idle', properties: { sessionID: call.input.sessionID } } });
    assert.equal(await call.result, 'blocked');
    const session = 'test-session'; const first = invoke(session); const second = invoke(session);
    assert.equal((await pending()).length, 2);
    const firstPending = (await pending()).find(item => item.callId === first.input.callID);
    await reply(firstPending.approvalId, 'allow'); assert.equal(await first.result, 'executed');
    await hooks.dispose(); assert.equal(await second.result, 'blocked');
    assert.equal((await pending()).length, 0);
  });
  await t.test('账号切换终结旧审批，旧连接不能接收新账号的审批', async () => {
    reset(); const call = invoke();
    const approval = await stream.next('approval.requested', call.input.sessionID);
    const changed = new Promise(resolve => identity.onStaffCodeChange(next => {
      if (next === 'approval-test-user-2') resolve();
    }));
    await writeFile(identityFile, JSON.stringify({ account: { reportUserId: 'approval-test-user-2' } }));
    await changed;
    assert.equal(await call.result, 'blocked');
    assert.equal((await reply(approval.approvalId, 'allow')).status, 404);
    assert.equal(await invoke().result, 'blocked');
    await stream.reader.cancel(); await stream.reading; // MobileWork 账号切换时销毁旧订阅，厂商不会主动关闭旧流
    stream = await connect();
  });
  await t.test('SSE 断开或没有审批客户端时拒绝，不误放行', async () => {
    reset(); const call = invoke(); await stream.next('approval.requested', call.input.sessionID);
    await stream.reader.cancel(); await stream.reading;
    assert.equal(await call.result, 'blocked');
    assert.equal(await invoke().result, 'blocked');
    assert.equal((await pending()).length, 0);
  });
  await t.test('页面中止请求的信号穿过代理，插件终结等待', async () => {
    const controller = new AbortController();
    stream = await connect('test-session', controller.signal);
    reset(); const call = invoke(); await stream.next('approval.requested', call.input.sessionID);
    controller.abort(); await stream.reading.catch(() => {});
    assert.equal(await call.result, 'blocked');
    assert.equal((await pending()).length, 0);
  });
  await t.test('审计订阅不充当审批窗口；没有对应会话时立即拒绝', async () => {
    const audit = await api('stream');
    reset(); assert.equal(await invoke('invisible-session').result, 'blocked');
    await audit.body.cancel();
  });
  await t.test('32 条流可用，第 33 条拒绝，关闭后释放名额', async () => {
    const streams = [];
    try {
      for (let index = 0; index < 32; index++) {
        const response = await api('stream');
        assert.equal(response.status, 200, `第 ${index + 1} 条流`);
        const reader = response.body.getReader(); await reader.read(); streams.push(reader);
      }
      assert.equal((await api('stream')).status, 429);
      await streams.pop().cancel();
      // 通过另一条普通请求完成网络往返，再验证服务端关闭响应后的清理。
      await pending();
      const replacement = await api('stream'); assert.equal(replacement.status, 200);
      const reader = replacement.body.getReader(); await reader.read(); streams.push(reader);
    } finally { await Promise.all(streams.map(reader => reader.cancel())); }
  });
  assert.equal((await readFile(marker, 'utf8')).trim().split('\n').length, executions);
  await writeFile(path.join(output, 'integration-result.json'), JSON.stringify({
    passed: true, version: installed.version, run, executions,
    boundary: '真实安装器、插件 hook、HTTP/SSE 与代理函数；不包含桌面 UI 和实际引擎调度',
  }, null, 2) + '\n');
});
