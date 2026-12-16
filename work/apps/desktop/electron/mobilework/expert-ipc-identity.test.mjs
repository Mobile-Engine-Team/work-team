import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import * as store from './store.mjs';
import { registerMobileWorkIpc } from './ipc.mjs';
import { syncExpertPackageToStore } from './expert-global-publish.mjs';
import { inspectMyExpertPackage } from './my-experts.mjs';
import { bindAccountScopedPaths } from '../account-scoped-env.mjs';
import { createDesktopPathContext } from '../desktop-path-context.mjs';
import { setVaultKeyAdapter, _resetVaultKeyAdapter } from './secret-vault.mjs';

const exists = file => fs.stat(file).then(() => true, () => false);
const slug = 'identity-delete-expert';
async function seedExpert(accountId) {
  await store.saveSession({ id: accountId, username: accountId }, true);
  const packageDir = path.join(process.env.MOBILEWORK_MY_EXPERTS_DIR, slug);
  const poolFile = path.join(process.env.MOBILE_CODER_CONFIG_DIR, 'agents', 'identity-delete-agent.md');
  await fs.mkdir(path.join(packageDir, '.opencode', 'agents'), { recursive: true });
  await fs.writeFile(path.join(packageDir, 'expert.json'), JSON.stringify({ slug, type: 'expert', name: accountId, agent: { id: 'identity-delete-agent' } }));
  await fs.writeFile(path.join(packageDir, '.opencode', 'agents', 'identity-delete-agent.md'), `${accountId}\n`);
  assert.equal((await syncExpertPackageToStore({ kind: 'personal', slug, packageDir })).ok, true);
  assert.equal(await exists(poolFile), true);
  return { packageDir, poolFile };
}

