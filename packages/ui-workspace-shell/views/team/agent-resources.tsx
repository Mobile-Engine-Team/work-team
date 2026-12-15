import "./agent-resources.css";
import type { Agent, CreateAgentRequest } from "@multica/core/types";
import { teamApi, useTeam, useTeamAction, useTeamQuery } from "./client";
import { Failure } from "./ui";

export type AgentResources = {skills:string[]; dirty:boolean};
export const emptyAgentResources = ():AgentResources => ({skills:[],dirty:false});
export function resourcesForAgent(agent:Agent):AgentResources {
  return {skills:(agent.skills || []).map(skill=>skill.id),dirty:false};
}

export function AgentResourcePicker({value,onChange,disabled=false,agentId}:{
  value:AgentResources;onChange:(value:AgentResources)=>void;disabled?:boolean;agentId?:string;
}) {
  const {workspace} = useTeam();
  const skills = useTeamQuery(["library","skills"],()=>teamApi.listSkills());
  const tools = useTeamQuery(["library","mcp"],()=>teamApi.listWorkspaceMcpServers(workspace.id),!!agentId);
  const bound = useTeamQuery(["agent-mcp",agentId],()=>teamApi.listAgentMcpServers(agentId!),!!agentId);
  const toggle = useTeamAction(({id,enabled}:{id:string;enabled:boolean})=>{
    if (!agentId) throw new Error("请先创建智能体");
    const current = bound.data?.find(tool=>tool.id===id);
    return current
      ? teamApi.setAgentMcpServerEnabled(agentId,id,enabled)
      : teamApi.addAgentMcpServer(agentId,id);
  });
  return <section className="team-agent-resources">
    <h3>资源</h3>
    <Failure error={skills.error || tools.error || bound.error || toggle.error}/>
    <fieldset disabled={disabled || skills.isPending}>
      <legend>团队技能</legend>
      {skills.data?.map(skill=><label className="team-setting-row" key={skill.id} title={skill.description || skill.name}>
        <input type="checkbox" checked={value.skills.includes(skill.id)} onChange={event=>onChange({
          dirty:true,skills:event.target.checked ? [...value.skills,skill.id] : value.skills.filter(id=>id!==skill.id),
        })}/>
        <span>{skill.name}</span>
      </label>)}
      {skills.data?.length===0 && <p>暂无团队技能。</p>}
    </fieldset>
    {agentId && <fieldset disabled={disabled || tools.isPending || bound.isPending || toggle.isPending}>
      <legend>工具与 MCP</legend>
      {tools.data?.map(tool=><label className="team-setting-row" key={tool.id}>
        <input type="checkbox" checked={bound.data?.some(item=>item.id===tool.id && item.enabled===true) ?? false}
          onChange={event=>toggle.mutate({id:tool.id,enabled:event.target.checked})}/>
        <span>{tool.name}</span>
      </label>)}
      {tools.data?.length===0 && <p>暂无团队共享工具。</p>}
    </fieldset>}
  </section>;
}

export function prepareAgentResources(value:AgentResources):Pick<CreateAgentRequest,"skill_ids"> {
  return {skill_ids:[...new Set(value.skills)]};
}
