import assert from 'node:assert/strict';
const btn=(scope,name)=>scope.getByRole('button',{name,exact:true});

export async function verifyNativePlanning(page,stamp){
  await btn(page,'全部项目').click();await btn(page,'新建项目').first().click();
  let dialog=page.getByRole('dialog').last();
  const title='AI规划验收'+stamp;
  await dialog.getByRole('textbox').first().fill(title);
  await dialog.getByRole('textbox').last().fill('创建一项核验任务，记录实际执行回执。');
  await dialog.getByRole('button',{name:/^(新建|创建)项目$/}).click();
  await page.getByRole('heading',{name:title,exact:true}).waitFor();
  await btn(page,'施工蓝图').click();
  await btn(page,'编辑草案').click();await btn(page,'用 AI 调整蓝图').click();
  dialog=page.getByRole('dialog',{name:'用 AI 调整蓝图'});
  await dialog.getByRole('textbox').first().fill('只新增一项任务，标题为“核验执行回执”，要求为记录实际回执并复核。不新增依赖，不更改其他工作。');
  await btn(dialog,'查看本次发送的输入').click();await dialog.locator('.project-input-preview').waitFor();
  await btn(dialog,'生成蓝图调整方案').click();
  await dialog.locator('.project-suggestion').first().waitFor({timeout:180000});
  assert.equal(await dialog.locator('.project-planning-error').count(),0);
  const chosen=dialog.locator('.project-suggestion').filter({hasText:'核验执行回执'}).first();
  await chosen.getByRole('checkbox').check();await btn(dialog,'预览选中的蓝图修改').click();
  await dialog.locator('.project-suggestion-graph').waitFor();
  await dialog.getByRole('button',{name:/采用选中建议/}).click();
  await chosen.getByRole('checkbox').waitFor({state:'attached'});
  await page.waitForFunction(()=>[...document.querySelectorAll('.project-suggestion')].some(row=>row.textContent.includes('已采用')));
  await page.keyboard.press('Escape');await page.locator('.project-node strong').filter({hasText:'核验执行回执'}).waitFor();
  await btn(page,'查看变更并发布').click();
  const publication=page.getByRole('dialog').last();
  await btn(publication,'发布 V1').click();
  await publication.waitFor({state:'hidden'});
  await page.locator('.pd-heading-meta').getByText('V1',{exact:true}).waitFor();
  await page.reload();
  await page.locator('.pd-heading-meta').getByText('V1',{exact:true}).waitFor();
  await page.locator('.project-node strong').filter({hasText:'核验执行回执'}).waitFor();
  console.log('PASS 真实 MC 生成蓝图建议、选择、预览、采用、发布及刷新，未替换模型回复');
}

export async function verifyAgentTask(page,agentName,stamp){
  await btn(page.getByLabel('空间导航'),'智能体').click();
  await page.locator('.directory-card').filter({hasText:agentName}).click();
  const route=new URL(page.url()).hash.split('?')[1];
  const agent=new URLSearchParams(route).get('agent');assert.ok(agent);
  await btn(page,'分配工作').click();let dialog=page.getByRole('dialog').last();
  const title='实际派工'+stamp,receipt='EXEC_TASK_'+stamp;
  await dialog.getByRole('textbox',{name:'任务标题',exact:true}).fill(title);
  await dialog.getByRole('textbox',{name:'任务描述',exact:true}).fill('此任务验收本机执行通道。请只输出回执 '+receipt+'，无须修改文件。');
  const submitted=page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).searchParams.get('path')==='/api/issues');
  await btn(dialog,'创建任务').click();const response=await submitted;assert.ok(response.ok());const issue=await response.json();
  await dialog.waitFor({state:'hidden'});
  let terminal;
  for(let n=0;n<180;n++){
    const tasks=await page.evaluate(async({agent,ws})=>{
      const r=await fetch('/api/workbench/transport?path='+encodeURIComponent('/api/agents/'+agent+'/tasks?limit=20'),{headers:{'x-workspace-id':ws}});
      if(!r.ok)throw Error('list agent tasks '+r.status);return r.json();
    },{agent,ws:issue.workspace_id});
    const task=tasks.find(t=>t.issue_id===issue.id);
    if(task&&['completed','failed','cancelled'].includes(task.status)){terminal=task;break;}
    await new Promise(resolve=>setTimeout(resolve,1000));
  }
  assert.ok(terminal,'agent task did not finish');assert.equal(terminal.status,'completed',JSON.stringify(terminal.result));
  assert.ok(terminal.runtime_id&&terminal.started_at&&terminal.completed_at);
  const url=new URL(page.url());url.hash='/team/'+url.hash.split('/team/')[1].split(/[/?]/)[0]+'/issue/'+issue.id;
  await page.goto(url.href);await page.getByRole('heading',{name:title,exact:true}).waitFor();
  await page.locator('.team-entry-row').filter({hasText:receipt}).first().waitFor({timeout:30000});
  console.log('PASS 从智能体详情明确派工，经实际本机 MC 完成，任务回执与运行身份、时间戳匹配');
}
