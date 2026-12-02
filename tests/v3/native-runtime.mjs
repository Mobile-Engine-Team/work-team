import assert from 'node:assert/strict';
const btn=(scope,name)=>scope.getByRole('button',{name,exact:true});

// Run only in the isolated native-features profile, never the user's daemon.
export async function verifyNativeRuntime(page,stamp){
  await btn(page.getByLabel('空间导航'),'协作空间').click();
  const ui=page.getByRole('region',{name:'运行时目录'});
  await ui.locator('.rt-machine-row').first().waitFor({timeout:60000});
  const filter=ui.getByLabel('筛选运行时');
  await filter.click();await ui.getByRole('group',{name:'运行时范围'}).getByRole('button',{name:/^离线/}).click();
  await ui.getByText('没有符合此状态的机器').waitFor();
  await filter.click();await ui.getByRole('group',{name:'运行时范围'}).getByRole('button',{name:/^全部运行时/}).click();
  await ui.getByLabel('添加运行时',{exact:true}).click();await btn(ui,'添加自定义运行时').click();
  let dialog=page.getByRole('dialog',{name:'添加自定义运行时'});
  await btn(dialog,'下一步').click();await btn(dialog,'保存配置').click();
  await dialog.getByText('请填写名称和命令').waitFor();
  await dialog.getByLabel('配置名称').fill('原生配置'+stamp);
  await dialog.getByLabel('启动命令').fill('invalid command');await btn(dialog,'保存配置').click();
  await dialog.getByText('启动命令只接受一个可执行文件，参数请另填').waitFor();
  await dialog.getByLabel('启动命令').fill('mw-acceptance-cli');await btn(dialog,'保存配置').click();
  await dialog.waitFor({state:'hidden'});await page.reload();await btn(ui,'原生配置'+stamp).click();
  dialog=page.getByRole('dialog',{name:'编辑自定义运行时'});
  assert.equal(await dialog.getByLabel('启动命令').inputValue(),'mw-acceptance-cli');
  await btn(dialog,'移除配置').click();await btn(page.getByRole('dialog',{name:'移除运行时配置'}),'取消').click();
  await btn(dialog,'移除配置').click();await btn(page.getByRole('dialog',{name:'移除运行时配置'}),'确认移除').click();
  await dialog.waitFor({state:'hidden'});await btn(ui,'原生配置'+stamp).waitFor({state:'hidden'});
  console.log('PASS 原生运行时目录在线离线筛选、自定义运行时名称/命令校验、保存回读与取消/确认删除');

  await ui.locator('.rt-machine-row').first().click();
  await ui.locator('.team-cli-row').filter({hasText:/Mobile Coder/i}).first().waitFor({timeout:60000});
  const daemonId=new URLSearchParams(new URL(page.url()).hash.split('?')[1]).get('machine');assert.ok(daemonId);
  await btn(ui,'查看日志').click();dialog=page.getByRole('dialog',{name:'守护进程日志'});
  await dialog.locator('.mw-runtime-log li').first().waitFor();
  const receipt=action=>page.waitForResponse(r=>r.url().endsWith('/api/workbench/desktop')&&r.request().postDataJSON()?.action===action);
  let response=receipt('team:daemonLogs');await btn(dialog,'刷新').click();let result=await(await response).json();
  assert.equal(result.ok,true);assert.deepEqual(Object.keys(result.entries[0]).sort(),['event','level','time']);
  await btn(dialog,'关闭').first().click();
  const stopped=receipt('team:stopDaemon'),started=receipt('team:enableDaemon');
  await btn(ui,'重启本机执行端').click();assert.equal((await(await stopped).json()).state,'stopped');
  result=await(await started).json();assert.equal(result.daemonId,daemonId);assert.ok(['running','starting'].includes(result.state));
  await btn(ui,'停用本机执行端').waitFor({timeout:60000});
  await ui.getByLabel('机器操作').click();await btn(ui,'重命名机器').click();
  dialog=page.getByRole('dialog',{name:'重命名机器'});await dialog.getByLabel('机器名称').fill('原生机器'+stamp);await btn(dialog,'保存').click();
  await ui.getByRole('heading',{name:new RegExp('^原生机器'+stamp)}).waitFor();await page.reload();
  await ui.getByRole('heading',{name:new RegExp('^原生机器'+stamp)}).waitFor();
  console.log('PASS 原生守护进程日志隐私字段、真实停止启动回执与同一机器身份、机器重命名刷新回读');

  await ui.locator('.team-cli-row').filter({hasText:/Mobile Coder/i}).first().click();
  const limit=ui.getByLabel('运行时并发上限');await limit.fill('51');await btn(ui,'保存并发上限').click();
  await ui.getByText('请输入 1 至 50 的整数，或留空取消限制').waitFor();
  await limit.fill('3');await btn(ui,'保存并发上限').click();
  await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(b=>b.textContent==='保存并发上限'&&b.disabled));
  await page.reload();assert.equal(await limit.inputValue(),'3');
  await ui.getByRole('tab',{name:'智能体',exact:true}).click();await ui.getByText('Work',{exact:true}).first().waitFor();
  await ui.getByRole('tab',{name:'用量',exact:true}).click();await ui.getByLabel('统计周期').selectOption('30');
  console.log('PASS Mobile Coder 并发上限校验/保存/刷新、真实绑定 Work 的智能体页与用量周期');
}
