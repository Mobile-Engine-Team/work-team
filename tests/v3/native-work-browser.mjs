// Browser → isolated Workbench API → Multica mc backend → real Mobile Coder → loopback SSE.
// Requires a prepared, disposable WORKBENCH_RUNTIME with its API/Hosts stopped.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { isAbsolute, resolve } from 'node:path';
import { chromium } from 'playwright';

const { WORKBENCH_RUNTIME: runtime, WORKBENCH_TEST_MC_BINARY: binary, CHROMIUM_PATH } = process.env;
assert.equal(process.env.WORKBENCH_TEST_LAB, '1');
assert.ok(runtime && isAbsolute(runtime), 'set WORKBENCH_RUNTIME to a disposable prepared directory');
assert.ok(binary && isAbsolute(binary), 'set WORKBENCH_TEST_MC_BINARY to the native Mobile Coder binary');
const env = { ...process.env, MULTICA_MC_PATH: binary, MOBILEWORK_WORK_ADAPTER: '' };
const local = (...args) => execFileSync('./scripts/local', args, { env, encoding: 'utf8' });
const status = local('status');
for (const name of ['a', 'b', 'api']) assert.match(status, new RegExp(`^${name} +\\d+ stopped$`, 'm'));
const hadDb = !/^db +\d+ stopped$/m.test(status);
const config = resolve(runtime, 'model.private.json');
const model = 'mobilework-e2e';
const key = 'isolated-loopback-key';
const requests = [];
const marker = '原生 Work 回路验收';
const promptMarker = '原生执行器验证';
const modelServer = createServer(async (req, res) => {
  try {
    assert.equal(req.url, '/v1/chat/completions');
    assert.equal(req.headers.authorization, 'Bearer ' + key);
    let raw = '';
    for await (const part of req) raw += part;
    const body = JSON.parse(raw);
    requests.push(body);
    assert.equal(body.model, model);
    assert.deepEqual((body.tools ?? []).map(tool => tool.function?.name), [], "the default Work turn must not advertise tools");
    assert.ok(JSON.stringify(body.messages).includes('MobileWork 的默认助手 Work'), 'missing Work instructions');
    assert.ok(JSON.stringify(body.messages).includes(promptMarker), 'missing initial prompt');
    const content = JSON.stringify({ kind: 'chat', markdown: `**${marker}**\n\n- 已通过 Mobile Coder 调用。\n\n| 核对 | 结果 |\n| --- | --- |\n| Markdown | 正常 |\n\n> 保留引用格式\n\n\`\`\`js\nconst checked = true;\n\`\`\`` });
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const [delta, finish_reason] of [[{ role: 'assistant' }, null], [{ content }, null], [{}, 'stop']]) {
      res.write('data: ' + JSON.stringify({ id: 'work-e2e', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta, finish_reason }] }) + '\n\n');
    }
    res.end('data: [DONE]\n\n');
  } catch (error) {
    console.error(error);
    res.writeHead(400).end();
  }
});
let ownsConfig = false;
let attemptedStart = false;
let browser;
try {
  await new Promise((done, reject) => {
    modelServer.once('error', reject);
    modelServer.listen(0, '127.0.0.1', done);
  });
  const file = await open(config, 'wx', 0o600);
  ownsConfig = true;
  try {
    await file.writeFile(JSON.stringify({ baseUrl: `http://127.0.0.1:${modelServer.address().port}/v1`, model, apiKey: key }));
  } finally {
    await file.close();
  }
  attemptedStart = true;
  local('start', 'a');
  browser = await chromium.launch(CHROMIUM_PATH ? { executablePath: CHROMIUM_PATH } : { channel: 'chrome' });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const button = name => page.getByRole('button', { name, exact: true });
  await page.goto((await readFile(resolve(runtime, 'a/entry.private'), 'utf8')).trim());
  await button('没有账号？注册账号').click();
  await page.getByRole('textbox', { name: '账号', exact: true }).fill('nativework' + randomUUID().slice(0, 8));
  const password = randomUUID();
  await page.getByLabel('密码', { exact: true }).fill(password);
  await page.getByLabel('确认密码', { exact: true }).fill(password);
  await button('注册并登录').click();
  await page.getByRole('combobox', { name: '工作区', exact: true }).click();
  await button('新建演示工作区').click();
  await page.getByRole('heading', { name: '移动端弱网上传', exact: true }).waitFor();
  await button('新建').click();
  const input = page.locator('.wb-composer textarea');
  for (const prompt of ['原生执行器验证：请记住我喜欢简洁的回复，并打个招呼', '请接着说']) {
    await input.fill(prompt);
    const posted = page.waitForResponse(r => new URL(r.url()).searchParams.get('path') === '/api/workbench/messages' && r.request().method() === 'POST');
    await button('发送').click();
    const response = await posted;
    assert.ok(response.ok(), `POST /messages: ${response.status()}`);
    const { id } = await response.json();
    const turn = page.locator(`#work-message-${id} .wb-assistant-turn`);
    try {
      await turn.locator('.team-prose strong').filter({ hasText: new RegExp(`^${marker}$`) }).waitFor({ timeout: 35000 });
    } catch (error) {
      console.error('Work turn did not render as Markdown:', { id, modelRequests: requests.length, failed: await turn.getByRole('alert').count() > 0 });
      if (process.env.MW_V3_EVIDENCE) await page.screenshot({ path: resolve(process.env.MW_V3_EVIDENCE, 'default-work-native-failure.png') }).catch(() => {});
      throw error;
    }
  }
  assert.equal(await page.locator('.wb-assistant-body .team-prose table').count(),2);
  assert.equal(await page.locator('.wb-assistant-body .team-prose pre').count(),2);
  assert.equal(requests.length, 2, 'one Mobile Coder request per Work turn, no auxiliary calls');
  assert.match(JSON.stringify(requests[1].messages), /原生 Work 回路验收/, 'the default assistant receives conversation history');
  assert.equal(await page.locator('[data-render="workbench-a2ui@1"]').count(), 0, 'ordinary chat should not produce a board');
  if (process.env.MW_V3_EVIDENCE) {
    await mkdir(process.env.MW_V3_EVIDENCE, { recursive: true });
    await page.screenshot({ path: resolve(process.env.MW_V3_EVIDENCE, 'default-work-native-cli.png'), animations: 'disabled' });
  }
  console.log('PASS Default Work → Multica mc → real Mobile Coder (loopback model), Markdown, history, no tools.');
} finally {
  await browser?.close();
  if (attemptedStart) {
    for (const name of ['a', 'api', ...(!hadDb ? ['db'] : [])]) {
      try { local('stop', name); } catch (error) { console.error(error); process.exitCode = 1; }
    }
  }
  if (ownsConfig) await rm(config, { force: true });
  modelServer.closeAllConnections();
  modelServer.close();
}
