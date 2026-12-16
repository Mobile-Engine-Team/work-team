import "./agent-resources.css";
import type { Agent, CreateAgentRequest } from "@multica/core/types";
import { teamApi, useTeam, useTeamQuery } from "./client";
import { Failure } from "./ui";

export function toolAvailabilityHint(state?:string) {
  switch(state) {
    case "allowed":return "";
    case "project":return " · 按项目授权";
    case "restricted":return " · 暂无权限";
    case "disabled":return " · 已停用";
    default:return " · 未配置";
  }
}

export type AgentResources = {skills:string[]; dirty:boolean; tools?:Record<string,boolean>};
export const emptyAgentResources = ():AgentResources => ({skills:[],dirty:false});
export function resourcesForAgent(agent:Agent):AgentResources {
  return {skills:(agent.skills || []).filter(skill=>skill.enabled!==false).map(skill=>skill.id),dirty:false};
}

export function AgentResourcePicker({value,onChange,disabled=false,agentId}:{
  value:AgentResources;onChange:(value:AgentResources)=>void;disabled?:boolean;agentId?:string;
}) {
  const {workspace} = useTeam();
  const skills = useTeamQuery(["library","skills"],()=>teamApi.listSkills());
  const tools = useTeamQuery(["library","mcp"],()=>teamApi.listWorkspaceMcpServers(workspace.id),!!agentId);
  const bound = useTeamQuery(["agent-mcp",agentId],()=>teamApi.listAgentMcpServers(agentId!),!!agentId);
  const enabled = (id:string) => value.tools?.[id] ?? bound.data?.some(t=>t.id===id && t.enabled) ?? false;
  const count = tools.data?.filter(t=>enabled(t.id)).length ?? 0;
  const toggle = (id:string, next:boolean) => {
    const changes = {...value.tools};
    if (next===bound.data?.some(t=>t.id===id && t.enabled)) delete changes[id];
    else changes[id]=next;
    onChange({...value,tools:changes});
  };
  return <section className="team-agent-resources">
    {agentId && <h3>资源</h3>}
    <Failure error={skills.error || tools.error || bound.error}/>
    <fieldset disabled={disabled || skills.isPending}>
      <legend>专业技能 · 已选 {value.skills.length}</legend>
      {skills.data?.map(skill=><label className="team-setting-row" key={skill.id} title={skill.description || skill.name}>
        <input type="checkbox" checked={value.skills.includes(skill.id)} onChange={event=>onChange({
          ...value,dirty:true,skills:event.target.checked ? [...value.skills,skill.id] : value.skills.filter(id=>id!==skill.id),
        })}/>
        <span>{skill.name}{skill.description && <small>{skill.description}</small>}</span>
      </label>)}
      {skills.data?.length===0 && <p>暂无团队技能。</p>}
    </fieldset>
    {agentId && <fieldset disabled={disabled || tools.isPending || bound.isPending || bound.isError}>
      <legend>工具与 MCP · 已选 {count}/16</legend>
      {tools.data?.filter(tool=>tool.transport==="http").map(tool=><label className="team-setting-row" key={tool.id}>
        <input type="checkbox" disabled={!enabled(tool.id) && (count>=16 || !["allowed","project"].includes(tool.team_availability?.state??""))}
          checked={enabled(tool.id)} onChange={event=>toggle(tool.id,event.target.checked)}/>
        <span>{tool.name}{toolAvailabilityHint(tool.team_availability?.state)}</span>
      </label>)}
      {tools.data?.length===0 && <p>暂无团队共享工具。</p>}
    </fieldset>}
  </section>;
}

export function prepareAgentResources(value:AgentResources):Pick<CreateAgentRequest,"skill_ids"> {
  return {skill_ids:[...new Set(value.skills)]};
}

// Apply only deliberate changes, not the whole stale list. Disable before
// enabling so replacing a tool also works at the 16-connection limit.
export async function saveToolChanges(agentId:string, value:AgentResources) {
  const edits = Object.entries(value.tools??{});
  if (!edits.length) return;
  const current = await teamApi.listAgentMcpServers(agentId);
  for (const [id,enabled] of edits.sort((a,b)=>Number(a[1])-Number(b[1]))) {
    const bound = current.find(tool=>tool.id===id);
    if (bound && bound.enabled!==enabled) await teamApi.setAgentMcpServerEnabled(agentId,id,enabled);
    if (!bound && enabled) await teamApi.addAgentMcpServer(agentId,id);
  }
}
