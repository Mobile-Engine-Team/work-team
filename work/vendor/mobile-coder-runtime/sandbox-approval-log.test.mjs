import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const runtime = resolve(process.env.MC_TEST_RUNTIME_ROOT || dirname(fileURLToPath(import.meta.url)));
const output = resolve(runtime, "../../outputs/sandbox-approval-log-tests");
mkdirSync(output, { recursive: true });

test("真实 SDK 审批日志记录四种选择和最终处置，正常关闭后完整可读", { timeout: 30000 }, t => {
  const root = mkdtempSync(join(output, "case-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env, MOBILE_CODER_LOG_ROOT: join(root, "logs"), MOBILE_CODER_TEST_HOME: join(root, "home") };
  for (const [name, folder] of Object.entries({ XDG_DATA_HOME: "data", XDG_CONFIG_HOME: "config", XDG_CACHE_HOME: "cache", XDG_STATE_HOME: "state" })) env[name] = join(root, folder);
  const source = name => JSON.stringify(join(runtime, "node_modules/@mobile-coder/engine/src", name));
  const code = `
    import assert from 'node:assert/strict';
    import { readFile, readdir } from 'node:fs/promises';
    import { join } from 'node:path';
    const { Log } = await import(${source("util/log.ts")});
    const { SandboxApprovals } = await import(${source("sandbox/approvals.ts")});
    Log.create({ service: 'sandbox.approval', channel: 'approval' }).info('before-init');
    await Log.init({ print: false, component: 'backend' });
    const worker = { workerId: 'worker-log', sessionID: 'ses_log', directory: process.cwd(), hold: () => () => {}, mode: async () => 'normal' };
    const registry = new SandboxApprovals({ instanceId: 'instance-log', now: Date.now, current: () => ({ epoch: 1, open: true }),
      worker: () => worker, policy: () => ({ approval_timeout_seconds: 30, approval_timeout_decision: 'DENY' }), send: async () => {}, failure: () => assert.fail('unexpected transport failure'), changed: () => {} });
    for (const choice of ['trustOnce', 'trustFile', 'trustDir', 'deny']) {
      const body = { approvalId: choice, taskId: worker.workerId, path: join(process.cwd(), choice + '.txt'), operation: 'create',
        process: { processId: 12, processName: 'fixture', processPath: 'fixture' }, approvalTimeout: 0 };
      registry.receive(1, { type: 'blockNotify', body });
      const approval = registry.read(worker.sessionID).pending.find(entry => entry.approvalId === choice);
      assert(approval);
      assert.equal(await registry.respond({ sessionID: worker.sessionID, approvalId: choice, token: approval.token, decision: choice }), 'accepted');
      registry.receive(1, { type: 'disposition', body: { approvalId: choice, taskId: worker.workerId, path: body.path, processId: 12, result: choice === 'deny' ? 'block' : 'allow' } });
    }
    const timeoutBody = { approvalId: 'timeout', taskId: worker.workerId, path: join(process.cwd(), 'timeout.txt'), operation: 'create',
      process: { processId: 12, processName: 'fixture', processPath: 'fixture' }, approvalTimeout: 30, timestamp: Math.floor(Date.now() / 1000) - 31 };
    registry.receive(1, { type: 'blockNotify', body: timeoutBody });
    registry.receive(1, { type: 'disposition', body: { approvalId: 'timeout', taskId: worker.workerId, path: timeoutBody.path, processId: 12, result: 'block' } });
    registry.close();
    await Log.shutdown();
    const directory = join(process.env.MOBILE_CODER_LOG_ROOT, 'production', 'server', 'sdk', 'audit');
    const files = (await readdir(directory)).filter(name => name.startsWith('approval--'));
    const records = (await Promise.all(files.map(name => readFile(join(directory, name), 'utf8')))).flatMap(text => text.trim().split(/\\r?\\n/).map(line => JSON.parse(line)));
    assert(!records.some(record => record.message === 'before-init'));
    assert.deepEqual(records.filter(record => record.attributes.kind === 'choice').map(record => record.attributes.choice), ['trustOnce', 'trustFile', 'trustDir', 'deny']);
    assert.deepEqual(records.filter(record => record.attributes.kind === 'disposition').map(record => record.attributes.result), ['allow', 'allow', 'allow', 'block']);
    assert.equal(records.filter(record => record.attributes.kind === 'timeout' && record.attributes.result === 'block').length, 1);
    assert(records.every(record => record.attributes.sessionID === worker.sessionID && record.attributes.approvalId && record.attributes.taskId === worker.workerId));
    console.log(JSON.stringify({ choices: 4, dispositions: 4, timeouts: 1, preInitBuffered: false }));
  `;
  const run = spawnSync(process.env.MOBILEWORK_BUN_BIN || "bun", ["-e", code], { cwd: root, env, encoding: "utf8", windowsHide: true, timeout: 30000 });
  assert.equal(run.status, 0, run.error?.message || run.stderr);
  assert.deepEqual(JSON.parse(run.stdout.trim()), { choices: 4, dispositions: 4, timeouts: 1, preInitBuffered: false });
});
