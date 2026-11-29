// Opens and mutates only the isolated Mac Electron demo workspace.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';

const { MW_V3_NATIVE_CDP: cdp, MW_V3_RENDERER: origin, MW_V3_EVIDENCE: out } = process.env;
assert.ok(cdp && origin && out, 'Set isolated CDP, renderer and evidence paths');
await mkdir(out, { recursive: true });
const b = await chromium.connectOverCDP(cdp);
try {
  const p = b.contexts()[0].pages().find(x => x.url().startsWith(origin + '/'));
  assert.ok(p, 'Isolated desktop window not found');
  assert.match(await p.evaluate(() => navigator.userAgent), /Macintosh.*Electron\//);
  await p.setViewportSize({ width: 1413, height: 856 });
  p.setDefaultTimeout(7000);
  const button = (name, scope = p) => scope.getByRole('button', { name, exact: true }).filter({ visible: true });
  const closeSuggestion = async () => { if (await button('收起主动建议').isVisible()) await button('收起主动建议').click(); };
  const screenshot = async name => {
    await p.mouse.move(1, 1);
    await p.screenshot({ path: join(out, `${name}.png`), scale: 'css', animations: 'disabled' });
  };
  await p.reload();
  if (process.argv.includes('directory')) {
    for (const {tab, kind, name, search, edit, body} of [
      {tab:'智能体',kind:'智能体',name:'交付整理助手',search:'质量验收',edit:'编辑指令',body:'.team-agent-instructions'},
      {tab:'智能体小队',kind:'小队',name:'移动端交付小队',search:'移动端交付',edit:'编辑描述',body:'.team-squad-description'},
    ]) {
      await closeSuggestion();
      await p.getByRole('complementary').first().getByText(tab, { exact: true }).click();
      await button('列表视图').click();
      const field = p.getByRole('textbox', { name: '搜索'+kind, exact:true });
      await field.fill(search);
      await p.getByRole('row', {name:new RegExp(search)}).first().waitFor();
      assert.equal(await p.locator('.mw-directory tbody tr').count(), 1);
      await field.clear();
      await button('查看'+name).click();
      await p.getByRole('heading', {name, exact:true}).waitFor();
      await screenshot(kind === '小队' ? 'native-squad-detail-retest' : 'native-agent-detail-retest');
      const launch = kind === '小队' ? p.getByTitle(edit, {exact:true}) : button(edit);
      const setText = async value => {
        await closeSuggestion();
        await launch.click();
        const dialog = p.getByRole('dialog', {name:edit,exact:true});
        const field = dialog.getByRole('textbox');
        const original = await field.inputValue();
        await field.fill(value);
        await button('保存', dialog).click();
        await dialog.waitFor({state:'hidden'});
        return original;
      };
      const changed = '隔离验收·重载读回 ' + Date.now();
      const previous = await setText(changed);
      await p.reload();
      await p.locator(body).filter({hasText:changed}).waitFor();
      await setText(previous);
      await p.reload();
      await launch.click();
      const reopened = p.getByRole('dialog', {name:edit,exact:true});
      assert.equal(await reopened.getByRole('textbox').inputValue(), previous);
      await button('取消', reopened).click();
      console.log(`PASS Mac Electron ${tab}：列表/搜索进入详情，${edit}保存、刷新读回、恢复原值`);
      if (!process.argv.includes('assign')) continue;
      const detail = p.url();
      const expectedOwner = new URLSearchParams(new URL(detail).hash.split('?')[1]).get(kind === '小队' ? 'squad' : 'agent');
      assert.ok(expectedOwner);
      await button('分配工作').click();
      const manual = p.getByRole('dialog', {name:'手动创建',exact:true});
      const title = manual.getByRole('textbox', {name:'任务标题'});
      const owner = manual.getByRole('combobox', {name:'任务负责人'});
      await owner.getByText(name, {exact:true}).waitFor();
      await screenshot(`native-${kind === '小队' ? 'squad' : 'agent'}-assign`);
      await title.press('Meta+Enter');
      await manual.getByRole('alert').filter({hasText:'请输入任务标题'}).waitFor();
      await button('更多任务属性', manual).click();
      await manual.getByRole('textbox', {name:'任务标签'}).fill('验收');
      await manual.getByRole('checkbox', {name:'继续创建'}).check();
      const issueRequest = () => p.waitForResponse(res => res.request().method() === 'POST' && (new URL(res.url()).searchParams.get('path') || '').split('?')[0] === '/api/issues');
      const titleText = `隔离验收·${kind}分配 ${Date.now()}`;
      await title.fill(titleText);
      const pending = issueRequest();
      await title.press('Meta+Enter');
      const res = await pending;
      assert.equal(res.status(), 201);
      const payload = res.request().postDataJSON();
      assert.equal(payload.assignee_type, kind === '小队' ? 'squad' : 'agent');
      assert.equal(payload.assignee_id, expectedOwner);
      assert.equal(payload.status, 'todo');
      assert.equal(payload.suppress_run, true);
      assert.deepEqual(payload.label_names, ['验收']);
      const issue = await res.json();
      await manual.getByRole('status').filter({hasText:'上一条任务已创建'}).waitFor();
      assert.equal(await title.inputValue(), '');
      await owner.getByText(name, {exact:true}).waitFor();
      await button('切换到智能体', manual).click();
      const ai = p.getByRole('dialog', {name:'通过智能体创建',exact:true});
      await ai.getByRole('combobox', {name:'选择智能体或小队'}).getByText(name, {exact:true}).waitFor();
      await button('关闭', ai).click();
      await p.reload();
      const row = p.locator('.team-squad-work-row').filter({hasText:titleText});
      await row.getByText('待办', {exact:true}).waitFor();
      await row.click();
      await p.waitForURL(url => url.hash.includes('/issue/'+issue.id));
      await p.getByRole('combobox',{name:'负责人',exact:true}).getByText(name,{exact:true}).waitFor();
      await p.goto(detail);
      console.log(`PASS Mac Electron ${tab}：V3 分配弹窗、默认负责人、空标题校验、⌘↵ 创建、继续创建、切换模式，刷新后从最近工作打开并验证负责人`);
    }
  }
  if (process.argv.includes('preferences')) {
    const panel = p.locator('.mw-preferences-body');
    const open = async tab => {
      await closeSuggestion();
      if (!(await panel.isVisible())) {
        await button('账户菜单').click();
        await button('设置').click();
      }
      await button(tab, p.getByRole('navigation', {name:'设置菜单'})).click();
      await panel.getByRole('heading', {name:tab, exact:true}).waitFor();
    };
    const saveMemory = async value => {
      await button('编辑', panel).click();
      const dialog = p.getByRole('dialog', {name:'管理对话记忆',exact:true});
      const field = dialog.getByRole('textbox', {name:'手动记忆',exact:true});
      const original = await field.inputValue();
      await field.fill(value);
      await button('保存', dialog).click();
      await dialog.waitFor({state:'hidden'});
      return original;
    };
    await open('记忆');
    const marker = '隔离验收·记忆读回 ' + Date.now();
    const previous = await saveMemory(marker);
    await p.reload(); await open('记忆');
    assert.equal(await saveMemory(previous), marker);
    await p.reload(); await open('记忆');
    await button('编辑', panel).click();
    const dialog = p.getByRole('dialog', {name:'管理对话记忆',exact:true});
    assert.equal(await dialog.getByRole('textbox').inputValue(), previous);
    await button('取消', dialog).click();
    const toggle = panel.getByRole('switch', {name:'生成对话记忆',exact:true});
    const recorded = await toggle.getAttribute('aria-checked');
    const toggleAndReload = async value => {
      await toggle.click();
      await panel.getByRole('switch', {name:'生成对话记忆',checked:value}).waitFor();
      await p.reload(); await open('记忆');
      await panel.getByRole('switch', {name:'生成对话记忆',checked:value}).waitFor();
    };
    await toggleAndReload(recorded !== 'true');
    await toggleAndReload(recorded === 'true');
    await screenshot('native-memory-retest');
    console.log('PASS Mac Electron 记忆：手动记忆和生成偏好，保存、刷新读回、恢复原值');

    await open('个性化');
    const tone = panel.getByRole('combobox', {name:'回复语气'});
    const original = await tone.inputValue();
    for (const value of [original === '严谨' ? '简洁' : '严谨', original]) {
      await tone.selectOption(value);
      await p.waitForFunction(expected => {
        const control = document.querySelector('.mw-preferences-body select[aria-label="回复语气"]');
        return control?.value === expected && !control.disabled;
      }, value);
      await p.reload(); await open('个性化');
      assert.equal(await tone.inputValue(), value);
    }
    const instruction = panel.getByRole('textbox', {name:'自定义指令'});
    const originalInstruction = await instruction.inputValue();
    for (const value of [marker, originalInstruction]) {
      await instruction.fill(value);
      await button('保存指令', panel).click();
      await p.waitForFunction(() => [...document.querySelectorAll('.mw-preferences-body button')].some(e => e.textContent === '保存指令' && e.disabled));
      await p.reload(); await open('个性化');
      assert.equal(await instruction.inputValue(), value);
    }
    await screenshot('native-personalization-retest');
    await open('系统设置');
    const theme = panel.getByRole('group',{name:'主题'});
    const previousTheme = await theme.getByRole('button',{pressed:true}).innerText();
    const previousSize = await panel.getByRole('group',{name:'字号预设'}).getByRole('button',{pressed:true}).innerText();
    const closeAction = panel.getByRole('combobox',{name:'关闭偏好'});
    const previousClose = await closeAction.inputValue();
    const applyAndRead = async (themeName, size, behavior) => {
      if (!(await theme.getByRole('button',{name:themeName,exact:true,pressed:true}).count())) {
        await button(themeName,theme).click();
        await theme.getByRole('button',{name:themeName,exact:true,pressed:true}).waitFor();
      }
      const preset = panel.getByRole('group',{name:'字号预设'});
      if (!(await preset.getByRole('button',{name:size,exact:true,pressed:true}).count())) {
        await button(size,preset).click();
        await preset.getByRole('button',{name:size,exact:true,pressed:true}).waitFor();
      }
      await closeAction.selectOption(behavior);
      await p.waitForFunction(value => { const e = document.querySelector('select[aria-label="关闭偏好"]'); return e?.value === value && !e.disabled; }, behavior);
      await p.reload(); await open('系统设置');
      await theme.getByRole('button',{name:themeName,exact:true,pressed:true}).waitFor();
      await preset.getByRole('button',{name:size,exact:true,pressed:true}).waitFor();
      assert.equal(await closeAction.inputValue(),behavior);
      if (themeName !== '跟随系统') await p.waitForFunction(theme => document.documentElement.dataset.mwTheme === theme,themeName === '深色' ? 'dark' : 'light');
      await p.waitForFunction(px => document.documentElement.style.getPropertyValue('--work-chat-size') === px, size === '大18' ? '18px' : size === '小12' ? '12px' : '14px');
    };
    await applyAndRead(previousTheme === '深色' ? '浅色' : '深色',previousSize === '大18' ? '小12' : '大18',previousClose === '退出' ? '保留窗口' : '退出');
    await applyAndRead(previousTheme,previousSize,previousClose);
    await screenshot('native-system-persistence');
    console.log('PASS Mac Electron 系统设置：主题和聊天字号实时应用，关闭偏好保存；刷新读回并恢复（未触发关窗）');
    await button('关闭', p.getByRole('dialog', { name: '设置', exact: true })).click();
    console.log('PASS Mac Electron 个性化：回复语气、自定义指令保存、刷新读回、恢复原值（未验证影响实际回答）');
  }
} finally {
  await b.close();
}
