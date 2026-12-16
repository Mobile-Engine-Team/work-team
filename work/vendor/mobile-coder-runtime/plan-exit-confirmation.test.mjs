import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { applyPlanExitConfirmationPatch } from './patch-plan-exit-confirmation.mjs';
import { hasStaleDependencies, installInputsDigest } from './install-dependencies.mjs';

const repo = resolve(import.meta.dirname, '../..');
const archive = join(repo, 'vendor/mobile-coder/mobile-coder-engine-0.1.2.tgz');
const originalPlan = execFileSync('tar', ['-xOf', archive, 'package/src/tool/plan.ts'], { encoding: 'utf8' });
const originalQuestion = execFileSync('tar', ['-xOf', archive, 'package/src/question/index.ts'], { encoding: 'utf8' });
const parent = join(repo, 'outputs/plan-confirmation-tests');
mkdirSync(parent, { recursive: true });

function fixture(t, source = originalPlan) {
  const root = mkdtempSync(join(parent, 'runtime-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, 'node_modules/@mobile-coder/engine/src/tool/plan.ts');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, source);
  return { root, file };
}

test('原包补丁幂等、保留 Windows 换行，不改硬链接的其他副本', t => {
  const { root, file } = fixture(t, originalPlan.replaceAll('\n', '\r\n'));
  const linked = join(root, 'original.ts');
  linkSync(file, linked);
  assert.equal(applyPlanExitConfirmationPatch(root), 'patched');
  const patched = readFileSync(file, 'utf8');
  assert.equal(applyPlanExitConfirmationPatch(root), 'already');
  assert.equal(readFileSync(file, 'utf8'), patched);
  assert.equal(readFileSync(linked, 'utf8'), originalPlan.replaceAll('\n', '\r\n'));
  assert.ok(patched.includes('\r\n'));
  assert.doesNotMatch(patched.replaceAll('\r\n', ''), /\n/);
  assert.equal(patched.split('export const PlanEnterTool')[1], originalPlan.replaceAll('\n', '\r\n').split('export const PlanEnterTool')[1]);
});

test('供方源码漂移时报错且不写入半份补丁', t => {
  const changed = originalPlan.replace('15 秒无响应将保持 plan 模式', '20 秒无响应将保持 plan 模式');
  const { root, file } = fixture(t, changed);
  assert.throws(() => applyPlanExitConfirmationPatch(root), /无法套用/);
  assert.equal(readFileSync(file, 'utf8'), changed);
});

test('补丁变更使安装摘要失效，不能沿用旧引擎', t => {
  const { root } = fixture(t);
  writeFileSync(join(root, 'package.json'), '{}');
  const patch = join(root, 'patch-plan-exit-confirmation.mjs');
  writeFileSync(patch, 'before');
  writeFileSync(join(root, 'node_modules/.mobilework-install-inputs.json'), JSON.stringify({ digest: installInputsDigest({ cwd: root }) }));
  assert.equal(hasStaleDependencies({ cwd: root }), false);
  writeFileSync(patch, 'after');
  assert.equal(hasStaleDependencies({ cwd: root }), true);
});

// 执行原包的真实 Plan 工具与 Question 状态机；仅替换存储、事件总线和配置边界，时钟可推进。
function runtime(t, { locale = 'zh-CN', returnAgent = 'build', permissionMode = 'normal', patched = true } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { root, file } = fixture(t);
  if (patched) applyPlanExitConfirmationPatch(root);
  const events = [], messages = [], parts = [];
  const asked = Promise.withResolvers();
  let nextId = 0;
  const schema = {};
  for (const method of ['string', 'number', 'boolean', 'object', 'array', 'optional', 'describe', 'meta']) schema[method] = () => schema;
  const strip = source => stripTypeScriptTypes(source.replace(/^import .+\n/gm, '').replace(/^export /gm, ''), { mode: 'transform' });
  const { Question, PlanExitTool, PlanEnterTool } = runInNewContext(`${strip(originalQuestion)}\n${strip(readFileSync(file, 'utf8'))}\n({ Question, PlanExitTool, PlanEnterTool })`, {
    z: schema, setTimeout, clearTimeout, Date,
    Bus: { publish: (event, info) => { events.push({ event, info }); if (event === 'question.asked') asked.resolve(info); } },
    BusEvent: { define: name => name },
    Identifier: { ascending: prefix => `${prefix}_${++nextId}`, schema: () => schema },
    Instance: { state: init => { let value; return () => value ??= init(); } },
    Log: { create: () => ({ info() {}, warn() {} }) },
    Tool: { define: (_name, tool) => tool },
    Config: { get: async () => ({ locale }) },
    Session: { get: async () => ({}), plan: () => '/plans/approved.md', updateInfo: async info => messages.push(info), updatePart: async part => parts.push(part) },
    Message: { stream: async function* () { yield { info: { role: 'user', agent: returnAgent, model: { providerID: 'fixture', modelID: 'test' } } }; } },
    Provider: { defaultModel: () => { throw new Error('不应丢失已有模型'); } },
    Bun: { file: () => ({ exists: async () => false }) },
    EXIT_DESCRIPTION: '', ENTER_DESCRIPTION: '',
  });
  const controller = new AbortController();
  const ctx = { sessionID: 'session_test', messageID: 'message_test', callID: 'call_test', permissionMode, abort: controller.signal, metadata: async () => {} };
  return { Question, PlanExitTool, PlanEnterTool, ctx, controller, events, messages, parts, asked: asked.promise };
}

test('原包复现：退出计划 15 秒无响应会自动跳过', async t => {
  const r = runtime(t, { patched: false });
  const done = r.PlanExitTool.execute({}, r.ctx);
  const request = await r.asked;
  assert.equal(request.expiresAt - Date.now(), 15_000);
  t.mock.timers.tick(15_001);
  assert.equal((await done).metadata.switched, false);
  assert.equal((await r.Question.list()).length, 0);
});

for (const [locale, answer] of [['zh-CN', '同意'], ['en-US', 'Yes']]) {
  test(`${locale}：等待超过 15 秒及一天后仍可同意，并恢复原执行智能体`, async t => {
    const r = runtime(t, { locale, returnAgent: 'expert-test' });
    let settled = false;
    const done = r.PlanExitTool.execute({}, r.ctx).then(result => { settled = true; return result; });
    const request = await r.asked;
    assert.equal(request.expiresAt, undefined);
    assert.doesNotMatch(request.questions[0].question, /15|无响应|no response/);
    await assert.rejects(r.Question.reply({ requestID: request.id, answers: [[]] }), r.Question.InvalidReplyError);
    await assert.rejects(r.Question.reject(request.id), r.Question.NotDismissibleError);
    for (const elapsed of [15_001, 86_400_000]) {
      t.mock.timers.tick(elapsed);
      assert.equal((await r.Question.list())[0].id, request.id);
      assert.equal(settled, false);
      assert.equal(r.messages.length, 0);
    }
    assert.equal(await r.Question.reply({ requestID: request.id, answers: [[answer]] }), true);
    assert.equal((await done).metadata.agent, 'expert-test');
    assert.equal(r.messages.length, 1);
    assert.equal(r.messages[0].agent, 'expert-test');
    assert.equal(r.messages[0].permissionMode, 'normal');
    assert.equal(r.parts[0].synthetic, true);
    assert.equal((await r.Question.list()).length, 0);
    assert.equal(await r.Question.reply({ requestID: request.id, answers: [[answer]] }), false);
  });
}

for (const action of ['skip', 'abort']) {
  test(`${action}：超时窗口之后仍能结束等待，且不开始执行`, async t => {
    const r = runtime(t);
    const done = r.PlanExitTool.execute({}, r.ctx);
    const request = await r.asked;
    t.mock.timers.tick(30_000);
    if (action === 'skip') await r.Question.reply({ requestID: request.id, answers: [['跳过']] });
    else r.controller.abort();
    assert.equal((await done).metadata.switched, false);
    assert.equal(r.messages.length, 0);
    assert.equal((await r.Question.list()).length, 0);
    assert.equal(r.events.at(-1).event, action === 'skip' ? 'question.replied' : 'question.rejected');
  });
}

test('全自动模式仍直接执行，不创建确认请求', async t => {
  const r = runtime(t, { permissionMode: 'yolo' });
  assert.equal((await r.PlanExitTool.execute({}, r.ctx)).metadata.switched, true);
  assert.equal(r.events.length, 0);
  assert.equal(r.messages[0].permissionMode, 'yolo');
});

test('进入计划的确认仍遵守原有超时，不被退出计划的修复改变', async t => {
  const r = runtime(t);
  const done = r.PlanEnterTool.execute({}, r.ctx);
  const request = await r.asked;
  assert.equal(request.expiresAt - Date.now(), 15_000);
  t.mock.timers.tick(15_001);
  assert.equal((await done).metadata.switched, false);
});
