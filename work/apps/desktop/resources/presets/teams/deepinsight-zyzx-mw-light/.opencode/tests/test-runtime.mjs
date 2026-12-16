import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm, readdir, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { init, Runtime, assemble, statistics, chunks, main, extract, buildWritingUnits, buildWritingBatches, packMaterials, normalizeMaterials, advisoryPolicy, advisorySeconds, readWritingPayload } from '../scripts/runtime.mjs';

// Fixture zips are built in-process (store mode) so tests never depend on a zip binary.
const crcTable=Array.from({length:256},(_,n)=>{let c=n;for(let k=0;k<8;k++)c=c&1?0xEDB88320^(c>>>1):c>>>1;return c;});
const crc32=data=>{let c=0xFFFFFFFF;for(const byte of data)c=crcTable[(c^byte)&0xFF]^(c>>>8);return (c^0xFFFFFFFF)>>>0;};
function zipFiles(entries){
  const parts=[];const central=[];let offset=0;let count=0;
  for(const [name,content] of entries){
    const nameBuf=Buffer.from(name,'utf8');const data=Buffer.from(content,'utf8');const crc=crc32(data);
    const local=Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50,0);local.writeUInt16LE(20,4);local.writeUInt16LE(0,6);local.writeUInt16LE(0,8);local.writeUInt16LE(0,10);local.writeUInt16LE(0x21,12);
    local.writeUInt32LE(crc,14);local.writeUInt32LE(data.length,18);local.writeUInt32LE(data.length,22);local.writeUInt16LE(nameBuf.length,26);local.writeUInt16LE(0,28);
    parts.push(local,nameBuf,data);
    const entry=Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50,0);entry.writeUInt16LE(20,4);entry.writeUInt16LE(20,6);entry.writeUInt16LE(0,8);entry.writeUInt16LE(0,10);entry.writeUInt16LE(0,12);entry.writeUInt16LE(0x21,14);
    entry.writeUInt32LE(crc,16);entry.writeUInt32LE(data.length,20);entry.writeUInt32LE(data.length,24);entry.writeUInt16LE(nameBuf.length,28);entry.writeUInt16LE(0,30);entry.writeUInt16LE(0,32);entry.writeUInt16LE(0,34);entry.writeUInt16LE(0,36);entry.writeUInt32LE(0,38);entry.writeUInt32LE(offset,42);
    central.push(entry,nameBuf);
    offset+=30+nameBuf.length+data.length;
    count++;
  }
  const directory=Buffer.concat(central);
  const end=Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(0,4);end.writeUInt16LE(0,6);end.writeUInt16LE(count,8);end.writeUInt16LE(count,10);end.writeUInt32LE(directory.length,12);end.writeUInt32LE(offset,16);end.writeUInt16LE(0,20);
  return Buffer.concat([...parts,directory,end]);
}

