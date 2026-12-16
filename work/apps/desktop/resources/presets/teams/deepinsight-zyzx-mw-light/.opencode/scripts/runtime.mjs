#!/usr/bin/env node
// One authoritative state. Workers write isolated commits; only the orchestrator mutates state.
import { readFile, writeFile, rename, mkdir, rm, open, realpath } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve, join, basename, extname } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const NODES = ['planning', 'local_research', 'consolidation', 'outline', 'writing', 'web_research'];
const hash = value => createHash('sha256').update(value).digest('hex');
const json = async p => JSON.parse((await readFile(p, 'utf8')).replace(/^\uFEFF/, ''));
const atomic = async (p, data) => { const temp=`${p}.${randomUUID()}.tmp`;try{await writeFile(temp,JSON.stringify(data,null,2)+'\n','utf8');await rename(temp,p);}finally{await rm(temp,{force:true});} };
const assert = (test, message) => { if (!test) throw new Error(message); };
const object = x => x && typeof x === 'object' && !Array.isArray(x);
const xmlText = x => x.replace(/<[^>]*>/g, '').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/&amp;/g,'&');
const internalPattern = /\b(?:COMMON|TYP|CONFLICT|IND|ISSUE)-\d+\b|\bR\d+-I\d+\b|<!--|\b(?:group_id|issue_id|source_ids|confidence|workspace_dir)\b/g;
export const wordCount = text => {const cleaned=text.replace(/^#{1,6} .*$/gm,'').replace(/\[\d+\]/g,'').replace(/https?:\/\/\S+/g,'');return (cleaned.match(/[\u3400-\u9fff]/g)||[]).length+(cleaned.match(/\b[A-Za-z]+\b/g)||[]).length;};

// MobileWork Windows hosts often keep Git-bundled unzip/pdftotext off PATH; resolve them next to git.exe.
const toolCache = new Map();
function toolPath(name){
  if(toolCache.has(name))return toolCache.get(name);
  let resolved=null;
  if(spawnSync(name,['-v'],{stdio:'ignore',timeout:5000}).error?.code!=='ENOENT')resolved=name;
  else{
    try{
      const git=execFileSync('where',['git'],{encoding:'utf8',timeout:5000}).trim().split(/\r?\n/)[0];
      const root=git?resolve(git,'..','..'):null;
      if(root)for(const dir of ['usr/bin','mingw64/bin'])for(const exe of [`${name}.exe`,name]){
        const candidate=join(root,dir,exe);
        if(existsSync(candidate)){resolved=candidate;break;}
      }
    }catch{/* where or git unavailable: stay unresolved */}
  }
  toolCache.set(name,resolved);
  return resolved;
}

// Extraction has a wall-time bound. Never interpret a failed extraction as an empty valid source.
export async function extract(path) {
  const ext = extname(path).toLowerCase();
  if (['.md','.txt','.csv','.tsv','.json','.jsonl'].includes(ext)) return (await readFile(path,'utf8')).replace(/^\uFEFF/,'');
  const unzipBin = toolPath('unzip');
  if(!unzipBin&&(ext==='.docx'||ext==='.xlsx'))throw new Error('未找到 unzip（PATH 与 Git for Windows 的 usr/bin 均未找到）；请提供可靠的可读文本版本');
  const unzip = member => execFileSync(unzipBin,['-p',path,member],{encoding:'utf8',timeout:30000,maxBuffer:32*1024*1024});
  if (ext === '.docx') return xmlText(unzip('word/document.xml').replace(/<\/w:p>/g,'\n').replace(/<\/w:tc>/g,'\t').replace(/<w:tab\b[^>]*\/>/g,'\t'));
  if (ext === '.pdf') {
    const pdftotext=toolPath('pdftotext');
    if(!pdftotext)throw new Error('未找到 pdftotext（PATH 与 Git for Windows 的 mingw64/bin 均未找到）；请提供可靠的可读文本版本');
    return execFileSync(pdftotext,['-layout',path,'-'],{encoding:'utf8',timeout:30000,maxBuffer:32*1024*1024});
  }
  if (ext === '.xlsx') {
    let strings=[]; try { strings=[...unzip('xl/sharedStrings.xml').matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map(m=>xmlText(m[1])); } catch {}
    const names=execFileSync(unzipBin,['-Z1',path],{encoding:'utf8',timeout:30000}).split('\n').filter(n=>/^xl\/worksheets\/sheet\d+\.xml$/.test(n));
    return names.map(name=>`\n工作表 ${name}\n`+[...unzip(name).matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)].map(row=>[...row[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)].map(c=>{
      const ref=c[1].match(/r="([^"]+)"/)?.[1]||''; const v=c[2].match(/<v[^>]*>([\s\S]*?)<\/v>/)?.[1];
      const value=/t="s"/.test(c[1]) ? strings[Number(v)]??'' : /t="inlineStr"/.test(c[1]) ? xmlText(c[2]) : xmlText(v??'');
      return `${ref}=${value}${/<f\b/.test(c[2])?'（公式缓存值，未重新计算）':''}`;
    }).join('\t')).join('\n')).join('\n');
  }
  throw new Error(`不支持 ${ext}；请提供可靠的可读文本版本`);
}

export function chunks(text, limit=18000) {
  // Prefer paragraph boundaries; a long paragraph remains intact and gets its own chunk.
  const result=[]; let current='';
  const paragraphs=text.split(/\n\s*\n/).flatMap(p=>p.length<=limit?[p]:p.match(new RegExp(`[\\s\\S]{1,${limit}}`,'g'))||[]);
  for (const paragraph of paragraphs) {
    if (current && current.length+paragraph.length+2>limit) { result.push(current); current=''; }
    current+=(current?'\n\n':'')+paragraph;
  }
  if(current.trim()) result.push(current); return result;
}

export const batchMembers = batch => batch.members || [batch]; // Existing run states remain readable.
export function packMaterials(parts, options={}) {
  const total=parts.reduce((n,p)=>n+p.chars,0);
  const hard=Number(options.max_chars??48000);const maxSources=Number(options.max_sources??8);
  const target=Number(options.target_chars??Math.min(hard,36000,Math.max(12000,Math.ceil(total/5))));
  assert(Number.isInteger(hard)&&hard>=1000&&hard<=64000&&Number.isInteger(target)&&target>0&&target<=hard,'批次字符预算无效');
  assert(Number.isInteger(maxSources)&&maxSources>0&&maxSources<=20,'每批来源数无效');
  const batches=[];let members=[];let chars=0;
  const flush=()=>{if(!members.length)return;const sourceIds=[...new Set(members.map(p=>p.source_id))];const batch={id:`material-${String(batches.length+1).padStart(3,'0')}`,members,chars,source_ids:sourceIds,source_count:sourceIds.length};if(members.length===1)Object.assign(batch,members[0]);batches.push(batch);members=[];chars=0;};
  for(const part of parts){assert(part.chars<=hard,'材料片段超过批次上限');
    const newSource=!members.some(p=>p.source_id===part.source_id);
    if(members.length&&(chars+part.chars>target||chars+part.chars>hard||(newSource&&new Set(members.map(p=>p.source_id)).size>=maxSources)))flush();
    members.push(part);chars+=part.chars;
  }flush();return {batches,policy:{target_chars:target,max_chars:hard,max_sources:maxSources,total_chars:total}};
}

const array = value => Array.isArray(value)?value:value===undefined||value===null?[]:[value];
const compact = value => String(value??'').replace(/\s/g,'');
const escapeRegex = value => String(value).replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const hasNumericToken = (text,value,unit='') => new RegExp(`(?<![\\d.])${escapeRegex(value+unit)}(?![\\d.])`).test(compact(text));
export function normalizeMaterials(payload,batch,texts){
  const members=batchMembers(batch),allowed=new Set(members.map(m=>m.source_id));const notices=[],gaps=array(payload.submission_gaps),records=[],unresolved=[];
  const note=(record,field,reason)=>notices.push({record,field,reason});
  let input;if(['issues','records','findings'].some(key=>payload[key]!==undefined))input=['issues','records','findings'].flatMap(key=>array(payload[key]));
  if(input===undefined){const summary=payload.summary??payload.analysis??payload.content;input=summary?[{record_type:'context',title:'材料核心内容与关键点',facts:typeof summary==='string'?summary:JSON.stringify(summary),source_ids:payload.source_ids??payload.source_id}]:[];}
  for(const [index,raw]of array(input).entries()){
    const item=typeof raw==='string'?{facts:raw,record_type:'context'}:object(raw)?structuredClone(raw):null;
    if(!item){note(index+1,'record','空记录已忽略');continue;}
    const facts=item.facts??item.content??item.summary??item.description;
    if(!facts){unresolved.push(raw);note(index+1,'facts','无可读内容，保留在待定位记录');continue;}
    item.facts=typeof facts==='string'?facts:JSON.stringify(facts);item.title=String(item.title??item.heading??item.facts.slice(0,40));
    let ids=array(item.source_ids??item.source_id??payload.source_ids??payload.source_id).filter(x=>allowed.has(x));
    if(!ids.length&&allowed.size===1)ids=[...allowed];
    if(!ids.length){unresolved.push({...item,reason:'本批多来源，无法确定本条来源'});gaps.push(`第${index+1}条内容未关联来源，已保留待定位，不作为正式事实`);continue;}
    item.source_ids=[...new Set(ids)];item.record_type=item.record_type??item.type;item.record_type=['issue','context','measure','suggestion'].includes(item.record_type)?item.record_type:'context';
    item.requirement_mapping=array(item.requirement_mapping);item.conflicts=array(item.conflicts);
    const quote=String(item.original_quote??item.quote??'');const spans=[];
    if(quote){const pieces=quote.split(/(?:\.{3,}|…+|⋯+)/).filter(x=>x.trim());for(const piece of pieces){const text=compact(piece);const variants=[text,text.replace(/[。；;，,！？!?]+$/,'')].filter(Boolean);let found;
      for(const sid of ids){const variant=variants.find(x=>compact(texts.get(sid)).includes(x));if(variant){const rawSource=texts.get(sid);const positions=[];for(let i=0;i<rawSource.length;i++)if(!/\s/.test(rawSource[i]))positions.push(i);const start=compact(rawSource).indexOf(variant);found={source_id:sid,text:rawSource.slice(positions[start],positions[start+variant.length-1]+1)};break;}}if(found)spans.push(found);}
      if(pieces.length!==spans.length){item.original_quote='';item.evidence_note='原提交引文包含未定位的改写，不作逐字引用；事实为来源关联的分析提取';item.submitted_quote=quote;note(index+1,'original_quote','未逐字定位的引文不作原文引用，已保留分析内容');}
      else {item.original_quote=spans.map(x=>x.text).join('……'); if(pieces.length>1)note(index+1,'original_quote','省略引用已拆为多个来源片段');}
    }else item.original_quote='';
    item.evidence_spans=spans;item.evidence_status=spans.length?'source_spans':'source_linked';
    const quantitative=[],unverified=[],qualitative=array(item.qualitative_facts);
    for(const [qIndex,rawQ]of array(item.quantitative_facts).entries()){
      if(!object(rawQ)){qualitative.push(rawQ);note(index+1,`quantitative_facts[${qIndex}]`,'非数值条目保留为定性素材');continue;}
      const q={...rawQ,metric:rawQ.metric??rawQ.name??rawQ.indicator??'材料原值'};const value=String(q.value??'').trim();const numeric=compact(value).match(/^([+-]?\d+(?:,\d{3})*(?:\.\d+)?)(.*)$/);
      if(!numeric){qualitative.push(q);note(index+1,`quantitative_facts[${qIndex}]`,'文字或组合值保留为分析素材，不强制套数值格式');continue;}
      const number=numeric[1];let unit=numeric[2]||String(q.unit??'').trim();
      const aliases={'百分比':'%','百分率':'%','百分点':'PP','元（亿元）':'亿元','元（万元）':'万元'};unit=aliases[unit]??unit;
      const qIds=array(q.source_ids??ids).filter(x=>ids.includes(x));
      // Only a number and its adjacent source unit can enter chart data. No currency conversion.
      let source=qIds.find(sid=>hasNumericToken(texts.get(sid),number,unit));
      if(!source&&['PP','pp'].includes(unit)){unit=unit==='PP'?'pp':'PP';source=qIds.find(sid=>hasNumericToken(texts.get(sid),number,unit));}
      if(!source&&qIds.some(sid=>hasNumericToken(texts.get(sid),number))&&(!unit||/未说明|未注明|口径/.test(unit))){unit='';source=qIds.find(sid=>hasNumericToken(texts.get(sid),number));}
      if(source){quantitative.push({...q,value:number,unit,source_ids:[source],raw_value:value,chart_eligible:!!unit&&!['年','月','日'].includes(unit)});if(q.value!==number||q.unit!==unit)note(index+1,`quantitative_facts[${qIndex}]`,'已规范原值与原单位，无换算');}
      else {unverified.push(q);note(index+1,`quantitative_facts[${qIndex}]`,'未定位的数字保留待核实，不进入数值图表或确定性正文断言');}
    }
    item.quantitative_facts=quantitative;item.qualitative_facts=qualitative;item.unverified_quantitative_facts=unverified;records.push(item);
  }
  const explicit=array(payload.source_coverage);
  const coverage=members.map(m=>({source_id:m.source_id,part:m.part,status:explicit.some(x=>x?.source_id===m.source_id&&x.part===m.part&&x.status==='complete')||records.some(x=>x.source_ids.includes(m.source_id))?'complete':'unknown'}));
  for(const m of coverage)if(m.status==='unknown')gaps.push(`${m.source_id}的第${m.part}片未说明覆盖情况，保留来源等待按需补读`);
  if(!records.length&&!unresolved.length&&payload.coverage!=='complete')throw new Error('提交尚未写入可读材料结果；等待本次结果，不重跑研究');
  if(!records.length&&!unresolved.length)gaps.push('本批没有提取到可用内容，未伪装为完整分析');
  return {records,unresolved,coverage,notices,gaps,missing_fields:array(payload.missing_fields)};
}

const hasCoverageGap = text => typeof text==='string'&&/缺失|未覆盖|未读取|失败|缺少证据|缺少材料/.test(text.replace(/(?:无|没有|不存在|未发生)(?:任何)?(?:读取失败|失败|缺失(?:来源|材料)?|未覆盖|未读取|缺少证据|缺少材料)/g,''));
export function materialsComplete(s){return s.material_batches.every(b=>{const t=s.execution.tasks.filter(t=>t.node==='local_research'&&t.id===b.id).at(-1);return t&&['completed','skipped'].includes(t.status);});}
export function synthesisGroups(s,p){
 const known=new Map(s.issues.map(x=>[x.id,x]));const seen=new Set(),groups=[],notes=[];
 for(const raw of array(p.groups??p.common_groups)){
  if(!object(raw))continue;const ids=[...new Set(array(raw.issue_ids).filter(id=>known.has(id)&&!seen.has(id)))];if(!ids.length)continue;
  const g={...raw,issue_ids:ids,title:raw.title||known.get(ids[0]).title,reason:raw.reason||'根据已有事实组织',reasoning:raw.reasoning||raw.analysis||'结合完整事实展开机制、差异与边界，不重复材料叙述',kind:raw.kind||'common'};
  if(g.kind==='common'){
   g.scope ||= 'cross_unit';const field=g.scope==='within_unit'?'business_line':'unit';const diversity=new Set(ids.map(id=>known.get(id)[field]).filter(Boolean));
   if(ids.length<2||diversity.size<2||g.scope==='within_unit'&&new Set(ids.map(id=>known.get(id).unit).filter(Boolean)).size!==1){g.kind='individual';g.limits=[g.limits,'共性独立证据不足，保守保留相关事项'].filter(Boolean).join('；');notes.push({field:'common',title:g.title,reason:'未强行建立共性'});}
  }else g.kind='individual';g.typical_ids=array(g.typical_ids).filter(id=>ids.includes(id));ids.forEach(id=>seen.add(id));groups.push(g);
 }
 const duplicates=[],excluded=new Set();
 for(const d of array(p.duplicates)){if(object(d)&&known.has(d.duplicate_id)&&known.has(d.canonical_id)&&d.duplicate_id!==d.canonical_id&&d.reason&&!seen.has(d.duplicate_id)&&!excluded.has(d.duplicate_id)&&!excluded.has(d.canonical_id)&&!duplicates.some(x=>x.canonical_id===d.duplicate_id)){duplicates.push(d);excluded.add(d.duplicate_id);}}
 for(const x of s.issues)if(!seen.has(x.id)&&!excluded.has(x.id)){groups.push({kind:'individual',title:x.title,reason:'独立事项保留',reasoning:x.analysis_basis||'完整事实与分析素材留给对应章节展开',issue_ids:[x.id]});seen.add(x.id);}
 return {groups,duplicates,notes};
}
export function prepareSynthesis(s){
 if(s.synthesis_prepared)return {status:'ready',writing_units:s.writing_units.length,next_action:'start_writing'};
 if(!s.consolidated||!s.outline)return {status:'waiting',next_action:'finish_other_synthesis_task'};
 const known=new Map(canonicalIssues(s).map(x=>[x.id,x]));const aliases=new Map((s.duplicates||[]).map(x=>[x.duplicate_id,x.canonical_id]));
 const common=new Set(s.groups.filter(g=>g.kind==='common').flatMap(g=>g.issue_ids));
 const matches=(x,selectors)=>array(selectors).some(sel=>sel==='all'||sel===x.record_type||sel==='common'&&common.has(x.id)||sel==='individual'&&x.record_type==='issue'&&!common.has(x.id));
 const normalized=s.outline.sections.map(sec=>{
  const selectors=array(sec.evidence_selector);const ids=new Set(array(sec.issue_ids).map(id=>aliases.get(id)||id).filter(id=>known.has(id)));
  for(const x of known.values())if(matches(x,selectors))ids.add(x.id);
  return {...sec,issue_ids:[...ids]};
 });
 const mapped=new Set(normalized.flatMap(sec=>sec.issue_ids));const added=[];
 for(const x of known.values())if(!mapped.has(x.id)){
  const target=normalized.find(sec=>array(x.chapter_hints).includes(sec.id))||normalized.find(sec=>array(sec.evidence_selector).includes(x.record_type));
  if(target){target.issue_ids.push(x.id);added.push(x.id);}
  else {const fallback=normalized.find(sec=>/问题|发现|事实/.test(sec.heading))||normalized[0];fallback.issue_ids.push(x.id);s.execution.warnings.push(`事实章节归属待人工核对：${x.title}`);added.push(x.id);}
 }
 for(const sec of normalized)if(sec.writing_units?.length){
  for(const unit of sec.writing_units){unit.issue_ids=[...new Set([...array(unit.issue_ids).map(id=>aliases.get(id)||id),...sec.issue_ids.filter(id=>matches(known.get(id),unit.evidence_selector))])].filter(id=>sec.issue_ids.includes(id));}
  const used=new Set(sec.writing_units.flatMap(unit=>unit.issue_ids));const missing=sec.issue_ids.filter(id=>!used.has(id));
  for(const id of missing){const x=known.get(id);const hinted=sec.writing_units.find(unit=>array(x?.chapter_hints).includes(unit.heading));const target=hinted||sec.writing_units[0];target.issue_ids.push(id);if(!hinted)s.execution.warnings.push(`子节证据归属待核对：${sec.heading}／${x?.title||id}`);}
 }
 s.outline.sections=normalized;s.writing_units=buildWritingUnits(s.outline,!!s.outline.emergency,s.policy.submission_mode==='preserve_and_forward');s.synthesis_prepared=true;
 return {status:'ready',writing_units:s.writing_units.length,reconciled_evidence:added.length,next_action:'start_writing'};
}

// Large results use independent valid JSON parts, never unfinished JSON plus sentinel edits.
async function readPayload(path,rawValue) {
  let manifest;const raw=rawValue??await readFile(path,'utf8');try{manifest=JSON.parse(raw.trim().replace(/^```(?:json)?\s*\n?/,'').replace(/\n?```$/,''));}catch(e){if(!/^[{[]/.test(raw.trim()))return {summary:raw};throw new Error('提交JSON未完整写入：仅修复语法或补写缺失分片，不重读材料');}if(Array.isArray(manifest))manifest={records:manifest};if(object(manifest)&&!manifest.parts&&Array.isArray(manifest.chunks))manifest.parts=manifest.chunks;if(!manifest?.parts)return manifest;
  assert(Array.isArray(manifest.parts)&&manifest.parts.length>0&&manifest.parts.length<=200,'提交分片清单无效');
  const prefix=basename(path,extname(path));const merged={...manifest};delete merged.parts;const seen=new Set();
  for(const requested of manifest.parts){
    const file=typeof requested==='string'?requested.replace(/^(local|web)-research-/,'$1_research-'):requested;
    assert(typeof file==='string'&&new RegExp(`^${escapeRegex(prefix)}(?:-part-|-)?\\d{1,4}\\.json$`).test(file),`分片存在跨目录、跨任务或跨尝试引用：${String(requested)}；只保留当前任务文件，禁止搬运全文或重跑`);
    if(seen.has(file))continue;seen.add(file);
    let part;try{const directory=resolve(path,'..');const actual=await realpath(join(directory,file)).catch(e=>{if(e.code!=='ENOENT'||file===requested)throw e;return realpath(join(directory,requested));});assert(resolve(actual,'..')===await realpath(directory),'分片不能通过链接跨目录');const raw=await readFile(actual,'utf8');part=JSON.parse(raw.trim().replace(/^```(?:json)?\s*\n?/,'').replace(/\n?```$/,''));if(Array.isArray(part))part={records:part};assert(object(part)&&!part.parts,'分片必须是可读结果且不能嵌套清单');}
    catch(e){merged.submission_gaps ||= [];merged.submission_gaps.push(`分片${file}未完整读取：${e.message}；已保留其他有效内容`);continue;}
    for(const [key,value]of Object.entries(part)){if(Array.isArray(value)){assert(merged[key]===undefined||Array.isArray(merged[key]),'分片字段类型冲突');merged[key]=[...(merged[key]||[]),...value];}
      else if(key==='markdown'){assert(typeof value==='string','markdown分片必须为字符串');merged.markdown=(merged.markdown||'')+value;}
      else {if(merged[key]===undefined)merged[key]=value;else if(key==='summary'&&typeof value==='string'&&typeof merged[key]==='string'&&merged[key]!==value)merged[key]+='\n'+value;else if(JSON.stringify(merged[key])!==JSON.stringify(value)){merged.submission_notices ||= [];merged.submission_notices.push(`分片${file}的${key}不同，主清单优先；正文与记录保留`);}}}
  }return merged;
}

// Writing is a text handoff. JSON is accepted only for compatibility with older workers.
export async function readWritingPayload(path){
  const raw=(await readFile(path,'utf8')).replace(/^\uFEFF/,'');const text=raw.trim();
  try{const value=await readPayload(path,raw);if(typeof value==='string')return {markdown:value};if(typeof value?.markdown==='string')return value;if(value?.parts||!/^(?:#{1,6} |```(?:markdown|md)\s*\n)/.test(text))return value;}catch(e){if(!/^(?:#{1,6} |```(?:markdown|md)\s*\n)/.test(text))throw e;}
  // An escaped body with a lost JSON prefix can be recovered losslessly, without model rereading.
  if(!text.includes('\n')&&text.includes('\\n')){
    for(const candidate of ['{"markdown":"'+text,'"'+text+'"']){
      try{const value=JSON.parse(candidate);const markdown=typeof value==='string'?value:value.markdown;if(typeof markdown==='string'&&/^#{1,6} .*\n/.test(markdown))return {markdown};}catch{}
    }
    throw new Error('正文含不完整转义包装，已保留原文件；不要读取长文或重写，局部修复包装后提交');
  }
  return {markdown:text.replace(/^```(?:markdown|md)\s*\n([\s\S]*)\n```$/,'$1')};
}

export function advisoryPolicy(input={}){
  const values={planning:600,local_research:600,web_research:600,consolidation:null,outline:null,writing:null};
  const configured=input.task_advisory_seconds;
  assert(configured===undefined||object(configured),'task_advisory_seconds 必须为按节点配置的对象');
  for(const [node,value]of Object.entries(configured||{})){
    assert(NODES.includes(node),'未知耗时提醒节点');assert(value===null||Number.isInteger(value)&&value>=0,'提醒秒数必须为非负整数或null');values[node]=value===0?null:value;
  }return values;
}
export function advisorySeconds(policy,node){
  if(policy.task_advisory_seconds&&Object.hasOwn(policy.task_advisory_seconds,node))return policy.task_advisory_seconds[node];
  return node==='writing'?policy.writer_timeout_seconds??900:policy.task_timeout_seconds??600;
}
const isOverdue=(task,now)=>!!task.deadline_at&&Number.isFinite(Date.parse(task.deadline_at))&&now>Date.parse(task.deadline_at);

const placeholderHeading = heading => /【.*(?:fallback|备用|蓝图|占位)|仅当.*(?:失败|未定义).*启用|待(?:转录|确定|确认)/i.test(String(heading));
const cleanHeading = heading => String(heading||'').trim().replace(/^(?:[-*]\s+|\d+[.、]\s*|[一二三四五六七八九十]+、\s*)/,'');
export function requirementSources(s){
 const declared=new Set(array(s.input.requirement_files).map(x=>resolve(typeof x==='string'?x:x.path)));
 for(const x of s.input.files||[])if(object(x)&&x.role==='requirements')declared.add(resolve(x.path));
 return s.sources.filter(x=>x.role==='requirements'||declared.has(x.path)||/(?:要求|任务说明|写作指令|requirements|brief)/i.test(basename(x.path))&&s.input.prompt.includes(basename(x.path)));
}
export async function requirementDocuments(s,workspace){
 const documents=[];for(const source of requirementSources(s)){
  if(source.status!=='ready'){documents.push({source_id:source.source_id,title:basename(source.path),unavailable:true});continue;}
  let text='';for(let n=1;n<=(source.chunks||1);n++)text+=(text?'\n\n':'')+await readFile(join(workspace,`sources/${source.source_id}-${n}.txt`),'utf8');
  documents.push({source_id:source.source_id,title:basename(source.path),text});
 }return documents;
}
export function chapterAuthority(s,documents){
 if(s.input.sections?.length)return {origin:'explicit_input',locked:true,sections:s.input.sections.map(x=>typeof x==='string'?{heading:x,instructions:s.input.prompt}:x),source_ids:[]};
 const candidates=[];for(const doc of documents){if(!doc.text)continue;
  for(const m of doc.text.matchAll(/```[^\n]*\n([\s\S]*?)```/g)){
   const lead=doc.text.slice(Math.max(0,m.index-180),m.index);
   if(!/(?:报告结构|章节结构|章节安排|报告目录)/.test(lead))continue;
   const headings=m[1].split('\n').map(x=>x.trim()).filter(x=>/^(?:[-*]\s+|\d+[.、]\s*|[一二三四五六七八九十]+、)/.test(x)).map(cleanHeading);
   if(headings.length>1&&headings.length<=30&&headings.every(x=>x&&!placeholderHeading(x)))candidates.push({source_id:doc.source_id,headings});
  }
 }
 if(candidates.length&&candidates.every(x=>JSON.stringify(x.headings)===JSON.stringify(candidates[0].headings)))return {origin:'requirement_document',locked:true,source_ids:[...new Set(candidates.map(x=>x.source_id))],sections:candidates[0].headings.map(heading=>({heading,instructions:'按用户指定要求文件的本章写法展开，保留原文约束；完整要求通过context requirements读取'}))};
 return {origin:candidates.length?'document_conflict':'model_proposal',locked:false,source_ids:documents.map(x=>x.source_id),sections:null};
}
function normalizeSections(proposed,authority,fallbackInstructions){
 const source=authority.sections||array(proposed).filter(x=>x?.heading&&!placeholderHeading(x.heading));
 const sections=source.length?source:[{heading:'总体情况',instructions:fallbackInstructions},{heading:'主要问题',instructions:fallbackInstructions},{heading:'整改建议',instructions:fallbackInstructions}];
 return sections.map((sec,i)=>{const match=array(proposed).find(x=>cleanHeading(x?.heading)===cleanHeading(sec.heading));return {...match,...sec,id:`section-${String(i+1).padStart(2,'0')}`,instructions:match?.instructions||sec.instructions||fallbackInstructions};});
}
function requirementsEvent(s,before,after,reason,authority){
 s.requirements_revision=(s.requirements_revision||0)+1;s.execution.requirements_revisions ||= [];
 s.execution.requirements_revisions.push({revision:s.requirements_revision,at:new Date().toISOString(),reason,origin:authority.origin,source_ids:authority.source_ids,before:array(before).map(x=>x.heading),after:after.map(x=>x.heading)});
}
function sameChapters(a,b){return JSON.stringify(array(a).map(x=>cleanHeading(x.heading)))===JSON.stringify(array(b).map(x=>cleanHeading(x.heading)));}

export async function init(workspace, input) {
  assert(object(input)&&typeof input.prompt==='string'&&input.prompt.trim(), 'input.prompt 必须保留用户完整原话');
  const reminders=advisoryPolicy(input);
  await mkdir(workspace,{recursive:true});
  try { await readFile(join(workspace,'01-run-state.json')); throw new Error('workspace 已有状态，不得覆盖'); } catch(e) { if(e.code!=='ENOENT') throw e; }
  await mkdir(join(workspace,'sources'),{recursive:true}); await mkdir(join(workspace,'commits'),{recursive:true});
  const state={schema_version:2,pipeline:'deepinsight-zyzx-mw-light',created_at:new Date().toISOString(),input,
    policy:{submission_mode:'preserve_and_forward',writing_payload:'markdown',parallelism:5,attempts_per_segment:1,max_follow_up_rounds:1,task_timeout_seconds:null,writer_timeout_seconds:null,task_advisory_seconds:reminders,deadline_mode:'advisory',workflow:'parallel_synthesis'},
    sources:[],material_batches:[],requirements:null,issues:[],groups:[],outline:null,public_evidence:[],execution:{tasks:[],warnings:[]}};
  const materialParts=[];const chunkLimit=Number(input.material_batching?.max_chars??48000);
  assert(Number.isInteger(chunkLimit)&&chunkLimit>=1000&&chunkLimit<=64000,'材料缓存片段预算无效');
  const inputs=[...(input.files||[])];for(const item of array(input.requirement_files))if(!inputs.some(x=>resolve(typeof x==='string'?x:x.path)===resolve(typeof item==='string'?item:item.path)))inputs.push(typeof item==='string'?{path:item,role:'requirements'}:{...item,role:'requirements'});
  for(const [index,item] of inputs.entries()) {
    const path=resolve(typeof item==='string'?item:item.path); const source_id=`SRC-${String(index+1).padStart(3,'0')}`;
    const source={source_id,title:basename(path),path,status:'unavailable'};source.role=requirementSources({...state,sources:[source]}).length?'requirements':'material';
    try {
      const text=await extract(path); assert(text.trim().length>20,'提取内容为空或不足以可靠读取');
      source.status='ready'; source.sha256=hash(text); source.chars=text.length;
      const parts=chunks(text,chunkLimit); source.chunks=parts.length;
      for(const [part,content] of parts.entries()) {
        const file=`sources/${source_id}-${part+1}.txt`; await writeFile(join(workspace,file),content,'utf8');
        if(source.role!=='requirements')materialParts.push({source_id,part:part+1,total_parts:parts.length,file,chars:content.length});
      }
    } catch(e) { source.reason=e.message; state.execution.warnings.push(`${source.title}读取失败：${e.message}`); }
    state.sources.push(source);
  }
  const packed=packMaterials(materialParts,input.material_batching);state.material_batches=packed.batches;state.policy.material_batching=packed.policy;
  if(!state.sources.some(x=>x.status==='ready'&&x.role!=='requirements'))state.execution.warnings.push('没有成功读取的本地材料，不能生成有内部事实依据的完整巡察报告');
  const runtimeSource=await readFile(fileURLToPath(import.meta.url),'utf8');state.runtime_version=hash(runtimeSource);await writeFile(join(workspace,'00-runtime.mjs'),runtimeSource,'utf8');
  await atomic(join(workspace,'01-run-state.json'),state); return {status:'initialized',sources:state.sources.length,batches:state.material_batches.length,unavailable:state.sources.filter(x=>x.status!=='ready').length};
}

export class Runtime {
  constructor(workspace){this.workspace=resolve(workspace);this.path=join(this.workspace,'01-run-state.json');}
  async load(){this.state=await json(this.path);return this.state;}
  async save(){await atomic(this.path,this.state);}
  task(node,id){return this.state.execution.tasks.filter(t=>t.node===node&&t.id===id).at(-1);}
  commitPath(node,id,attempt=this.task(node,id)?.attempt||1){assert(NODES.includes(node)&&/^[a-z0-9-]+$/.test(id),'非法节点或 segment');return join(this.workspace,'commits',`${node}-${id}-a${attempt}.${node==='writing'&&this.state.policy.writing_payload==='markdown'?'md':'json'}`);}
  async bypassConsolidation(){
    const s=this.state;assert(s.requirements&&materialsComplete(s),'材料批次尚未结束');
    const t=this.task('consolidation','main');if(t?.status==='running')return {status:'already_running',node:'consolidation',id:'main',dispatch:false,next_action:'wait_current_task'};
    if(!s.consolidated){s.groups=synthesisGroups(s,{}).groups;s.duplicates=[];s.consolidated=true;s.execution.tasks.push({node:'consolidation',id:'main',status:'not_required',attempt:0,reason:s.requirements.consolidation_reason||'规划判断无需跨材料归并研判'});await this.save();}
    return {status:'not_required',node:'consolidation',id:'main',dispatch:false,next_action:'start_outline'};
  }
  async startWritingBatches(){
    const s=this.state;assert(s.writing_units?.length&&s.synthesis_prepared,'章节证据尚未准备好');
    if(!s.writing_batches){
      if(s.execution.tasks.some(t=>t.node==='writing'))return {status:'preserved',dispatch:false,next_action:'finish_existing_writing_tasks'};
      s.writing_batches=buildWritingBatches(s.writing_units,s.policy.parallelism||5);await this.save();
    }
    const results=[];
    for(const batch of s.writing_batches){
      if(batch.dispatched){results.push({id:batch.id,status:'already_dispatched',dispatch:false});continue;}
      const units=[];
      for(const id of batch.unit_ids){try{units.push(await this.start('writing',id,batch.id));}catch(e){units.push({id,status:'error',error:e.message});}}
      batch.dispatched=units.some(x=>x.status==='started');await this.save();
      results.push({id:batch.id,status:batch.dispatched?'started':'not_started',dispatch:batch.dispatched,units});
    }
    return {results};
  }
  async commitWritingBatch(id){
    const batch=this.state.writing_batches?.find(b=>b.id===id);assert(batch,'写作批次不存在');const results=[];
    for(const unit of batch.unit_ids){try{results.push(await this.commit('writing',unit));}catch(e){await this.load();results.push({id:unit,status:'error',error:e.message,next_action:'inspect_current_submission',dispatch:false});}}
    return {id,results};
  }
  async start(node,id,batchId){
    const s=this.state; assert(NODES.includes(node),'未知节点'); const prev=this.task(node,id);
    if(batchId)assert(node==='writing'&&s.writing_batches?.some(b=>b.id===batchId&&b.unit_ids.includes(id)),'写作批次归属无效');
    if(prev?.status==='not_required')return {status:'not_required',node,id,dispatch:false,next_action:'continue'};
    if(prev&&['completed','skipped','running'].includes(prev.status))return {status:prev.status==='running'?'already_running':'already_completed',node,id,attempt:prev.attempt,next_action:prev.status==='running'?'wait_current_task':'continue',dispatch:false};
    assert(!prev||['failed','expired','cancelled'].includes(prev.status),'该 Task 已完成、跳过或仍活动');
    if(prev&&s.policy.attempts_per_segment===1)return {status:'reuse_existing_result',node,id,next_action:'repair_existing_payload_or_skip',dispatch:false,commit:this.commitPath(node,id),attempt:prev.attempt};
    assert(!prev||prev.attempt<(node==='web_research'?1:s.policy.attempts_per_segment||2),'已用完重试预算；必须 skip 并向下推进');
    if(node==='planning') assert(id==='main','规划 segment 必须为 main');
    if(node==='local_research') assert(s.requirements&&s.material_batches.some(b=>b.id===id),'规划未完成或材料批次不存在');
    if(node==='consolidation'&&s.requirements?.needs_consolidation===false)return this.bypassConsolidation();
    if(node==='consolidation') assert(s.requirements&&s.material_batches.every(b=>{const t=this.task('local_research',b.id);return t&&['completed','skipped'].includes(t.status);}), '材料批次尚未结束');
    if(node==='outline'&&s.requirements?.needs_consolidation===false&&!s.consolidated)await this.bypassConsolidation();
    if(node==='outline')assert(s.consolidated||s.policy.workflow==='parallel_synthesis'&&s.requirements&&materialsComplete(s),'必须先完成材料；旧流程须先归并');
    if(node==='writing'){assert(s.policy.workflow!=='parallel_synthesis'||s.synthesis_prepared,'归并与章节规划尚未共同收口');assert(s.writing_units?.some(x=>x.id===id),'写作单元不存在');}
    if(node==='web_research') assert(id==='main'&&s.requirements&&!s.outline&&s.input.allow_external===true&&(s.input.public_queries||[]).length>0,'默认禁网；仅规划后且大纲前显式公共查询可联网一次');
    const active=new Set(s.execution.tasks.filter(t=>t.status==='running').map(t=>t.batch_id||`${t.node}/${t.id}`));
    assert(batchId&&active.has(batchId)||active.size<(s.policy.parallelism||5),'活动任务已达到本次运行并发上限');
    const attempt=(prev?.attempt||0)+1;const path=this.commitPath(node,id,attempt);
    // Attempts use different paths, so a late worker cannot overwrite the retry's payload.
    const previous=prev?JSON.stringify(await readPayload(this.commitPath(node,id,prev.attempt)).catch(()=>({}))):'{}\n';await writeFile(path,node==='writing'&&s.policy.writing_payload==='markdown'?(prev?await readWritingPayload(this.commitPath(node,id,prev.attempt)).then(p=>p.markdown||'').catch(()=>''):''):previous,'utf8');
    const seconds=advisorySeconds(s.policy,node);
    s.execution.tasks.push({node,id,...batchId?{batch_id:batchId}:{},attempt:(prev?.attempt||0)+1,status:'running',started_at:new Date().toISOString(),requirements_revision:s.requirements_revision||0,advisory_seconds:seconds,deadline_at:seconds?new Date(Date.now()+seconds*1000).toISOString():null});
    await this.save();return {status:'started',node,id,commit:path,part_prefix:basename(path,extname(path))+'-part-',attempt:this.task(node,id).attempt,advisory_seconds:seconds};
  }
  async context(node,id,pageValue='0'){
    const s=this.state; const common={user_prompt:s.input.prompt,requirements:s.requirements,source_names:s.sources.map(({source_id,title,status})=>({source_id,title,status}))};
    const page=Number(pageValue);assert(Number.isInteger(page)&&page>=0,'context page 必须为非负整数');
    const paginate=items=>({page,total_items:items.length,next_page:(page+1)*30<items.length?page+1:null,items:items.slice(page*30,(page+1)*30)});
    if(node==='planning'||node==='requirements'){
      const documents=await requirementDocuments(s,this.workspace);const pages=documents.flatMap(doc=>doc.text?Array.from({length:Math.ceil(doc.text.length/8000)},(_,i)=>({...doc,text:doc.text.slice(i*8000,(i+1)*8000),offset:i*8000})): [doc]);const authority=chapterAuthority(s,documents);
      return {user_prompt:s.input.prompt,explicit_length:{target:s.input.target_words,minimum:s.input.minimum_words},sections:authority.sections||s.input.sections||[],chapter_authority:authority,requirement_documents:pages.slice(page,page+1),requirement_page:{page,total_pages:pages.length,next_page:page+1<pages.length?page+1:null},materials:s.sources.filter(x=>!requirementSources(s).includes(x)).map(({source_id,title,status,chars})=>({source_id,title,status,chars})),allow_external:s.input.allow_external===true,requirements_revision:s.requirements_revision||0};
    }
    if(node==='web_research') return {public_queries:s.input.public_queries}; // No internal prompt, entity or path.
    if(node==='local_research') {
      const b=s.material_batches.find(x=>x.id===id);assert(b,'材料批次不存在');
      const members=batchMembers(b);const pages=[];let current=[];let used=0;const limit=8000;
      for(const m of members){const text=await readFile(join(this.workspace,m.file),'utf8');for(let offset=0;offset<text.length;){if(used===limit){pages.push(current);current=[];used=0;}let end=Math.min(text.length,offset+limit-used);if(end<text.length&&/[\uD800-\uDBFF]/.test(text[end-1]))end--;if(end===offset){pages.push(current);current=[];used=0;continue;}current.push({...m,title:s.sources.find(x=>x.source_id===m.source_id)?.title,offset,text:text.slice(offset,end)});used+=end-offset;offset=end;}}
      if(current.length)pages.push(current);assert(page<pages.length,'材料上下文页号越界');const materials=pages[page];
      return {...common,source_names:common.source_names.filter(x=>members.some(m=>m.source_id===x.source_id)),batch:b,materials,material_page:{page,total_pages:pages.length,next_page:page+1<pages.length?page+1:null,max_text_chars:limit}};
    }
    // Routing projections contain excerpts, not a second full copy of the facts. Full facts stay in state.
    const cards=s.issues.map(({id,record_type,title,unit,business_line,facts,source_ids,classification,conflicts,chapter_hints,topic})=>({id,record_type,title,unit,business_line,fact_excerpt:facts.slice(0,400),source_ids,classification,chapter_hints,topic,has_conflicts:!!conflicts?.length}));
    if(node==='consolidation') return {...common,issue_page:paginate(cards),unresolved_records:s.unresolved_records||[],material_coverage:s.material_batches.map(b=>({id:b.id,status:this.task('local_research',b.id)?.status||'pending'})),full_fact_access:'runtime.mjs evidence <workspace> <issue-id,...>'};
    if(node==='outline')return {...common,groups_ready:!!s.consolidated,group_page:s.consolidated?paginate(s.groups.map(({kind,title,issue_ids,scope})=>({kind,title,issue_ids,scope}))):null,issue_page:paginate(s.issues.map(({id,title,record_type,unit,classification,source_ids,chapter_hints})=>({id,title,record_type,unit,classification,source_ids,chapter_hints}))),chapter_requirements:s.requirements.sections,statistics:statistics(s),public_evidence:s.public_evidence,instruction:'只做章节蓝图，不复述材料事实或长研判。共性/个性用evidence_selector，最终归属由全局收口。复杂归属可按ID读取完整证据。'};
    const batch=s.writing_batches?.find(b=>b.id===id);
    if(batch)return {...common,batch:{id:batch.id,target_words:batch.target_words},units:batch.unit_ids.map(unitId=>{const unit=s.writing_units.find(u=>u.id===unitId);return {id:unitId,heading:unit.heading,target_words:unit.target_words,output_path:this.commitPath('writing',unitId)};}),instruction:'同一专家完成本批全部章节；逐单元读取context和写入各自output_path，不派发子任务，不重复已完成章节。'};
    const section=s.writing_units?.find(x=>x.id===id); assert(section,'写作单元不存在');
    const wanted=new Set(section.issue_ids);const issues=s.issues.filter(x=>wanted.has(x.id));
    return {...common,title:s.outline.title,report_spine:s.outline.sections.map(({id,heading,target_words,instructions})=>({id,heading,target_words,instructions})),section,
      issue_page:paginate(issues),groups:s.groups.filter(g=>g.issue_ids.some(x=>wanted.has(x))),statistics:statistics(s,issues),public_evidence:s.public_evidence,
      citations:s.sources.filter(x=>x.status==='ready').map((x,i)=>({source_id:x.source_id,n:i+1,title:x.title})),
      existing_draft:await readWritingPayload(this.commitPath('writing',id)).then(x=>x.markdown||'').catch(()=>''),
      instruction:'只写本章节；完整保留用户原话及本章证据。资料不足明确边界，不编造。数字表、来源、口径及图表建议放在 Markdown 中。'};
  }
  async fail(node,id,reason){const t=this.task(node,id);assert(t?.status==='running','没有活动 Task');t.status='failed';t.reason=reason;t.finished_at=new Date().toISOString();await this.save();return {status:'failed',retry_allowed:this.state.policy.attempts_per_segment!==1&&t.attempt<(node==='web_research'?1:this.state.policy.attempts_per_segment||2),next_action:'repair_existing_payload_or_skip',dispatch:false};}
  async reconcileRequirements(payload){
    const s=this.state;assert(s.requirements,'先完成已有规划');const authority=chapterAuthority(s,await requirementDocuments(s,this.workspace));
    const proposal=payload.sections||payload.requirements?.sections||authority.sections;assert(Array.isArray(proposal)&&proposal.length,'修正须提供章节或已提取的权威章节');
    if(authority.locked&&!sameChapters(proposal,authority.sections))return {status:'needs_alignment',next_action:'align_patch_to_authority',required_sections:authority.sections,dispatch:false};
    const sections=normalizeSections(proposal,authority,s.input.prompt);if(sameChapters(s.requirements.sections,sections))return {status:'already_aligned',next_action:'commit_existing_outline',dispatch:false};
    if(s.delivery||s.outline||s.execution.tasks.some(x=>x.node==='writing'))return {status:'preserved',next_action:'retain_completed_outputs_and_apply_local_edit_only',dispatch:false,reason:'后续已有成果，不重开已完成步骤'};
    const before=s.requirements.sections;s.requirements.sections=sections;s.requirements.section_contract={origin:authority.origin,locked:authority.locked,source_ids:authority.source_ids};requirementsEvent(s,before,sections,payload.reason||'原运行局部修正章节要求，复用全部材料成果',authority);await this.save();return {status:'reconciled',requirements_revision:s.requirements_revision,next_action:'commit_existing_outline',dispatch:false,preserved:'planning, material tasks, facts, groups and attempts'};
  }
  async expire(now=Date.now()){
    const overdue=[];for(const t of this.state.execution.tasks)if(t.status==='running'&&isOverdue(t,now)){t.overdue_at ||= new Date(now).toISOString();overdue.push({node:t.node,id:t.id});}
    if(overdue.length)await this.save();return {overdue,expired:[],next_action:'accept_completed_current_attempt; cancel only on confirmed host cancellation'};
  }
  async cancel(node,id,reason){const t=this.task(node,id);assert(t?.status==='running','没有活动Task可取消');t.status='cancelled';t.reason=reason||'宿主确认取消';await this.save();return {status:'cancelled'};}
  async salvage(node,id){assert(node==='local_research'&&!this.state.consolidated,'仅能在归并前收口当前材料结果');const t=this.task(node,id);assert(t&&['running','failed','expired'].includes(t.status),'不能接收旧尝试、已跳过或明确取消的结果');const previous=t.status;t.status='running';try{const result=await this.commit(node,id);return {...result,recovered_from:previous};}catch(e){await this.load();throw e;}}

  async commit(node,id){
    const s=this.state;const t=this.task(node,id);if(t?.status==='completed')return {status:'already_committed',node,id,next_action:'continue',dispatch:false};assert(t?.status==='running'||t?.status==='failed'&&(s.policy.attempts_per_segment===1||node==='outline'&&(s.requirements_revision||0)>(t.requirements_revision||0)),'拒绝迟到或未开始的提交');
    // A wall-clock warning cannot cancel a host Task or invalidate its completed current-attempt result.
    const overdue=isOverdue(t,Date.now());if(overdue)t.overdue_at ||= new Date().toISOString();
    const path=this.commitPath(node,id);const p=await (node==='writing'?readWritingPayload(path):readPayload(path));assert(object(p),'提交必须为 JSON object');
    if(node==='planning') {
      assert(object(p.requirements)&&Array.isArray(p.requirements.sections)&&p.requirements.sections.length,'必须映射章节要求');
      const r=p.requirements;if(s.policy.submission_mode==='preserve_and_forward'){r.sections=r.sections.map(section=>typeof section==='string'?{heading:section}:section);r.must_cover=array(r.must_cover);if(!r.must_cover.length)r.must_cover=[s.input.prompt];r.prohibited=array(r.prohibited);}r.needs_consolidation=typeof r.needs_consolidation==='boolean'?r.needs_consolidation:true;assert(Array.isArray(r.must_cover)&&Array.isArray(r.prohibited),'必须保留必答项与禁止事项');
      for(const [i,section] of r.sections.entries()){if(s.policy.submission_mode==='preserve_and_forward')section.instructions ||= s.input.prompt;assert(section.heading&&section.instructions,'章节缺少标题或用户写法');section.id=`section-${String(i+1).padStart(2,'0')}`;}
      // Explicit caller settings override inferred values. No fixed length ceiling.
      r.target_words=Number(s.input.target_words??r.target_words??25000);r.minimum_words=Number(s.input.minimum_words??r.minimum_words??20000);
      assert(Number.isFinite(r.target_words)&&r.target_words>0&&Number.isFinite(r.minimum_words)&&r.minimum_words>0&&r.minimum_words<=r.target_words,'篇幅目标无效');
      const authority=chapterAuthority(s,await requirementDocuments(s,this.workspace));const before=r.sections;r.sections=normalizeSections(r.sections,authority,s.input.prompt);r.section_contract={origin:authority.origin,locked:authority.locked,source_ids:authority.source_ids};if(authority.origin==='document_conflict')s.execution.warnings.push('用户指定要求文件中的章节结构相互冲突，采用当前明确解释并保留边界，未重复研究材料');if(!sameChapters(before,r.sections))requirementsEvent(s,before,r.sections,'规划章节按真实要求自动对齐，未将占位与备用结构锁为用户要求',authority);s.requirements=r;
    } else if(node==='local_research') {
      const batch=s.material_batches.find(x=>x.id===id);const texts=new Map();
      for(const m of batchMembers(batch))texts.set(m.source_id,(texts.get(m.source_id)||'')+'\n'+await readFile(join(this.workspace,m.file),'utf8'));
      const result=normalizeMaterials(p,batch,texts);const offset=s.issues.length;
      s.issues.push(...result.records.map((record,i)=>({...record,id:`ISSUE-${String(offset+i+1).padStart(5,'0')}`,batch_id:id})));
      batch.source_coverage=result.coverage;batch.missing_fields=result.missing_fields;
      batch.normalization={record_count:result.records.length,notice_count:result.notices.length,notices:result.notices};
      s.unresolved_records ||= [];s.unresolved_records.push(...result.unresolved.map(x=>({batch_id:id,record:x})));
      s.execution.warnings.push(...result.gaps.map(x=>`材料覆盖限制：${x}`));
      for(const field of result.missing_fields)if(hasCoverageGap(field)||typeof field==='string'&&/无法读取/.test(field))s.execution.warnings.push(`本批材料限制：${field}`);
    } else if(node==='consolidation') {
      const result=synthesisGroups(s,p);s.groups=result.groups;s.duplicates=result.duplicates;s.consolidation_notes=result.notes;
      s.coverage_notes=array(p.coverage_notes);s.visual_relations=array(p.visual_relations);s.consolidated=true;
      for(const note of s.coverage_notes)if(hasCoverageGap(note))s.execution.warnings.push(`材料覆盖限制：${note}`);
    } else if(node==='outline') {
      if(s.policy.submission_mode==='preserve_and_forward')p.title ||= s.input.title||'巡察材料综合报告';assert(p.title&&Array.isArray(p.sections)&&p.sections.length,'必须提供报告标题与章节');
      const authority=chapterAuthority(s,await requirementDocuments(s,this.workspace));const required=authority.sections;const known=new Set(canonicalIssues(s).map(x=>x.id));
      if(authority.locked&&!sameChapters(p.sections,required))return {status:'needs_alignment',code:'CHAPTER_CONTRACT_CONFLICT',node,id,next_action:'edit_existing_outline_only',required_sections:required,commit:path,dispatch:false,preserved:'all completed stages and facts'};
      p.sections=normalizeSections(p.sections,authority,s.input.prompt);
      for(const sec of p.sections){if(s.policy.submission_mode==='preserve_and_forward'){sec.instructions ||= s.requirements.sections.find(x=>x.heading===sec.heading)?.instructions||s.input.prompt;sec.target_words=Number(sec.target_words)>0?Number(sec.target_words):Math.ceil(s.requirements.target_words/p.sections.length);}sec.issue_ids=array(sec.issue_ids).filter(x=>known.has(x)||s.issues.some(i=>i.id===x));assert(sec.instructions&&Number(sec.target_words)>0,'缺少章节指令或篇幅');}
      const before=s.requirements.sections;if(!sameChapters(before,p.sections)){
        assert(!s.delivery&&!s.execution.tasks.some(x=>x.node==='writing'),'已开始写作，保留已有正文；章节变更须局部处理，禁止重跑已完成步骤');
        s.requirements.sections=p.sections.map(({id,heading,instructions})=>({id,heading,instructions}));requirementsEvent(s,before,s.requirements.sections,'采用已有大纲纠正模型拟定或占位章节，不重做规划与材料',authority);
      }s.requirements.section_contract={origin:authority.origin,locked:authority.locked,source_ids:authority.source_ids};
      const mapped=new Set(p.sections.flatMap(x=>x.issue_ids));if(s.policy.workflow!=='parallel_synthesis')assert([...known].every(x=>mapped.has(x)),'原子问题未映射到任何章节');
      if(s.policy.submission_mode==='preserve_and_forward'){const total=p.sections.reduce((n,x)=>n+Number(x.target_words),0);if(total<s.requirements.target_words)for(const sec of p.sections)sec.target_words=Math.ceil(sec.target_words*s.requirements.target_words/total);}
      assert(p.sections.reduce((n,x)=>n+Number(x.target_words),0)>=s.requirements.target_words,'章节预算不能缩减目标篇幅');if(s.policy.workflow==='parallel_synthesis')buildWritingUnits({sections:p.sections.map(sec=>({...sec,issue_ids:[],writing_units:sec.writing_units?.map(unit=>({...unit,issue_ids:[]}))}))},false,s.policy.submission_mode==='preserve_and_forward');s.outline=p;if(s.policy.workflow!=='parallel_synthesis')s.writing_units=buildWritingUnits(p);
    } else if(node==='web_research') {
      assert(Array.isArray(p.evidence),'必须返回公共证据');for(const e of p.evidence){assert(/^https?:\/\//.test(e.url)&&e.text&&e.title,'公共证据无效');}s.public_evidence=p.evidence;
    } else {
      assert(typeof p.markdown==='string','缺少 markdown');const section=s.writing_units.find(x=>x.id===id);
      // SRC-00N source markers map deterministically to numeric citations (source N in input order).
      p.markdown=p.markdown.replace(/\bSRC-0*(\d+)\b/g,(_,n)=>`[${Number(n)}]`);
      if(s.policy.submission_mode==='preserve_and_forward'){const first=p.markdown.trim().split('\n')[0];if(first.replace(/^#+\s*/,'').trim()===section.expected_heading.replace(/^#+\s*/,''))p.markdown=p.markdown.trim().replace(first,section.expected_heading);}
      assert(p.markdown.trim().startsWith(section.expected_heading),'章节题目不匹配');
      const errors=checkMarkdown(p.markdown,s);assert(!errors.length,errors.join('；'));
      const minimum=Math.floor(section.target_words*(s.requirements.minimum_words/s.requirements.target_words));
      if(s.policy.submission_mode==='preserve_and_forward'&&wordCount(p.markdown)<minimum){section.quality_notes=['篇幅未达到本章要求'];s.execution.warnings.push(`${section.heading}正文篇幅不足：保留已有稿继续组装，不重派写作；须披露缺口`);}else assert(wordCount(p.markdown)>=Math.floor(section.target_words*(s.requirements.minimum_words/s.requirements.target_words)), '章节篇幅不足；只局部增补现有草稿，不重新派发写作，仍不足则保留并标记 partial');
      // Store body once in an immutable part; state contains only its pointer and count.
      const part=`commits/writing-${id}.md`;await writeFile(join(this.workspace,part),p.markdown.trim()+'\n','utf8');
      section.part=part;section.words=wordCount(p.markdown);section.sha256=hash(p.markdown.trim()+'\n');
    }
    const synthesis=(node==='consolidation'||node==='outline')&&s.policy.workflow==='parallel_synthesis'?prepareSynthesis(s):null;
    t.status='completed';t.finished_at=new Date().toISOString();await this.save();let cleanup_warning;try{const manifest=await json(path).catch(()=>({}));for(const file of manifest.parts||[]){await rm(join(this.workspace,'commits',file),{force:true});await rm(join(this.workspace,'commits',file.replace(/^(local|web)-research-/,'$1_research-')),{force:true});}await rm(path,{force:true});}catch(e){cleanup_warning='提交已完成，仅临时提交文件清理失败：'+e.message;}return {status:'committed',node,id,overdue,next_action:synthesis?.next_action||'continue',...synthesis?{synthesis}:{},...node==='local_research'?{records:s.material_batches.find(x=>x.id===id).normalization.record_count,normalization_notices:s.material_batches.find(x=>x.id===id).normalization.notice_count}:{},...cleanup_warning?{cleanup_warning}:{}};
  }
  async skip(node,id,reason){
    if(node==='local_research'&&!this.state.consolidated){const task=this.task(node,id);if(task&&['running','failed','expired'].includes(task.status)){try{return await this.salvage(node,id);}catch{await this.load();}}}
    assert(NODES.includes(node)&&/^[a-z0-9-]+$/.test(id),'非法节点或 segment');const s=this.state; const t=this.task(node,id);if(t?.status==='completed')return {status:'already_completed',next_action:'continue',dispatch:false};
    if(t){t.status='skipped';t.reason=reason;}else s.execution.tasks.push({node,id,status:'skipped',attempt:0,reason});
    s.execution.warnings.push(`${node}/${id}：${reason}`);
    if(node==='writing'){
      const sec=s.writing_units.find(x=>x.id===id);const p=await readWritingPayload(this.commitPath(node,id)).catch(()=>null);
      if(p?.markdown&&!checkMarkdown(p.markdown,s).length&&p.markdown.trim().startsWith(sec.expected_heading)){
        sec.part=`commits/writing-${id}.md`;await writeFile(join(this.workspace,sec.part),p.markdown.trim()+'\n','utf8');sec.words=wordCount(p.markdown);sec.sha256=hash(p.markdown.trim()+'\n');
      }
    }
    if(node==='planning'){
      const authority=chapterAuthority(s,await requirementDocuments(s,this.workspace));const headings=authority.sections||[{heading:'一、总体情况',instructions:'围绕用户原话介绍材料反映的总体情况'},{heading:'二、主要问题',instructions:'逐项保留事实、单位、数据、冲突及来源'},{heading:'三、整改建议',instructions:'建议与事实分开，不编造责任人、期限或整改状态'}];
      const target=Number(s.input.target_words||25000);s.requirements={must_cover:[s.input.prompt],prohibited:['不得补造事实'],target_words:target,minimum_words:Number(s.input.minimum_words||Math.min(target,20000)),sections:headings.map((x,i)=>({...typeof x==='string'?{heading:x,instructions:s.input.prompt}:x,id:`section-${String(i+1).padStart(2,'0')}`}))};
    }
    if(node==='consolidation'){s.groups=s.issues.map(x=>({kind:'individual',title:x.title,reason:'归并失败，保守逐项保留',issue_ids:[x.id]}));s.duplicates=[];s.consolidated=true;}
    if(node==='outline'){
      const authority=chapterAuthority(s,await requirementDocuments(s,this.workspace));const r=s.requirements;r.sections=normalizeSections(r.sections,authority,s.input.prompt);const canonical=canonicalIssues(s);s.outline={emergency:true,title:s.input.title||'巡察材料综合报告',sections:r.sections.map((x,i)=>({...x,target_words:Math.ceil(r.target_words/r.sections.length),issue_ids:canonical.filter((_,j)=>j%r.sections.length===i).map(x=>x.id)}))};
      // Round-robin only retains facts; never claim this emergency outline is semantically verified.
      s.writing_units=buildWritingUnits(s.outline,true);s.execution.warnings.push('应急大纲按顺序分配事实，需人工核对章节归属');
    }
    if(s.policy.workflow==='parallel_synthesis'&&s.consolidated&&s.outline)prepareSynthesis(s);await this.save();return {status:'skipped',next_action:'continue',reason};
  }
}

export function canonicalIssues(s){const excluded=new Set((s.duplicates||[]).map(d=>d.duplicate_id));return s.issues.filter(x=>!excluded.has(x.id));}
export function buildWritingUnits(outline,emergency=false,flexible=false){
  return outline.sections.flatMap(sec=>{
    assert(flexible||emergency||Number(sec.target_words)<=6000||sec.writing_units?.length,'长章必须按自然子节拆分，不得单次输出截断');
    if(!sec.writing_units?.length)return [{...sec,expected_heading:`## ${sec.heading}`,parent_id:sec.id}];
    if(flexible){for(const unit of sec.writing_units){unit.instructions ||= sec.instructions;unit.target_words=Number(unit.target_words)>0?Number(unit.target_words):Math.ceil(sec.target_words/sec.writing_units.length);unit.issue_ids=array(unit.issue_ids).filter(id=>sec.issue_ids.includes(id));}const total=sec.writing_units.reduce((n,u)=>n+Number(u.target_words),0);if(total<sec.target_words)for(const unit of sec.writing_units)unit.target_words=Math.ceil(unit.target_words*sec.target_words/total);const covered=new Set(sec.writing_units.flatMap(u=>u.issue_ids));sec.writing_units[0].issue_ids.push(...sec.issue_ids.filter(id=>!covered.has(id)));}
    assert(sec.writing_units.reduce((n,x)=>n+Number(x.target_words),0)>=sec.target_words,'自然子节预算不足');
    const mapped=new Set(sec.writing_units.flatMap(x=>x.issue_ids||[]));assert(sec.issue_ids.every(x=>mapped.has(x)),'自然子节漏掉本章事实');
    return sec.writing_units.map((unit,i)=>{assert(unit.heading&&unit.instructions&&Number(unit.target_words)>0&&(flexible||emergency||Number(unit.target_words)<=6000)&&Array.isArray(unit.issue_ids)&&unit.issue_ids.every(x=>sec.issue_ids.includes(x)),'自然子节契约无效，单批目标不得超过6000字');
      return {...unit,id:`${sec.id}-part-${String(i+1).padStart(2,'0')}`,parent_id:sec.id,parent_heading:sec.heading,expected_heading:`### ${unit.heading}`,visual_plan:sec.visual_plan||[]};});
  });
}
export function buildWritingBatches(units,parallelism=5){
  const count=Math.min(parallelism,Math.ceil(units.length/5));
  const batches=Array.from({length:count},(_,i)=>({id:`writer-batch-${String(i+1).padStart(2,'0')}`,unit_ids:[],target_words:0}));
  // Balance estimated output, while keeping each unit intact and restoring report order within a batch.
  for(const unit of [...units].sort((a,b)=>b.target_words-a.target_words)){
    const batch=[...batches].sort((a,b)=>a.target_words-b.target_words||a.unit_ids.length-b.unit_ids.length)[0];
    batch.unit_ids.push(unit.id);batch.target_words+=Number(unit.target_words);
  }
  for(const batch of batches)batch.unit_ids.sort((a,b)=>units.findIndex(u=>u.id===a)-units.findIndex(u=>u.id===b));
  return batches;
}
export function statistics(s,subset=canonicalIssues(s)){
  const excluded=new Set((s.duplicates||[]).map(d=>d.duplicate_id));subset=subset.filter(x=>!excluded.has(x.id)&&(!x.record_type||x.record_type==='issue'));
  const group=(key,missing)=>Object.entries(subset.reduce((map,x)=>{const value=x[key]||missing;map[value]=(map[value]||0)+1;return map;},{})).map(([label,count])=>({label,count}));
  const issueIds=new Set(subset.map(x=>x.id));return {atomic_issue_count:subset.length,common_group_count:s.groups.filter(x=>x.kind==='common'&&x.issue_ids.some(id=>issueIds.has(id))).length,individual_group_count:s.groups.filter(x=>x.kind==='individual'&&x.issue_ids.some(id=>issueIds.has(id))).length,
    by_category:group('classification','材料未分类'),by_unit:group('unit','材料未说明单位'),by_rectification_status:group('rectification_status','材料未说明'),
    typical_count:subset.filter(x=>x.typical===true||s.groups.some(g=>(g.typical_ids||[]).includes(x.id))).length,notes:['典型为附加标签，不与共性、个性相加','仅统计已成功提取并保留的问题；材料未说明不等于未整改']};
}
export function checkMarkdown(text,s){
  // Errors must name the offending tokens and the fix so one repair pass suffices.
  const errors=[];
  if(internalPattern.test(text)){const hits=[...new Set(text.match(internalPattern))].slice(0,5);errors.push(`含内部标签或 HTML 注释：${hits.join('、')}；删除 ISSUE/COMMON/TYP 等内部编号、工作区路径与隐藏注释`);}
  internalPattern.lastIndex=0;
  const marker=text.match(/<\/?cite>|__CH\d+__|__ABSTRACT__|file:\/\/\/|\/(?:Users|home)\/|\bSRC-\d+\b/);
  if(marker)errors.push(`含内部引用、路径或占位符：${marker[0]}；正文引用只写 [N] 数字标记（来源标记 SRC-001 由脚本自动转为 [1]，其余内部写法禁止）`);
  const allowed=new Set(s.sources.filter(x=>x.status==='ready').map((_,i)=>i+1));
  const unknown=[...new Set([...text.matchAll(/\[(\d+)\]/g)].map(m=>Number(m[1])).filter(n=>!allowed.has(n)))];
  if(unknown.length)errors.push(`未知引用[${unknown.join(']、[')}]；可用编号为 ${[...allowed].join('、')}（与 citations 的 source 顺序一致）`);
  if(/^## 参考文献/m.test(text))errors.push('分章不能重复参考文献（参考文献由 assemble 统一追加）');return [...new Set(errors)];
}

export async function assemble(runtime){
  const s=runtime.state;assert(s.outline,'缺少大纲');assert(!s.execution.tasks.some(t=>t.status==='running'),'仍有活动任务，等待当前任务完成；真实失败才skip，禁止重派后组装');
  const ready=s.sources.filter(x=>x.status==='ready');const nums=new Map(ready.map((x,i)=>[x.source_id,i+1]));let body=`# ${s.outline.title}\n\n`;
  for(const parent of s.outline.sections){
    const units=s.writing_units.filter(u=>u.parent_id===parent.id);if(parent.writing_units?.length)body+=`## ${parent.heading}\n\n`;
    for(const sec of units){
    if(sec.part){const part=await readFile(join(runtime.workspace,sec.part),'utf8');assert(hash(part)===sec.sha256,'章节文件被改动，不能悄悄发布');body+=part+'\n';continue;}
    body+=`${sec.expected_heading}\n\n`;
    const issues=s.issues.filter(x=>sec.issue_ids.includes(x.id));
    body+='本节保留已取得的材料事实；完整分析尚待补充。\n\n';
    for(const x of issues)body+=`${sec.expected_heading.startsWith('###')?'####':'###'} ${x.title}\n\n${x.facts} ${x.source_ids.map(id=>`[${nums.get(id)}]`).join('')}\n\n`;
    s.execution.warnings.push(`${sec.heading}写作失败，已采用证据摘录降级；不能视为完整成稿`);
    }
  }
  const stats=statistics(s);let visual='## 可视化数据与图表素材\n\n本节供后续可视化报告使用。统计范围是本次成功提取并归并的问题记录；同一问题只计一次，典型性为附加标记。材料未说明的整改状态不解释为未整改。\n\n';
  for(const [key,title] of [['by_category','问题类型分布'],['by_unit','涉及单位问题分布'],['by_rectification_status','材料记载的整改状态']]){
    const rows=stats[key];if(!rows.length)continue;visual+=`### ${title}\n\n| 维度 | 问题数（项） | 来源 |\n|---|---:|---|\n`;
    const field={by_category:'classification',by_unit:'unit',by_rectification_status:'rectification_status'}[key];
    for(const row of rows){const ids=new Set(canonicalIssues(s).filter(x=>(!x.record_type||x.record_type==='issue')&&(x[field]||{by_category:'材料未分类',by_unit:'材料未说明单位',by_rectification_status:'材料未说明'}[key])===row.label).flatMap(x=>x.source_ids));visual+=`| ${row.label.replace(/\|/g,'／')} | ${row.count} | ${[...ids].map(id=>`[${nums.get(id)}]`).join(' ')} |\n`;}
    visual+=`\n图表建议：${rows.length>=3?'采用横向条形图比较分布':'维度较少，保留原表，不补造维度'}；放在相关问题分析之后。单位为项，分类统计口径见上文。\n\n`;
  }
  const qfacts=canonicalIssues(s).flatMap(x=>(x.quantitative_facts||[]).filter(q=>q.chart_eligible!==false).map(q=>({...q,unit_name:x.unit,source_ids:x.source_ids})));
  if(qfacts.length){visual+='### 材料原值与比较条件\n\n| 对象 | 指标 | 原值 | 单位 | 期间／口径 | 来源 |\n|---|---|---|---|---|---|\n';
    const cell=x=>String(x??'材料未说明').replace(/\|/g,'／').replace(/\n/g,' ');
    for(const q of qfacts)visual+=`| ${cell(q.unit_name)} | ${cell(q.metric)} | ${cell(q.value)} | ${cell(q.unit)} | ${cell(q.period||q.scope)} | ${q.source_ids.map(id=>`[${nums.get(id)}]`).join(' ')} |\n`;
    visual+='\n仅对指标、单位、期间和对象范围均一致的原值制作比较图；本表不自动合计金额、不推算占比、不换算材料未提供的数据。\n\n';}
  visual+='### 非数值视觉素材\n\n可根据正文中证据充分的流程、已明确的时间节点、问题与建议的对应关系，制作流程图、时间线和问题—整改关系图。未说明日期、责任主体和完成时限的节点应留空或省略。共性问题与典型问题存在包含关系，不宜画成互斥饼图。\n\n';
  const mainWords=wordCount(body);body+=visual;
  body+='## 参考文献\n\n'+ready.map((x,i)=>`[${i+1}] ${x.title}`).join('\n')+'\n';
  const warnings=[...new Set(s.execution.warnings)];const status=mainWords>=s.requirements.minimum_words&&!warnings.length?'complete':'partial';
  if(warnings.length||mainWords<s.requirements.minimum_words){body+='\n## 材料与交付边界\n\n';if(mainWords<s.requirements.minimum_words)body+=`当前正文约 ${mainWords} 字，未达到本次最低 ${s.requirements.minimum_words} 字要求，不能视为满足篇幅验收的完整报告。\n\n`;
    body+=warnings.map(w=>w.replace(/(?:[A-Za-z]:[\\/]|\/(?:Users|home|private|var|tmp)\/)[^\s；：]+/g,'[本地路径已隐藏]').replace(/(?:planning|local_research|consolidation|outline|writing|web_research)\/[a-z0-9-]+：/g,'处理限制：').replace(/\bSRC-\d+\b/g,'[来源记录]').replace(/\b(?:ISSUE|COMMON|TYP|CONFLICT|IND)-\d+\b/g,'[问题记录]')).join('\n\n')+'\n';}
  await writeFile(join(runtime.workspace,'50-final-report.md'),body,'utf8');
  s.delivery={status,markdown:'50-final-report.md',main_words:mainWords,minimum_words:s.requirements.minimum_words,sha256:hash(body),statistics:stats,warnings,generated_at:new Date().toISOString(),content_review_agent:false};
  await runtime.save();return s.delivery;
}

async function runMain(args){
  const [command,workspace,...rest]=args;assert(command&&workspace,'用法：runtime.mjs <init|start|context|commit|fail|skip|expire|assemble|status|validate> <workspace> [参数]');
  if(command==='init')return init(resolve(workspace),await json(resolve(rest[0])));
  const r=new Runtime(workspace);await r.load();
  if(command==='start-wave'||command==='commit-wave'){const [node,list]=rest;const ids=(list||'').split(',');assert(ids.length&&ids.length<=(r.state.policy.parallelism||5)&&new Set(ids).size===ids.length,'波次任务数无效');const results=[];for(const id of ids){try{results.push(await r[command==='start-wave'?'start':'commit'](node,id));}catch(e){await r.load();results.push({node,id,status:'error',error:e.message,next_action:command==='commit-wave'?'inspect_current_submission':'continue_existing_state',dispatch:false});}}return {results};}
  if(command==='start-writing-batches')return r.startWritingBatches();
  if(command==='commit-writing-batch')return r.commitWritingBatch(rest[0]);
  if(command==='start-synthesis'){const results=[];for(const node of ['consolidation','outline']){try{results.push(await r.start(node,'main'));}catch(e){await r.load();results.push({node,status:'error',error:e.message});}}return {results};}
  if(command==='reconcile-requirements')return r.reconcileRequirements(rest[0]?await json(resolve(rest[0])):{});
  if(command==='prepare-writing'){const result=prepareSynthesis(r.state);await r.save();return result;}
  if(command==='cancel')return r.cancel(...rest);if(command==='salvage')return r.salvage(...rest);
  if(command==='start')return r.start(...rest);if(command==='context')return r.context(...rest);if(command==='commit')return r.commit(...rest);
  if(command==='fail')return r.fail(...rest);if(command==='skip')return r.skip(...rest);if(command==='expire')return r.expire();if(command==='assemble')return assemble(r);
  if(command==='evidence'){const ids=new Set((rest[0]||'').split(','));assert(ids.size<=20,'单次最多读取20项完整事实');return {issues:r.state.issues.filter(x=>ids.has(x.id))};}
  if(command==='inspect-submission'){
    const [node,id]=rest;const path=r.commitPath(node,id);try{const payload=await(node==='writing'?readWritingPayload(path):readPayload(path));return {node,id,path,status:'readable',keys:object(payload)?Object.keys(payload):[],gaps:payload?.submission_gaps||[],notices:payload?.submission_notices||[],next_action:'commit_existing_file',dispatch:false};}catch(e){return {node,id,path,status:'unreadable',error:e.message,next_action:'retain_existing_files_and_skip_if_unrecoverable',dispatch:false};}
  }
  if(command==='status')return {requirements_revision:r.state.requirements_revision||0,requirements_contract:r.state.requirements?.section_contract||{origin:'legacy_model_proposal',locked:!!r.state.input.sections?.length},chapter_requirements:r.state.requirements?.sections.map(({id,heading})=>({id,heading})),runtime_version:r.state.runtime_version||'legacy-unpinned',policy:r.state.policy,tasks:r.state.execution.tasks,materials:r.state.material_batches.map(b=>({id:b.id,chars:b.chars,source_count:new Set(batchMembers(b).map(x=>x.source_id)).size,members:batchMembers(b).map(({source_id,part,chars})=>({source_id,part,chars}))})),issues:r.state.issues.length,writing_batches:r.state.writing_batches,sections:r.state.writing_units?.map(({id,heading,parent_id,target_words,words})=>({id,heading,parent_id,target_words,words})),delivery:r.state.delivery};
  if(command==='validate'){
    const d=r.state.delivery;assert(d,'报告尚未组装');const text=await readFile(join(r.workspace,d.markdown),'utf8');assert(hash(text)===d.sha256,'最终 Markdown 与状态不一致');
    assert(/^# /m.test(text)&&/^## 参考文献/m.test(text),'缺少标题或参考文献');assert(!/<\/?cite>|<!--|__CH\d|\bSRC-\d+\b/.test(text),'含内部产物标记');
    for(const section of r.state.outline.sections)assert(text.includes(`## ${section.heading}\n`),'缺少规定章节');return {status:d.status,main_words:d.main_words,minimum_words:d.minimum_words,structurally_valid:true,content_review_agent:false};
  }throw new Error('未知命令');
}
// Freeze each new run's implementation and serialize cross-process read/modify/write.
export async function main(args=process.argv.slice(2)){
  const [command,workspace]=args;assert(command&&workspace,'缺少命令或运行目录');
  const dir=resolve(workspace);const frozen=join(dir,'00-runtime.mjs');
  if(!['init','upgrade-run'].includes(command)&&fileURLToPath(import.meta.url)!==frozen){
    const exists=await readFile(frozen).then(()=>true).catch(e=>{if(e.code==='ENOENT')return false;throw e;});
    if(exists&&(await realpath(fileURLToPath(import.meta.url)))!==(await realpath(frozen)))return (await import(pathToFileURL(frozen).href)).main(args);
  }
  const mutates=new Set(['init','start','start-wave','commit','commit-wave','fail','skip','expire','assemble','salvage','cancel','upgrade-run','start-synthesis','prepare-writing','reconcile-requirements','start-writing-batches','commit-writing-batch']);
  if(!mutates.has(command))return runMain(args);
  await mkdir(dir,{recursive:true});const lockPath=join(dir,'.runtime.lock');let lock;const until=Date.now()+2500;
  while(!lock){try{lock=await open(lockPath,'wx');await lock.writeFile(JSON.stringify({pid:process.pid,command,started_at:new Date().toISOString()}));}
    catch(e){if(e.code!=='EEXIST')throw e;assert(Date.now()<until,'状态写入忙或遗留锁；停止并行修改，不重跑研究。确认无运行进程后处理 .runtime.lock');await new Promise(r=>setTimeout(r,25));}}
  try{
    if(command==='upgrade-run'){
      const state=await json(join(dir,'01-run-state.json'));const source=await readFile(fileURLToPath(import.meta.url),'utf8');const previous=await readFile(frozen,'utf8').catch(()=>null);
      const version=hash(source);if(previous&&hash(previous)!==version)await writeFile(join(dir,`00-runtime-before-${hash(previous).slice(0,12)}.mjs`),previous,'utf8');
      const temp=join(dir,`00-runtime-${randomUUID()}.tmp`);await writeFile(temp,source,'utf8');await rename(temp,frozen);
      state.runtime_version=version;state.policy.deadline_mode='advisory';state.policy.attempts_per_segment=1;state.execution.runtime_upgrades ||= [];state.execution.runtime_upgrades.push({at:new Date().toISOString(),version});await atomic(join(dir,'01-run-state.json'),state);
      return {status:'upgraded',runtime_version:version,preserved:'source cache, task attempts, deadlines and payloads',next_action:'commit current completed results; do not restart research'};
    }
    return await runMain(args);
  }finally{await lock.close();await rm(lockPath,{force:true});}
}
if(process.argv[1]&&(await realpath(process.argv[1]).catch(()=>null))===(await realpath(fileURLToPath(import.meta.url))))main().then(result=>console.log(JSON.stringify(result,null,2))).catch(e=>{console.error(e.message);process.exitCode=1;});
