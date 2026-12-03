import assert from 'node:assert/strict';
import {resolve} from 'node:path';

// Diagnose native crashes without recording URLs, page text or credentials.
export async function observeNativeProcesses(client, directory, name='native') {
  await client.evaluate(({app}, file) => {
    const fs = process.getBuiltinModule('fs');
    const save = (type, details) => fs.appendFileSync(file, JSON.stringify({at:new Date().toISOString(),type,reason:details.reason,exitCode:details.exitCode})+'\n');
    app.on('render-process-gone', (_event,_contents,details) => save('renderer',details));
    app.on('child-process-gone', (_event,details) => save(details.type,details));
  }, resolve(directory,name+'-process-exits.jsonl'));
}

export const onlineModel = process.env.MW_V3_LIVE_MODEL || 'joinai/GLM5.2-W4A8-Server2_sort20260710115751348';
const button = (page, name) => page.getByRole('button', {name, exact:true});

export async function nativeDownload(app, path, trigger) {
  const id=crypto.randomUUID();
  await app.evaluate(({session},{id,path})=>{
    globalThis.workteamAcceptanceDownloads ??= {};
    globalThis.workteamAcceptanceDownloads[id]={state:'waiting'};
    session.defaultSession.once('will-download',(_event,item)=>{
      item.setSavePath(path);
      globalThis.workteamAcceptanceDownloads[id]={state:'progressing'};
      item.once('done',(_e,state)=>{globalThis.workteamAcceptanceDownloads[id]={state};});
    });
  },{id,path});
  await trigger();
  const deadline=Date.now()+45000;
  while(Date.now()<deadline){
    const state=await app.evaluate((_electron,id)=>globalThis.workteamAcceptanceDownloads[id]?.state,id);
    if(state==='completed')return path;
    assert.ok(!['cancelled','interrupted'].includes(state),'native download '+state);
    await new Promise(resolve=>setTimeout(resolve,200));
  }
  throw Error('Native Electron download did not complete');
}

// Use the same controls as a person setting up a newly created workspace.
// No database writes, synthetic runtime, model server or hidden binding.
export async function configureOnlineWork(page) {
  await page.bringToFront();
  // Observe the real registered runtime before opening a snapshot-based picker.
  // Provider probing may finish after the new workspace itself becomes visible.
  await button(page.getByLabel('空间导航'),'协作空间').click();
  const directory=page.getByRole('region',{name:'运行时目录'});
  await directory.locator('.rt-machine-row').first().click({timeout:90000});
  await directory.locator('.team-cli-row').filter({hasText:/Mobile Coder/i}).first().waitFor({timeout:90000});
  await button(page.getByLabel('空间导航'),'智能体').click();
  await page.locator('.directory-card').filter({has:page.getByRole('heading',{name:'Work',exact:true})}).click();
  await button(page,'设置').click();
  const dialog=page.getByRole('dialog').last();
  await dialog.getByRole('combobox',{name:'选择执行端'}).click();
  await page.getByRole('option',{name:/Mobile Coder/i}).first().click({timeout:90000});
  await dialog.locator('.team-model-trigger').click();
  await page.locator('.team-model-options button').filter({hasText:onlineModel}).click();
  const consent=dialog.getByRole('checkbox',{name:/共享给整个工作区/});
  await consent.check();
  await button(dialog,'保存').click();
  await dialog.waitFor({state:'hidden'});
  await button(page,'新建').click();
  console.log('PASS 新团队从桌面绑定本机 MC 与真实模型，显式同意共享');
}

export async function waitSideAnswer(page, trigger) {
  const route=page.url(), replies=await page.locator('.v3-side-answer').count();
  const receipt=page.waitForResponse(r=>r.request().method()==='POST' && new URL(r.url()).searchParams.get('path')==='/api/workbench/side-work',{timeout:180000});
  await trigger();
  const response=await receipt;
  assert.ok(response.ok(), 'temporary Work HTTP '+response.status());
  const result=await response.json();
  assert.ok(result.answer?.trim());
  assert.doesNotMatch(result.answer,/【Mock】/);
  assert.equal(page.url(),route,'临时 Work 回复不应切换当前任务或会话');
  await page.waitForFunction(count=>document.querySelectorAll('.v3-side-answer').length>count,replies);
  await page.locator('.v3-side-answer').last().waitFor();
}

export async function confirmRoomTask(page,title) {
  const roomUrl=page.url();
  const proposal=page.locator('.room-task-proposal').last();
  await proposal.waitFor({timeout:180000});
  await button(proposal,'编辑后创建').click();
  const dialog=page.getByRole('dialog').last();
  await dialog.getByRole('textbox',{name:'任务标题',exact:true}).fill(title);
  await button(dialog,'创建任务').click();
  await dialog.waitFor({state:'hidden'});
  // The real task composer opens the newly created issue immediately.
  // Return through its source room before exercising the message's task link.
  await page.getByRole('heading',{name:title,exact:true}).waitFor();
  await page.goto(roomUrl);
  await page.locator('.room-task-link').last().waitFor();
}
