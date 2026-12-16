// Run against a fresh local A fixture with MOBILEWORK_WORK_ADAPTER=mock.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {chromium} from 'playwright';

assert.equal(process.env.WORKBENCH_TEST_LAB, '1', 'Requires an isolated fixture');
assert.equal(process.env.MOBILEWORK_WORK_ADAPTER, 'mock');
const url = new URL((await readFile(join(process.env.WORKBENCH_RUNTIME, 'a/entry.private'), 'utf8')).trim());
assert.ok(['localhost','127.0.0.1'].includes(url.hostname));
const browser = await chromium.launch({channel: process.env.MW_CHROME_CHANNEL || 'chrome'});
const page = await browser.newPage({viewport:{width:1440,height:900}});
page.setDefaultTimeout(15000);
const button = name => page.getByRole('button',{name,exact:true});
const open = name => page.getByText(name,{exact:true}).first().click();
const card = page.locator('.v4-privacy-card');
const editor = page.locator('.wb-composer textarea');
const room = page.getByLabel('会话消息',{exact:true});
try {
  await page.goto(url.href);
  await page.getByRole('button',{name:/注册账号/}).click();
  await page.getByRole('textbox',{name:'账号',exact:true}).fill('ui'+Date.now());
  const password = crypto.randomUUID();
  for (const field of await page.locator('input[type=password]').all()) await field.fill(password);
  await page.locator('form button').click();
  await page.getByRole('combobox',{name:'工作区'}).click();
  await button('新建演示工作区').click();
  await page.getByText('弱网上传交付协作',{exact:true}).first().waitFor();
  await button('新建会话').click();
  const marker = '仅限原会话'+Date.now();
  await editor.fill(marker);
  await page.locator('.wb-send').click();
  await page.locator('.wb-assistant-turn').first().waitFor();
  const original = page.url();
  for (const action of ['取消','另开新群','确认升级']) {
    if (action === '确认升级') await page.goto(original);
    if (action !== '另开新群') {
      await button('选择伙伴').click();
      await page.getByRole('option').filter({hasText:'林知夏'}).first().click();
      assert.equal(await card.count(),0);
    }
    await page.locator('.wb-send').click();
    await card.waitFor();
    const rect = await card.boundingBox(), box = await page.locator('.wb-composer').boundingBox();
    assert.equal(rect.width,box.width);
    assert.equal(rect.x,box.x);
    assert.equal(Math.round(box.y-rect.y-rect.height),12);
    await card.getByText(action,{exact:true}).click();
    if (action === '取消') {
      assert.match(await editor.inputValue(),/@林知夏/);
      continue;
    }
    await room.waitFor();
    const history = await page.locator('.room-history').innerText();
    assert.equal(history.includes(marker),action === '确认升级');
    assert.equal(history.includes('前文背景摘要'),action === '确认升级');
  }
  await page.reload();
  await page.locator('.room-background').waitFor();
  await open('弱网上传交付协作');
  await page.getByRole('heading',{name:'弱网上传交付协作'}).waitFor();
  await room.fill('@团队助手 请总结进展');
  await button('发送消息').click();
  await page.locator('.room-agent-reply').getByText(/Mock/).first().waitFor();
  await button('打开伴随助手').click();
  await open('起草一段发到群里的同步小结');
  await button('填入群聊输入框').click();
  assert.ok((await room.inputValue()).trim());
  await button('草拟为新任务').click();
  assert.match(await room.inputValue(),/^@团队助手 请分析当前会话记录/);
  await button('发送消息').click();
  await page.locator('.room-proposal-create').first().waitFor();
  await button('关联任务').click();
  await page.locator('.room-linked-grid button').first().click();
  await page.locator('.v4-task-companion-card').click();
  await page.locator('.v4-config-sidechat-empty button').nth(1).click();
  await button('填入评论回复框').click();
  await page.locator('.v3-fixed-comment [contenteditable=true]').filter({hasText:/Mock/}).first().waitFor();
  await open('弱网上传交付协作');
  await page.locator('.room-project').click();
  await button('施工蓝图').click();
  await button('团队助手拆解蓝图').click();
  await open('检查当前蓝图是否存在缺件锁定风险');
  await page.getByText(/当前蓝图 · .*节点/).waitFor();
  await button('清空当前对话').click();
  await page.locator('.v4-config-sidechat-empty button').first().click();
  await button('采用到未发布草案').waitFor();
  await button('全屏放大画布').click();
  await button('退出全屏').click();
  await button('采用到未发布草案').click();
  await button('采用到未发布草案').waitFor({state:'hidden'});
  await page.getByText('复核交付与验收证据',{exact:true}).first().waitFor();
  console.log('PASS: invitation branches, Work routing, task proposal, comment fill, blueprint preview and adoption');
} finally {
  await browser.close();
}
