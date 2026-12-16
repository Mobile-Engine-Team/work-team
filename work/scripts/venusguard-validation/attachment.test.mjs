import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL, fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const run = await mkdtemp(path.join(repo, 'outputs/venusguard-validation/attachment-'));
process.env.VENUSGUARD_DATA_DIR = path.join(run, 'data');
process.env.VENUSGUARD_LOG_DIR = path.join(run, 'logs');
process.env.MOBILEWORK_HOST_ROOT = run;
await mkdir(process.env.VENUSGUARD_DATA_DIR);
const load = file => import(pathToFileURL(path.join(repo, 'outputs/venusguard-validation/runtime/dist', file)).href);
const [db, config, rules, scanner, sensitive, injection, bus] = await Promise.all([
  load('core/local-db.js'), load('core/config.js'), load('core/rule-engine.js'), load('server/attachment-scanner.js'),
  load('core/sensitive-scanner.js'), load('core/injection-scanner.js'), load('core/audit-bus.js'),
]);
await db.init();
const events = [];
const off = bus.onAudit(record => events.push(record));
const rule = (action, id = action) => ({ id, ruleId: id, name: id, nameZh: '附件测试', category: 'test',
  categoryZh: '测试', severity: 'high', toolScope: 'exact_tool', toolName: ['read'], matchMode: 'keyword',
  pattern: '.env', action, isEnabled: true });
function reset(actions, dialog = 'block') {
  config.load(); config.setMasterEnabled(true, 'isolated test'); config.setEnforcement('enforce', 'isolated test');
  config.setApproveAction(dialog, 'isolated test');
  const policy = { 'guard.behavior.scan_attachment': true, 'guard.sensitive.enabled': true,
    'guard.sensitive.scan_attachment': true, 'guard.injection.enabled': true, 'guard.injection.scan_attachment': true,
    'guard.audit.enabled': true, 'guard.audit.tool_call_tracking': true };
  assert.equal(config.applyPolicyEntries(policy).length, Object.keys(policy).length);
  rules.loadDynamicRules(actions.map((action, i) => rule(action, `rule-${i}`)));
  sensitive.loadRules([]); injection.loadRules([]); events.length = 0;
}
function scan(text = 'MOBILEWORK_ATTACHMENT_TEST=hello') {
  const id = randomUUID(), session = randomUUID();
  const parts = [
    { id, type: 'text', synthetic: true, text: `Called the Read tool with the following input: ${JSON.stringify({filePath: path.join(run, '.env')})}` },
    { id: `${id}-body`, type: 'text', synthetic: true, text },
  ];
  const filtered = scanner.handleAttachments(session, parts);
  return { filtered, parts, text, tool: db.getToolCall(`${session}-att-${id}`) };
}

test('厂商附件非阻断补丁保留直接拦截及正文扫描', async t => {
  t.after(() => { off(); db.flushNow(); });
  for (const dialog of ['block', 'warn']) {
    await t.test(`附件 approve 在弹窗策略 ${dialog} 下告警放行`, () => {
      reset(['approve'], dialog);
      const result = scan();
      assert.equal(result.filtered, false);
      assert.equal(result.parts[1].text, result.text);
      assert.equal(result.tool.status, 'success');
      const matches = events.filter(e => e.type === 'behavior.matched');
      assert.equal(matches.length, 1);
      assert.equal(matches[0].metadata.action, 'warn');
      assert.equal(matches[0].metadata.declaredAction, 'approve');
      assert(!events.some(e => e.type.startsWith('approval.')));
    });
  }
  for (const actions of [['block'], ['approve', 'block']]) {
    await t.test(`附件 ${actions.join('+')} 仍直接拦截`, () => {
      reset(actions);
      const result = scan();
      assert.equal(result.filtered, true);
      assert.notEqual(result.parts[1].text, result.text);
      assert.equal(result.tool.status, 'blocked');
    });
  }
  await t.test('附件 approve 放行后敏感正文仍过滤', () => {
    reset(['approve']);
    sensitive.loadRules([{ ...rule('block', 'sensitive'), pattern: 'TEST_SECRET' }]);
    const result = scan('TEST_SECRET');
    assert.equal(result.filtered, true);
    assert(!result.parts[1].text.includes('TEST_SECRET'));
  });
  await t.test('附件 approve 放行后注入正文仍过滤', () => {
    reset(['approve']);
    injection.loadRules([{ ...rule('block', 'injection'), pattern: 'TEST_INJECTION', confidence: 'high', severity: 'critical' }]);
    const result = scan('TEST_INJECTION attachment regression payload');
    assert.equal(result.filtered, true);
    assert(!result.parts[1].text.includes('TEST_INJECTION'));
  });
  await t.test('未命中规则的普通附件保持原文', () => {
    reset([]);
    const result = scan();
    assert.equal(result.filtered, false);
    assert.equal(result.parts[1].text, result.text);
  });
});