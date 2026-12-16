import { afterEach, expect, spyOn, test } from 'bun:test';
import * as fs from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from './server.js';
import type { ServerConfig } from './types.js';
import type { WorkdirOwnershipStore } from './workdir-ownership.js';
import { accountScopedPathEnvForRoot } from '@openwork/mobilework-paths';

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
async function fixture() {
  const outputs = fileURLToPath(new URL('../../../outputs/', import.meta.url));
  await fs.mkdir(outputs, { recursive: true });
  const root = await fs.mkdtemp(join(outputs, 'bootstrap-contract-'));
  cleanups.push(() => fs.rm(root, { recursive: true, force: true }));
  const ownership: WorkdirOwnershipStore = { accountId: () => 'account-A', assertClaimable: async () => {}, claim: async () => {}, release: async () => {}, transfer: async () => {} };
  const config: ServerConfig = { host: '127.0.0.1', port: 0, token: 'client', hostToken: 'host', corsOrigins: ['*'], workspaces: [], authorizedRoots: [], defaultWorkspaceBootstrap: { state: 'pending' }, readOnly: false, startedAt: Date.now(), tokenSource: 'cli', hostTokenSource: 'cli', logFormat: 'pretty', logRequests: false, configPath: join(root, 'server.json'), workspaceOwnership: ownership };
  await fs.writeFile(config.configPath!, JSON.stringify({ workspaces: [], authorizedRoots: [], defaultWorkspaceBootstrap: { state: 'pending' } }));
  const env = accountScopedPathEnvForRoot(join(root, 'account'));
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  const server = await startServer(config).finally(() => { for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  cleanups.push(async () => server.stop());
  const request = (path: string, body?: unknown, method = 'POST') => fetch(`http://127.0.0.1:${server.port}${path}`, { method, headers: { 'X-OpenWork-Host-Token': 'host', Authorization: 'Bearer client', 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const persisted = async () => JSON.parse(await fs.readFile(config.configPath!, 'utf8'));
  return { root, config, request, persisted };
}

test('HTTP bootstrap 提交失败不泄露 completed，重试及重放只登记一个默认空间', async () => {
  const f = await fixture();
  const original = fs.rename;
  const rename = spyOn(fs, 'rename').mockImplementation(async (from, to) => { if (to === f.config.configPath) throw new Error('R2 登记提交失败'); return original(from, to); });
  cleanups.push(async () => rename.mockRestore());
  const body = { rootPath: join(f.root, 'default') };
  expect((await f.request('/workspaces/bootstrap', body)).status).toBe(500);
  expect(f.config.workspaces).toHaveLength(0);
  expect(f.config.defaultWorkspaceBootstrap).toEqual({ state: 'pending' });
  expect((await f.persisted()).defaultWorkspaceBootstrap).toEqual({ state: 'pending' });
  rename.mockRestore();
  const responses = await Promise.all([f.request('/workspaces/bootstrap', body), f.request('/workspaces/bootstrap', body)]);
  for (const response of responses) expect(response.status).toBe(200);
  expect(f.config.workspaces).toHaveLength(1);
  expect((await f.persisted()).workspaces).toHaveLength(1);
  expect((await f.persisted()).defaultWorkspaceBootstrap).toEqual({ state: 'completed' });
  expect(await (await f.request('/workspaces/bootstrap', body)).json()).toEqual({ outcome: 'skipped', workspaceId: null, state: 'completed' });
});

test('HTTP 删除登记被文件写入暂停时，随后排队的被动准备读取 suppressed', async () => {
  const f = await fixture();
  const body = { rootPath: join(f.root, 'default') };
  expect((await f.request('/workspaces/bootstrap', body)).status).toBe(200);
  const id = f.config.workspaces[0].id;
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const original = fs.rename;
  const rename = spyOn(fs, 'rename').mockImplementation(async (from, to) => { if (to === f.config.configPath) { entered.resolve(); await release.promise; } return original(from, to); });
  cleanups.push(async () => { release.resolve(); rename.mockRestore(); });
  const deleting = f.request(`/workspaces/${id}`, undefined, 'DELETE');
  await entered.promise;
  const bootstrap = f.request('/workspaces/bootstrap', body);
  release.resolve();
  expect((await deleting).status).toBe(200);
  expect(await (await bootstrap).json()).toEqual({ outcome: 'skipped', workspaceId: null, state: 'suppressed' });
  expect(f.config.workspaces).toHaveLength(0);
  expect((await f.persisted()).defaultWorkspaceBootstrap).toEqual({ state: 'suppressed' });
});

test('HTTP automation 并发及重放沿用同一分配，固定执行空间被删不能改投新空间', async () => {
  const f = await fixture();
  expect((await f.request('/workspaces/bootstrap', { rootPath: join(f.root, 'default') })).status).toBe(200);
  const body = { accountId: 'account-A', jobId: 'job-1', name: '固定任务', useDefaultWorkspace: true, createdAt: 1793836800000 };
  const responses = await Promise.all([f.request('/workspaces/automation', body), f.request('/workspaces/automation', body)]);
  for (const response of responses) expect(response.status).toBe(200);
  const result = await responses[0].json();
  const repeated = await (await f.request('/workspaces/automation', body)).json();
  expect(repeated.autoWorkspaceId).toBe(result.autoWorkspaceId);
  expect(f.config.workspaces.filter(workspace => workspace.automationKey)).toHaveLength(1);
  expect((await f.request(`/workspaces/${result.autoWorkspaceId}`, undefined, 'DELETE')).status).toBe(200);
  const deleted = await f.request('/workspaces/automation', { ...body, executionWorkspaceId: result.autoWorkspaceId });
  expect(deleted.status).toBe(404);
  expect(f.config.workspaces.filter(workspace => workspace.automationKey)).toHaveLength(0);
  const mismatch = await f.request('/workspaces/automation', { ...body, accountId: 'account-B' });
  expect(mismatch.status).toBe(409);
});
