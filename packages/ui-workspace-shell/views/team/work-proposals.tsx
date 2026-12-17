import {WorkBlueprintReview} from "./work-blueprint-review";
import {useState} from "react";
import {useQuery,useMutation,useQueryClient} from "@tanstack/react-query";
import {ShieldCheck} from "lucide-react";
import {z} from "zod";
import {request} from "../workbench/api";
import {useTeam,teamApi,useTeamQuery} from "./client";
import {memberOptionLabel} from "./member-display";
import {Action,Failure,Modal} from "./ui";

const cards=z.array(z.object({id:z.uuid(),label:z.string(),baseGraph:z.unknown(),source:z.string(),taskDraft:z.boolean().default(false),sharesHistory:z.boolean().default(false),target:z.string(),targetName:z.string().default(""),sources:z.array(z.string()).default([]),data:z.record(z.string(),z.unknown()),expires:z.string()}));
const labels:Record<string,string>={summary:"前序背景摘要（仅供审阅）",recipient_id:"提醒对象",action:"操作",note:"验收意见",block_reason:"阻塞原因",title:"标题",name:"名称",description:"说明",content:"内容",instructions:"角色指令",project_id:"所属项目",priority:"优先级",status:"状态",owner_member_id:"负责人",assignee_id:"执行者",assignee_type:"执行者类型",due_date:"截止日期",members:"群成员",leader_id:"队长",agent_ids:"智能体",squad_ids:"小队",visibility:"可见范围",email:"邀请账号",role:"角色",runtime_id:"运行节点",expected_revision:"原版本",graph:"蓝图节点与连线",kind:"会话类型"};
const contexts:Record<string,string>={issue:"任务",room:"群聊",workbench:"对话",blueprint:"蓝图",project:"项目","archived-issue":"已归档任务","agent-directory":"智能体目录","agent-config":"智能体配置","squad-directory":"小队目录","squad-config":"小队配置"};
function sourceLabel(source:string){return source.split(" · ").map(part=>contexts[part]??part).join(" · ")}
export function WorkProposals(){
  const {workspace,user}=useTeam(),client=useQueryClient();
  const [selected,select]=useState("");
  const [changes,update]=useState<Record<string,Record<string,string>>>({});
  const [notice,setNotice]=useState("");
  const inbox=useQuery({queryKey:["team",workspace.id,user.id,"work-proposals"],queryFn:()=>request(workspace.id,"/proposals",cards),refetchInterval:4000});
  const list=inbox.data || [],card=list.find(c=>c.id===selected);
  const {ownerSelf,assigneeSelf,...edits}=changes[selected]||{};
  const field=(name:string)=>edits[name]??String(card?.data[name]??"");
  const edit=(name:string,value:string)=>update(old=>({...old,[selected]:{...old[selected],[name]:value}}));
  const staleGraph=!!card?.data.graph&&!card.baseGraph;
  const invalidTask=card?.taskDraft&&(!field("title").trim()||Array.from(field("title")).length>200||new TextEncoder().encode(field("description")).length>64000||!!card.data.source_message_id&&(!field("background_summary").trim()||Array.from(field("background_summary")).length>2000));
  const members=useTeamQuery(["members"],()=>teamApi.listMembers(workspace.id),!!card);
  const agents=useTeamQuery(["agents"],()=>teamApi.listAgents({workspace_id:workspace.id}),!!card);
  const squads=useTeamQuery(["squads"],()=>teamApi.listSquads(),!!card);
  const projects=useTeamQuery(["projects"],()=>teamApi.listProjects(),!!card?.data.project_id);
  const display=(key:string,value:unknown):string=>{
    if(Array.isArray(value))return value.map(v=>display(key,v)).join("、")||"无";
    if(typeof value!=="string")return JSON.stringify(value,null,2);
    if(key==="content")return value.replace(/\[@([^\]]+)\]\(mention:\/\/member\/([0-9a-f-]{36})\)/g,(_,label:string,id:string)=>{
      const person=members.data?.find(m=>m.user_id===id);
      return `@${person?memberOptionLabel(person):label}`;
    });
    if(key==="priority")return ({urgent:"紧急",high:"高",medium:"中",low:"低",none:"无"} as Record<string,string>)[value]||value;
    if(key==="runtime_id")return "团队云端执行节点";
    if(key==="visibility")return value==="workspace"?"整个团队":"仅自己";
    if(key==="assignee_type"||key==="role"||key==="kind"||key==="action"){
      const names:Record<string,string>={member:"成员",agent:"智能体",squad:"小队",group:"协作群",approve:"通过",reject:"打回"};
      return names[value]||value;
    }
    if(key==="project_id")return projects.data?.projects.find(p=>p.id===value)?.title||value;
    if(key.endsWith("_id")||key.endsWith("_ids")||key==="members"){
      if(value===user.id)return `${user.name}（我）`;
      const member=members.data?.find(m=>m.user_id===value);
      return (member&&memberOptionLabel(member)) || agents.data?.find(a=>a.id===value)?.name || squads.data?.find(s=>s.id===value)?.name || value;
    }
    return value;
  };
  const decide=useMutation({mutationFn:(decision:{id:string;decision:string;ownerSelf?:boolean;assigneeSelf?:boolean;edits?:Record<string,string>})=>request(workspace.id,"/proposals",z.object({state:z.string()}),decision),retry:false,
    onSuccess:async({state},{id})=>{update(old=>{const next={...old};delete next[id];return next});select("");setNotice(state==="done"?"已确认执行":"已拒绝，未修改数据");await client.invalidateQueries({queryKey:["team",workspace.id]});},
    onError:err=>{setNotice(err.message);void inbox.refetch();}});
  if(!list.length&&!notice)return null;
  return <aside className="work-review" aria-label="助手操作确认">
    {notice&&<button role="status" onClick={()=>setNotice("")}>{notice} ×</button>}
    {!card&&list.length>0&&<button onClick={()=>{setNotice("");decide.reset();select(list[0].id)}}><ShieldCheck size={16}/>{list[0].label} · {list.length} 项待确认</button>}
    {card&&<Modal title={card.label} onClose={()=>{if(!decide.isPending)select("")}}>
      <div className="work-review-body">{list.length>1&&<label>待确认操作 <select aria-label="待确认操作" value={card.id} disabled={decide.isPending} onChange={event=>{decide.reset();select(event.target.value)}}>{list.map((row,i)=><option value={row.id} key={row.id}>{i+1}. {row.label} · {String(row.data.title||row.data.name||row.data.content||row.targetName||row.target||row.source).slice(0,32)}</option>)}</select></label>}<p>{sourceLabel(card.source)} · {workspace.name}</p>
      {card.sharesHistory&&<p role="alert" className="work-review-sources"><strong>新成员和智能体将看到本会话完整历史。</strong>若含不愿公开的内容，请拒绝此次邀请并另开新群。</p>}
      {!card.sharesHistory&&card.sources.length>0&&<p className="work-review-sources">本次参考了「{card.sources.join("」、「")}」的对话。确认前请检查下方内容是否适合分享给目标对象的可见成员。</p>}
      {card.taskDraft&&<div className="work-task-roles">
        {(["owner_member_id","assignee_id"] as const).map(key=>{
          const owner=key==="owner_member_id",override=owner?ownerSelf:assigneeSelf;
          return <div key={key}><span>{labels[key]}</span><strong>{display(key,override?user.id:card.data[key])}</strong>
            {!owner&&<small>{display("assignee_type",override?"member":card.data.assignee_type)}</small>}
            {card.data[key]!==user.id&&<button type="button" disabled={decide.isPending} onClick={()=>edit(owner?"ownerSelf":"assigneeSelf",override?"":"yes")}>{override?"恢复建议":owner?"由我负责":"由我执行"}</button>}
          </div>;
        })}
      </div>}
      <dl>{card.taskDraft&&<div className="work-task-text">
        <label>任务标题<input value={field("title")} disabled={decide.isPending} onChange={e=>edit("title",e.target.value)}/></label>
        <label>任务说明<textarea rows={2} value={field("description")} disabled={decide.isPending} onChange={e=>edit("description",e.target.value)}/></label>
        {!!card.data.source_message_id&&<><label>公开立项背景<textarea rows={2} value={field("background_summary")} disabled={decide.isPending} onChange={e=>edit("background_summary",e.target.value)}/></label>
        <small>任务标题、说明与背景将对有权查看任务的成员可见。请移除私密内容。原消息仍仅限群内成员访问。</small></>}
        {invalidTask&&<p role="alert">标题须为 1–200 字，说明最多 64 KB，公开立项背景须为 1–2000 字。</p>}
      </div>}{card.target&&<div><dt>目标对象</dt><dd title={card.target}>{card.targetName||card.target}</dd></div>}{Object.entries(card.data).filter(([key])=>key!=="request_id"&&key!=="requestId"&&!(card.taskDraft&&["description","title","background_summary","source_message_id","assignee_id","assignee_type","owner_member_id"].includes(key))).map(([key,value])=><div key={key}><dt>{labels[key]||key}</dt><dd>{key==="graph"?<WorkBlueprintReview base={card.baseGraph} next={value} display={display}/>:display(key,value)}</dd></div>)}</dl>
      <small>确认后将以你的身份执行 · {new Date(card.expires).toLocaleString("zh-CN",{hour12:false})} 前有效</small>
      <Failure error={decide.error}/>
      <footer><Action disabled={decide.isPending} onClick={()=>decide.mutate({id:card.id,decision:"reject"})}>拒绝</Action><Action primary disabled={decide.isPending||invalidTask||staleGraph} onClick={()=>decide.mutate({id:card.id,decision:"approve",edits:card.taskDraft?edits:undefined,ownerSelf:!!ownerSelf,assigneeSelf:!!assigneeSelf})}>确认执行</Action></footer></div>
    </Modal>}
  </aside>;
}
