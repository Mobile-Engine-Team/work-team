import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {localKnowledge,validateKnowledge} from '../packages/multica-host/resource-knowledge.js'

test('local knowledge persists, isolates accounts/workspaces, and rejects concurrent stale writes',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'resource-knowledge-'))
  try {
    const a=localKnowledge(dir,'user-a','space-a')
    assert.deepEqual(await a.read(),{collections:[],version:0,exists:false})
    const state={version:0,collections:[{id:'c',name:'资料',description:'',updatedAt:'2026-12-09',documents:[{id:'d',name:'说明.md',content:'正文',updatedAt:'2026-12-09'}]}]}
    const results=await Promise.allSettled([a.save(state),a.save(state)])
    assert.equal(results.filter(x=>x.status==='fulfilled').length,1)
    assert.equal(results.find(x=>x.status==='rejected').reason.status,409)
    assert.equal((await localKnowledge(dir,'user-a','space-a').read()).collections[0].documents[0].content,'正文')
    for(const [u,w] of [['user-b','space-a'],['user-a','space-b']])assert.equal((await localKnowledge(dir,u,w).read()).exists,false)
    assert.equal((await a.save({version:1,collections:[]})).version,2)
  } finally {await rm(dir,{recursive:true,force:true})}
})

test('knowledge validates malformed records and content limits',()=>{
  for(const value of [null,{version:0,collections:[null]},{version:-1,collections:[]},{version:0,collections:Array(51).fill({})}])assert.throws(()=>validateKnowledge(value),e=>e.status===422)
  const c={id:'c',name:'资料',description:'',updatedAt:'',documents:[null]}
  assert.throws(()=>validateKnowledge({version:0,collections:[c]}),e=>e.status===422)
  c.documents=[{id:'d',name:'文档',updatedAt:'',content:'x'.repeat(1024*1024+1)}]
  assert.throws(()=>validateKnowledge({version:0,collections:[c]}),e=>e.status===422)
})
