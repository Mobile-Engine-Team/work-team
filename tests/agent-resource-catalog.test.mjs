import test from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {readAgentResourceCatalog} from '../desktop/agent-resource-catalog.mjs';
test('agent choices read installed skills and configured tools from the existing resource store',async()=>{
 const root=await mkdtemp(join(tmpdir(),'agent-resource-'));
 try{
  await mkdir(join(root,'delivery'));await writeFile(join(root,'delivery','SKILL.md'),'---\nname: Delivery review\ndescription: Review readiness\n---\nDo the review.');await mkdir(join(root,'empty'));
  const result=await readAgentResourceCatalog(root,{servers:{search:{server:{type:'remote',url:'https://example.com/mcp'},custom:{name:'Search'}},unconfigured:{custom:{name:'Not ready'}}}});
  assert.deepEqual(result.skills,[{id:'delivery',name:'Delivery review',description:'Review readiness'}]);
  assert.equal(result.tools.length,1);assert.equal(result.tools[0].name,'Search');assert.equal(result.tools[0].server.url,'https://example.com/mcp');
 }finally{await rm(root,{recursive:true,force:true});}
});