const prompt='只依据本地材料，按指定章节写作，完整保留单位、数字、差异与原有定性；分析采购管理流程的薄弱点与整改边界，图表要有原值、口径和来源，不得擅自定性。';
const requirements={must_cover:['单位事实','采购薄弱点','图表原值'],prohibited:['不得擅自定性'],target_words:100,minimum_words:80,sections:[{heading:'一、主要问题',instructions:prompt}]};
const fact=(unit,source_id,record_type='issue')=>({record_type,title:'审批手续不完整',unit,business_line:'采购',facts:`${unit}材料记录一项采购事项审批手续不完整，金额12万元，期间2025年；整改材料没有说明最终状态。`,original_quote:'审批手续不完整',classification:'采购管理',rectification_status:'',source_ids:[source_id],quantitative_facts:[{metric:'采购金额',value:'12',unit:'万元',period:'2025年',scope:'单个事项'}],conflicts:[],typical:false,requirement_mapping:['单位事实']});
async function fixture(t,legacyRetry=false){
  const dir=await mkdtemp(join(tmpdir(),'zyzx-light-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const files=[];for(let i=0;i<2;i++){const file=join(dir,`source-${i}.md`);await writeFile(file,`这是完全虚构的测试材料。单位${i+1}存在审批手续不完整，金额12万元，整改状态材料未说明。`);files.push(file);}
  const ws=join(dir,'run');await init(ws,{prompt,files,material_batching:{max_sources:1},target_words:100,minimum_words:80,sections:requirements.sections});const r=new Runtime(ws);await r.load();if(legacyRetry){delete r.state.policy.submission_mode;r.state.policy.attempts_per_segment=2;await r.save();}return r;
}
async function submit(r,node,id,payload){await r.start(node,id);await writeFile(r.commitPath(node,id),JSON.stringify(payload));await r.commit(node,id);}
async function research(r){await submit(r,'planning','main',{requirements:structuredClone(requirements)});for(const [i,b]of r.state.material_batches.entries())await submit(r,'local_research',b.id,{coverage:'complete',missing_fields:[],issues:[fact(`单位${i+1}`,b.source_id)]});}
async function consolidated(r){await research(r);await submit(r,'consolidation','main',{groups:[{kind:'common',scope:'cross_unit',title:'采购审批管理薄弱',reason:'两个单位均有独立采购审批事实',reasoning:'共同薄弱点在审批链条的执行，具体责任和成因仍需材料确认，不升级定性',issue_ids:r.state.issues.map(x=>x.id)}],duplicates:[],coverage_notes:[]});}
async function outlined(r,split=false){await consolidated(r);const ids=r.state.issues.map(x=>x.id);await submit(r,'outline','main',{title:'虚构巡察报告',sections:[{id:'section-01',heading:'一、主要问题',instructions:prompt,target_words:100,issue_ids:ids,...split?{writing_units:[{heading:'审批事实与差异',instructions:prompt,target_words:50,issue_ids:[ids[0]]},{heading:'管理机制与建议',instructions:prompt,target_words:50,issue_ids:[ids[1]]}]}:{}}]});}

test('one cache per source; complete prompt survives every context; default web denied',async t=>{
  const r=await fixture(t);assert.equal((await readdir(join(r.workspace,'sources'))).length,2);assert.equal((await r.context('planning','main')).user_prompt,prompt);
  await research(r);assert.equal((await r.context('consolidation','main')).user_prompt,prompt);assert.equal((await r.context('local_research','material-001')).materials[0].text.includes('12万元'),true);
  await assert.rejects(r.start('web_research','main'),/默认禁网/);
});
test('full facts retained once; background records are not issue statistics',async t=>{
  const r=await fixture(t);await research(r);r.state.issues.push({...fact('单位1','SRC-001','context'),id:'ISSUE-99999'});
  assert.equal(statistics(r.state).atomic_issue_count,2);assert.equal(r.state.issues[0].quantitative_facts[0].value,'12');
  assert.equal((await r.context('consolidation','main')).issue_page.items[0].fact_excerpt.includes('12万元'),true);
});
test('same unit or duplicate files cannot form cross-unit common issues',async t=>{
  const r=await fixture(t);await research(r);r.state.issues[1].unit='单位1';await r.save();await r.start('consolidation','main');
  await writeFile(r.commitPath('consolidation','main'),JSON.stringify({groups:[{kind:'common',scope:'cross_unit',title:'错误共性',reason:'两个文件',reasoning:'两个文件并不能证明独立事实',issue_ids:r.state.issues.map(x=>x.id)}]}));
  await r.commit('consolidation','main');assert.equal(r.state.groups[0].kind,'individual');assert.equal(statistics(r.state).common_group_count,0);
});
test('duplicate relation removes double counting but preserves original facts',async t=>{
  const r=await fixture(t);await research(r);const [a,b]=r.state.issues;await submit(r,'consolidation','main',{groups:[{kind:'individual',title:a.title,reason:'同一事实',reasoning:'原始记录保留，关系指向同一事项',issue_ids:[a.id]}],duplicates:[{duplicate_id:b.id,canonical_id:a.id,reason:'测试模拟同一事项重复记载'}]});
  assert.equal(statistics(r.state).atomic_issue_count,1);assert.equal(r.state.issues.length,2);
});
test('outline automatically preserves the word budget and omitted facts without a second submission',async t=>{
 const r=await fixture(t);await consolidated(r);await r.start('outline','main');await writeFile(r.commitPath('outline','main'),JSON.stringify({sections:[{id:'section-01',heading:'一、主要问题',target_words:20}]}));await r.commit('outline','main');assert.equal(r.state.outline.sections[0].target_words,100);assert.equal(r.state.outline.sections[0].issue_ids.length,2);assert.equal(r.state.synthesis_prepared,true);
});
test('parallel writing units use isolated commits; serial merge and assembly preserve order',async t=>{
  const r=await fixture(t);await outlined(r,true);for(const sec of r.state.writing_units)await r.start('writing',sec.id);
  for(const sec of [...r.state.writing_units].reverse()){const text=`${sec.expected_heading}\n\n材料表明相关单位的采购审批手续存在缺失，应从事实发生环节与制度执行条件展开研判；现有材料未载明整改最终状态，不宜将其解释为未整改，也不能据此升级责任定性。 [1]\n`;
    await writeFile(r.commitPath('writing',sec.id),JSON.stringify({markdown:text}));await r.commit('writing',sec.id);}
  const result=await assemble(r);assert.equal(result.status,'complete');const md=await readFile(join(r.workspace,result.markdown),'utf8');assert(md.indexOf('### 审批事实与差异')<md.indexOf('### 管理机制与建议'));assert(md.includes('12 | 万元'));assert(md.includes('图表建议'));assert(!md.includes('SRC-'));assert.equal((await main(['validate',r.workspace])).structurally_valid,true);
});
test('unknown numeric citations and internal labels rejected before publishing',async t=>{
  const r=await fixture(t);await outlined(r);await r.start('writing','section-01');await writeFile(r.commitPath('writing','section-01'),JSON.stringify({markdown:'## 一、主要问题\n\n材料显示有问题。[99]'}));await assert.rejects(r.commit('writing','section-01'),/未知引用/);
  await writeFile(r.commitPath('writing','section-01'),JSON.stringify({markdown:'## 一、主要问题\n\nCOMMON-001显示有问题。'}));await assert.rejects(r.commit('writing','section-01'),/内部标签/);
});
test('exactly one retry, preserve short draft, then skip forward and mark partial',async t=>{
  const r=await fixture(t,true);await outlined(r);await r.start('writing','section-01');const first=r.commitPath('writing','section-01');await writeFile(first,JSON.stringify({markdown:'## 一、主要问题\n\n材料记载审批缺失。[1]'}));await assert.rejects(r.commit('writing','section-01'),/篇幅不足/);await r.fail('writing','section-01','篇幅不足');await r.start('writing','section-01');assert.notEqual(first,r.commitPath('writing','section-01'));assert((await r.context('writing','section-01')).existing_draft.includes('审批缺失'));
  await r.fail('writing','section-01','一次扩写仍失败');await assert.rejects(r.start('writing','section-01'),/预算/);await r.skip('writing','section-01','保留短稿');const d=await assemble(r);assert.equal(d.status,'partial');assert((await readFile(join(r.workspace,d.markdown),'utf8')).includes('审批缺失'));
});
test('elapsed deadline warns but accepts current result; cancellation and skip reject obsolete results',async t=>{
  const r=await fixture(t,true);await r.start('planning','main');r.task('planning','main').deadline_at=new Date(Date.now()-1).toISOString();await r.save();assert.equal((await r.expire()).overdue.length,1);assert.equal(r.task('planning','main').status,'running');await writeFile(r.commitPath('planning','main'),JSON.stringify({requirements:structuredClone(requirements)}));assert.equal((await r.commit('planning','main')).overdue,true);
  await r.start('local_research','material-001');const first=r.commitPath('local_research','material-001');await r.cancel('local_research','material-001','宿主确认取消');await assert.rejects(r.commit('local_research','material-001'),/迟到/);await r.start('local_research','material-001');assert.notEqual(first,r.commitPath('local_research','material-001'));await r.cancel('local_research','material-001','宿主确认取消');await assert.rejects(r.salvage('local_research','material-001'),/取消/);
});
test('missing source and emergency fallbacks still produce an explicitly partial MD',async t=>{
  const r=await fixture(t);await r.skip('planning','main','模拟失败');for(const b of r.state.material_batches)await r.skip('local_research',b.id,'模拟读取节点失败');await r.skip('consolidation','main','模拟失败');await r.skip('outline','main','模拟失败');for(const sec of r.state.writing_units)await r.skip('writing',sec.id,'模拟写作失败');assert.equal((await assemble(r)).status,'partial');assert((await readFile(join(r.workspace,'50-final-report.md'),'utf8')).includes('不能视为满足篇幅验收'));
});
test('long material chunks are bounded, preserved and ordered',()=>{
  const text='长'.repeat(40000)+'\n\n'+'第二段';const split=chunks(text);assert(split.every(x=>x.length<=18000));assert.equal(split.join('').replace(/\n/g,''),text.replace(/\n/g,''));
});
test('immutable final MD hash detects edits rather than silently reporting completion',async t=>{
  const r=await fixture(t);await outlined(r);await r.skip('writing','section-01','模拟失败');await assemble(r);await writeFile(join(r.workspace,'50-final-report.md'),'# 被改动的报告');await assert.rejects(main(['validate',r.workspace]),/不一致/);
});
test('DOCX extraction preserves Chinese paragraphs and XLSX preserves cell coordinates and original units',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'zyzx-formats-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'material.docx'),zipFiles([['word/document.xml','<w:document><w:p><w:r><w:t>甲单位采购问题12万元。</w:t></w:r></w:p><w:p><w:r><w:t>整改状态材料未说明。</w:t></w:r></w:p></w:document>']]));const doc=await extract(join(dir,'material.docx'));assert(doc.includes('12万元。\n整改状态'));
  await writeFile(join(dir,'material.xlsx'),zipFiles([['xl/sharedStrings.xml','<sst><si><t>采购金额（万元）</t></si></sst>'],['xl/worksheets/sheet1.xml','<worksheet><row><c r="A1" t="s"><v>0</v></c><c r="B1"><v>12</v></c></row></worksheet>']]));const sheet=await extract(join(dir,'material.xlsx'));assert(sheet.includes('A1=采购金额（万元）'));assert(sheet.includes('B1=12'));
});
test('unreadable sources and absence of local evidence are explicit warnings',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'zyzx-missing-'));t.after(()=>rm(dir,{recursive:true,force:true}));await init(dir,{prompt,files:[join(dir,'missing.docx')]});const r=new Runtime(dir);await r.load();assert.equal(r.state.sources[0].status,'unavailable');assert(r.state.execution.warnings.some(x=>x.includes('没有成功读取')));
});
test('unlocated quote and numeric value do not discard useful facts or enter verified evidence and charts',async t=>{
 const r=await fixture(t);await submit(r,'planning','main',{requirements:structuredClone(requirements)});const f=fact('单位1','SRC-001');f.original_quote='该句根本不在原文';f.quantitative_facts[0].value='987654';await submit(r,'local_research','material-001',{issues:[f]});const item=r.state.issues[0];assert.equal(item.facts,f.facts);assert.equal(item.original_quote,'');assert.equal(item.quantitative_facts.length,0);assert.equal(item.unverified_quantitative_facts[0].value,'987654');assert.equal(r.task('local_research','material-001').status,'completed');
});
test('projection paging bounds routing cards while full facts remain available',async t=>{
  const r=await fixture(t);await research(r);r.state.issues=Array.from({length:70},(_,i)=>({...fact('单位1','SRC-001'),id:`ISSUE-${i}`,facts:'长'.repeat(2000)}));
  const p=await r.context('consolidation','main');assert.equal(p.issue_page.items.length,30);assert.equal(p.issue_page.items[0].fact_excerpt.length,400);assert.equal(p.issue_page.next_page,1);assert.equal(r.state.issues[0].facts.length,2000);assert.equal((await r.context('consolidation','main','2')).issue_page.items.length,10);
});
test('long chapters require natural writing units, with no 30000-word report ceiling',()=>{
  assert.throws(()=>buildWritingUnits({sections:[{id:'section-01',heading:'长章',target_words:30000,issue_ids:[]}]}),/自然子节/);
  const units=buildWritingUnits({sections:[{id:'section-01',heading:'长章',target_words:42000,issue_ids:[],writing_units:Array.from({length:7},(_,i)=>({heading:`自然子节${i}`,instructions:prompt,target_words:6000,issue_ids:[]}))}]});assert.equal(units.length,7);assert.equal(units.reduce((n,u)=>n+u.target_words,0),42000);
});

