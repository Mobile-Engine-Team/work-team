import assert from "node:assert/strict";
import { mkdir, writeFile, unlink } from "node:fs/promises";
import { resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { desktopConnection,request,saveResult } from "./system-context.mjs";
import { createDesktopPathContext } from "../../apps/desktop/electron/desktop-path-context.mjs";
const c=await desktopConnection();const id=`mc-regression-${randomBytes(4).toString("hex")}`;
const paths=createDesktopPathContext({systemHomeDir:resolve(c.data,"home"),userDataDir:resolve(c.data,"electron"),dev:true});
const file=resolve(paths.persistent.skillsDir,id,"SKILL.md");await mkdir(resolve(file,".."),{recursive:true});
await writeFile(file,`---\nname: ${id}\ndescription: 接口回归专用，不使用外部工具，仅返回固定测试文本。\n---\n\n只回复 TEST_SKILL_MARKER。\n`);
const current=(await request(`${c.server}/workspace/${c.workspaceId}/runtime-config`,c.headers)).data.runtime;
const original=Object.fromEntries(Object.entries(current.permission.skill).map(([key,action])=>[key,action==="allow"]));
const results=[];
const save=async(enabled)=>request(`${c.server}/workspace/${c.workspaceId}/runtime-config/skills`,c.headers,{method:"PUT",body:JSON.stringify({enabled})});
const apply=async()=>request(`${c.server}/workspace/${c.workspaceId}/runtime-config/skills/apply`,c.headers,{method:"POST",body:"{}"});
try{
 for(const enabled of [true,false]){
  const write=await save({...original,[id]:enabled});assert.equal(write.status,200,JSON.stringify(write.data));
  const applied=await apply();
  const state=(await request(`${c.server}/runtime-config/skills/application`,c.headers)).data;
  const skills=await request(c.engine+"/skill",c.headers);const visible=Array.isArray(skills.data)&&skills.data.some(s=>s.name===id);
  const config=(await request(c.engine+"/config",c.headers)).data;
  const outcome={enabled,applyStatus:applied.status,state:state.state,pending:state.pendingSkillIds,visible,permission:config.permission?.skill?.[id],status:(state.state==="applied"&&visible===enabled)?"PASS":"FAIL"};
  results.push(outcome);console.log(JSON.stringify(outcome));
 }
}finally{
 let restore;try{await save(original);restore=await apply();results.push({restoredOriginalPolicy:restore.status===200,restoreStatus:restore.status});}catch(error){results.push({restoredOriginalPolicy:false,restoreError:error.message});}
 await unlink(file).catch(()=>{});
 await saveResult("skill-policy-toggle.json",{skillId:id,results});
}
