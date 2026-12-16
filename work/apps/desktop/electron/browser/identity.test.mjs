import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { InnerBrowserSso } from './sso.mjs';
import { createInnerBrowserAutomation } from './automation.mjs';

function ownership() {
  let identity = { accountId: 'A' };
  const boundary = {
    capture: () => identity,
    assertCurrent: (owner) => { if (owner !== identity) throw new Error('execution_identity_stale'); },
  };
  return { boundary, change: () => { identity = { accountId: 'B' }; }, captureExecutionGuard: () => {
    const owner = boundary.capture(); return () => boundary.assertCurrent(owner);
  } };
}
function sso(options, owner) {
  const service = new InnerBrowserSso({ resolveOrigin: () => 'https://gateway.test', resolvePrefix: () => '/api',
    resolveToken: async () => 'token', systemListEnabled: true, ...options });
  service.executionBoundary = owner.boundary;
  return service;
}
const source = await readFile(new URL('./app.mjs', import.meta.url), 'utf8');
function appMethod(name, globals = {}) {
  const start = source.indexOf(`    async ${name}(`);
  assert.notEqual(start, -1);
  const end = source.indexOf('\n    /**', start);
  assert.notEqual(end, -1);
  return runInNewContext(`({ ${source.slice(start, end)} }).${name}`, globals);
}

test('SSO 等待令牌时换号，旧请求不能拿新令牌发送或导航', async () => {
  const owner = ownership(); const token = Promise.withResolvers(); const entered = Promise.withResolvers();
  let requests = 0; let navigations = 0;
  const service = sso({ resolveToken: () => { entered.resolve(); return token.promise; }, request: async () => { requests++; return Response.json({ code: 200, data: 'https://sso.test/?ticket=A' }); } }, owner);
  const pending = service.navigateByUrl({ url: 'https://business.test/' }, () => { navigations++; });
  await entered.promise; owner.change(); token.resolve('B-token');
  assert.equal((await pending).ok, false); assert.equal(requests, 0); assert.equal(navigations, 0);
});

test('SSO 旧列表响应晚回会关闭正文，不能覆盖新账号列表缓存', async () => {
  const owner = ownership(); const headers = Promise.withResolvers(); const entered = Promise.withResolvers();
  let requests = 0; let canceled = 0; let reads = 0;
  const service = sso({ request: async () => {
    if (++requests === 1) { entered.resolve(); return headers.promise; }
    return Response.json({ code: 200, data: [{ id: 2, urlPattern: 'https://b.test/', urlDesc: null }] });
  } }, owner);
  const old = service.listSystems(); await entered.promise; owner.change();
  const fresh = await service.listSystems(); assert.equal(fresh.systems[0].id, 2);
  headers.resolve({ ok: true, body: { cancel: async () => { canceled++; } }, json: async () => { reads++; return { code: 200, data: [{ id: 1, urlPattern: 'https://a.test/', urlDesc: null }] }; } });
  assert.equal((await old).ok, false); assert.equal(canceled, 1); assert.equal(reads, 0);
  assert.deepEqual(await service.listSystems(), fresh); assert.equal(requests, 2);
});

test('SSO 正文解析晚回不能执行导航', async () => {
  const owner = ownership(); const body = Promise.withResolvers(); const entered = Promise.withResolvers(); let navigations = 0;
  const service = sso({ request: async () => ({ ok: true, json: () => { entered.resolve(); return body.promise; } }) }, owner);
  const old = service.navigateByUrl({ url: 'https://business.test/' }, () => { navigations++; });
  await entered.promise; owner.change(); body.resolve({ code: 200, data: 'https://sso.test/?ticket=A' });
  assert.equal((await old).ok, false); assert.equal(navigations, 0);
});

for (const matched of [{ ok: true }, { ok: false, errorCode: 'unavailable', error: 'unavailable' }]) {
  test(`浏览器 SSO 匹配晚回（${matched.ok ? '匹配' : '降级'}），换号后不能打开旧会话`, async () => {
    const owner = ownership(); const lookup = Promise.withResolvers(); const entered = Promise.withResolvers();
    let opened = 0; let generated = 0; let finished = 0;
    const manager = { executionBoundary: owner.boundary, normalizeInnerBrowserUrl: value => value,
      windowManagerMap: new Map([['session-A', { beginActivity: () => () => { finished++; } }]]),
      innerBrowserSso: { matchSystemUrl: () => { entered.resolve(); return lookup.promise; } },
      openUrl: async () => { opened++; return { ok: true }; },
      navigateSsoByUrl: async () => { generated++; return { ok: true }; },
    };
    const old = appMethod('openUrlWithSso').call(manager, 'session-A', 'https://business.test/');
    const rejected = assert.rejects(old, /execution_identity_stale/);
    await entered.promise; owner.change(); lookup.resolve(matched); await rejected;
    assert.equal(opened, 0); assert.equal(generated, 0); assert.equal(finished, 1);
  });
}

test('工具等待目标页面时换号，不能申请控制权或发送网页命令', async () => {
  const owner = ownership(); const target = Promise.withResolvers(); const entered = Promise.withResolvers(); let controls = 0;
  const automation = createInnerBrowserAutomation({ captureExecutionGuard: owner.captureExecutionGuard,
    resolveActivePage: () => { entered.resolve(); return target.promise; } });
  const old = automation.execute({ sourceSessionId: 'session-A', tool: 'browser_snapshot', args: {} });
  await entered.promise; owner.change(); target.resolve({ ok: true, manager: { acquireAutomationControl: () => { controls++; throw new Error('must not run'); } } });
  assert.equal((await old).ok, false); assert.equal(controls, 0);
});

test('工具等待控制权时换号，归还迟到控制权且不附加调试器', async () => {
  const owner = ownership(); const control = Promise.withResolvers(); const entered = Promise.withResolvers(); let released = 0; let touched = 0;
  const contents = new Proxy({}, { get() { touched++; throw new Error('must not touch contents'); } });
  const automation = createInnerBrowserAutomation({ captureExecutionGuard: owner.captureExecutionGuard,
    resolveActivePage: async () => ({ ok: true, activeTabId: 1, contents,
      manager: { acquireAutomationControl: () => { entered.resolve(); return control.promise; } } }) });
  const old = automation.execute({ sourceSessionId: 'session-A', tool: 'browser_snapshot', args: {} });
  await entered.promise; owner.change(); control.resolve(() => { released++; });
  assert.equal((await old).ok, false); assert.equal(released, 1); assert.equal(touched, 0);
});

test('标签导航回包晚到，不能重新展开已被换号关闭的旧会话', async () => {
  const owner = ownership(); const ack = Promise.withResolvers(); const entered = Promise.withResolvers(); const notifications = [];
  const manager = { executionBoundary: owner.boundary, normalizeInnerBrowserUrl: value => value, activeWindowId: null,
    windowManagerMap: new Map([['session-A', { requestTabCommand: () => { entered.resolve(); return ack.promise; } }]]),
    mainWindow: { isDestroyed: () => false, webContents: { send: (...args) => notifications.push(args) } },
  };
  const old = appMethod('openUrl', { INNER_BROWSER_OPENED_CHANNEL: 'browser-opened' }).call(manager, 'session-A', 'https://business.test/');
  await entered.promise; owner.change(); manager.windowManagerMap.clear(); ack.resolve(true);
  assert.equal((await old).ok, false); assert.equal(manager.activeWindowId, null); assert.deepEqual(notifications, []);
});