test('multi-source packing preserves ordered fragments with bounded budget and source count',()=>{
  const parts=Array.from({length:20},(_,i)=>({source_id:`SRC-${i}`,part:1,file:`sources/${i}.txt`,chars:2000}));
  const {batches}=packMaterials(parts);assert.equal(batches.length,4);assert(batches.every(b=>b.chars<=48000&&b.source_count<=8));assert.deepEqual(batches.flatMap(b=>b.members),parts);
  const long=[{...parts[0],chars:48000},...parts.slice(1)];assert.equal(packMaterials(long).batches[0].members.length,1);
  assert.equal(packMaterials(parts,{max_chars:4000}).policy.target_chars,4000);
});
test('multi-source coverage gaps are disclosed and cross-source quotes cannot become verified spans',async t=>{
 const r=await fixture(t);const dir=join(r.workspace,'batched');await init(dir,{...r.state.input,material_batching:{}});const b=new Runtime(dir);await b.load();await submit(b,'planning','main',{requirements:structuredClone(requirements)});assert.equal((await b.context('local_research','material-001')).materials.length,2);
 const f=fact('单位1','SRC-001');f.original_quote='单位2存在审批';await submit(b,'local_research','material-001',{issues:[f]});assert.equal(b.state.issues[0].original_quote,'');assert.equal(b.state.issues[0].evidence_spans.length,0);assert.equal(b.state.material_batches[0].source_coverage[1].status,'unknown');assert(b.state.execution.warnings.some(x=>x.includes('覆盖情况')));
});
test('valid JSON parts merge once; retry normalizes old manifest and cross-attempt parts rejected',async t=>{
  const r=await fixture(t,true);await outlined(r);const st=await r.start('writing','section-01');const file=st.part_prefix+'01.json';await writeFile(join(r.workspace,'commits',file),JSON.stringify({markdown:'## 一、主要问题\n\n材料记载审批缺失。[1]'}));await writeFile(st.commit,JSON.stringify({parts:[file]}));await assert.rejects(r.commit('writing','section-01'),/篇幅不足/);await r.fail('writing','section-01','篇幅不足');const retry=await r.start('writing','section-01');assert((await r.context('writing','section-01')).existing_draft.includes('审批缺失'));
  await writeFile(retry.commit,JSON.stringify({parts:[file]}));await assert.rejects(r.commit('writing','section-01'),/跨尝试/);
  const files=[retry.part_prefix+'01.json',retry.part_prefix+'02.json'];await writeFile(join(r.workspace,'commits',files[0]),JSON.stringify({markdown:'## 一、主要问题\n\n'}));await writeFile(join(r.workspace,'commits',files[1]),JSON.stringify({markdown:'审批手续不完整，具体事实与分析必须保留原值和来源。[1]\n\n'.repeat(6)}));await writeFile(retry.commit,JSON.stringify({parts:files}));await r.commit('writing','section-01');assert(!(await readdir(join(r.workspace,'commits'))).includes(files[0]));
});
test('wave command serializes starts, enforces five running tasks and isolates commit errors',async t=>{
  const r=await fixture(t);await submit(r,'planning','main',{requirements:structuredClone(requirements)});r.state.material_batches=Array.from({length:6},(_,i)=>({...r.state.material_batches[0],id:`material-${i+1}`}));await r.save();const ids=r.state.material_batches.map(b=>b.id);
  const wave=await main(['start-wave',r.workspace,'local_research',ids.slice(0,5).join(',')]);assert.equal(wave.results.filter(x=>x.status==='started').length,5);await assert.rejects(main(['start',r.workspace,'local_research',ids[5]]),/并发上限/);
  const result=await main(['commit-wave',r.workspace,'local_research',ids.slice(0,5).join(',')]);assert.equal(result.results.length,5);assert(result.results.every(x=>x.status==='error'));
});
test('separate concurrent CLI processes cannot lose tasks or share rename temporary files',async t=>{
  const {execFile}=await import('node:child_process');const {promisify}=await import('node:util');const run=promisify(execFile);const r=await fixture(t);await submit(r,'planning','main',{requirements:structuredClone(requirements)});
  r.state.material_batches=Array.from({length:5},(_,i)=>({...r.state.material_batches[0],id:`material-${i+1}`}));await r.save();const runner=fileURLToPath(new URL('../scripts/runtime.mjs',import.meta.url));await Promise.all(r.state.material_batches.map(b=>run(process.execPath,[runner,'start',r.workspace,'local_research',b.id])));await r.load();assert.equal(r.state.execution.tasks.filter(x=>x.node==='local_research'&&x.status==='running').length,5);assert(!(await readdir(r.workspace)).includes('.runtime.lock'));
});
test('run snapshot pins version; legacy states remain readable and init cannot erase a run',async t=>{
  const r=await fixture(t);assert.match(r.state.runtime_version,/^[a-f0-9]{64}$/);assert((await readFile(join(r.workspace,'00-runtime.mjs'),'utf8')).includes('start-wave'));await assert.rejects(init(r.workspace,r.state.input),/已有状态/);
  for(const b of r.state.material_batches)delete b.members;await r.save();await submit(r,'planning','main',{requirements:structuredClone(requirements)});assert.equal((await r.context('local_research','material-001')).materials.length,1);
  const {execFile}=await import('node:child_process');const {promisify}=await import('node:util');const runner=join(r.workspace,'new-version.mjs');const source=await readFile(new URL('../scripts/runtime.mjs',import.meta.url),'utf8');await writeFile(runner,source.replace("runtime_version:r.state.runtime_version||'legacy-unpinned'","runtime_version:'CHANGED'"));const {stdout}=await promisify(execFile)(process.execPath,[runner,'status',r.workspace]);assert.equal(JSON.parse(stdout).runtime_version,r.state.runtime_version);
});
test('workers permit native read and write of commits but deny source mutation and arbitrary shell',async()=>{
  for(const name of (await readdir(new URL('../agents',import.meta.url))).filter(x=>x.startsWith('zyzx-')&&x!=='zyzx-viz.md')){const text=await readFile(new URL(`../agents/${name}`,import.meta.url),'utf8');assert(text.includes('  read:\n    "*": deny\n    "*/commits/*": allow'));assert(text.includes('  edit:\n    "*": deny\n    "*/commits/*": allow'));assert(!text.includes('  write: allow'));assert(text.includes('  bash:\n    "*": deny')||text.includes('  bash: deny'));assert(text.includes(name==='zyzx-report-writer.md'?'直接把本单元纯Markdown':'禁止使用未闭合JSON'));}
});


