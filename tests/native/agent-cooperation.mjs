// Run only against a disposable desktop/profile seeded for this acceptance flow.
// MW_AGENT_CDP=http://127.0.0.1:<port> MW_AGENT_FIXTURE=/absolute/fixture.json node tests/native/agent-cooperation.mjs
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';
assert.ok(process.env.MW_AGENT_CDP&&process.env.MW_AGENT_FIXTURE,'Provide an isolated CDP endpoint and fixture');
const fixture=JSON.parse(await readFile(process.env.MW_AGENT_FIXTURE,'utf8'));
assert.ok(fixture.slug.startsWith('cooperation-'),'Use a disposable cooperation workspace');
const browser=await chromium.connectOverCDP(process.env.MW_AGENT_CDP);
try{
 const page=browser.contexts()[0].pages().find(p=>p.url().includes('/#/team/'));
 assert.ok(page);page.setDefaultTimeout(15000);
 const agent=await page.evaluate(async f=>{
  const r=await fetch('/api/workbench/transport?path='+encodeURIComponent('/api/agents/'+f.agentId),{headers:{'X-Workspace-ID':f.id}});
  if(!r.ok)throw Error('fixture agent unavailable');return r.json();
 },fixture);
 assert.equal(agent.name,'资源绑定验收智能体');assert.equal(agent.skills.length,1);
 assert.equal(agent.model,'qa-resource-model');assert.ok(agent.mcp_config.mcpServers['qa-review-tool']);
 await page.evaluate(f=>location.hash='/team/'+f.slug+'?view=agents&agent='+f.agentId,fixture);
 await page.getByRole('button',{name:'编辑智能体',exact:true}).dispatchEvent('click');
 for(const name of ['技能：review-skill','工具：qa-review-tool']){
  const box=page.getByRole('checkbox',{name,exact:true});await box.waitFor();assert.equal(await box.isChecked(),true);
 }
 await page.getByRole('dialog',{name:'设置',exact:true}).getByRole('button',{name:'取消',exact:true}).dispatchEvent('click');
 console.log('PASS agent skill/tool/model configuration and edit selection readback');
 for(const [kind,id,hash] of [
  ['room',fixture.roomId,'/team/'+fixture.slug+'?view=rooms&room='+fixture.roomId],
  ['issue',fixture.issueId,'/team/'+fixture.slug+'/issue/'+fixture.issueId],
 ]){
  assert.ok(id);
  const original=await page.evaluate(async({f,kind,id})=>{
   const r=await fetch('/api/workbench/transport?path='+encodeURIComponent('/api/workbench/response-mode/'+kind+'/'+id),{headers:{'X-Workspace-ID':f.id}});
   if(!r.ok)throw Error('mode read failed');return (await r.json()).active;
  },{f:fixture,kind,id});
  await page.evaluate(hash=>location.hash=hash,hash);
  const first=original?'关闭主动模式':'开启主动模式';const second=original?'开启主动模式':'关闭主动模式';
  await page.getByRole('switch',{name:first,exact:true}).waitFor();
  await page.getByRole('switch',{name:first,exact:true}).dispatchEvent('click');
  await page.getByRole('switch',{name:second,exact:true}).waitFor();
  await page.reload();await page.getByRole('switch',{name:second,exact:true}).waitFor();
  await page.getByRole('switch',{name:second,exact:true}).dispatchEvent('click');
  await page.getByRole('switch',{name:first,exact:true}).waitFor();
  console.log('PASS '+kind+' mode: toggle/save/reload/restore');
 }
}finally{await browser.close()}
