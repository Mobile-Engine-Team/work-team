import test from 'node:test';
import assert from 'node:assert/strict';
import {buildSync} from 'esbuild';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {MessageProcessor} from '@a2ui/web_core/processing';
import {ComponentContext,GenericBinder} from '@a2ui/web_core/resolution';
const dir=await mkdtemp(resolve('.local/a2ui-unit-'));
let api;
try {
  const built=buildSync({entryPoints:['packages/ui-workspace-shell/views/workbench/a2ui-contract.ts'],bundle:true,write:false,format:'esm',platform:'node',packages:'external'});
  const file=resolve(dir,'contract.mjs');await writeFile(file,built.outputFiles[0].text);
  api=await import(pathToFileURL(file).href);
} finally {await rm(dir,{force:true,recursive:true});}
function fixture() {
 const section={id:'main',hash:'test',dataRefs:['d1'],contentRefs:['c1'],surface:{catalogId:api.a2uiCatalog.id,components:[
  {id:'root',component:'Stack',children:['summary','list']},
  {id:'summary',component:'AnswerSummary',kind:'inference',text:{'@path':'/claims/c1/text'},evidenceIds:{'@path':'/claims/c1/evidenceIds'},factIds:{'@path':'/claims/c1/factIds'}},
  {id:'list',component:'RecordList',rows:{'@path':'/collections/d1'},fields:['title','status']}
 ]}};
 const answer={claims:{c1:{id:'c1',kind:'inference',text:'请先核对阻塞原因。',evidenceIds:null,factIds:null}},contents:{},facts:{},datasets:{d1:{rows:[{id:'issue:a',title:'核对上传重试',status:'blocked'}]}}};
 return {section,answer};
}
test('旧快照中的 null 引用列表规范化后通过校验和真实 A2UI 绑定，不降级或丢失任务',()=>{
 const {answer,section}=fixture(),data=api.a2uiData(answer,section);
 assert.deepEqual(data.claims.c1.factIds,[]);
 assert.deepEqual(data.claims.c1.evidenceIds,[]);
 const definition=api.validateA2ui(section.surface,data);
 assert.equal(answer.claims.c1.factIds,null,'normalization must not mutate persisted snapshots');
 const errors=[];
 const processor=new MessageProcessor([api.a2uiCatalog],()=>{}, {version:'1.0',errorHandler:e=>errors.push(e)});
 processor.processMessages([
  {version:'1.0',createSurface:{surfaceId:'qa',catalogId:api.a2uiCatalog.id}},
  {version:'1.0',updateDataModel:{surfaceId:'qa',path:'/',value:data}},
  {version:'1.0',updateComponents:{surfaceId:'qa',components:definition.components}}
 ]);
 assert.deepEqual(errors,[]);
 const surface=processor.model.getSurface('qa');assert.ok(surface);
 for(const [id,type] of [['summary','AnswerSummary'],['list','RecordList']]) {
  const binder=new GenericBinder(new ComponentContext(surface,id),api.a2uiCatalog.components.get(type).schema);
  const sub=binder.subscribe(()=>{});
  if(id==='summary') {assert.equal(binder.snapshot.text,'请先核对阻塞原因。');assert.deepEqual(binder.snapshot.factIds,[]);}
  else assert.equal(binder.snapshot.rows[0].title,'核对上传重试');
  sub.unsubscribe();binder.dispose();
 }
 processor.dispose();
});
test('兼容空列表后仍拒绝越界引用、未读取数据和重复组件',()=>{
 const {answer,section}=fixture();
 const data=api.a2uiData(answer,section);
 section.surface.components[1].text={'@path':'/claims/foreign/text'};
 assert.throws(()=>api.validateA2ui(section.surface,data),/unknown_binding/);
 section.surface.components[1].text={'@path':'/claims/c1/text'};
 section.surface.components.push({...section.surface.components[0]});
 assert.throws(()=>api.validateA2ui(section.surface,data),/duplicate_component/);
});