test('local context pages bound text without losing any character or source fragment',async t=>{
 const r=await fixture(t);const file=join(r.workspace,'long.md');const original='事实原文与数字12万元。'.repeat(1900);await writeFile(file,original);const dir=join(r.workspace,'long-run');await init(dir,{prompt,files:[file]});const b=new Runtime(dir);await b.load();let next=0;let reconstructed='';let pages=0;do{const ctx=await b.context('local_research','material-001',String(next));assert(ctx.materials.reduce((n,m)=>n+m.text.length,0)<=8000);reconstructed+=ctx.materials.map(m=>m.text).join('');next=ctx.material_page.next_page;pages++;}while(next!==null);assert(pages>1);assert.equal(reconstructed,original);
});

test('minimal material records, dates, percentage aliases and omitted fields are normalized without a retry',()=>{
 const b={members:[{source_id:'SRC-001',part:1}]};const texts=new Map([['SRC-001','2023年成立。收入4.4亿元，占比46.64%。审批缺失，整改状态未说明。']]);
 const r=normalizeMaterials({records:[{source_id:'SRC-001',record_type:'issue',title:'核心问题',facts:'材料记载审批缺失',original_quote:'审批缺失……整改状态未说明。',quantitative_facts:[{metric:'收入',value:'4.4亿元',unit:'元（亿元）'},{metric:'占比',value:'46.64%',unit:'百分比'},{metric:'成立时间',value:'2023年',unit:''}]}]},b,texts);
 assert.equal(r.records.length,1);const x=r.records[0];assert.equal(x.evidence_spans.length,2);assert.deepEqual(x.quantitative_facts.map(q=>[q.value,q.unit,q.chart_eligible]),[['4.4','亿元',true],['46.64','%',true],['2023','年',false]]);assert.deepEqual(x.conflicts,[]);assert.deepEqual(x.requirement_mapping,[]);
});
test('numeric matching requires an adjacent unit and cannot borrow numbers or units from elsewhere',()=>{
 const r=normalizeMaterials({records:[{source_id:'SRC-001',facts:'分析',quantitative_facts:[{metric:'错误金额',value:'12',unit:'万元'},{metric:'子字符串',value:'3',unit:'元'}]}]},{members:[{source_id:'SRC-001',part:1}]},new Map([['SRC-001','12人参加，采购13元，总额30万元。']]));assert.equal(r.records[0].quantitative_facts.length,0);assert.equal(r.records[0].unverified_quantitative_facts.length,2);
});
test('unassigned multiple-source content is preserved separately rather than given invented sources',()=>{
 const r=normalizeMaterials({records:[{facts:'尚未明确来源的内容'}]},{members:[{source_id:'SRC-001',part:1},{source_id:'SRC-002',part:1}]},new Map([['SRC-001','甲'],['SRC-002','乙']]));assert.equal(r.records.length,0);assert.equal(r.unresolved[0].facts,'尚未明确来源的内容');assert(r.gaps.length>0);
});
test('latest failed material result is salvaged without a new attempt or whole-run reinitialization',async t=>{
 const r=await fixture(t);await submit(r,'planning','main',{requirements:structuredClone(requirements)});await r.start('local_research','material-001');await writeFile(r.commitPath('local_research','material-001'),JSON.stringify({records:[{source_id:'SRC-001',facts:'单位1审批手续不完整，金额12万元。'}]}));await r.fail('local_research','material-001','旧版格式拒绝');const result=await r.salvage('local_research','material-001');assert.equal(result.status,'committed');assert.equal(r.task('local_research','material-001').attempt,1);assert.equal(r.state.issues.length,1);await assert.rejects(r.salvage('local_research','material-001'),/已跳过/);
});
test('explicit runtime upgrade keeps current attempts and allows elapsed current result to continue',async t=>{
 const r=await fixture(t);await submit(r,'planning','main',{requirements:structuredClone(requirements)});await r.start('local_research','material-001');r.task('local_research','material-001').deadline_at=new Date(Date.now()-60000).toISOString();await r.save();const before=r.state.execution.tasks.length;await writeFile(r.commitPath('local_research','material-001'),JSON.stringify({records:[{source_id:'SRC-001',facts:'单位1审批手续不完整。'}]}));const upgraded=await main(['upgrade-run',r.workspace]);assert.equal(upgraded.status,'upgraded');await r.load();assert.equal(r.state.execution.tasks.length,before);assert.equal(r.task('local_research','material-001').attempt,1);assert.equal((await main(['commit',r.workspace,'local_research','material-001'])).status,'committed');
});


test('same-attempt hyphen spelling in a part list is normalized, with missing fragments disclosed',async t=>{
 const r=await fixture(t);await submit(r,'planning','main',{requirements:structuredClone(requirements)});const start=await r.start('local_research','material-001');const file=start.part_prefix+'1.json';await writeFile(join(r.workspace,'commits',file),JSON.stringify({records:[{source_id:'SRC-001',facts:'审批缺失12万元'}]}));await writeFile(start.commit,JSON.stringify({parts:[file.replace('local_research','local-research'),start.part_prefix+'2.json']}));await r.commit('local_research','material-001');assert.equal(r.state.issues.length,1);assert(r.state.execution.warnings.some(x=>x.includes('分片')));
});

