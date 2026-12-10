// Run against a disposable local desktop profile, never the user's workspace.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
const endpoint=process.env.MW_RESOURCE_CDP;
assert.ok(endpoint,'Set MW_RESOURCE_CDP to an isolated desktop');
const out=resolve(process.env.MW_RESOURCE_EVIDENCE || '.local/resource-evidence');await mkdir(out,{recursive:true});
const b=await chromium.connectOverCDP(endpoint);
try {
 const p=b.contexts()[0].pages().find(p=>p.url().includes('view=library'));
 assert.ok(p,'Open the isolated resources page first');
 p.setDefaultTimeout(10000);
 const btn=(name,scope=p)=>scope.getByRole('button',{name,exact:true});
 const nav=async section=>{await p.locator(`[data-library-section=${section}]`).dispatchEvent('click');};
 const shot=async name=>p.screenshot({path:resolve(out,name+'.png'),scale:'css'});
 await nav('knowledge');
 await btn('新建知识库').dispatchEvent('click');let d=p.getByRole('dialog');await d.getByRole('textbox',{name:'名称',exact:true}).fill('产品协作手册');await d.getByRole('textbox',{name:'描述',exact:true}).fill('统一记录产品规范与团队协作经验。');await btn('保存',d).dispatchEvent('click');await d.waitFor({state:'hidden'});
 await btn('新建文档').dispatchEvent('click');d=p.getByRole('dialog');await d.getByRole('textbox',{name:'名称',exact:true}).fill('交付约定.md');await d.getByRole('textbox',{name:'文档内容',exact:true}).fill('每周三同步产品进展。\n发布前完成交互验收。\n全文检索唯一词：明月计划');await btn('保存',d).dispatchEvent('click');await d.waitFor({state:'hidden'});
 await p.reload();await p.getByRole('heading',{name:'产品协作手册',exact:true}).waitFor();
 await btn('新建知识库').dispatchEvent('click');d=p.getByRole('dialog');await d.getByRole('textbox',{name:'名称',exact:true}).fill('另一份资料');await btn('保存',d).dispatchEvent('click');await d.waitFor({state:'hidden'});
 await p.getByRole('textbox',{name:'搜索知识库与文档'}).fill('明月计划');await p.getByRole('heading',{name:'产品协作手册',exact:true}).waitFor();assert.equal(await p.locator('.res-doc-row').count(),1);
 await p.getByRole('textbox',{name:'搜索知识库与文档'}).evaluate(el => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ''); el.dispatchEvent(new Event('input',{bubbles:true})); });
 await p.locator('.lib-knowledge-row').filter({hasText:'另一份资料'}).dispatchEvent('click');await btn('删除知识库').dispatchEvent('click');d=p.getByRole('dialog');await btn('确认删除',d).dispatchEvent('click');await d.waitFor({state:'hidden'});

 const search=p.getByRole('textbox',{name:'搜索知识库与文档'});await search.fill('明月计划');assert.equal(await p.locator('.res-doc-row').count(),1);await search.fill('绝不存在的查询');assert.equal(await p.locator('.res-doc-row').count(),0);await search.evaluate(el => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ''); el.dispatchEvent(new Event('input',{bubbles:true})); });
 await p.getByLabel('导入知识文档').setInputFiles({name:'项目背景.txt',mimeType:'text/plain',buffer:Buffer.from('项目背景资料：资源功能需要完整可用。')});await p.getByRole('status').filter({hasText:'已导入 1 篇文档'}).waitFor();assert.equal(await p.locator('.res-doc-row').count(),2);await shot('knowledge');
 await p.locator('.res-doc-row').filter({hasText:'交付约定.md'}).dispatchEvent('click');await btn('编辑').dispatchEvent('click');d=p.getByRole('dialog');await d.getByRole('textbox',{name:'文档内容',exact:true}).fill('已更新：每周四同步进展。');await btn('保存',d).dispatchEvent('click');await d.waitFor({state:'hidden'});await p.getByText('已更新：每周四同步进展。',{exact:true}).waitFor();
 const download=p.waitForEvent('download');await btn('导出').dispatchEvent('click');assert.equal((await download).suggestedFilename(),'交付约定.md');await shot('knowledge-document');
 await btn('删除').dispatchEvent('click');d=p.getByRole('dialog');await btn('确认删除',d).dispatchEvent('click');await d.waitFor({state:'hidden'});await p.reload();await p.locator('.res-doc-row').filter({hasText:'项目背景.txt'}).waitFor();assert.equal(await p.locator('.res-doc-row').count(),1);
 await btn('编辑知识库').dispatchEvent('click');d=p.getByRole('dialog');await d.getByRole('textbox',{name:'名称',exact:true}).fill('产品与协作知识');await btn('保存',d).dispatchEvent('click');await d.waitFor({state:'hidden'});await p.getByRole('heading',{name:'产品与协作知识',exact:true}).waitFor();
 const security=await p.evaluate(async()=>{
   const spaces=await fetch('/api/workbench/transport?path='+encodeURIComponent('/api/workspaces')).then(r=>r.json());
   const ws=spaces.find(x=>x.slug===location.hash.split('/team/')[1].split('?')[0]);
   const base='/api/workbench/transport?path='+encodeURIComponent('/api/workbench/resource-knowledge');
   const headers={'content-type':'application/json','X-Workspace-ID':ws.id};
   const state=await fetch(base,{headers}).then(r=>r.json());
   const stale=await fetch(base,{method:'POST',headers:{...headers,'X-Workbench-Method':'PUT'},body:JSON.stringify({...state,version:0})});
   const other=spaces.find(x=>x.id!==ws.id);
   const separated=await fetch(base,{headers:{...headers,'X-Workspace-ID':other.id}}).then(r=>r.json());
   return{stale:stale.status,separated:separated.collections.length};
 });assert.deepEqual(security,{stale:409,separated:0});
 console.log('PASS knowledge: create/edit/import/full-text search/export/delete/reload, workspace isolation and stale-write conflict');
 await nav('memory');await btn('编辑记忆').dispatchEvent('click');const field=p.getByRole('textbox',{name:'长期记忆',exact:true});await field.fill('负责产品设计；回复先给结论；协作排期使用北京时间。');assert.equal(await field.getAttribute('maxlength'),'2000');await btn('保存').dispatchEvent('click');await p.getByRole('status').filter({hasText:'记忆已保存'}).waitFor();await p.reload();await p.getByText('负责产品设计；回复先给结论；协作排期使用北京时间。',{exact:true}).waitFor();await shot('memory');
 await btn('清空记忆').dispatchEvent('click');d=p.getByRole('dialog');await btn('取消',d).dispatchEvent('click');await btn('清空记忆').dispatchEvent('click');d=p.getByRole('dialog');await btn('确认清空',d).dispatchEvent('click');await d.waitFor({state:'hidden'});await p.reload();await p.getByText('还没有记忆。添加你的工作背景、常用偏好，让长期约定有处可查。',{exact:true}).waitFor();
 console.log('PASS memory: edit/save/reload/limit/confirm clear');
 await nav('models');await btn('添加供应商').dispatchEvent('click');d=p.getByRole('dialog');await d.getByRole('textbox',{name:'供应商名称',exact:true}).fill('验收供应商');await d.getByRole('textbox',{name:'API Base URL',exact:true}).fill('https://example.com/v1');await btn('添加',d).dispatchEvent('click');await d.waitFor({state:'hidden'});
 await btn('添加模型').dispatchEvent('click');d=p.getByRole('dialog');await d.getByRole('textbox',{name:'显示名称',exact:true}).fill('验收模型');await d.getByRole('textbox',{name:'模型 ID',exact:true}).fill('qa-model');await btn('添加',d).dispatchEvent('click');await d.waitFor({state:'hidden'});const toggle=p.getByRole('switch',{name:'验收模型启用状态',exact:true});await toggle.dispatchEvent('click');await p.waitForFunction(()=>[...document.querySelectorAll('button')].some(el=>el.getAttribute('aria-label')==='验收模型启用状态'&&el.getAttribute('aria-checked')==='false'));await p.reload();await p.getByRole('switch',{name:'验收模型启用状态',exact:true}).waitFor();assert.equal(await toggle.getAttribute('aria-checked'),'false');await shot('models');
 await p.locator('.mw-catalog-card').filter({hasText:'验收供应商'}).first().getByRole('button',{name:'移除',exact:true}).dispatchEvent('click');d=p.getByRole('dialog');await btn('确认移除',d).dispatchEvent('click');await d.waitFor({state:'hidden'});await p.reload();await p.getByText('暂无供应商',{exact:true}).waitFor();
 console.log('PASS models: add provider/model, disable/reload, cascade removal');
 await nav('knowledge');await btn('删除知识库').dispatchEvent('click');d=p.getByRole('dialog');await btn('确认删除',d).dispatchEvent('click');await d.waitFor({state:'hidden'});await p.reload();await p.getByRole('heading',{name:'让知识成为工作的积累',exact:true}).waitFor();
 console.log('PASS collection deletion persists');
} finally { await b.close(); }
