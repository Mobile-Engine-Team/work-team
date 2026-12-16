import { pathToFileURL } from 'node:url';
import path from 'node:path';
const load = file => import(pathToFileURL(path.join(process.env.GUARD_TEST_RUNTIME, 'dist', file)).href);
const [{ requestApproval }, host, { createHooks }, config, rules, relay, identity] = await Promise.all([
  load('server/approval-channel.js'), load('server/host-approval.js'), load('server/hooks.js'),
  load('core/config.js'), load('core/rule-engine.js'), load('core/audit-relay.js'), load('core/identity.js'),
]);
const hooks = createHooks();
config.load(); config.setEnforcement('enforce', 'isolated worker regression');
config.setApproveAction('block', 'isolated worker regression');
rules.loadDynamicRules([{ id: 'test-approval', ruleId: 'test-approval', name: 'test', nameZh: '无害测试',
  category: 'test', categoryZh: '测试', severity: 'high', toolScope: 'exact_tool', toolName: ['approval_probe'],
  matchMode: 'keyword', pattern: 'approval-marker', action: 'approve', isEnabled: true }]);
process.on('message', async message => {
  try {
    if (message.op === 'cancel') {
      host.cancelSessionApprovals(message.sessionId);
      process.send({ id: message.id, result: 'cancelled' });
    } else if (message.op === 'hook') {
      let executed = false;
      try {
        await hooks['tool.execute.before']({ tool: 'approval_probe', sessionID: message.sessionId, callID: message.id },
          { args: { value: 'approval-marker' } });
        executed = true;
      } catch (error) {
        if (!error.venusguardBlocked) throw error;
      }
      await relay.flushRelay();
      process.send({ id: message.id, result: { executed } });
    } else {
      process.send({ id: message.id, result: await requestApproval(message.material) });
    }
  } catch (error) { process.send({ id: message.id, error: error.stack }); }
});
process.on('disconnect', () => { identity.stopIdentityTracking(); process.exit(0); });
process.send({ ready: true, pid: process.pid, worker: process.env.MOBILE_CODER_SESSION_WORKER });