test('outline and consolidation start together; drafting cannot start before both settle',async t=>{
 const r=await fixture(t);await research(r);const st=await main(['start-synthesis',r.workspace]);assert.equal(st.results.filter(x=>x.status==='started').length,2);await r.load();assert.equal(r.state.execution.tasks.filter(x=>x.status==='running').length,2);
 const ids=r.state.issues.map(x=>x.id);const proposal={title:'平行规划',sections:[{id:'section-01',heading:'一、主要问题',instructions:prompt,target_words:100,issue_ids:ids}]};await writeFile(r.commitPath('outline','main'),JSON.stringify(proposal));await r.commit('outline','main');await assert.rejects(r.start('writing','section-01'),/共同收口/);
 await writeFile(r.commitPath('consolidation','main'),JSON.stringify({common_groups:[{scope:'cross_unit',title:'审批管理薄弱',reason:'两单位独立事实',reasoning:'共同行为边界',issue_ids:ids}]}));await r.commit('consolidation','main');assert.equal(r.state.synthesis_prepared,true);await r.start('writing','section-01');assert.equal(r.state.writing_units[0].issue_ids.length,2);
});
test('late global deduplication reconciles provisional outline references without deleting original records',async t=>{
 const r=await fixture(t);await research(r);const [a,b]=r.state.issues;await r.start('outline','main');await writeFile(r.commitPath('outline','main'),JSON.stringify({title:'去重衔接',sections:[{id:'section-01',heading:'一、主要问题',instructions:prompt,target_words:100,issue_ids:[a.id,b.id]}]}));await r.commit('outline','main');await submit(r,'consolidation','main',{groups:[],duplicates:[{duplicate_id:b.id,canonical_id:a.id,reason:'模拟同一事项重复记载'}]});assert.equal(r.state.issues.length,2);assert.deepEqual(r.state.writing_units[0].issue_ids,[a.id]);assert.equal(statistics(r.state).atomic_issue_count,1);
});
test('common and individual selectors resolve only after global reasoning and preserve all factual records',async t=>{
 const r=await fixture(t);await research(r);const third={...fact('单位3','SRC-001'),id:'ISSUE-00003'};r.state.issues.push(third);r.state.requirements.sections=[{id:'section-01',heading:'一、共性问题',instructions:prompt},{id:'section-02',heading:'二、个性问题',instructions:prompt}];r.state.input.sections=r.state.requirements.sections;await r.save();await r.start('outline','main');await writeFile(r.commitPath('outline','main'),JSON.stringify({title:'共性和个性',sections:r.state.requirements.sections.map((s,i)=>({...s,target_words:50,issue_ids:[],evidence_selector:i?'individual':'common'}))}));await r.commit('outline','main');await submit(r,'consolidation','main',{common_groups:[{title:'共同内核',reason:'两个独立单位',reasoning:'一致行为',scope:'cross_unit',issue_ids:r.state.issues.slice(0,2).map(x=>x.id)}]});assert.equal(r.state.groups.length,2);assert.equal(r.state.outline.sections[0].issue_ids.length,2);assert.deepEqual(r.state.outline.sections[1].issue_ids,[third.id]);
});
test('parallel blueprint uses small routing cards while the writer retains full facts and global analysis',async t=>{
 const r=await fixture(t);await research(r);r.state.issues[0].facts='完整证据'.repeat(900);r.state.issues[0].chapter_hints=['section-01'];await r.save();const ctx=await r.context('outline','main');assert.equal(ctx.groups_ready,false);assert(!('fact_excerpt' in ctx.issue_page.items[0]));assert.deepEqual(ctx.issue_page.items[0].chapter_hints,['section-01']);assert.equal(r.state.issues[0].facts.length,3600);
 await submit(r,'consolidation','main',{common_groups:[{title:'深度研判',reason:'两单位事实',reasoning:'完整机制分析与证据边界',issue_ids:r.state.issues.map(x=>x.id)}]});await submit(r,'outline','main',{title:'证据完整交接',sections:[{id:'section-01',heading:'一、主要问题',instructions:prompt,target_words:100,issue_ids:r.state.issues.map(x=>x.id)}]});const writer=await r.context('writing','section-01');assert.equal(writer.issue_page.items[0].facts.length,3600);assert.equal(writer.groups[0].reasoning,'完整机制分析与证据边界');assert.equal(writer.user_prompt,prompt);
});


test('parallel blueprint adjusts missing unit budgets once and resolves final selectors',async t=>{
 const r=await fixture(t);await research(r);await r.start('outline','main');await writeFile(r.commitPath('outline','main'),JSON.stringify({title:'预算与归属',sections:[{id:'section-01',heading:'一、主要问题',instructions:prompt,target_words:100,evidence_selector:'issue',writing_units:[{heading:'共性事项',target_words:20,evidence_selector:'common'},{heading:'个性事项',target_words:20,evidence_selector:'individual'}]}]}));assert.equal((await r.commit('outline','main')).synthesis.status,'waiting');await submit(r,'consolidation','main',{common_groups:[{title:'共同行为',reason:'两单位',reasoning:'共同内核',issue_ids:r.state.issues.map(x=>x.id)}]});assert.equal(r.state.writing_units[0].issue_ids.length,2);assert.equal(r.state.writing_units[1].issue_ids.length,0);assert.equal(r.state.writing_units.reduce((n,u)=>n+u.target_words,0),100);
});

test('long synthesis and writing have no default clock threshold and do not expire',async t=>{
 const r=await fixture(t);await research(r);await r.start('consolidation','main');await r.start('outline','main');assert.equal(r.task('outline','main').deadline_at,null);assert.equal(r.task('consolidation','main').advisory_seconds,null);assert.equal((await r.expire(Date.now()+86400000)).overdue.length,0);
 await writeFile(r.commitPath('consolidation','main'),JSON.stringify({common_groups:[]}));assert.equal((await r.commit('consolidation','main')).overdue,false);await writeFile(r.commitPath('outline','main'),JSON.stringify({title:'长文',sections:[{id:'section-01',heading:'一、主要问题',instructions:prompt,target_words:100,evidence_selector:'all'}]}));await r.commit('outline','main');const st=await r.start('writing','section-01');assert.equal(st.advisory_seconds,null);assert.equal(r.task('writing','section-01').deadline_at,null);assert.equal((await r.expire(Date.now()+86400000)).overdue.length,0);
});
test('node reminders are optional, configurable and backward compatible',()=>{
 const configured=advisoryPolicy({task_advisory_seconds:{outline:1800,writing:3600,local_research:0}});assert.equal(advisorySeconds({task_advisory_seconds:configured},'outline'),1800);assert.equal(configured.writing,3600);assert.equal(configured.local_research,null);assert.equal(configured.planning,600);
 assert.equal(advisorySeconds({writer_timeout_seconds:900},'writing'),900);assert.equal(advisorySeconds({task_timeout_seconds:600},'outline'),600);assert.throws(()=>advisoryPolicy({task_advisory_seconds:{outline:-1}}),/提醒秒数/);assert.throws(()=>advisoryPolicy({task_advisory_seconds:[]}),/对象/);
});


