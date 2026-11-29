// Requires a running isolated macOS Electron lab, its renderer CDP, and a demo workspace.
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';

const out = process.env.MW_V3_EVIDENCE;
if (!out) throw new Error('Set MW_V3_EVIDENCE to the isolated lab screenshot directory');
await mkdir(out, { recursive: true });
const browser = await chromium.connectOverCDP(process.env.MW_V3_NATIVE_CDP || 'http://127.0.0.1:19888');
try {
  const origin = process.env.MW_V3_RENDERER || 'http://127.0.0.1:19506';
  const page = browser.contexts()[0].pages().find(p => p.url().startsWith(origin + '/'));
  assert.ok(page, 'Missing isolated Electron renderer');
  assert.match(await page.evaluate(() => navigator.userAgent), /Macintosh.*Electron\//);
  page.setDefaultTimeout(15000);
  await page.setViewportSize({ width: 1413, height: 856 });
  const button = name => page.getByRole('button', { name, exact: true });
  const screenshot = async name => {
    await page.mouse.move(1, 1);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(out, name + '.png'), scale: 'css', animations: 'disabled' });
  };
  const requestPath = r => {
    const url = new URL(r.url());
    return url.searchParams.get('path') || url.pathname;
  };
  const requestMethod = r => r.request().headers()['x-workbench-method'] || r.request().method();
  const response = (suffix, method) => page.waitForResponse(r => {
    const path = requestPath(r);
    return (suffix === '/side-work' || path.includes('/task-history/')) &&
      path.endsWith(suffix) && requestMethod(r) === method;
  });
  const assertOK = async pending => {
    const r = await pending;
    assert.ok(r.ok(), `HTTP ${r.status()} ${requestPath(r)}`);
    return r;
  };
  const title = '已归档的旧排查记录';
  await page.reload();
  await page.getByText('全部任务', { exact: true }).first().click();
  const row = page.locator('main').last().getByText(title, { exact: true });
  await row.click({ trial: true });
  await screenshot('native-archived-board-verified');
  await row.click();
  const heading = page.getByRole('heading', { name: title, exact: true });
  await heading.waitFor();
  assert.match(page.url(), /[?&]history=1(?:&|$)/);
  await screenshot('native-archived-verified');
  console.log('Mac Electron 详情尺寸', await page.evaluate(() => Object.fromEntries([
    '.v3-issue-detail h1', '.v3-activity-heading', '.v3-issue-inspector', '.v3-issue-inspector [aria-label="发起会话"]',
  ].map(selector => {
    const r = document.querySelector(selector)?.getBoundingClientRect();
    return [selector, r && [r.x, r.y, r.width, r.height]];
  }))));

  const priority = page.getByRole('combobox', { name: '优先级', exact: true });
  const setPriority = async value => {
    await priority.click();
    const updated = page.waitForResponse(r => requestPath(r).includes('/task-history/') && requestMethod(r) === 'PUT');
    await page.getByRole('option', { name: value, exact: true }).click();
    await assertOK(updated);
    await priority.getByText(value, { exact: true }).waitFor();
  };
  await setPriority('高');
  await page.reload();
  await priority.getByText('高', { exact: true }).waitFor();
  await setPriority('中');
  console.log('PASS Mac Electron 归档优先级修改、刷新读回和恢复');

  const more = async () => {
    const closeReminder = button('收起主动建议');
    if (await closeReminder.isVisible()) await closeReminder.click();
    await button('更多属性').click();
  };
  const labels = page.getByRole('textbox', { name: '详情任务标签' });
  const setLabels = async value => {
    await labels.fill(value);
    const saved = response(new URL(page.url()).hash.split('/').at(-1).split('?')[0], 'PUT');
    await labels.press('Tab');
    await assertOK(saved);
  };
  await more();
  const previousLabels = await labels.inputValue();
  await setLabels('V3验收, 归档复查');
  await page.reload();
  await more();
  assert.equal(await labels.inputValue(), 'V3验收，归档复查');
  await screenshot('native-archive-properties');
  await setLabels(previousLabels);
  await page.reload();
  await more();
  assert.equal(await labels.inputValue(), previousLabels);
  console.log('PASS Mac Electron 归档标签：更多属性、失焦保存、刷新读回和恢复');
  if (process.argv.includes('--preferences')) {
    const dismiss = button('收起主动建议');
    const closeReminder = async () => { if (await dismiss.isVisible()) await dismiss.click(); };
    const preference = () => response('/preference', 'PUT');
    const setSubscription = async (name) => {
      const pending = preference();
      await button(name).click();
      await assertOK(pending);
    };
    await closeReminder();
    await setSubscription('订阅');
    await page.reload();
    await button('取消订阅').waitFor();
    await closeReminder();
    await button('任务订阅者').click();
    const subscribers = page.getByRole('group', { name: '任务订阅者' });
    assert.equal(await subscribers.getByRole('checkbox', { checked: true }).count(), 1);
    await subscribers.getByRole('button', { name: '关闭' }).click();
    await screenshot('native-archive-subscribed');
    await setSubscription('取消订阅');
    await page.reload();
    await button('订阅').waitFor();
    console.log('PASS Mac Electron 归档订阅与取消：两次刷新读回，订阅者列表同步');

    const setPinned = async name => {
      await closeReminder();
      await button('任务操作').click();
      const pending = preference();
      await page.getByRole('menuitem', { name, exact: true }).click();
      await assertOK(pending);
    };
    await setPinned('置顶任务');
    await page.reload();
    await closeReminder();
    await button('任务操作').click();
    await page.getByRole('menuitem', { name: '取消置顶' }).waitFor();
    await screenshot('native-archive-pinned');
    await page.keyboard.press('Escape');
    await page.getByText('全部任务', { exact: true }).first().click();
    await page.getByLabel('已置顶', { exact: true }).first().waitFor();
    await row.click();
    await heading.waitFor();
    await setPinned('取消置顶');
    await page.reload();
    await closeReminder();
    await button('任务操作').click();
    await page.getByRole('menuitem', { name: '置顶任务', exact: true }).waitFor();
    await page.keyboard.press('Escape');
    console.log('PASS Mac Electron 归档置顶与取消：两次刷新读回，返回看板显示置顶标记');
  }
  if (!process.argv.includes('--properties-only')) {


  const editor = page.getByRole('textbox', { name: '评论', exact: true });
  const input = async text => { await editor.click(); await page.keyboard.insertText(text); };
  const expected = 'Electron 回归：原文件内容。';
  const stamp = Date.now();
  const comment = '归档本地复测 ' + stamp;
  const reply = '归档回复复测 ' + stamp;
  const commentRow = text => page.locator('.team-entry-row').filter({
    has: page.getByRole('paragraph').filter({ hasText: text }),
  });
  const sendComment = async () => {
    const sending = button('发送评论');
    await sending.click({ trial: true });
    const posted = response('/comments', 'POST');
    await sending.click();
    await assertOK(posted);
  };
  await input(comment);
  const chooser = page.waitForEvent('filechooser');
  await button('添加任务附件').click();
  await (await chooser).setFiles({ name: '归档验收.txt', mimeType: 'text/plain', buffer: Buffer.from(expected) });
  await sendComment();
  const first = commentRow(comment);
  await first.getByRole('button', { name: '回复', exact: true }).click();
  await page.locator('.team-reply-target').getByText(comment, { exact: true }).waitFor();
  await input(reply);
  await sendComment();
  await commentRow(reply).waitFor();
  await page.reload();
  await first.getByText(comment, { exact: true }).waitFor();
  const replyRow = commentRow(reply);
  await replyRow.getByText(reply, { exact: true }).waitFor();
  await replyRow.locator('.team-reply-context').getByText(comment, { exact: true }).waitFor();
  await screenshot('native-archived-discussion-verified');
  await first.getByRole('button', { name: '归档验收.txt', exact: true }).click();
  const file = page.getByRole('dialog', { name: '归档验收.txt', exact: true });
  const download = page.waitForEvent('download');
  await file.getByRole('button', { name: '下载', exact: true }).click();
  assert.equal(await readFile(await (await download).path(), 'utf8'), expected);
  await page.keyboard.press('Escape');
  console.log('PASS Mac Electron 评论、回复及原文引用、附件、刷新读回和下载字节');

  const linkTitle = '归档验证链接 ' + stamp;
  const url = 'https://example.test/archived/' + stamp;
  await button('添加任务链接').click();
  const addLink = page.getByRole('dialog', { name: '关联链接' });
  await addLink.getByRole('textbox', { name: '链接名称' }).fill(linkTitle);
  await addLink.getByRole('textbox', { name: '链接地址' }).fill(url);
  const added = response('/followup', 'POST');
  await addLink.getByRole('button', { name: '保存', exact: true }).click();
  await assertOK(added);
  await page.reload();
  const link = page.getByRole('link', { name: linkTitle, exact: true });
  assert.equal(await link.getAttribute('href'), url);
  await screenshot('native-archived-link-verified');
  await button('移除链接 ' + linkTitle).click();
  const removed = response('/followup', 'POST');
  await page.getByRole('dialog', { name: '移除任务链接' }).getByRole('button', { name: '移除链接', exact: true }).click();
  await assertOK(removed);
  await link.waitFor({ state: 'hidden' });
  console.log('PASS Mac Electron 关联链接、刷新、校验链接地址和移除');

  await button('发起会话').filter({ visible: true }).click();
  const side = page.getByRole('dialog', { name: '临时 Work 会话' });
  await side.getByText('当前任务 · ANDR-110').waitFor();
  await side.getByRole('textbox', { name: '临时会话消息' }).fill('当前记录是什么？');
  const sideRequest = response('/side-work', 'POST');
  await side.getByRole('button', { name: '发送', exact: true }).click();
  await assertOK(sideRequest);
  const answer = side.locator('article').getByText(/Mock/);
  await answer.waitFor();
  assert.match(await answer.innerText(), new RegExp(title));
  await screenshot('native-archived-side-verified');
  await side.getByRole('button', { name: '关闭', exact: true }).click();
  await button('发起会话').filter({ visible: true }).click();
  await side.getByText('当前任务 · ANDR-110').waitFor();
  assert.equal(await side.locator('article').count(), 0);
  await side.getByRole('button', { name: '关闭', exact: true }).click();
  await page.getByText('全部项目', { exact: true }).first().click();
  await page.getByRole('heading', { name: '移动端弱网上传', exact: true }).click();
  await button('项目设置').waitFor();
  assert.equal(await page.locator('.v3-project-detail').getByText(title, { exact: true }).count(), 0);
  console.log('PASS Mac Electron 临时会话归档上下文（Mock）、关闭后清空，归档不混入活跃项目');
  }
} finally {
  await browser.close();
}
