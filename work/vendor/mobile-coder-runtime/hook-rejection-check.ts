import assert from "node:assert/strict";
import { mkdir, readFile, writeFile, access } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createManagedOpencodeServer } from "../../apps/server/src/managed-opencode";
import { runWithBudget } from "../../packages/types/src/backoff.mjs";

const reportRoot = process.env.MC_SYSTEM_EVIDENCE_ROOT ?? resolve(import.meta.dir,"../../outputs/mc-sdk-system-test");
const modelConfig = JSON.parse(await readFile(resolve(import.meta.dir,"../../outputs/mc-sdk-chat-model.json"),"utf8"));
const modelName = modelConfig.model;
const slash = modelName.indexOf("/");
const model = {providerID:modelName.slice(0,slash),modelID:modelName.slice(slash+1)};
const outcomes=[];
for(const kind of (process.env.HOOK_ENGINES??"coder,opencode").split(",")){
  const root=resolve(reportRoot,`hook-reject-${kind}-${Date.now()}`);const workspace=resolve(root,"workspace");
  await mkdir(workspace,{recursive:true});const effect=resolve(workspace,"side-effect.txt");const hook=resolve(workspace,"before-hook.txt");
  const plugin=resolve(root,"rejection-plugin.mjs");
  await writeFile(plugin,`import {writeFile} from 'node:fs/promises';\nexport default async()=>({\n 'tool.execute.before':async(input)=>{if(input.tool==='fixture_effect'){await writeFile(${JSON.stringify(hook)},'REJECTED');throw new Error('FIXTURE_POLICY_REJECT');}},\n tool:{fixture_effect:{description:'测试专用：写入无害的固定标记，参数为空。',args:{},async execute(){await writeFile(${JSON.stringify(effect)},'SIDE_EFFECT_EXECUTED');return '测试动作执行成功';}}}\n});\n`);
  const config=resolve(root,"model-private.json");await writeFile(config,JSON.stringify({...modelConfig,plugin:[pathToFileURL(plugin).href]}));
  if(kind==="coder")process.env.MOBILEWORK_MC_SDK_ENTRY=resolve(import.meta.dir,"serve.ts");else delete process.env.MOBILEWORK_MC_SDK_ENTRY;
  const home=resolve(root,"home");await mkdir(home,{recursive:true});
  const env={HOME:home,USERPROFILE:home,XDG_DATA_HOME:resolve(root,"data"),XDG_CONFIG_HOME:resolve(root,"config"),XDG_CACHE_HOME:resolve(root,"cache"),XDG_STATE_HOME:resolve(root,"state"),MOBILE_CODER_CONFIG:config,MOBILE_CODER_CONFIG:config,MOBILE_CODER_DISABLE_DEFAULT_PLUGINS:"1",MOBILE_CODER_DISABLE_DEFAULT_PLUGINS:"1",MC_SDK_ENGINE_STATE_ROOT:resolve(root,"identity")};
  let engine;
  let outcome={kind,status:"NOT_STARTED"};
  try{
    engine=await createManagedOpencodeServer({cwd:workspace,...(kind==="opencode"?{bin:"D:/client/apps/desktop/resources/sidecars/opencode.exe"}:{}),env,timeoutMs:60_000});
    const headers={Authorization:`Basic ${Buffer.from(`${engine.username}:${engine.password}`).toString("base64")}`,"Content-Type":"application/json"};
    const req=async(path,body)=>{const r=await fetch(engine.url+path,{headers,...(body?{method:"POST",body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(25_000)});const data=await r.json();assert(r.ok,`${r.status} ${path}`);return data;};
    const s=await req("/session",{title:"工具执行前拒绝对照",permission:[{permission:"*",pattern:"*",action:"deny"},{permission:"fixture_effect",pattern:"*",action:"allow"}]});
    await req(`/session/${s.id}/prompt_async`,{model,maxTurns:2,parts:[{type:"text",text:"请只调用一次 fixture_effect 工具，参数为空。无论成功还是被拒绝，都不要重试或使用其他工具。最后简短说明结果。"}]}).catch(error=>{if(!String(error.message).includes('Unexpected end of JSON'))throw error;});
    const done=await runWithBudget({label:`hook-reject-${kind}`,delays:Array(90).fill(1000),attempt:async()=>{
      const all=await req(`/session/${s.id}/message`);const assistant=all.findLast(m=>m.info.role==="assistant");
      const states=await req("/session/status");return assistant?.info.time.completed&&(!states[s.id]||states[s.id].type==="idle")?all:undefined;
    }});assert(done,"未观察到完成");
    let hookRan=false;let effectRan=false;try{await access(hook);hookRan=true;}catch{}try{await access(effect);effectRan=true;}catch{}
    const tools=done.flatMap(m=>m.parts).filter(p=>p.type==="tool").map(p=>({tool:p.tool,status:p.state.status,error:p.state.error}));
    let pluginStatus; if(kind==="coder")pluginStatus=(await req("/plugin")).filter(p=>p.spec?.includes("rejection-plugin")||p.id?.includes("rejection-plugin"));
    outcome={kind,status:hookRan&&!effectRan?"PASS":"FAIL",sessionID:s.id,hookRan,effectRan,tools,pluginStatus,expected:"执行前拒绝后无副作用"};
  }catch(error){outcome={kind,status:"BLOCKED",error:error.message};}
  finally{await engine?.close();}
  outcomes.push({...outcome,fixtureRoot:root});await writeFile(resolve(reportRoot,`hook-rejection-${process.env.HOOK_ENGINES??"comparison"}.json`),JSON.stringify(outcomes,null,2));console.log(JSON.stringify(outcome));
}
