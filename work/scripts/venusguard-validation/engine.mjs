import assert from 'node:assert/strict';
import { resolveEngineRuntime } from '../../apps/desktop/electron/engine-runtime.mjs';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { watch } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, writeFile, access } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ensureVenusguard } from '../../apps/desktop/electron/mobilework/venusguard-install.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const output = path.join(root, 'outputs/venusguard-validation');
const engineRuntime = resolveEngineRuntime({ desktopRoot: path.join(root, 'apps/desktop'), packaged: false });
assert.equal(engineRuntime.provider, 'mobile-coder', '本验证必须使用 Coder Worker 引擎');
await writeFile(path.join(output, 'coder-engine-result.json'), JSON.stringify({ passed: false, status: 'running', engine: engineRuntime.provider }));
const run = await mkdtemp(path.join(output, 'engine-'));
const workspace = path.join(run, 'workspace');
const host = path.join(run, 'host');
const hostRoot = path.join(run, 'cmcc/.mobilework_dev');
const targetDir = path.join(run, 'installed');
const resourcesPath = path.join(run, 'resources');
await Promise.all([mkdir(workspace), mkdir(host), mkdir(hostRoot),
  cp(path.join(output, 'bundle'), path.join(resourcesPath, 'plugins'), { recursive: true }),
  cp(path.join(root, 'apps/desktop/resources/opencode-plugin-seed'), path.join(run, 'config/opencode'), { recursive: true }),
]);
// 显式配置目录也需使用仓库的离线依赖种子，避免引擎启动时联网安装。
await cp(path.join(root, 'apps/desktop/resources/opencode-plugin-seed'), host, { recursive: true });
const installed = await ensureVenusguard({ targetDir, resourcesPath });
const deployPath = path.join(targetDir, 'venusguard.json');
const deploy = JSON.parse(await readFile(deployPath, 'utf8'));
deploy.report.enabled = false;
deploy.ruleSource.mode = 'local';
deploy.server.baseUrl = 'http://127.0.0.1:1/validation-only';
await writeFile(deployPath, JSON.stringify(deploy));
const identityFile = path.join(run, 'identity.json');
await writeFile(identityFile, JSON.stringify({ account: { reportUserId: 'engine-validation-user' } }));
const marker = path.join(workspace, 'executions.jsonl');
const workerEvidence = path.join(run, 'workers.jsonl');
await writeFile(workerEvidence, '');
await writeFile(marker, '');
const urlOf = relative => pathToFileURL(path.join(targetDir, relative)).href;
const fixture = path.join(run, 'fixture.mjs');
const baseRule = { id: 'poc-approval', ruleId: 'poc-approval', name: 'poc', nameZh: '审批验证',
  category: 'test', categoryZh: '验证', severity: 'high', toolScope: 'exact_tool', toolName: ['approval_probe'],
  matchMode: 'keyword', pattern: 'approval-marker', action: 'approve', isEnabled: true };
await writeFile(fixture, `import { appendFile } from 'node:fs/promises';
import { tool } from ${JSON.stringify(pathToFileURL(path.join(here, 'node_modules/@opencode-ai/plugin/dist/index.js')).href)};
import { setEnforcement, setApproveAction } from ${JSON.stringify(urlOf('dist/core/config.js'))};
import { loadDynamicRules } from ${JSON.stringify(urlOf('dist/core/rule-engine.js'))};
import { cachePolicies, cacheLocalRules } from ${JSON.stringify(urlOf('dist/core/local-db.js'))};
export default { id: 'approval-validation-fixture', server: async () => {
  await appendFile(${JSON.stringify(workerEvidence)}, JSON.stringify({pid: process.pid, worker: process.env.MOBILE_CODER_SESSION_WORKER === '1', hostRoot: process.env.MOBILEWORK_HOST_ROOT}) + '\\n');
  setEnforcement('enforce', 'isolated engine validation');
  setApproveAction('block', 'isolated validation fixture only');
  const fixtureRules = ${JSON.stringify([baseRule, { ...baseRule, id: 'poc-block', ruleId: 'poc-block', action: 'block', pattern: 'hard-block' }])};
  if (process.env.MOBILE_CODER_SESSION_WORKER !== '1') {
    cacheLocalRules('behavior', fixtureRules);
    cachePolicies({ approve_dialog_enabled: true, enforcement_mode: 'enforce' });
  }
  loadDynamicRules(fixtureRules);
  return { tool: { approval_probe: tool({ description: 'Write an isolated validation marker',
    args: { value: tool.schema.string() }, execute: async (args, context) => {
      await appendFile(${JSON.stringify(marker)}, JSON.stringify({sessionId: context.sessionID, value: args.value}) + '\\n');
      return 'VALIDATION_TOOL_EXECUTED';
    } }) } };
} };
`);

