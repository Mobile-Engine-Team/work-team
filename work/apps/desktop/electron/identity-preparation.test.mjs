// 账号准备回归：真实身份存储、准备缓存和技能安装；只替换可控暂停点。
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createIdentityPreparation } from './identity-preparation.mjs';
import * as store from './mobilework/store.mjs';
import { runInSkillFileScope, sharedSkillRoot, installSkillDirectory } from './mobilework/skill-filesystem.mjs';
const gate = () => Promise.withResolvers();
const options = { concurrency: false, timeout: 5000 };
let root, env, release;
beforeEach(async () => {
  env = { ...process.env }; release = [];
  await mkdir('outputs', { recursive: true }); root = await mkdtemp(path.resolve('outputs/identity-preparation-test-'));
  store.configureMobileworkStore(path.join(root, 'store')); store.setBeforeIdentityChange(() => {});
});
afterEach(async () => {
  for (const fn of release) fn(); store.setBeforeIdentityChange(null); store._resetConfigDir();
  for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
  Object.assign(process.env, env); await rm(root, { recursive: true, force: true });
});
function waitPoint() { const waiting = gate(); release.push(() => waiting.resolve()); return waiting; }
const skillRoot = name => path.join(root, name, 'skills');
async function login(name) { await store.saveSession({ id: name, authType: 'password' }, true); process.env.MOBILEWORK_SKILLS_DIR = skillRoot(name); }
const files = (identity, operation) => store.withIdentityFileGroup(identity, () => runInSkillFileScope(operation));

test('未登录准备不运行也不缓存，首次登录后正常执行', options, async () => {
  let calls = 0;
  const ensure = createIdentityPreparation({ capture: store.captureExecutionIdentity, files, prepare: async () => { calls++; return true; } });
  assert.throws(() => ensure(), { causeCode: 'execution_identity_stale' }); assert.equal(calls, 0);
  await login('A'); assert.equal(await ensure(), true); assert.equal(calls, 1);
});

test('同身份共享在途与完成结果，换号准备重新执行；旧文件组排空前不提交 B', options, async () => {
  await login('A'); const entered = gate(), waiting = waitPoint(), writes = [], events = [];
  const ensure = createIdentityPreparation({ capture: store.captureExecutionIdentity, files, prepare: async identity => {
    const folder = sharedSkillRoot(); events.push(`bundled-start-${identity.accountId}`);
    if (identity.accountId === 'A') { entered.resolve(); await waiting.promise; }
    assert.equal(sharedSkillRoot(), folder);
    await mkdir(folder, { recursive: true }); await writeFile(path.join(folder, 'prepared'), identity.accountId);
    writes.push(folder); events.push(`bundled-end-${identity.accountId}`); return folder;
  } });
  const first = ensure(); assert.equal(ensure(), first); await entered.promise;
  let switched = false; const switching = login('B').then(() => { switched = true; });
  await new Promise(resolve => setImmediate(resolve)); assert.equal(switched, false);
  assert.equal(store.identitySnapshot().identity, null); assert.equal(store.identitySnapshot().phase, 'cleaning');
  waiting.resolve(); await first; await switching;
  const second = ensure(); assert.notEqual(second, first);
  await second.then(() => events.push('cloud-B')); assert.equal(ensure(), second);
  assert.deepEqual(writes, [skillRoot('A'), skillRoot('B')]);
  assert.ok(events.indexOf('bundled-end-B') < events.indexOf('cloud-B'));
  assert.equal(await readFile(path.join(skillRoot('A'), 'prepared'), 'utf8'), 'A');
  assert.equal(await readFile(path.join(skillRoot('B'), 'prepared'), 'utf8'), 'B');
});

test('失败不永久缓存，同身份显式重试可重新准备', options, async () => {
  await login('A'); let calls = 0;
  const ensure = createIdentityPreparation({ capture: store.captureExecutionIdentity, files, prepare: async () => {
    if (++calls === 1) throw new Error('磁盘暂时不可读'); return 'ready';
  } });
  await assert.rejects(ensure(), /磁盘暂时不可读/); assert.equal(await ensure(), 'ready'); assert.equal(calls, 2);
});

test('旧 A 失败回调不能清空已建立的 B 缓存', options, async () => {
  let identity = { accountId: 'A', authSessionId: 'A', identityGeneration: 1 };
  const waiting = waitPoint(); let calls = 0;
  const ensure = createIdentityPreparation({ capture: () => identity, files: (_identity, operation) => Promise.resolve().then(operation),
    prepare: async owner => { calls++; if (owner.accountId === 'A') { await waiting.promise; throw new Error('旧 A 失败'); } return 'B-ready'; } });
  const first = ensure(); const rejected = assert.rejects(first, /旧 A 失败/);
  await new Promise(resolve => setImmediate(resolve)); identity = { accountId: 'B', authSessionId: 'B', identityGeneration: 2 };
  const second = ensure(); assert.equal(await second, 'B-ready'); waiting.resolve(); await rejected;
  assert.equal(ensure(), second); assert.equal(calls, 2);
});

test('技能作用域固定目标和暂存根，外部环境变化不改变安装与清理路径', options, async () => {
  await login('A'); const entered = gate(), waiting = waitPoint(), staging = [];
  const source = path.join(root, 'source'); await mkdir(source, { recursive: true });
  await writeFile(path.join(source, 'SKILL.md'), '---\nname: example\ndescription: 审查测试技能\n---\n内容');
  const pending = runInSkillFileScope(async () => {
    entered.resolve(); await waiting.promise;
    return installSkillDirectory(source, path.join(sharedSkillRoot(), 'example'), { fileOps: {
      mkdtemp: async prefix => { staging.push(prefix); return mkdtemp(prefix); },
    } });
  });
  await entered.promise; process.env.MOBILEWORK_SKILLS_DIR = skillRoot('B'); waiting.resolve(); await pending;
  assert.equal(await readFile(path.join(skillRoot('A'), 'example/SKILL.md'), 'utf8'), await readFile(path.join(source, 'SKILL.md'), 'utf8'));
  assert.ok(staging.every(prefix => prefix.startsWith(path.join(root, 'A', 'skill-staging'))));
  await assert.rejects(readdir(skillRoot('B')), { code: 'ENOENT' });
  assert.deepEqual(await readdir(path.join(root, 'A', 'skill-staging')), []);
});