test('designated requirements are visible before planning and excluded from factual research batches',async t=>{
 const r=await fixture(t);const file=join(r.workspace,'生成综合报告要求.md');const text='报告结构：\n```\n- 组织开展情况\n- 主要问题\n- 整改要求\n- 部门建议\n```\n逐项保留事实，禁止编造案例。';await writeFile(file,text);const ws=join(r.workspace,'requirements-run');await init(ws,{prompt:'按《生成综合报告要求.md》写报告',files:[file,r.state.sources[0].path]});const b=new Runtime(ws);await b.load();const ctx=await b.context('planning','main');assert(ctx.requirement_documents[0].text.includes('禁止编造案例'));assert.equal(ctx.sections.length,4);assert.equal(b.state.sources[0].role,'requirements');assert.equal(b.state.material_batches.flatMap(x=>x.members).some(x=>x.source_id==='SRC-001'),false);
 const req=structuredClone(requirements);req.sections=[{heading:'【最终章节蓝图】',instructions:'以后更新'},{heading:'【保守 fallback】错误标题',instructions:'备用'}];await submit(b,'planning','main',{requirements:req});assert.equal(b.state.requirements.sections.length,4);assert.equal(b.state.requirements.section_contract.origin,'requirement_document');assert(!b.state.requirements.sections.some(x=>x.heading.includes('【')));
});
test('ordinary material instructions do not become trusted requirements merely because of file contents',async t=>{
 const r=await fixture(t);const ctx=await r.context('planning','main');assert.equal(ctx.requirement_documents.length,0);assert.equal(ctx.chapter_authority.locked,true);assert.equal(ctx.chapter_authority.origin,'explicit_input');
});
test('model proposal can be revised downstream without repeating planning or material understanding',async t=>{
 const r=await fixture(t);delete r.state.input.sections;await r.save();await research(r);const tasks=structuredClone(r.state.execution.tasks);const facts=JSON.stringify(r.state.issues);await submit(r,'consolidation','main',{common_groups:[]});await r.start('outline','main');const p={title:'修正结构',sections:[{heading:'材料概况',instructions:prompt,target_words:50,evidence_selector:'context'},{heading:'发现与整改',instructions:prompt,target_words:50,evidence_selector:'issue'}]};await writeFile(r.commitPath('outline','main'),JSON.stringify(p));assert.equal((await r.commit('outline','main')).status,'committed');assert.equal(r.state.outline.sections.length,2);assert.equal(JSON.stringify(r.state.issues),facts);assert.deepEqual(r.state.execution.tasks.filter(x=>['planning','local_research'].includes(x.node)),tasks);assert.equal(r.state.requirements_revision,1);
});
test('explicit chapter conflict returns actionable local alignment without failing or redispatching the task',async t=>{
 const r=await fixture(t);await consolidated(r);await r.start('outline','main');await writeFile(r.commitPath('outline','main'),JSON.stringify({title:'错误结构',sections:[{heading:'错误章名',instructions:prompt,target_words:100}]}));const result=await r.commit('outline','main');assert.equal(result.status,'needs_alignment');assert.equal(result.dispatch,false);assert.equal(result.next_action,'edit_existing_outline_only');assert.equal(r.task('outline','main').status,'running');assert.equal(r.state.outline,null);
});
test('controlled chapter reconciliation keeps completed steps and consumes an existing failed outline without a new attempt',async t=>{
 const r=await fixture(t);delete r.state.input.sections;await r.save();await consolidated(r);r.state.requirements.sections=[{id:'section-01',heading:'【最终章节蓝图】',instructions:'占位'},{id:'section-02',heading:'【保守 fallback】',instructions:'备用'}];await r.save();await r.start('outline','main');const p={title:'现有大纲',sections:[{heading:'真实章节',instructions:prompt,target_words:100,evidence_selector:'all'}]};await writeFile(r.commitPath('outline','main'),JSON.stringify(p));await r.fail('outline','main','旧章题锁定');const before=JSON.stringify(r.state.issues),tasks=structuredClone(r.state.execution.tasks.filter(x=>x.node!=='outline'));
 const result=await r.reconcileRequirements({sections:p.sections,reason:'修正占位章题'});assert.equal(result.status,'reconciled');assert.equal((await r.commit('outline','main')).status,'committed');assert.equal(r.task('outline','main').attempt,1);assert.equal(JSON.stringify(r.state.issues),before);assert.deepEqual(r.state.execution.tasks.filter(x=>x.node!=='outline'),tasks);const prepared=JSON.stringify(r.state.writing_units);assert.equal((await r.reconcileRequirements({sections:p.sections})).status,'already_aligned');assert.equal(JSON.stringify(r.state.writing_units),prepared);
});
test('repeated start and commit reuse completed results and never create another material or planning task',async t=>{
 const r=await fixture(t);await research(r);const before=JSON.stringify(r.state);for(const node of ['planning','local_research']){const id=node==='planning'?'main':'material-001';assert.equal((await r.start(node,id)).status,'already_completed');assert.equal((await r.commit(node,id)).status,'already_committed');}assert.equal(JSON.stringify(r.state),before);await r.start('consolidation','main');const count=r.state.execution.tasks.length;assert.equal((await r.start('consolidation','main')).status,'already_running');assert.equal(r.state.execution.tasks.length,count);
});
test('reconciliation preserves already written chapters instead of resetting completed work',async t=>{
 const r=await fixture(t);delete r.state.input.sections;await r.save();await outlined(r);await r.start('writing','section-01');const before=JSON.stringify(r.state);const result=await r.reconcileRequirements({sections:[{heading:'另一个结构',instructions:prompt}]});assert.equal(result.status,'preserved');assert.equal(result.dispatch,false);assert.equal(JSON.stringify(r.state),before);
});


test('single-pass policy cannot redispatch failed semantic work and accepts the existing repaired payload',async t=>{
 const r=await fixture(t);assert.equal(r.state.policy.attempts_per_segment,1);await r.start('planning','main');assert.equal((await r.fail('planning','main','局部格式错误')).retry_allowed,false);const before=r.state.execution.tasks.length;const st=await r.start('planning','main');assert.equal(st.dispatch,false);assert.equal(st.status,'reuse_existing_result');assert.equal(r.state.execution.tasks.length,before);await writeFile(r.commitPath('planning','main'),JSON.stringify({requirements:structuredClone(requirements)}));assert.equal((await r.commit('planning','main')).status,'committed');assert.equal(r.task('planning','main').attempt,1);
});


test('emergency outline respects authoritative chapters and forwards long budgets without redispatch',async t=>{
 const r=await fixture(t);r.state.input.target_words=25000;r.state.input.minimum_words=20000;await r.save();await consolidated(r);await r.skip('outline','main','仅保留现有事实与结构');assert.equal(r.state.synthesis_prepared,true);assert.equal(r.state.outline.emergency,true);assert.equal(r.state.writing_units[0].target_words,25000);assert.equal(r.state.issues.length,2);
});


