import test from 'node:test';
import assert from 'node:assert/strict';
import {buildSync} from 'esbuild';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const dir=await mkdtemp(resolve('.local/a2ui-repair-'));
let repairComponent;
try {
 const built=buildSync({entryPoints:['packages/ui-workspace-shell/playground-a2ui/a2ui/repair.ts'],bundle:true,write:false,format:'esm',platform:'node',packages:'external'});
 const file=resolve(dir,'repair.mjs');await writeFile(file,built.outputFiles[0].text);
 ({repairComponent}=await import(pathToFileURL(file).href));
}finally{await rm(dir,{recursive:true,force:true});}
test('Zod 4 enum issues repair casing instead of dropping optional values',()=>{
 const result=repairComponent({id:'stat',component:'Stat',label:'进度',value:42,trend:'UP',tone:'POSITIVE'});
 assert.equal(result.component.trend,'up');
 assert.equal(result.component.tone,'positive');
 assert.deepEqual(result.note.failed,[]);
});
test('table records retain arbitrary columns and bindings survive repair',()=>{
 const result=repairComponent({id:'table',component:'DataTable',columns:[{key:'status',label:'状态'}],rows:[{status:'完成',count:3,meta:{owner:'a'}}]});
 assert.deepEqual(result.component.rows,[{status:'完成',count:3,meta:{owner:'a'}}]);
 const bound=repairComponent({id:'stat',component:'Stat',label:'进度',value:{'@path':'/progress'}});
 assert.deepEqual(bound.component.value,{'@path':'/progress'});
});
