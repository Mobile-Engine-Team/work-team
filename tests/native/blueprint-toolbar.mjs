// Start in the editable “体验调研” blueprint of an isolated empty demo project.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from 'playwright';

const out = process.env.MW_V3_EVIDENCE;
assert.ok(out, 'Set MW_V3_EVIDENCE to the isolated lab screenshot directory');
const browser = await chromium.connectOverCDP(process.env.MW_V3_NATIVE_CDP || 'http://127.0.0.1:19888');
try {
  const origin = process.env.MW_V3_RENDERER || 'http://127.0.0.1:19506';
  const page = browser.contexts()[0].pages().find(p => p.url().startsWith(origin + '/'));
  assert.ok(page, 'Missing isolated Electron renderer');
  assert.match(await page.evaluate(() => navigator.userAgent), /Macintosh.*Electron\//);
  page.setDefaultTimeout(8000);
  await page.setViewportSize({ width: 1413, height: 856 });
  await page.reload();
  const bar = page.locator('.mw-blueprint .project-canvas-tools');
  const button = name => bar.getByRole('button', { name, exact: true });
  const canvas = page.locator('.mw-blueprint .project-canvas');
  const node = canvas.locator('.project-node');
  await page.getByRole('heading', { name: '体验调研', exact: true }).waitFor();
  await button('新增任务').waitFor();
  assert.equal(await node.count(), 0, 'Use an empty demo project; do not edit real work');
  await page.evaluate(() => document.fonts.ready);
  await bar.evaluate(el => el.scrollIntoView({ block: 'start' }));
  await page.mouse.move(1, 1);
  await page.screenshot({ path: join(out, 'native-toolbar-after.png'), scale: 'css', animations: 'disabled' });
  const y = async name => (await button(name).boundingBox()).y;
  assert.equal(await y('适应画布'), await y('放大'));
  assert.ok(await y('版本历史') > await y('适应画布'));
  const percent = () => bar.locator(':scope > span').allTextContents().then(list => list.find(s => s.endsWith('%')));
  assert.equal(await percent(), '100%');
  await button('放大').click();
  assert.equal(await percent(), '115%');
  await button('缩小').click();
  assert.equal(await percent(), '100%');
  await button('适应画布').click();
  assert.equal(await percent(), '120%');
  await button('版本历史').click();
  const dialog = page.getByRole('dialog', { name: '版本历史' });
  await dialog.waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  console.log('PASS Electron：适应画布与缩放同一行，版本历史另起；放大、缩小、适应、打开和关闭历史');

  const saved = page.locator('.project-save-confirm').getByText('已保存', { exact: true });
  const position = () => node.evaluate(el => [parseFloat(el.style.left), parseFloat(el.style.top)]);
  try {
    await button('新增任务').click();
    await node.waitFor();
    await node.scrollIntoViewIfNeeded();
    const bounds = await node.boundingBox();
    const start = { x: bounds.x + bounds.width / 2, y: bounds.y + 25 };
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x - 155, start.y - 110, { steps: 8 });
    await page.mouse.up();
    assert.deepEqual(await position(), [0, 0], 'V3 clamps node dragging at the origin');
    await button('适应画布').click();
    const relative = await node.evaluate(el => {
      const a = el.getBoundingClientRect(), b = el.closest('.project-canvas').getBoundingClientRect();
      return [a.left - b.left, a.top - b.top];
    });
    assert.ok(relative.every(n => Math.abs(n - 20) < 1), 'Fit must show the node 20px inside the canvas');
    console.log('PASS Electron：拖到原点后，适应画布按 V3 保留 20px 边距');
    await saved.waitFor();
    await button('撤销').click();
    assert.deepEqual(await position(), [80, 80]);
    await button('撤销').click();
    assert.equal(await node.count(), 0, 'Undo both drag and insertion, including after autosave');
    await button('重做').click();
    assert.deepEqual(await position(), [80, 80]);
    await button('重做').click();
    assert.deepEqual(await position(), [0, 0]);
    console.log('PASS Electron：自动保存后连续撤销 / 重做新增和拖动');
  } finally {
    // Restore the isolated draft even if an assertion failed.
    if (await node.count()) {
      const remove = page.getByRole('button', { name: '从图移出', exact: true });
      if (!(await remove.count())) await node.click();
      const confirm = d => { void d.accept(); };
      page.once('dialog', confirm);
      await remove.click();
    }
    await node.first().waitFor({ state: 'detached' });
    await saved.waitFor();
    await page.reload();
    await button('新增任务').waitFor();
    assert.equal(await node.count(), 0, 'The isolated demo draft was restored on the server');
  }
} finally {
  await browser.close();
}
