// Use only against a disposable local macOS Electron demo workspace.
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';

const { MW_V3_NATIVE_CDP: cdp, MW_V3_RENDERER: origin, MW_V3_EVIDENCE: out } = process.env;
for (const url of [cdp, origin]) assert.equal(new URL(url).hostname, '127.0.0.1');
assert.ok(out, 'Set MW_V3_EVIDENCE');
await mkdir(out, { recursive: true });
const sections = process.argv.slice(2);
const run = name => !sections.length || sections.includes(name);
const browser = await chromium.connectOverCDP(cdp);
try {
  const page = browser.contexts()[0].pages().find(p => p.url().startsWith(origin + '/'));
  assert.ok(page, 'Missing isolated Electron renderer');
  assert.match(await page.evaluate(() => navigator.userAgent), /Macintosh.*Electron\//);
  const base = /^#\/team\/[^/?]+/.exec(new URL(page.url()).hash)?.[0];
  assert.ok(base, 'Open the disposable demo workspace first');
  page.setDefaultTimeout(9000);
  await page.setViewportSize({ width: 1413, height: 856 });
  const btn = (name, within = page) => within.getByRole('button', { name, exact: typeof name === 'string' });
  const screen = async name => {
    await page.mouse.move(1, 1);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(out, name + '.png'), scale: 'css', animations: 'disabled' });
  };
  const closeReminder = async () => {
    const close = btn('收起主动建议');
    if (await close.isVisible()) await close.click();
  };
  const pathOf = response => {
    const url = new URL(response.url());
    return (url.searchParams.get('path') || url.pathname).split('?')[0];
  };
  const request = async (matches, action, method = 'POST') => {
    const [response] = await Promise.all([page.waitForResponse(r => matches.test(pathOf(r)) &&
      (r.request().headers()['x-workbench-method'] || r.request().method()) === method), action()]);
    assert.ok(response.ok(), `HTTP ${response.status()} ${pathOf(response)}`);
    return response;
  };
  const guard = () => page.getByRole('combobox', { name: '工作区' }).filter({ hasText: '本地演示工作区' }).waitFor();
  if (run('notices') || run('files')) {
    await page.goto(origin + '/' + base + '?view=files');
    await guard();
    await page.getByRole('heading', { name: '我的文件', exact: true }).waitFor();
    await closeReminder();
  }
  if (run('notices')) {
    const bell = btn(/^通知(?:，.*)?$/);
    const panel = page.getByRole('dialog', { name: '通知中心', exact: true });
    const marks = btn(/^标为已读：/, panel);
    await bell.click();
    await marks.nth(1).waitFor();
    const before = await marks.count();
    const sample = await marks.first().getAttribute('aria-label');
    await screen('native-notices-before-marking');
    await request(/\/api\/inbox\/[^/]+\/read$/, () => marks.first().click());
    await btn(sample, panel).waitFor({ state: 'detached' });
    assert.equal(await marks.count(), before - 1);
    await page.reload(); await bell.click();
    await marks.first().waitFor();
    assert.equal(await marks.count(), before - 1);
    await request(/\/api\/inbox\/mark-all-read$/, () => btn('全部已读', panel).click());
    await panel.getByRole('heading', { name: '暂时没有未读通知' }).waitFor();
    await page.reload(); await bell.click();
    await panel.getByRole('heading', { name: '暂时没有未读通知' }).waitFor();
    assert.equal(await marks.count(), 0);
    await panel.getByRole('tab', { name: '全部', exact: true }).click();
    const comment = panel.getByRole('button', { name: /评论了任务.*确定弱网复现条件/s }).first();
    await comment.click();
    await page.locator('.team-located').getByText('已复现；以下是核对清单。', { exact: true }).waitFor();
    assert.match(page.url(), /\/issue\/[^?]+\?comment=/);
    console.log(`PASS Mac Electron 通知：单条 ${before}→${before - 1}、全部已读→0，刷新读回，从全部定位原评论`);
    await page.goto(origin + '/' + base + '?view=files');
  }
  if (run('files')) {
    const search = page.getByRole('textbox', { name: '搜索文件', exact: true });
    const type = page.getByRole('combobox', { name: '文件类型', exact: true });
    const row = btn(/^弱网上传验收清单\.md .*弱网上传交付协作/);
    await row.waitFor();
    await search.fill('no-match-native-v3');
    await page.getByText('没有匹配的文件', { exact: true }).waitFor();
    await btn('清除筛选').click();
    await row.waitFor();
    await type.selectOption({ label: 'PDF' });
    await page.getByText('没有匹配的文件', { exact: true }).waitFor();
    await btn('清除筛选').click();
    await btn('云端网盘').click();
    await page.getByText('云端网盘未接入，不会上传任何附件。', { exact: true }).waitFor();
    await btn('任务成果').click();
    await row.click();
    const dialog = page.getByRole('dialog', { name: '弱网上传验收清单.md', exact: true });
    await dialog.getByText(/来源：弱网上传交付协作/).waitFor();
    await page.reload();
    await dialog.waitFor();
    await screen('native-file-preview-verified');
    const [download] = await Promise.all([page.waitForEvent('download'), btn('下载文件', dialog).click()]);
    assert.equal(download.suggestedFilename(), '弱网上传验收清单.md');
    assert.equal(await readFile(await download.path(), 'utf8'), '# 弱网上传验收清单\n\n- 断网后重连\n- 使用同一请求标识重试\n- 确认只有一条上传记录\n');
    await btn('查看来源', dialog).click();
    await page.locator('.team-located').getByText('弱网上传验收清单.md', { exact: true }).waitFor();
    assert.match(page.url(), /[?&]view=rooms&room=[^&]+&message=/);
    console.log('PASS Mac Electron 我的文件：组合筛选、清除、弹窗刷新、下载字节一致、定位原群消息；网盘为明确未接入状态');
  }
  if (run('project')) {
    await guard();
    await btn('全部项目', page.locator('aside')).first().click();
    await page.getByRole('link', { name: /移动端弱网上传/ }).last().click();
    const dialog = page.getByRole('dialog', { name: '项目设置', exact: true });
    const goal = dialog.getByRole('textbox', { name: '目标与交付标准', exact: true });
    const open = () => btn('项目设置').click();
    await open();
    const priority = dialog.getByRole('combobox', { name: '项目优先级' });
    const owner = dialog.getByRole('combobox', { name: '项目负责人' });
    const previousPriority = (await priority.innerText()).trim();
    assert.match(previousPriority, /^(无优先级|低|中|高|紧急)$/);
    const previousOwner = (await owner.locator('span').first().innerText()).trim();
    const targetPriority = previousPriority === '低' ? '高' : '低';
    const targetOwner = previousOwner === '杨陈皓' ? '林知夏' : '杨陈皓';
    const choose = async (control, label) => {
      await control.click();
      if (control === owner) await page.getByLabel('搜索项目负责人', { exact: true }).fill(label);
      const option = page.getByRole('option', { name: label, exact: true });
      await option.click();
    };
    const dates = [dialog.getByLabel('开始日期', { exact: true }), dialog.getByLabel('截止日期', { exact: true })];
    const originalDue = await dates[1].inputValue();
    if (await dates[0].inputValue()) {
      await dates[1].fill('2000-01-01');
      await btn('保存设置', dialog).click();
      await dialog.getByRole('alert').filter({ hasText: '截止日期不能早于开始日期' }).waitFor();
      await dates[1].fill(originalDue);
    }
    const previous = await goal.inputValue();
    const sample = previous + '\nV3 项目设置读回复测';
    const save = async value => {
      await goal.fill(value);
      await request(/\/api\/projects\/[^/]+$/, () => btn('保存设置', dialog).click(), 'PUT');
      await dialog.waitFor({ state: 'hidden' });
    };
    try {
      await choose(priority, targetPriority);
      await choose(owner, targetOwner);
      await save(sample);
      await page.reload(); await open();
      assert.equal(await goal.inputValue(), sample);
      await priority.getByText(targetPriority, { exact: true }).waitFor();
      await owner.getByText(targetOwner, { exact: true }).waitFor();
    } finally {
      if (!await dialog.isVisible()) await open();
      if (!(await priority.getByText(previousPriority, { exact: true }).isVisible())) await choose(priority, previousPriority);
      if (!(await owner.getByText(previousOwner, { exact: true }).isVisible())) await choose(owner, previousOwner);
      await save(previous);
    }
    await page.reload(); await open();
    assert.equal(await goal.inputValue(), previous);
    await priority.getByText(previousPriority, { exact: true }).waitFor();
    await owner.getByText(previousOwner, { exact: true }).waitFor();
    await screen('native-project-settings');
    console.log('PASS Mac Electron 项目设置：日期校验；交付标准、中文优先级、负责人搜索与保存，重载读回并恢复');
  }
} finally {
  await browser.close();
}
