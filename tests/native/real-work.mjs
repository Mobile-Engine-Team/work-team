import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright';

// Run only against the explicitly opted-in local QA host, never a live workspace.
const endpoint = process.env.MW_REAL_WORK_CDP;
const origin = process.env.MW_REAL_WORK_RENDERER;
assert.equal(process.env.MW_REAL_WORK_ISOLATED, '1', 'Explicitly opt in to the isolated QA profile');
assert.match(endpoint ?? '', /^http:\/\/127\.0\.0\.1:\d+$/);
assert.match(origin ?? '', /^http:\/\/127\.0\.0\.1:\d+$/);
const evidence = resolve(process.env.MW_REAL_WORK_EVIDENCE ?? '.local/real-work-evidence');
await mkdir(evidence, { recursive: true, mode: 0o700 });
const app = await chromium.connectOverCDP(endpoint);
try {
  const page = app.contexts()[0].pages().find(tab => new URL(tab.url()).origin === origin);
  assert.ok(page, 'No isolated renderer in Electron');
  await page.setViewportSize({ width: 1413, height: 856 });
  page.setDefaultTimeout(20_000);
  const btn = (name, scope = page) => scope.getByRole('button', { name, exact: true });
  const capture = name => page.screenshot({ path: resolve(evidence, name+'.png'), scale: 'css', animations: 'disabled' });
  const workRoute = resolve(evidence, 'work-restart.json');
  const switcher = page.getByRole('combobox', { name: '工作区' });
  const register = page.getByRole('button', { name: /注册账号/ });
  const signIn = async (isAtRestart) => {
    await switcher.or(register).first().waitFor();
    if (!await register.isVisible()) return;
    const username = process.env.MW_REAL_WORK_USER;
    const password = process.env.MW_REAL_WORK_PASSWORD;
    assert.match(username ?? '', /^uireal[a-f0-9]{8}$/);
    assert.ok(password && password.length >= 16, 'Set the generated QA account password');
    if (!isAtRestart && process.argv.includes('--register')) await register.click();
    await page.getByRole('textbox', { name: '账号', exact: true }).fill(username);
    for (const field of await page.locator('input[type=password]').all()) await field.fill(password);
    await page.locator('form button[type=submit]').click();
    await switcher.waitFor();
  };
  const screenshotAnswer = async ({ question, route }) => {
    if (route) await page.evaluate(hash => { location.hash = hash; }, new URL(route).hash);
    const answer = page.locator('.wb-messages > section').filter({ hasText: question });
    await answer.getByText(question, { exact: true }).waitFor();
    await answer.locator('.wb-progress').waitFor({ state: 'hidden', timeout: 160_000 });
    await btn('固定为我的视图', answer).waitFor({ timeout: 20_000 });
    const after = await answer.locator("p").first().innerText();
    assert.doesNotMatch(after, /【Mock】|尚未配置|回答失败/);
    assert.match(after, /没有|暂无|尚无|未创建|空团队|未找到|尚未/);
    return after;
  };

  if (process.argv.includes('--verify-restart')) {
    await signIn(true);
    const saved = JSON.parse(await readFile(workRoute, 'utf8'));
    assert.equal(new URL(saved.route).origin, origin);
    await screenshotAnswer(saved);
    await capture('work-after-restart');
    console.log('PASS Electron 冷启后从存储重新打开真实 Work 对话与答案');
  } else {
    const id = randomUUID().slice(0, 8);
    await signIn(false);
    await switcher.click();
    await btn('创建团队').click();
    const teamName = '真实 Work 隔离验收 '+id;
    const teamNameInput = page.getByRole('textbox', { name: '团队名称', exact: true });
    const create = page.getByRole('dialog').filter({ has: teamNameInput });
    await teamNameInput.fill(teamName);
    await btn('创建团队', create).click();
    const confirmation = page.getByRole('dialog').filter({ hasText: '团队已创建' });
    await confirmation.waitFor();
    await btn('进入团队', confirmation).click();
    await confirmation.waitFor({ state: 'hidden' });
    assert.match(await switcher.innerText(), new RegExp(teamName));
    const traffic = new Set();
    page.on('request', req => {
      const url = new URL(req.url());
      if (url.origin !== origin) return;
      const route = url.searchParams.get('path');
      if (route?.startsWith('/api/workbench')) traffic.add(route);
    });
    const ready = page.waitForResponse(res => new URL(res.url()).searchParams.get('path') === '/api/workbench');
    await btn('新建').click();
    const res = await ready;
    assert.ok(res.ok());
    const config = await res.json();
    assert.equal(config.mock, false);
    assert.equal(config.modelReady, true);
    assert.ok(config.models.some(row => row.default && !/mock/i.test(row.id)));
    await capture('work-ready');
    const question = '请用一句中文告诉我目前这个空团队有没有项目；不要编造项目。';
    const composer = page.locator('.wb-composer textarea');
    await composer.fill(question);
    await composer.press('Enter');
    await page.locator('.wb-messages .wb-progress').waitFor();
    await capture('work-stream-progress');
    await screenshotAnswer({ question });
    assert.ok([...traffic].some(p => /^\/api\/workbench\/messages\/[^/]+\/events$/.test(p)), 'UI never subscribed to generation events');
    const current = new URL(page.url());
    const route = current.origin + current.pathname + current.hash;
    await writeFile(workRoute, JSON.stringify({ question, route }), { mode: 0o600 });
    await capture('work-real-answer');
    await page.reload();
    await screenshotAnswer({ question });
    console.log('PASS Electron 非 Mock Work：真实发送、订阅事件、回复、刷新读回');

    await btn('新建').click();
    await page.getByRole('tab', {name:'任务',exact:true}).click();
    const task = page.getByRole('region', { name: '新建任务' });
    await task.getByRole('textbox', { name: '任务标题', exact: true }).fill('合成任务 唯一检查码 银杏-31');
    await btn('创建任务', task).click();
    await page.waitForURL(/issue\//);
    await btn('发起会话').filter({ visible: true }).click();
    const temporary = page.getByRole('dialog', { name: '临时 Work 会话' });
    const input = temporary.getByRole('textbox', { name: '临时会话消息' });
    await input.fill('只输出当前任务标题最后面的检查码，不要输出其他内容。');
    await btn('发送', temporary).click();
    const answer = temporary.locator('article p');
    await answer.waitFor({ timeout: 95_000 });
    assert.match(await answer.innerText(), /银杏-31/);
    assert.doesNotMatch(await answer.innerText(), /【Mock】/);
    await capture('side-real-answer');
    await btn('关闭', temporary).click();
    await btn('发起会话').filter({ visible: true }).click();
    assert.equal(await temporary.locator('article').count(), 0);
    console.log('PASS Electron 非 Mock 临时会话：读取当前任务、真实回复、关闭清空');
  }
} finally {
  await app.close();
}
