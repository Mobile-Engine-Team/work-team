// MAF 执行身份回归：执行真实 moderate，仅替换云配置、token 和内网请求。
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import path from 'node:path';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { moderate, moderateFromRequest, setMafAccessTokenResolver, setMafConfigResolver, setMafModelsPath,
  setMafExecutionBoundary, revokeMafRequests } from './maf.mjs';
import { setIntranetFetchForTest } from './intranet-fetch.mjs';
import { DEFAULT_MAF_SCREENING } from '@openwork/maf-shield/host-contract';
import { assertExecutionIdentity } from '@openwork/types/execution-identity';
const gate = () => Promise.withResolvers();
const account = name => ({ accountId: name, authSessionId: name.repeat(32), identityGeneration: name === 'A' ? 1 : 2 });
const cloud = () => ({ enabled: true, url: 'https://maf-review.invalid/check', screening: DEFAULT_MAF_SCREENING });
const body = { Message: { Role: 'user', Content: 'A 的内容' } };
const answer = { attack: 0, category: 0, reason: '', errmsg: '' };
let root, current, calls, releases;
const options = { concurrency: false, timeout: 3000 };
function changeIdentity() { revokeMafRequests(); current = account('B'); }
function deferred() { const waiting = gate(); releases.push(() => waiting.resolve(null)); return waiting; }
beforeEach(async () => {
  const outputs = path.resolve('outputs'); await mkdir(outputs, { recursive: true });
  root = await mkdtemp(path.join(outputs, 'maf-identity-test-'));
  current = account('A'); calls = []; releases = [];
  const models = path.join(root, 'models.json');
  await writeFile(models, JSON.stringify({ _schema: 3, models: [], defaultDisabled: [], officialMaf: true }));
  setMafModelsPath(models);
  setMafExecutionBoundary({ capture: () => current, assertCurrent: expected => assertExecutionIdentity(expected, current) });
  setMafConfigResolver(async () => cloud());
  setMafAccessTokenResolver(async () => `TOKEN_${current.accountId}`);
  setIntranetFetchForTest(async (_url, init) => { calls.push(init); return Response.json(answer); });
});
afterEach(async () => {
  revokeMafRequests(); for (const release of releases) release();
  setMafExecutionBoundary(null); setMafConfigResolver(async () => null);
  setMafAccessTokenResolver(); setMafModelsPath(''); setIntranetFetchForTest();
  await rm(root, { recursive: true, force: true });
});

test('等待云配置时撤销立即结束，迟到配置不得继续取 token 或出网', options, async () => {
  const entered = gate(), waiting = deferred(); let tokenCalls = 0;
  setMafConfigResolver(() => { entered.resolve(); return waiting.promise; });
  setMafAccessTokenResolver(async () => { tokenCalls++; return 'TOKEN_B'; });
  const pending = moderate(body); const rejected = assert.rejects(pending);
  await entered.promise; changeIdentity(); await rejected;
  waiting.resolve(cloud()); await new Promise(resolve => setImmediate(resolve));
  assert.equal(tokenCalls, 0); assert.deepEqual(calls, []);
});

test('等待 token 时撤销立即结束，迟到 B token 不得发送 A 正文', options, async () => {
  const entered = gate(), waiting = deferred();
  setMafAccessTokenResolver(() => { entered.resolve(); return waiting.promise; });
  const pending = moderate(body); const rejected = assert.rejects(pending);
  await entered.promise; changeIdentity(); await rejected;
  waiting.resolve('TOKEN_B'); await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, []);
});

test('请求正文读取前捕获的 owner 在读取结束后过期，moderate 不重新绑定 B', options, async () => {
  const input = deferred();
  const pending = moderateFromRequest(() => input.promise);
  const rejected = assert.rejects(pending, { causeCode: 'execution_identity_stale' });
  changeIdentity(); input.resolve({ request: body }); await rejected; assert.deepEqual(calls, []);
});

test('响应头恰好晚于撤销到达，拒绝结果并取消未消费的响应体', options, async () => {
  const entered = gate(), waiting = deferred(); let cancelled = false;
  setIntranetFetchForTest((_url, init) => { calls.push(init); entered.resolve(); return waiting.promise; });
  const pending = moderate(body); const rejected = assert.rejects(pending);
  await entered.promise; changeIdentity();
  const response = new Response(new ReadableStream({ cancel() { cancelled = true; } }));
  waiting.resolve(response); await rejected;
  assert.equal(calls[0].signal.aborted, true);
  assert.equal(cancelled, true, '晚到响应已由调用方取得，抛错前必须释放正文');
});

test('响应正文解析期间撤销，迟到审核结果不得交给新身份', options, async () => {
  const entered = gate();
  /** @type {ReadableStreamDefaultController<Uint8Array> | undefined} */
  let stream;
  setIntranetFetchForTest(async (_url, init) => {
    calls.push(init);
    return new Response(new ReadableStream({ start(controller) { stream = controller; entered.resolve(); } }));
  });
  const pending = moderate(body); const rejected = assert.rejects(pending);
  await entered.promise; await new Promise(resolve => setImmediate(resolve)); changeIdentity();
  if (!stream) throw new Error("响应流没有就绪");
  stream.enqueue(new TextEncoder().encode(JSON.stringify(answer))); stream.close();
  await rejected; assert.equal(calls[0].signal.aborted, true);
});

test('同一身份的普通审核仍使用原 token、正文和判定', options, async () => {
  const result = await moderate(body);
  assert.equal(result.Result.Decision.DecisionType, 1);
  assert.equal(new Headers(calls[0].headers).get('authorization'), 'Bearer TOKEN_A');
  assert.equal(JSON.parse(calls[0].body).request_body, 'A 的内容');
});
