import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { chromium } from 'playwright';

// A running, signed Electron app with an isolated profile and a real model.
const browser = await chromium.connectOverCDP(process.env.QA_CDP || 'http://127.0.0.1:19897');
const page = browser.contexts()[0].pages()[0];
page.setDefaultTimeout(16000);
const button = (name, root = page) => root.getByRole('button', { name, exact: true });
const assistant = () => page.locator('.wb-assistant-turn').last();
const pins = page.getByRole('region', { name: '看板视图' });
const hash = (url) => new URLSearchParams(url.hash.split('?')[1]);
const shot = async (name) => {
  if (process.env.QA_EVIDENCE) await page.screenshot({ path: join(process.env.QA_EVIDENCE, `verified-board-pin-${name}.png`) });
};
const transportPath = (url) => new URL(url).searchParams.get('path');
async function ask(prompt) {
  const composer = page.locator('.wb-composer textarea');
  await composer.fill(prompt);
  const response = page.waitForResponse((r) => transportPath(r.url()) === '/api/workbench/messages' && r.request().method() === 'POST');
  await button('发送').click();
  const sent = await response;
  assert.ok(sent.ok(), `Work send failed (${sent.status()})`);
  const { id } = await sent.json();
  const workspace = (await sent.request().allHeaders())['x-workspace-id'];
  assert.ok(workspace && id);
  const turn = page.locator(`#work-message-${id}`);
  await turn.waitFor();
  return { id, workspace, turn, conversation: hash(new URL(page.url())).get('conversation') };
}
async function pinRequest(workspace, messageId, pinId, revision) {
  const headers = {'X-Workspace-ID': workspace, 'Content-Type': 'application/json'};
  if (pinId) headers['X-Workbench-Method'] = 'PUT';
  const url = '/api/workbench/transport?path=' + encodeURIComponent('/api/workbench/pins' + (pinId ? '/' + pinId : ''));
  return page.evaluate(async ({ url, headers, messageId, revision }) => {
    const r = await fetch(url, { method: 'POST', headers, body: JSON.stringify({messageId, revision}) });
    return r.status;
  }, { url, headers, messageId, revision });
}
try {
  const register = button('没有账号？注册账号');
  if (process.env.QA_REGISTER === '1') {
    await button('新建').or(register).first().waitFor({ timeout: 45000 });
  }
  if (process.env.QA_REGISTER === '1' && await register.isVisible()) {
    await register.click();
    const password = randomUUID();
    await page.getByRole('textbox', { name: '账号', exact: true }).fill(`pinqa${randomUUID().slice(0, 8)}`);
    await page.getByLabel('密码', { exact: true }).fill(password);
    await page.getByLabel('确认密码', { exact: true }).fill(password);
    await button('注册并登录').click();
  }
  await button('新建').click();
  const tag = `PINQA-${randomUUID().slice(0, 6)}`;
  const prose = await ask(`计算 41 × 23。只用纯文本一行，回复 ${tag}=数字。不要输出看板。`);
  await assistant().getByText(`${tag}=943`, { exact: true }).waitFor({ timeout: 65000 });
  await button('停止', prose.turn).waitFor({ state: 'hidden' });
  await prose.turn.locator('.wb-chat-answer [data-render="workbench-a2ui@1"]').waitFor();
  assert.equal(await button('固定为我的视图', prose.turn).count(), 0);
  assert.equal(await pinRequest(prose.workspace, prose.id), 404);
  await shot('prose');
  console.log('PASS 真模型纯文本通过 A2UI Prose 渲染，无固定入口；直接保存 API 也拒绝');

  const board = await ask('为当前协作空间创建可保存的 A2UI 任务看板。检索真实工作区任务，展示任务总数统计卡和按标题、状态显示的任务记录列表；没有任务也请保留总数卡。必须输出结构化组件 Stat 与 RecordList，不要用纯文本或 Markdown 模拟看板。');
  await board.turn.locator('.wb-board-actions').waitFor({ timeout: 95000 });
  await board.turn.locator('[data-render="workbench-a2ui@1"]').first().waitFor();
  assert.equal(await button('固定为我的视图', prose.turn).count(), 0);
  const pinButton = button('固定为我的视图', board.turn);
  await pinButton.scrollIntoViewIfNeeded();
  await shot('board');
  const pinResponse = page.waitForResponse((r) => transportPath(r.url()) === '/api/workbench/pins' && r.request().method() === 'POST');
  await pinButton.click();
  const saved = await pinResponse;
  assert.equal(saved.status(), 201);
  const { id } = await saved.json();
  await page.waitForURL((u) => hash(u).get('pin') === id);
  const sidebar = pins.locator('button[aria-current=page]');
  await sidebar.waitFor();
  const name = await sidebar.innerText();
  assert.ok(name);
  assert.equal(await pinRequest(prose.workspace, prose.id, id, 1), 404);
  await page.reload();
  await button(name, pins).waitFor();
  await button('新建').click();
  await button(name, pins).click();
  await page.waitForURL((u) => hash(u).get('pin') === id);
  await page.locator('.wb-dynamic [data-render="workbench-a2ui@1"]').first().waitFor();
  await shot('reopen');
  console.log('PASS 真模型 A2UI 看板可以固定、刷新后从侧栏打开；用文本直接替换原看板被拒绝');
} finally {
  await browser.close();
}
