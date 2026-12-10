import "./agent-resources.css";
import {useQuery} from "@tanstack/react-query";
import {z} from "zod";
import type {Agent,CreateAgentRequest} from "@multica/core/types";
import {teamApi,useTeam} from "./client";
import {Failure} from "./ui";

const Catalog=z.object({skills:z.array(z.object({id:z.string(),name:z.string(),description:z.string()})),tools:z.array(z.object({id:z.string(),name:z.string(),server:z.record(z.string(),z.unknown())}))});
type DesktopBridge={__WORK_RESOURCES__?:{prepare:()=>Promise<unknown>};__WORK_RESOURCES_DESKTOP__?:{invokeDesktop:(action:string,...args:unknown[])=>Promise<unknown>}};
const desktop=()=>window as Window&DesktopBridge;
export type AgentResources={skills:string[];tools:Record<string,unknown>;dirty:boolean};
export const emptyAgentResources=():AgentResources=>({skills:[],tools:{},dirty:false});
export function resourcesForAgent(agent:Agent):AgentResources{
 const config=agent.mcp_config;
 const tools=config&&typeof config==="object"&&"mcpServers" in config&&config.mcpServers&&typeof config.mcpServers==="object"?config.mcpServers as Record<string,unknown>:{};
 return{skills:(agent.skills||[]).map(s=>"workspace:"+s.id),tools,dirty:false};
}
async function nativeCatalog(){
 const d=desktop();if(!d.__WORK_RESOURCES_DESKTOP__)return {skills:[],tools:[]};
 await d.__WORK_RESOURCES__?.prepare();
 return Catalog.parse(await d.__WORK_RESOURCES_DESKTOP__.invokeDesktop("agentResourceCatalog"));
}
function mcpServer(server:Record<string,unknown>):Record<string,unknown>{
 if(server.type==="remote")return{type:server.transport==="sse"?"sse":"http",url:server.url,...(server.headers?{headers:server.headers}:{})};
 const command=Array.isArray(server.command)?server.command:[];
 if(!command.length||typeof command[0]!=="string")throw Error("工具未配置有效的启动命令，请先在资源中配置");
 return{command:command[0],args:command.slice(1),...(server.environment?{env:server.environment}:{})};
}
/** Select installed resources in both creation and editing; model selection reuses ModelPicker. */
export function AgentResourcePicker({value,onChange,disabled=false}:{value:AgentResources;onChange:(v:AgentResources)=>void;disabled?:boolean}){
 const{workspace,user}=useTeam();
 const query=useQuery({queryKey:["team",workspace.id,"agent-resource-catalog",user.id],queryFn:async()=>({native:await nativeCatalog(),shared:await teamApi.listSkills()}),staleTime:0});
 const options=[...(query.data?.shared||[]).map(s=>({id:"workspace:"+s.id,name:s.name,description:s.description})),...(query.data?.native.skills||[]).filter(s=>!query.data?.shared.some(t=>t.name===s.name)).map(s=>({...s,id:"local:"+s.id}))];
 const tools=query.data?.native.tools||[];
 const selected=new Set(value.skills);
 return <section className="team-agent-resources"><h3>资源</h3><p>模型沿用上方模型选择；技能和工具来自资源库。工具会使用已配置的连接信息。</p>
  <Failure error={query.error} retry={()=>void query.refetch()}/>
  {query.isPending?<p role="status">正在读取资源…</p>:<>
   <fieldset disabled={disabled}><legend>技能</legend>{options.map(s=><label className="team-setting-row" key={s.id} title={s.description||s.name}><input type="checkbox" aria-label={`技能：${s.name}`} checked={selected.has(s.id)} onChange={e=>onChange({...value,dirty:true,skills:e.target.checked?[...value.skills,s.id]:value.skills.filter(id=>id!==s.id)})}/><span>{s.name}</span></label>)}{!options.length&&<p>暂无已安装技能，请先在资源中导入或安装。</p>}</fieldset>
   <fieldset disabled={disabled}><legend>工具</legend>{[...new Set([...tools.map(t=>t.id),...Object.keys(value.tools)])].map(id=>{const tool=tools.find(t=>t.id===id);return <label className="team-setting-row" key={id}><input type="checkbox" aria-label={`工具：${tool?.name||id}`} checked={id in value.tools} onChange={e=>{const next={...value.tools};if(e.target.checked&&tool)next[id]=mcpServer(tool.server);else delete next[id];onChange({...value,dirty:true,tools:next});}}/><span>{tool?.name||id}</span></label>})}{!tools.length&&!Object.keys(value.tools).length&&<p>暂无已配置工具，请先在资源中添加并配置。</p>}</fieldset>
  </>}
 </section>;
}
export async function prepareAgentResources(value:AgentResources):Promise<Pick<CreateAgentRequest,"skill_ids">&{mcp_config:{mcpServers:Record<string,unknown>}}>{
 const ids=value.skills.filter(id=>id.startsWith("workspace:")).map(id=>id.slice(10));
 for(const key of value.skills.filter(id=>id.startsWith("local:"))){
  const bridge=desktop().__WORK_RESOURCES_DESKTOP__;if(!bridge)throw Error("请在桌面端选择本机技能");
  const result=z.object({ok:z.boolean(),filename:z.string().optional(),zipBase64:z.string().optional(),error:z.string().optional()}).parse(await bridge.invokeDesktop("exportSkillZipPackage","agent-resources",key.slice(6)));
  if(!result.ok||!result.zipBase64)throw Error(result.error||"技能导出失败");
  const bytes=Uint8Array.from(atob(result.zipBase64),c=>c.charCodeAt(0));
  const imported=await teamApi.importSkillArchive(new File([bytes],result.filename||"skill.zip",{type:"application/zip"}),"rename");ids.push(imported.id);
 }
 return{skill_ids:[...new Set(ids)],mcp_config:{mcpServers:value.tools}};
}