test('optional consolidation is bypassed normally while mandatory outline and writing remain ready',async t=>{
 const r=await fixture(t);const req={...structuredClone(requirements),needs_consolidation:false,consolidation_reason:'只按指定章节整理独立事实'};await submit(r,'planning','main',{requirements:req});for(const [i,b]of r.state.material_batches.entries())await submit(r,'local_research',b.id,{issues:[fact(`单位${i+1}`,b.source_id)]});const facts=JSON.stringify(r.state.issues),warnings=JSON.stringify(r.state.execution.warnings);
 const wave=await main(['start-synthesis',r.workspace]);assert.equal(wave.results[0].status,'not_required');assert.equal(wave.results[0].dispatch,false);assert.equal(wave.results[1].status,'started');await r.load();assert.equal(r.task('consolidation','main').attempt,0);assert.equal(JSON.stringify(r.state.issues),facts);assert.equal(JSON.stringify(r.state.execution.warnings),warnings);
 await writeFile(r.commitPath('outline','main'),JSON.stringify({title:'独立事实报告',sections:[{id:'section-01',heading:'一、主要问题',instructions:prompt,target_words:100,evidence_selector:'all'}]}));assert.equal((await r.commit('outline','main')).synthesis.status,'ready');assert.equal((await r.start('writing','section-01')).status,'started');const taskCount=r.state.execution.tasks.length;assert.equal((await r.start('consolidation','main')).dispatch,false);assert.equal(r.state.execution.tasks.length,taskCount);
});
test('missing optional flag keeps original required consolidation for compatibility',async t=>{
 const r=await fixture(t);await research(r);assert.equal(r.state.requirements.needs_consolidation,true);const wave=await main(['start-synthesis',r.workspace]);assert.equal(wave.results.filter(x=>x.status==='started').length,2);
});
test('direct outline startup also bypasses unneeded consolidation without blocking writing',async t=>{
 const r=await fixture(t);await submit(r,'planning','main',{requirements:{...structuredClone(requirements),needs_consolidation:false}});for(const b of r.state.material_batches)await submit(r,'local_research',b.id,{issues:[fact('单位',b.source_id)]});assert.equal((await r.start('outline','main')).status,'started');assert.equal(r.task('consolidation','main').status,'not_required');await writeFile(r.commitPath('outline','main'),JSON.stringify({title:'独立事实报告',sections:[{id:'section-01',heading:'一、主要问题',instructions:prompt,target_words:100,evidence_selector:'all'}]}));assert.equal((await r.commit('outline','main')).synthesis.status,'ready');
});

async function twelveWritingUnits(t){
 const r=await fixture(t);await outlined(r);const original=r.state.writing_units[0];
 r.state.writing_units=Array.from({length:12},(_,i)=>({...structuredClone(original),id:`section-${String(i+1).padStart(2,'0')}`,parent_id:`section-${String(i+1).padStart(2,'0')}`,heading:`第${i+1}章`,expected_heading:`## 第${i+1}章`}));
 r.state.outline.sections=r.state.writing_units.map(u=>({...u}));r.state.requirements.target_words=1200;r.state.requirements.minimum_words=960;await r.save();return r;
}
test('twelve units become three balanced writer batches with exactly-once coverage',()=>{
 const units=Array.from({length:12},(_,i)=>({id:`unit-${i}`,target_words:100}));const batches=buildWritingBatches(units);assert.equal(batches.length,3);assert.deepEqual(batches.map(b=>b.target_words),[400,400,400]);assert.equal(new Set(batches.flatMap(b=>b.unit_ids)).size,12);assert.equal(buildWritingBatches(Array.from({length:31},(_,i)=>({id:String(i),target_words:100}))).length,5);
});
test('all three writers start together, keep per-unit evidence and assemble in report order',async t=>{
 const r=await twelveWritingUnits(t);const wave=await main(['start-writing-batches',r.workspace]);assert.equal(wave.results.filter(b=>b.dispatch).length,3);assert.equal(wave.results.flatMap(b=>b.units).filter(u=>u.status==='started').length,12);await r.load();assert.equal(new Set(r.state.execution.tasks.filter(t=>t.status==='running').map(t=>t.batch_id)).size,3);
 for(const batch of wave.results){const ctx=await r.context('writing',batch.id);assert.equal(ctx.user_prompt,prompt);assert.equal(ctx.units.length,4);for(const u of ctx.units){const context=await r.context('writing',u.id);assert(context.issue_page.items.length);await writeFile(u.output_path,JSON.stringify({markdown:context.section.expected_heading+'\n\n'+('单位材料反映审批手续存在缺口，整改状态尚未说明，应依据原始记录核实审批链条并保留责任边界。[1] '.repeat(4))}));}assert((await main(['commit-writing-batch',r.workspace,batch.id])).results.every(x=>x.status==='committed'));await r.load();}
 const before=JSON.stringify(r.state.execution.tasks);assert((await main(['start-writing-batches',r.workspace])).results.every(b=>b.dispatch===false));await r.load();assert.equal(JSON.stringify(r.state.execution.tasks),before);const result=await assemble(r);assert.equal(result.status,'complete');const body=await readFile(join(r.workspace,result.markdown),'utf8');assert(body.indexOf('## 第2章')<body.indexOf('## 第3章'));assert(body.indexOf('## 第11章')<body.indexOf('## 第12章'));
});
test('one invalid chapter does not reject other chapters or redispatch its writer',async t=>{
 const r=await twelveWritingUnits(t);const wave=await main(['start-writing-batches',r.workspace]);const batch=wave.results[0];await r.load();for(const [i,u] of batch.units.entries()){const ctx=await r.context('writing',u.id);await writeFile(u.commit,JSON.stringify({markdown:i===0?'错误标题':ctx.section.expected_heading+'\n\n'+('完整材料事实与审批链条的分析，保留来源和责任边界。[1] '.repeat(6))}));}const result=await main(['commit-writing-batch',r.workspace,batch.id]);assert.equal(result.results[0].status,'error');assert(result.results.slice(1).every(x=>x.status==='committed'));assert((await main(['start-writing-batches',r.workspace])).results.every(x=>x.dispatch===false));
});
test('existing unit writing stays intact and is never rebundled',async t=>{
 const r=await fixture(t);await outlined(r);await r.start('writing','section-01');const before=JSON.stringify(r.state);assert.equal((await r.startWritingBatches()).status,'preserved');assert.equal(JSON.stringify(r.state),before);
});

test('plain Markdown is the default writing handoff and assembles without JSON wrapping',async t=>{
 const r=await fixture(t);await outlined(r);const st=await r.start('writing','section-01');assert(st.commit.endsWith('.md'));const markdown='## 一、主要问题\n\n'+('单位材料反映审批手续存在缺口，责任和整改边界仍需核实。[1] '.repeat(6));await writeFile(st.commit,markdown);assert.equal((await r.context('writing','section-01')).existing_draft,markdown.trim());const result=await r.commit('writing','section-01');assert.equal(result.status,'committed');assert(!result.cleanup_warning);assert.equal((await assemble(r)).status,'complete');
});
test('SRC source markers are deterministically normalized to numeric citations without a repair round',async t=>{
 const r=await fixture(t);await outlined(r);await r.start('writing','section-01');await writeFile(r.commitPath('writing','section-01'),'## 一、主要问题\n\n'+('材料记载审批手续不完整，来源标记SRC-001应自动转为数字引用，不需要模型修复轮次。 '.repeat(6)));await r.commit('writing','section-01');const part=await readFile(join(r.workspace,r.state.writing_units[0].part),'utf8');assert(part.includes('[1] '));assert(!part.includes('SRC-'));assert.equal((await assemble(r)).status,'complete');
});
test('legacy escaped Markdown missing its JSON prefix is recovered without changing body or starting a new task',async t=>{
 const r=await fixture(t);await outlined(r);delete r.state.policy.writing_payload;await r.save();const st=await r.start('writing','section-01');assert(st.commit.endsWith('.json'));const markdown='## 一、主要问题\n\n'+('材料中的"意见建议"需要与已实施整改区分，不编造状态。[1] '.repeat(6));const broken=JSON.stringify({markdown}).slice('{"markdown":"'.length);await writeFile(st.commit,broken);assert.equal((await readWritingPayload(st.commit)).markdown,markdown);const count=r.state.execution.tasks.length;await r.commit('writing','section-01');assert.equal(r.state.execution.tasks.length,count);assert.equal(await readFile(join(r.workspace,r.state.writing_units[0].part),'utf8'),markdown.trim()+'\n');
});
test('JSON strings and fenced Markdown are compatible; nonwriting payload rules stay unchanged',async t=>{
 const r=await fixture(t);await outlined(r);const path=r.commitPath('writing','section-01');const body='## 一、主要问题\n\n正文含有代码\\n的字面表达，不应随意转换。';await writeFile(path,JSON.stringify(body));assert.equal((await readWritingPayload(path)).markdown,body);await writeFile(path,'```markdown\n'+body+'\n```');assert.equal((await readWritingPayload(path)).markdown,body);await writeFile(path,body);assert.equal((await readWritingPayload(path)).markdown,body);
});

