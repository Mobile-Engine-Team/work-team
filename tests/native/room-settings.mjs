import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright';

// This test mutates a generated demo room. Do not point it at an actual team.
assert.equal(process.env.MW_REAL_WORK_ISOLATED, '1');
const cdp = process.env.MW_REAL_WORK_CDP;
const origin = process.env.MW_REAL_WORK_RENDERER;
for (const url of [cdp, origin]) assert.match(url ?? '', /^http:\/\/127\.0\.0\.1:\d+$/);
const output = resolve(process.env.MW_ROOM_EVIDENCE ?? '.local/room-settings-evidence');
await mkdir(output, { recursive: true });
const browser = await chromium.connectOverCDP(cdp);
try {
  const page = browser.contexts()[0].pages().find(tab => new URL(tab.url()).origin === origin);
  assert.ok(page, 'Start the isolated Electron app and sign in to a synthetic QA account');
  page.setDefaultTimeout(10_000);
  await page.setViewportSize({ width: 1413, height: 856 });
  const screenshot = (name) => page.screenshot({ path: resolve(output, `${name}.png`), scale: 'css', animations: 'disabled' });
  const button = (name, where = page) => where.getByRole('button', { name, exact: true });
  const switcher = page.getByRole('combobox', { name: '工作区' });
  const settings = () => button('会话设置').click();
  const previousWorkspace = new URL(page.url()).hash.split('?')[0];
  await switcher.click();
  await button('新建演示工作区').click();
  await page.waitForURL(url => /^#\/team\//.test(url.hash) && url.hash.split('?')[0] !== previousWorkspace);
  await page.getByRole('heading', { name: '全部项目', exact: true }).waitFor();
  const room = page.locator('aside').getByRole('button', { name: /^弱网上传交付协作/ }).first();
  await room.click();
  await settings();
  const panel = page.getByRole('dialog', { name: '会话设置', exact: true });
  const name = panel.getByRole('textbox', { name: '会话名称' });
  const select = panel.getByRole('combobox', { name: /所属项目/ });
  await select.locator('option').filter({ hasText: '移动端弱网上传' }).waitFor({ state: 'attached' });
  const original = await name.inputValue();
  const originalProject = await select.inputValue();
  assert.ok(originalProject);
  await screenshot(process.argv.includes('--before') ? 'native-demo-room-before' : 'native-demo-room-after');
  if (!process.argv.includes('--before')) {
    const put = () => page.waitForResponse(res =>
      /^\/api\/workbench\/rooms\/[^/]+$/.test(new URL(res.url()).searchParams.get('path') || '') &&
      res.request().headers()['x-workbench-method'] === 'PUT');
    const update = async (operation) => {
      const ack = put();
      await operation();
      const res = await ack;
      assert.ok(res.ok(), `Room PUT returned ${res.status()}`);
      return res.json();
    };
    const renamed = `${original} · 隔离验收`;
    assert.equal((await update(async () => { await name.fill(renamed); await name.press('Enter'); })).title, renamed);
    assert.equal((await update(() => select.selectOption(''))).project_id, null);
    await page.reload();
    await settings();
    assert.equal(await name.inputValue(), renamed);
    assert.equal(await select.inputValue(), '');
    assert.equal((await update(() => select.selectOption(originalProject))).project_id, originalProject);
    assert.equal((await update(async () => { await name.fill(original); await name.press('Enter'); })).title, original);
    const launch = button('将讨论整理为任务', panel);
    const task = page.getByRole('dialog', { name: '手动创建', exact: true });
    const description = task.getByRole('textbox', { name: '任务描述' });
    await launch.click();
    assert.match(await description.inputValue(), /断网恢复/);
    await task.getByRole('combobox', { name: '任务项目' }).getByText('移动端弱网上传').waitFor();
    assert.match(await task.getByRole('combobox', { name: '任务状态' }).innerText(), /待办/);
    await screenshot('native-demo-task-prefill');
    await button('创建任务', task).click();
    await task.getByRole('alert').filter({ hasText: '请输入任务标题' }).waitFor();
    await task.locator('[data-slot="dialog-close"]').click();
    await task.waitFor({ state: 'hidden' });
    await page.setViewportSize({ width: 890, height: 700 });
    await launch.scrollIntoViewIfNeeded();
    await button('关闭', panel).click();
    await panel.waitFor({ state: 'hidden' });
    console.log('PASS Electron 隔离群：改名、解除项目、重载读回、恢复原值、讨论摘要预填、取消、窄窗口滚动后可关闭侧栏');

    await page.setViewportSize({ width: 1413, height: 856 });
    await settings();
    await launch.click();
    const roomURL = new URL(page.url()).hash;
    const requestTask = () => page.waitForResponse(res =>
      /^\/api\/workbench\/room-messages\/[^/]+\/task$/.test(new URL(res.url()).searchParams.get('path') || '') &&
      res.request().method() === 'POST');
    const choose = async (label, choice) => {
      await task.getByRole('combobox', { name: label, exact: true }).click();
      await page.getByRole('option', { name: choice, exact: true }).click();
    };
    const setDate = async (label, value) => {
      await button(label, task).click();
      const input = page.getByRole('textbox', { name: '输入' + label, exact: true });
      await input.fill(value);
      await input.press('Enter');
      assert.match(await button(label, task).innerText(), new RegExp(value));
    };
    const title = `隔离验证 · 群聊手动任务 ${Date.now()}`;
    const titleBox = task.getByRole('textbox', { name: '任务标题', exact: true });
    await titleBox.fill(title);
    await choose('任务优先级', '高');
    await task.getByRole('combobox', { name: '任务负责人', exact: true }).click();
    await page.getByRole('option').filter({ visible: true }).nth(1).click();
    await button('更多任务属性', task).click();
    await setDate('开始日期', '2026-12-01');
    await setDate('截止日期', '2026-12-04');
    await task.getByRole('textbox', { name: '任务标签' }).fill('讨论验收，回归');
    await screenshot('native-demo-task-more');
    const manualResponse = requestTask();
    await titleBox.press('Meta+Enter');
    const saved = await manualResponse;
    assert.equal(saved.status(), 201, await saved.text());
    const body = saved.request().postDataJSON();
    assert.equal(body.project_id, originalProject);
    assert.equal(body.status, 'todo');
    assert.equal(body.priority, 'high');
    assert.equal(body.assignee_type, 'member');
    const manual = await saved.json();
    await page.waitForURL(url => url.hash.includes('/issue/' + manual.id));
    await page.reload();
    const source = page.locator('.v3-issue-source').getByRole('button', { name: original, exact: true });
    await source.waitFor();
    await page.getByText(title, { exact: true }).filter({ visible: true }).first().waitFor();
    const workspaceSlug = new URL(page.url()).hash.split('/')[2];
    const verify = (path) => page.evaluate(async ({ path, workspaceSlug }) => {
      const res = await fetch('/api/workbench/transport?path=' + encodeURIComponent(path), { headers: { 'X-Workspace-Slug': workspaceSlug } });
      return { status: res.status, data: await res.json() };
    }, { path, workspaceSlug });
    const manualStored = await verify('/api/issues/' + manual.id);
    assert.equal(manualStored.status, 200);
    for (const key of ['status', 'priority', 'assignee_type', 'assignee_id', 'project_id', 'start_date', 'due_date']) {
      assert.equal(manualStored.data[key], body[key], key);
    }
    const labels = await verify('/api/issues/' + manual.id + '/labels');
    assert.equal(labels.status, 200);
    for (const label of ['讨论验收', '回归']) assert.ok(JSON.stringify(labels.data).includes(label));
    await source.click();
    await page.waitForURL(url => url.hash.includes(roomURL) && url.hash.includes('&message='));
    console.log('PASS Electron 群聊 → 手动任务：⌘↵ 提交，重载读回项目、状态、优先级、成员、日期、标签；详情来源可回原消息');

    if (!(await panel.isVisible())) await settings();
    await launch.click();
    await button('切换到智能体', task).click();
    const agent = page.getByRole('dialog', { name: '通过智能体创建', exact: true });
    const demand = agent.getByRole('textbox', { name: '任务需求' });
    assert.match(await demand.inputValue(), /断网恢复/);
    const draftText = `隔离验证 · 群聊智能体草稿 ${Date.now()}`;
    await demand.fill(draftText);
    const agentPicker = agent.getByRole('combobox', { name: '选择智能体或小队', exact: true });
    await agentPicker.click();
    await page.getByRole('option').filter({ visible: true }).first().click();
    const chooser = page.waitForEvent('filechooser');
    await button('添加附件', agent).click();
    await (await chooser).setFiles({ name:'群聊验收附件.txt', mimeType:'text/plain', buffer:Buffer.from('isolated QA') });
    await button('移除任务附件 群聊验收附件.txt', agent).waitFor();
    await agent.getByRole('checkbox', { name: '继续创建' }).check();
    await screenshot('native-demo-task-agent');
    const agentResponse = requestTask();
    await button('创建任务草稿', agent).click();
    const agentSaved = await agentResponse;
    assert.equal(agentSaved.status(), 201, await agentSaved.text());
    const agentBody = agentSaved.request().postDataJSON();
    assert.equal(agentBody.status, 'backlog');
    assert.match(agentBody.assignee_type, /^(agent|squad)$/);
    assert.equal(agentBody.attachment_ids.length, 1);
    const agentIssue = await agentSaved.json();
    await agent.getByRole('status').filter({ hasText: '上一条任务已创建' }).waitFor();
    assert.match(await demand.inputValue(), /断网恢复/);
    assert.equal(await button('移除任务附件 群聊验收附件.txt', agent).count(), 0);
    await agent.locator('[data-slot="dialog-close"]').click();
    const linked = panel.getByRole('link', { name: draftText, exact: true });
    await linked.click();
    await page.waitForURL(url => url.hash.includes('/issue/' + agentIssue.id));
    await page.reload();
    await page.getByText('群聊验收附件.txt', { exact: true }).first().waitFor();
    const agentStored = await verify('/api/issues/' + agentIssue.id);
    assert.equal(agentStored.status, 200);
    assert.equal(agentStored.data.status, 'backlog');
    const runs = await verify('/api/issues/' + agentIssue.id + '/task-runs');
    assert.equal(runs.status, 200);
    assert.deepEqual(runs.data, [], 'Conversation-created draft must not dispatch an agent run');
    console.log('PASS Electron 群聊 → 智能体草稿：选执行对象、文件选择、继续创建、详情重载读回附件与待规划状态');
  }
} finally { await browser.close(); }