let mode = 'allow';
const model = createServer(async (req, res) => {
  try {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    const lastUser = body.messages.findLastIndex(message => message.role === 'user');
    const selected = JSON.stringify(body.messages[lastUser]?.content).includes('APPROVAL_VALIDATION');
    const completed = body.messages.slice(lastUser + 1).some(message => message.role === 'tool');
    const call = selected && !completed;
    const args = { value: mode === 'ordinary' ? 'ordinary' : mode === 'block' ? 'approval-marker hard-block' : 'approval-marker' };
    const calls = call ? [{ id: `call_${mode}`, type: 'function', function: { name: 'approval_probe', arguments: JSON.stringify(args) } }] : [];
    const base = { id: 'fixture', created: 1, model: body.model, usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } };
    const finish = call ? 'tool_calls' : 'stop';
    if (body.stream === false) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ...base, object: 'chat.completion', choices: [{ index: 0,
        message: call ? { role: 'assistant', content: null, tool_calls: calls } : { role: 'assistant', content: 'DONE' }, finish_reason: finish }] }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const [delta, reason] of [[call ? { role: 'assistant', tool_calls: calls.map((value, index) => ({ ...value, index })) } : { role: 'assistant', content: 'DONE' }, null], [{}, finish]]) {
      res.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: reason }] })}\n\n`);
    }
    res.end('data: [DONE]\n\n');
  } catch (error) { res.writeHead(500); res.end(String(error)); }
});
await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
let engine;
let reader;
let logs = '';
const results = [];
try {
  const config = {
    plugin: [pathToFileURL(path.join(targetDir, 'dist/index.js')).href, pathToFileURL(fixture).href], permission: 'allow',
    model: 'fixture/fixture', small_model: 'fixture/fixture', enabled_providers: ['fixture'], autoupdate: false,
    agent: { title: { disable: true }, summary: { disable: true } },
    provider: { fixture: { npm: '@ai-sdk/openai-compatible', options: {
      baseURL: `http://127.0.0.1:${model.address().port}/v1`, apiKey: 'fixture',
    }, models: { fixture: { name: 'Fixture', tool_call: true, limit: { context: 64000, output: 4096 } } } } },
  };
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|SYSTEMDRIVE|TEMP|TMP)$/i.test(key)));
  Object.assign(env, {

    MOBILE_WORKUAT_PUB_PROC: '1', MOBILEWORK_MC_SDK_COMPAT_CONFIG: '1',
    MOBILE_CODER_SERVER_USERNAME: 'opencode', MOBILE_CODER_LOG_ROOT: path.join(run, 'engine-logs'),
    MOBILE_CODER_TEST_HOME: path.join(run, 'home'), USERPROFILE: path.join(run, 'home'),
    XDG_CONFIG_HOME: path.join(run, 'config'), XDG_DATA_HOME: path.join(run, 'data'),
    XDG_STATE_HOME: path.join(run, 'state'), XDG_CACHE_HOME: path.join(run, 'cache'), MOBILE_CODER_CONFIG_DIR: host,
    MOBILE_CODER_CONFIG_CONTENT: JSON.stringify(config), MOBILE_CODER_DISABLE_PROJECT_CONFIG: '1',
    MOBILE_CODER_DISABLE_MODELS_FETCH: '1', MOBILE_CODER_DISABLE_DEFAULT_PLUGINS: '1', MOBILE_CODER_DISABLE_EXTERNAL_SKILLS: '1',
    MOBILE_CODER_DISABLE_CLAUDE_CODE: '1', MOBILE_CODER_EXPERIMENTAL_DISABLE_FILEWATCHER: '1', MOBILE_CODER_DISABLE_AUTOUPDATE: '1',
    MOBILE_CODER_SERVER_PASSWORD: 'fixture-password', VENUSGUARD_IDENTITY_FILE: identityFile,
    VENUSGUARD_DATA_DIR: path.join(run, 'guard-data'), MOBILEWORK_HOST_ROOT: hostRoot,
  });
  engine = spawn('bun',
    [engineRuntime.entry, 'serve', '--sandbox-runtime-dir', run, '--hostname', '127.0.0.1', '--port', '0'], { cwd: workspace, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const engineUrl = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`引擎启动超时：${logs.slice(-2000)}`)), 30_000);
    const accept = data => { logs += data; const match = logs.match(/listening on (http:\/\/127\.0\.0\.1:\d+)/);
      if (match) { clearTimeout(timeout); resolve(match[1]); } };
    engine.stdout.on('data', accept); engine.stderr.on('data', accept);
    engine.once('error', error => { clearTimeout(timeout); reject(error); });
    engine.once('exit', code => { clearTimeout(timeout); reject(new Error(`引擎退出 ${code}: ${logs.slice(-2000)}`)); });
  });
  const engineHeaders = { Authorization: 'Basic ' + Buffer.from('opencode:fixture-password').toString('base64'),
    'Content-Type': 'application/json', 'x-opencode-directory': workspace };
  async function request(route, body) {
    const response = await fetch(engineUrl + route, { method: body === undefined ? 'GET' : 'POST', headers: engineHeaders,
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(105_000) });
    assert(response.ok, await response.clone().text()); return response.json();
  }
  const handshakePath = path.join(hostRoot, 'venusguard-runtime.json');
  const ready = new Promise((resolve, reject) => {
    const watcher = watch(hostRoot, async () => {
      try { await access(handshakePath); clearTimeout(timeout); watcher.close(); resolve(); } catch { /* 等待原子发布。 */ }
    });
    const timeout = setTimeout(() => { watcher.close(); reject(new Error('插件未发布握手文件')); }, 30_000);
  });
  ready.catch(() => {});
  const first = await request('/session', { title: '审批验证' });
  await ready;
  const handshake = JSON.parse(await readFile(handshakePath, 'utf8'));
  assert.equal(handshake.pluginVersion, installed.version);
  const guardHeaders = { Authorization: `Bearer ${handshake.token}`, 'Content-Type': 'application/json' };
  async function connect(sessionId) {
  const stream = await fetch(`${handshake.baseUrl}/api/v1/host/stream?approvalSession=${encodeURIComponent(sessionId)}`, { headers: guardHeaders, signal: AbortSignal.timeout(120_000) });
  assert.equal(stream.status, 200); reader = stream.body.getReader();
  }
  let buffer = ''; const decoder = new TextDecoder();
  async function nextEvent(type, sessionId) {
    for (;;) {
      let boundary;
      while ((boundary = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2);
        if (!frame.includes(`event: ${type}\n`)) continue;
        const value = JSON.parse(frame.split('\n').find(line => line.startsWith('data: ')).slice(6));
        if (!sessionId || value.sessionId === sessionId) return value;
      }
      const chunk = await reader.read(); assert(!chunk.done, '审批事件流提前结束');
      buffer += decoder.decode(chunk.value, { stream: true });
    }
  }
  await connect(first.id); await nextEvent('hello');
  for (mode of ['allow', 'deny', 'timeout', 'ordinary', 'block']) {
    const session = mode === 'allow' ? first : await request('/session', { title: `审批验证 ${mode}` });
    if (mode !== 'allow') { await reader.cancel(); buffer = ''; await connect(session.id); await nextEvent('hello'); }
    const before = await readFile(marker, 'utf8');
    let settled = false;
    const prompt = request(`/session/${session.id}/message`, { agent: 'build', model: { providerID: 'fixture', modelID: 'fixture' },
      parts: [{ type: 'text', text: 'APPROVAL_VALIDATION' }] }).finally(() => { settled = true; });
    prompt.catch(() => {});
    if (['allow', 'deny', 'timeout'].includes(mode)) {
      const approval = await nextEvent('approval.requested', session.id);
      assert.equal(await readFile(marker, 'utf8'), before, '待审批期间工具体不能执行');
      assert.equal(settled, false, '引擎必须等待审批');
      if (mode !== 'timeout') {
        const response = await fetch(`${handshake.baseUrl}/api/v1/host/approvals/${approval.approvalId}/reply`, {
          method: 'POST', headers: guardHeaders, body: JSON.stringify({ decision: mode }),
        });
        assert.equal(response.status, 200);
      }
    }
    await prompt;
    const messages = await request(`/session/${session.id}/message`);
    const calls = messages.flatMap(message => message.parts).filter(part => part.type === 'tool' && part.tool === 'approval_probe');
    assert.equal(calls.length, 1);
    const allowed = mode === 'allow' || mode === 'ordinary';
    assert.equal(calls[0].state.status, allowed ? 'completed' : 'error', JSON.stringify(calls));
    const after = await readFile(marker, 'utf8');
    assert.equal(after.split('\n').length - before.split('\n').length, allowed ? 1 : 0);
    results.push({ mode, status: calls[0].state.status, executions: allowed ? 1 : 0 });
    console.log(`${mode}: ${calls[0].state.status}，写入次数 ${allowed ? 1 : 0}`);
  }
  const workerProcesses = (await readFile(workerEvidence, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(item => item.worker);
  assert(workerProcesses.length > 0, '必须捕获实际 Coder 会话 Worker，不接受单进程替代');
  assert(workerProcesses.every(item => item.pid !== engine.pid));
  assert(workerProcesses.every(item => item.hostRoot === hostRoot), 'Worker 必须继承宿主渠道根');
  await writeFile(path.join(output, 'coder-engine-result.json'), JSON.stringify({ passed: true,
    engine: engineRuntime.provider, entry: engineRuntime.entry, workerProcesses, plugin: installed.version, actualEngine: true, model: '本地确定性模型夹具', run, results }, null, 2) + '\n');
} finally {
  // 流自身超时或对端先关闭时，清理仍须继续终止本次引擎子进程。
  await reader?.cancel().catch(() => {});
  if (engine && engine.exitCode === null) {
    const exited = once(engine, 'exit');
    if (process.platform === 'win32') {
      try { execFileSync('taskkill', ['/PID', String(engine.pid), '/T', '/F'], { stdio: 'ignore' }); }
      catch { engine.kill(); }
    } else engine.kill();
    await exited;
  }
  model.closeAllConnections(); await new Promise(resolve => model.close(resolve));
  await writeFile(path.join(run, 'engine.log'), logs);
}