test('material parts tolerate missing part marker, glued index, arrays and duplicate manifest entries without copying files',async t=>{
 const r=await fixture(t);await submit(r,'planning','main',{requirements:structuredClone(requirements)});const st=await r.start('local_research','material-001');const prefix=st.part_prefix.replace(/-part-$/,'');const names=[prefix+'-01.json',prefix+'02.json',prefix+'-part-03.json'];for(const [i,name]of names.entries())await writeFile(join(r.workspace,'commits',name),JSON.stringify(i===1?[fact('单位',r.state.material_batches[0].source_id)]:{issues:[fact('单位',r.state.material_batches[0].source_id)],summary:'摘要'+i}));await writeFile(st.commit,JSON.stringify({parts:[names[0],names[1],names[0],names[2]]}));const inspection=await main(['inspect-submission',r.workspace,'local_research','material-001']);assert.equal(inspection.status,'readable');assert(!JSON.stringify(inspection).includes('审批手续不完整'));assert.equal((await r.commit('local_research','material-001')).records,3);assert.equal(r.task('local_research','material-001').attempt,1);
});
test('cross-task part references stay rejected and linked external content is never ingested',async t=>{
 const r=await fixture(t);await submit(r,'planning','main',{requirements:structuredClone(requirements)});const st=await r.start('local_research','material-001');await writeFile(st.commit,JSON.stringify({parts:['local_research-material-002-a1-01.json']}));await assert.rejects(r.commit('local_research','material-001'),/跨任务/);await writeFile(st.commit,JSON.stringify({parts:['../outside.json']}));await assert.rejects(r.commit('local_research','material-001'),/跨目录/);const outside=join(r.workspace,'outside.json');await writeFile(outside,JSON.stringify({issues:[fact('外部未授权',r.state.material_batches[0].source_id)]}));const file=st.part_prefix+'01.json';await symlink(outside,join(r.workspace,'commits',file));await writeFile(st.commit,JSON.stringify({issues:[fact('内部',r.state.material_batches[0].source_id)],parts:[file]}));await r.commit('local_research','material-001');assert.equal(r.state.issues.length,1);assert.equal(r.state.issues[0].unit,'内部');assert(r.state.execution.warnings.some(x=>x.includes('链接跨目录')));
});
test('optional planning fields are supplied from full user intent without redispatch',async t=>{
 const r=await fixture(t);await submit(r,'planning','main',{requirements:{sections:[{heading:'一、主要问题'}],needs_consolidation:false}});assert.equal(r.state.requirements.must_cover[0],prompt);assert.equal(r.state.requirements.sections[0].instructions,prompt);assert.equal(r.task('planning','main').attempt,1);
});
test('long chapters are allowed and incomplete unit budgets are adjusted without truncating content',()=>{
 const units=buildWritingUnits({sections:[{id:'section-01',heading:'长章',instructions:prompt,target_words:10000,issue_ids:[]}]},false,true);assert.equal(units[0].target_words,10000);const split=buildWritingUnits({sections:[{id:'section-01',heading:'长章',instructions:prompt,target_words:10000,issue_ids:['ISSUE-1'],writing_units:[{heading:'子节',target_words:100}]}]},false,true);assert.equal(split[0].target_words,10000);assert.deepEqual(split[0].issue_ids,['ISSUE-1']);
});
test('short draft and equivalent heading level are preserved once, with honest partial output',async t=>{
 const r=await fixture(t);await outlined(r);const st=await r.start('writing','section-01');await writeFile(st.commit,'### 一、主要问题\n\n材料记载审批缺失。[1]');assert.equal((await r.commit('writing','section-01')).status,'committed');assert.equal(r.task('writing','section-01').attempt,1);assert.equal((await r.start('writing','section-01')).dispatch,false);const result=await assemble(r);assert.equal(result.status,'partial');const body=await readFile(join(r.workspace,result.markdown),'utf8');assert(body.includes('## 一、主要问题'));assert(body.includes('材料记载审批缺失'));
});
test('fresh run goes from varied material filenames through flexible outline to Markdown assembly without any repeated semantic step',async t=>{
 const r=await fixture(t);await submit(r,'planning','main',{requirements:{sections:['一、主要问题'],needs_consolidation:false}});
 for(const [i,b] of r.state.material_batches.entries()){
  const st=await r.start('local_research',b.id);const file=st.part_prefix.replace(/-part-$/,'')+(i?'01.json':'-01.json');const record=fact(`单位${i+1}`,b.source_id);record.facts+='完整事实不应被工具截断。'.repeat(1500)+'唯一片尾校验文字';await writeFile(join(r.workspace,'commits',file),JSON.stringify({issues:[record]}));await writeFile(st.commit,JSON.stringify({parts:[file,file]}));await r.commit('local_research',b.id);
 }
 assert(r.state.issues.every(x=>x.facts.endsWith('唯一片尾校验文字')));await main(['start-synthesis',r.workspace]);await r.load();await writeFile(r.commitPath('outline','main'),JSON.stringify({sections:[{heading:'一、主要问题',target_words:20,evidence_selector:'all'}]}));assert.equal((await r.commit('outline','main')).synthesis.status,'ready');const batches=await main(['start-writing-batches',r.workspace]);await r.load();const unit=batches.results[0].units[0];await writeFile(unit.commit,'### 一、主要问题\n\n'+('两单位材料分别反映审批手续存在缺口，具体责任与整改结果需要依据原始记录核实，不因同一主题而升级定性。[1][2] '.repeat(4)));await main(['commit-writing-batch',r.workspace,batches.results[0].id]);await r.load();const delivery=await assemble(r);assert.equal(delivery.status,'complete');assert(r.state.execution.tasks.every(t=>t.attempt<=1));assert.equal(r.state.issues.length,2);assert((await readFile(join(r.workspace,delivery.markdown),'utf8')).includes('两单位材料分别反映'));
});

test('positive coverage notes do not mark a completed report as missing material',async t=>{
 const r=await fixture(t);await research(r);await submit(r,'consolidation','main',{common_groups:[],coverage_notes:['所有材料已读取，无读取失败，没有缺失来源，没有未覆盖材料']});assert.equal(r.state.execution.warnings.length,0);
});