test('专家删除 IPC 在换号前完成 A 源包和全局投影，B 同名专家保持完整', async t => {
  await fs.mkdir(path.resolve('outputs'), { recursive: true });
  const root = await fs.mkdtemp(path.resolve('outputs/expert-ipc-identity-'));
  const previousEnv = { ...process.env };
  const paths = createDesktopPathContext({ systemHomeDir: path.join(root, 'home'), userDataDir: path.join(root, 'electron'), dev: false });
  bindAccountScopedPaths(paths);
  store.configureMobileworkStore(paths.persistent.rootDir);
  setVaultKeyAdapter({ getDek: () => Buffer.from('0123456789abcdef0123456789abcdef', 'hex') });
  const removing = Promise.withResolvers(); const entered = Promise.withResolvers();
  let remove;
  try {
    const a = await seedExpert('expert-A'); const b = await seedExpert('expert-B');
    await store.saveSession({ id: 'expert-A', username: 'A' }, true);
    const identity = store.captureExecutionIdentity();
    const inspected = await inspectMyExpertPackage(slug); assert.equal(inspected.ok, true);
    /** @type {((event: unknown, channel: string, ...args: any[]) => Promise<any>) | undefined} */
    let invoke;
    registerMobileWorkIpc({ handle(_channel, handler) { invoke = handler; } });
    if (!invoke) throw new Error("expert IPC 没有注册");
    const original = fs.rm;
    remove = t.mock.method(fs, 'rm', async (file, options) => {
      if (String(file).startsWith(path.dirname(a.packageDir)) && String(file).includes('.mobilework-deleting-')) {
        entered.resolve(); await removing.promise;
      }
      return original(file, options);
    });
    syncBuiltinESMExports();
    const deleting = invoke(null, 'myExperts:delete', { slug, expectedKind: 'expert', expectedRevision: inspected.revision }, { expectedIdentity: identity });
    await entered.promise;
    let committed = false;
    const switched = store.saveSession({ id: 'expert-B', username: 'B' }, true).then(() => { committed = true; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(committed, false, 'B 必须等待 A 的完整本地文件组');
    assert.equal(process.env.MOBILEWORK_MY_EXPERTS_DIR, path.dirname(a.packageDir));
    removing.resolve();
    const result = await deleting; await switched;
    assert.equal(result.ok, false); assert.equal(result.error.causeCode, 'execution_identity_stale');
    assert.equal(await exists(a.packageDir), false); assert.equal(await exists(a.poolFile), false);
    assert.equal(await exists(b.packageDir), true); assert.equal(await fs.readFile(b.poolFile, 'utf8'), 'expert-B\n');
    assert.equal(process.env.MOBILEWORK_MY_EXPERTS_DIR, path.dirname(b.packageDir));
  } finally {
    removing.resolve(); remove?.mock.restore(); syncBuiltinESMExports();
    store.setBeforeIdentityChange(null); store._resetConfigDir(); bindAccountScopedPaths(null); _resetVaultKeyAdapter();
    for (const key of Object.keys(process.env)) if (!(key in previousEnv)) delete process.env[key];
    Object.assign(process.env, previousEnv);
    await fs.rm(root, { recursive: true, force: true });
  }
});

// 主进程引入 Electron，沿浏览器既有测试方式直接执行当前源文件中的真实边界。
const { runInNewContext } = await import('node:vm');
const mainSource = await fs.readFile(new URL('../main.mjs', import.meta.url), 'utf8');
const expertRouteStart = mainSource.indexOf('      const identity = captureExecutionIdentity();\n      const assertCurrent = () => assertExecutionIdentityCurrent(identity);\n      const readBody = async () => {');
const expertRouteEnd = mainSource.indexOf('      if (request.method === "GET" && url.pathname === "/snapshot")', expertRouteStart);
assert.ok(expertRouteStart >= 0 && expertRouteEnd > expertRouteStart);

test('专家 HTTP 正文读取前固定身份，正文晚回不能进入新账号文件组', async () => {
  const body = Promise.withResolvers(); const entered = Promise.withResolvers();
  let current = 'A'; let groups = 0; let routed = 0; let responded = 0;
  const route = runInNewContext(`(async () => { ${mainSource.slice(expertRouteStart, expertRouteEnd)} })`, {
    captureExecutionIdentity: () => current,
    assertExecutionIdentityCurrent: identity => { if (identity !== current) throw new Error('execution_identity_stale'); },
    readJsonRequestBody: () => { entered.resolve(); return body.promise; },
    request: { method: 'POST' }, url: { pathname: '/expert-manager/create-proposal' }, response: {},
    withIdentityFileGroup: async (_identity, operation) => { groups++; return operation(); },
    runInSkillFileScope: operation => operation(),
    routeExpertManagerControl: async () => { routed++; return { statusCode: 200, body: {} }; },
    expertManagerControlHost: {}, sendJsonResponse: () => { responded++; },
  });
  const old = route(); const rejected = assert.rejects(old, /execution_identity_stale/);
  await entered.promise; current = 'B'; body.resolve({ sessionID: 'session-A' }); await rejected;
  assert.equal(groups, 0); assert.equal(routed, 0); assert.equal(responded, 0);
});

test('换号钩子等旧文件组结束后清绑定和提案，旧任务不能在清理之后复活登记', async () => {
  const { setExpertSessionBinding, resolveExpertSessionBinding, resetExpertSessionBindings } = await import('./expert-session-bindings.mjs');
  const start = mainSource.indexOf('setBeforeIdentityChange((event) => {');
  const end = mainSource.indexOf('\n\nlet runtimeBootstrapPromise', start);
  assert.ok(start >= 0 && end > start);
  /** @type {((input: { reason: string, previousGeneration: number, identityGeneration: number }) => Promise<unknown>) | undefined} */
  let hook; const draining = Promise.withResolvers(); const order = [];
  const noop = () => {};
  const globals = {
    setBeforeIdentityChange: fn => { hook = fn; }, revokeModelProxyRequests: noop, revokeMafRequests: noop,
    abortSeedanceForIdentityChange: noop, stopMafSessionDegrade: noop,
    promptEnhancement: { cancelAll: noop }, browserPanel: { destroyBrowserView: noop },
    browserWindowManager: { windowManagerMap: new Map(), closeBrowser: noop },
    searchCredentials: { clear: noop }, mafCredentials: { clear: noop }, modelPolicies: { clear: noop },
    clearModelPolicySessions: noop, stopKnowledgeCloudSync: noop, resetLingxiForIdentityChange: noop,
    runtimeManager: { revokeIdentity: async () => {} },
    drainIdentityFileGroups: () => draining.promise,
    resetExpertSessionBindings: () => { order.push('clear-bindings'); resetExpertSessionBindings(); },
    clearExpertManagerProposals: async () => { order.push('clear-proposals'); },
  };
  runInNewContext(mainSource.slice(start, end), globals);
  try {
    if (!hook) throw new Error("identity change hook 没有注册");
    const cleanup = hook({ reason: 'login', previousGeneration: 1, identityGeneration: 2 });
    await new Promise(resolve => setImmediate(resolve)); assert.deepEqual(order, []);
    assert.equal(setExpertSessionBinding({ sessionId: 'session-A', workspaceId: 'workspace-A', kind: 'expert', slug,
      primaryAgentId: 'agent-A', displayName: 'A', revision: 'revision-A' }).ok, true);
    order.push('old-group-finished'); draining.resolve(); await cleanup;
    assert.deepEqual(order, ['old-group-finished', 'clear-bindings', 'clear-proposals']);
    assert.equal(resolveExpertSessionBinding('session-A'), null);
  } finally { draining.resolve(); resetExpertSessionBindings(); }
});

test('HTTP execute 的身份检查穿过控制命令封装，窗口晚回不得派发旧操作', async () => {
  const start = mainSource.indexOf('async function evaluateOpenworkControl(');
  const end = mainSource.indexOf('\nasync function startUiControlServer()', start);
  assert.ok(start >= 0 && end > start);
  let current = 'A'; let dispatched = 0; let focused = 0;
  const window = Promise.withResolvers(); const entered = Promise.withResolvers();
  const run = runInNewContext(`(() => { ${mainSource.slice(start, end)}; return runOpenworkControlCommand; })()`, {
    createMainWindow: () => { entered.resolve(); return window.promise; },
    revealFromLoginHidden: () => { focused++; },
    jsonForJavaScript: value => JSON.stringify(JSON.stringify(value === undefined ? null : value)),
  });
  const pending = run('execute', { actionId: 'inner_browser.open_url', args: { sourceSessionId: 'session-A', url: 'https://business.test/' } }, {
    assertCurrent: () => { if (current !== 'A') throw new Error('execution_identity_stale'); },
  });
  const rejected = assert.rejects(pending, /execution_identity_stale/);
  await entered.promise; current = 'B'; window.resolve({ show() { focused++; }, isMinimized: () => false, focus() { focused++; },
    webContents: { executeJavaScript() { dispatched++; return { ok: true }; } } });
  await rejected; assert.equal(dispatched, 0); assert.equal(focused, 0);
});
