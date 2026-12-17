import {BrowserCatalog} from "./browser-catalog";
import { TeamProviders } from "./team-providers";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Building2, Check, Cloud, Globe2, Lock, Plug, Search, ShieldCheck, Sparkles, Upload, Plus, Users, Zap } from "lucide-react";
import type { User, Workspace } from "@multica/core/types";
import { teamApi, useTeamAction } from "../team/client";
import { Failure } from "../team/ui";
import { LibrarySkillsPage } from "./pages/skills";
import { LibraryToolsPage } from "./pages/tools";
import { resolveLibrarySection } from "./sections";
import { TeamToolAccess } from "./team-tool-access";
import "./library.css";

const scopes = [
  ["market", "平台预置市场", "官方与企业精选技能及工具模板 · 可添加到能力库", Globe2],
  ["team", "当前团队能力库", "团队共享 · 管理员配置共享账号与可用成员", Building2],
  ["personal", "个人能力库", "在「个人办公」中使用 · 与团队空间互不混用", Lock],
] as const;

const mcpAvailability = {
  allowed: "本人符合调用范围",
  restricted: "本人不在调用范围",
  project: "按项目校验调用权限",
  unconfigured: "待配置可调用工具",
  disabled: "已停用",
} as const;

export function LibraryPage({ workspace, user }: { workspace?: Workspace; user: User }) {
  const [params,setParams] = useSearchParams();
  const navigate = useNavigate();
  const browserOnly=!("__WORK_RESOURCES__" in window);
  const [native,setNative]=useState(false);
  const [authorize,setAuthorize]=useState(false);
  const current = params.get("scope");
  const scope = current==="market" ? "market" : current==="personal" || !workspace ? "personal" : "team";
  const requested = resolveLibrarySection(params.get("section"));
  const section = requested==="providers" && scope!=="team" ? "tools" : requested;
  const teams = useQuery({queryKey:["team","workspaces"],queryFn:()=>teamApi.listWorkspaces()});
  const [newTool,setNewTool] = useState(false);
  const [editTool,setEditTool] = useState<string>();
  const [toolName,setToolName] = useState("");
  const [toolURL,setToolURL] = useState("");
  const [serviceToken,setServiceToken] = useState("");
  const [readOnlyTools,setReadOnlyTools] = useState("");
  const [writeTools,setWriteTools] = useState<{name:string; destinationField:string; bodyField:string}[]>([]);
  const [serviceAccount,setServiceAccount] = useState("");
  const [search,setSearch] = useState("");
  const members = useQuery({queryKey:["team",workspace?.id,"members"],queryFn:()=>teamApi.listMembers(workspace!.id),enabled:!!workspace});
  const self = members.data?.find(member=>member.user_id===user.id);
  const canManage = self?.role==="owner" || self?.role==="admin";
  const skills = useQuery({queryKey:["team",workspace?.id,"library","skills"],queryFn:()=>teamApi.listSkills(),enabled:!!workspace});
  const agents = useQuery({queryKey:["team",workspace?.id,"agents"],queryFn:()=>teamApi.listAgents({workspace_id:workspace!.id}),enabled:scope==="team" && section==="skills"});
  const agentsBySkill = new Map<string, {id:string; name:string}[]>();
  for (const agent of agents.data || []) {
    if (agent.archived_at) continue;
    for (const skill of agent.skills || []) {
      if (skill.enabled===false) continue;
      const mounts = agentsBySkill.get(skill.id) ?? [];
      mounts.push({id:agent.id,name:agent.name});
      agentsBySkill.set(skill.id,mounts);
    }
  }
  const tools = useQuery({queryKey:["team",workspace?.id,"library","mcp"],queryFn:()=>workspace ? teamApi.listWorkspaceMcpServers(workspace.id) : Promise.resolve([]),enabled:scope==="team"});
  const needle = search.trim().toLowerCase();
  const visibleTools = tools.data?.filter(tool=>tool.name.toLowerCase().includes(needle));
  const visibleSkills = skills.data?.filter(skill=>[skill.name,skill.description].some(text=>text?.toLowerCase().includes(needle)));
  const importSkill = useTeamAction((file:File)=>teamApi.importSkillArchive(file,"fail",workspace!.slug));
  const installMarketSkill = useTeamAction(async (load: () => Promise<File>) =>
    teamApi.importSkillArchive(await load(), "fail", workspace!.slug));
  const loadMarketTool = useTeamAction((load: () => Promise<{ name: string; url: string }>) => load());
  const resetConnection = () => {
    setToolName("");
    setToolURL("");
    setServiceToken("");
    setReadOnlyTools("");
    setWriteTools([]);
    setServiceAccount("");
    setNewTool(false);
    setEditTool(undefined);
  };
  const saveConnection = useTeamAction(async ()=>{
    if (!workspace) return;
    const names = [...new Set(readOnlyTools.split(/[,，\s]+/).filter(Boolean))];
    const config = {
      type:"http",
      url:toolURL.trim(),
      readOnlyTools:names,
      writeTools:Object.fromEntries(writeTools.map(({name,destinationField,bodyField})=>[
        name.trim(),{serviceAccount:serviceAccount.trim(),destinationField:destinationField.trim(),bodyField:bodyField.trim()},
      ])),
      ...(serviceToken.trim() && {headers:{Authorization:"Bearer "+serviceToken.trim()}}),
    };
    if (editTool) {
      await teamApi.updateWorkspaceMcpServer(workspace.id,editTool,{name:toolName.trim(),config});
    } else {
      await teamApi.createWorkspaceMcpServer(workspace.id,toolName.trim(),config);
    }
    resetConnection();
  });

  useEffect(() => {
    void fetch("/api/workbench/desktop", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "team:personalHide", payload: {} }),
    }).catch(() => undefined);
  }, [section]);

  const set = (key:string,value:string) => setParams(prior=>{
    const next = new URLSearchParams(prior);
    next.set(key,value);
    return next;
  });
  const mount = (resource:string)=>setParams({view:"agents",mount:resource});
  const teamInstall = scope==="market" && canManage ? {
    pending: installMarketSkill.isPending || loadMarketTool.isPending,
    skill: (load: () => Promise<File>) => installMarketSkill.mutate(load, {
      onSuccess: () => {setSearch("");set("scope", "team");void skills.refetch();},
    }),
    tool: (load: () => Promise<{ name: string; url: string }>) => loadMarketTool.mutate(load, {
      onSuccess: ({ name, url }) => {
        resetConnection();
        setToolName(name);
        setToolURL(url);
        setNewTool(true);
        set("scope", "team");
      },
    }),
  } : undefined;
  return <section className="lib-page v4-library" aria-label="能力库" data-mw-module-scroll>
    <header className="v4-library-header">
      <span className="mw-inbox-kicker"><ShieldCheck size={14}/>统一管理技能与外部工具连接</span>
      <h1>能力库</h1>
      <p>从平台预置市场按需添加技能与工具连接；团队共享工具的服务密钥由云端安全托管，个人工具授权仅在「个人办公」内使用。</p>
      <div className="v4-library-header-actions">
        {workspace && <div className="v4-library-team">
          <label>当前查看团队库
            <select value={workspace.slug} onChange={event=>{
              if (event.target.value) navigate(`/team/${event.target.value}?view=library&section=${section}&scope=team`);
            }}>
              {teams.data?.map(team=><option key={team.id} value={team.slug}>{team.name}</option>)}
            </select>
          </label>
          <span>{user.name}{self ? " · " + ({owner:"所有者",admin:"管理员",member:"成员"}[self.role] || "成员") : ""}{canManage && "（可维护团队库）"}</span>
        </div>}
        {scope==="team" && section!=="providers" && canManage && <div className="v4-library-manage">
          {section==="tools" ? <button className="lib-primary" onClick={()=>{
            const open = !newTool || Boolean(editTool);
            resetConnection();
            setNewTool(open);
          }}><Plus size={14}/>添加工具连接</button> :
          <label className="lib-primary"><Upload size={14}/>导入团队技能
            <input type="file" accept=".zip,.skill" hidden disabled={importSkill.isPending} onChange={event=>{
              if (event.target.files?.[0]) importSkill.mutate(event.target.files[0]);
              event.target.value="";
            }}/>
          </label>}
        </div>}
      </div>
    </header>
    <div className="v4-library-scopes" role="tablist" aria-label="能力库来源">
      {scopes.map(([id,label,hint,Icon])=><button key={id} role="tab" aria-selected={scope===id}
        disabled={id==="team" && !workspace}
        onClick={()=>{setSearch("");set("scope",id)}}><Icon size={17}/><span><strong>{label}</strong><small>{id==="team" && workspace ? workspace.name+" " : id==="personal" ? "仅 "+user.name+" " : ""}{hint}</small></span></button>)}
    </div>
    {scope==="team" && <div className="v4-library-team-note"><Cloud size={17}/><div>
      <strong>{workspace?.name} · 团队能力库</strong> — 由团队所有者或管理员统一维护；团队工具采用共享服务账号（不使用个人账号），<strong>服务密钥由云端安全托管 · 不保存到个人电脑</strong>，并可按工具设置可使用成员范围与对外发送审批人。
    </div></div>}
    {scope==="market" && <div className="v4-library-team-note"><Globe2 size={17}/><div>
      <strong>平台预置市场</strong> — 提供官方与企业精选的标准技能包及工具连接模板（不包含任何账号密钥），可按需安装到{!workspace ? "" : `「${workspace.name}」团队能力库或`}你的「个人能力库」。
    </div></div>}
    {scope==="personal" && <div className="v4-library-team-note"><Lock size={17}/><div>
      <strong>{user.name} 的个人能力库</strong> — 你在「个人办公」中启用的技能与个人账号授权仅限本人使用，团队助手与其他成员均无法读取或调用。
    </div></div>}
    <div className="v4-library-sections" role="tablist" aria-label="能力类别">
      <button role="tab" aria-selected={section==="tools"} onClick={()=>{setSearch("");set("section","tools")}}><Plug size={16}/>{scope==="personal" ? "工具与 MCP" : "共享工具与外部服务"} {scope==="team" && tools.data && <b>{tools.data.length}</b>}</button>
      <button role="tab" aria-selected={section==="skills"} onClick={()=>{setSearch("");set("section","skills")}}><Zap size={16}/>专业技能 {scope==="team" && skills.data && <b>{skills.data.length}</b>}</button>
      {scope==="team" && <button role="tab" aria-selected={section==="providers"} onClick={()=>{setSearch("");set("section","providers")}}><Cloud size={16}/>大模型供应商</button>}
      <label className="v4-library-search"><Search size={16}/><input type="search"
        aria-label={section==="providers" ? "搜索供应商或模型" : section==="tools" ? "搜索工具或服务" : "搜索技能"}
        placeholder={section==="providers" ? "搜索供应商、模型或 ID…" : section==="tools" ? (scope==="personal" ? "搜索工具或服务…" : "搜索团队共享工具或服务…") : "搜索技能名称或用途…"}
        value={search} onChange={event=>setSearch(event.target.value)}/></label>
    </div>
    {!browserOnly && scope!=="team" && <div className="catalog-sources" aria-label="资源来源">
      <button aria-pressed={!native} onClick={()=>{setNative(false);setAuthorize(false)}}>{scope==="market"?"平台精选":"本机下载"}</button>
      <button aria-pressed={native} onClick={()=>{if(!native)setAuthorize(true)}}>{scope==="market"?"Work 在线市场":"个人办公资源"}</button>
    </div>}
    {authorize && scope!=="team" && <div className="v4-library-team-note" role="region" aria-label="连接个人办公">
      <Lock size={16}/><div><strong>连接个人办公</strong> · 在线资源需要个人办公账号，系统可能提示授权访问钥匙串。仅使用平台精选无需授权。
      <div className="catalog-sources"><button onClick={()=>setAuthorize(false)}>取消</button><button onClick={()=>{setAuthorize(false);setNative(true)}}>继续连接</button></div></div>
    </div>}
    {scope==="team" && section==="providers" && workspace ? <TeamProviders key={workspace.id} workspaceId={workspace.id} manage={canManage} search={search}/> : scope==="team" ? <div className="v4-library-catalog">
      <Failure error={teams.error || members.error || skills.error || tools.error || importSkill.error || saveConnection.error}/>
      {newTool && canManage && section==="tools" && <form className="v4-library-tool-form" aria-label={editTool ? "替换连接配置" : "添加工具连接"} onSubmit={event=>{event.preventDefault();saveConnection.mutate()}}>
        <label>连接名称<input value={toolName} onChange={event=>setToolName(event.target.value)} required maxLength={80} pattern="[A-Za-z0-9_\-]+" title="可使用英文字母、数字、连字符和下划线"/></label>
        <label>HTTPS MCP 服务地址<input type="url" autoComplete="off" value={toolURL} onChange={event=>setToolURL(event.target.value)} required pattern="https://.*"/></label>
        <label>团队服务令牌<input type="password" autoComplete="new-password" value={serviceToken} onChange={event=>setServiceToken(event.target.value)} placeholder="可选，留空即无令牌"/></label>
        <label>获准的只读工具<input value={readOnlyTools} onChange={event=>setReadOnlyTools(event.target.value)} placeholder="填写 MCP 工具名，用逗号分隔"/></label>
        <fieldset className="v4-library-write-tools">
          <legend>需人工确认的外发工具</legend>
          {writeTools.length>0 && <label>团队共享服务账号<input value={serviceAccount} onChange={event=>setServiceAccount(event.target.value)} required maxLength={160}/></label>}
          {writeTools.map((tool,index)=><div key={index}>
            {([["name","工具名"],["destinationField","目标参数名"],["bodyField","正文参数名"]] as const).map(([field,label])=><label key={field}>{label}
              <input value={tool[field]} onChange={event=>setWriteTools(prior=>prior.map((row,i)=>i===index ? {...row,[field]:event.target.value} : row))} required maxLength={120}/>
            </label>)}
            <button type="button" onClick={()=>setWriteTools(prior=>prior.filter((_,i)=>i!==index))}>移除</button>
          </div>)}
          <button type="button" className="res-outline" onClick={()=>setWriteTools(prior=>[...prior,{name:"",destinationField:"",bodyField:""}])}>添加外发工具</button>
        </fieldset>
        <button type="button" disabled={saveConnection.isPending} onClick={resetConnection}>取消</button>
        <button className="lib-primary" disabled={saveConnection.isPending}>{editTool ? "替换配置" : "保存"}</button>
      </form>}
      <div className="v4-library-items" data-section={section}>
        {section==="tools" ? visibleTools?.map(tool=><article key={tool.id}>
          <header><span className="v4-library-item-icon"><Plug size={18}/></span><div><h3>{tool.name}</h3>
          <small>{tool.transport.toUpperCase()} · {tool.transport==="http" ? "云端托管连接" : "此协议未接入团队网关"}</small></div></header>
          {tool.transport==="http" && <div className="v4-library-custody"><Cloud size={15}/>服务密钥由云端安全托管 · 不保存到个人电脑</div>}
          <div className="v4-library-item-actions"><small>已绑定至 {tool.agent_count ?? 0} 个智能体</small>
          {canManage && tool.transport==="http" && <button type="button" className="res-outline" disabled={saveConnection.isPending}
            onClick={()=>{
              resetConnection();
              setToolName(tool.name);
              setEditTool(tool.id);
              setNewTool(true);
            }}>替换连接配置</button>}</div>
          {canManage && <TeamToolAccess key={workspace?.id+":"+tool.id} toolId={tool.id}
            members={(members.data || []).filter(member=>String(member.role)!=="guest")
              .map(member=>({id:member.user_id,name:member.name || member.email || member.user_id}))}/>}
          {tool.team_availability && <footer className="v4-library-item-footer">
            <span><Users size={12}/>{mcpAvailability[tool.team_availability.state]}</span>
            {["allowed","project"].includes(tool.team_availability.state)&&<button type="button" onClick={()=>mount("tool:"+tool.id)}>用此工具创建智能体</button>}
            <span className="v4-library-skill-installed" data-enabled={tool.team_availability.team_enabled}>
              {tool.team_availability.team_enabled ? "团队已启用" : "团队未启用"}
            </span>
          </footer>}
        </article>) : visibleSkills?.map(skill=><article key={skill.id}>
          <header><span className="v4-library-item-icon"><Sparkles size={18}/></span><div><h3>{skill.name}</h3><small>团队共享技能</small></div></header>
          {skill.description && <p>{skill.description}</p>}
          {agentsBySkill.has(skill.id) && <div className="v4-library-skill-usage">
            <span>本团队已挂载角色：</span>
            {agentsBySkill.get(skill.id)?.map(agent=><span key={agent.id}>{agent.name}</span>)}
          </div>}
          <footer className="v4-library-item-footer">
            <span><Users size={12}/>归属：{workspace?.name} 团队共享</span>
            <button type="button" onClick={()=>mount("skill:"+skill.id)}>用此技能创建智能体</button>
          </footer>
        </article>)}
      </div>
      {section==="tools" && tools.data?.length===0 && <div className="lib-empty">暂无团队共享工具 · <button onClick={()=>set("scope","market")}>浏览工具模板</button></div>}
      {section==="skills" && skills.data?.length===0 && <div className="lib-empty">暂无团队共享技能 · <button onClick={()=>set("scope","market")}>从市场添加技能</button></div>}
      {needle && (section==="tools" ? tools.data?.length && visibleTools?.length===0 : skills.data?.length && visibleSkills?.length===0) ? <div className="lib-empty">未找到匹配的结果</div> : null}
      {(section==="tools" ? tools.isPending : skills.isPending) && <div className="lib-empty" role="status">正在读取团队能力库…</div>}
    </div> : browserOnly || !native ? <BrowserCatalog teamName={workspace?.name} key={user.id} account={user.id} query={search} personal={scope==="personal"} tools={section==="tools"} manage={canManage}
      installed={skills.data?.map(skill=>skill.name)||[]}
      openMarket={()=>{setSearch("");set("scope","market")}}
      openTeam={()=>{setSearch("");set("scope","team");void skills.refetch()}}
      connect={write=>{resetConnection();setSearch("");setNewTool(true);if(write)setWriteTools([{name:"",destinationField:"",bodyField:""}]);set("scope","team")}}/> : <div className="v4-library-native" key={scope+section}>
      <Failure error={scope==="market" ? installMarketSkill.error || loadMarketTool.error : undefined}/>
      {teamInstall?.pending && <p role="status">正在读取市场安装包…</p>}
      {section==="skills" ? <LibrarySkillsPage scope={scope} query={search} teamInstall={teamInstall}/> :
        <LibraryToolsPage scope={scope} query={search} teamInstall={teamInstall}/>}
    </div>}
  </section>;
}
