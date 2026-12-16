import type {ReactNode} from "react";
import {Folder, MessageSquare, Users, X} from "lucide-react";
import workAvatar from "../../../../desktop/renderer/assets/ai-message-avatar.svg?inline";
import { useProjectWorkdir } from "./project-workdir";

export function ConversationPeople({name, agent, onClick, open, disabled}: {name:string; agent:string; onClick:()=>void; open:boolean; disabled?:boolean}) {
  return <button type="button" className="room-people" aria-label="查看参与成员" title="参与成员" aria-expanded={open} disabled={disabled} onClick={onClick}>
    <span><i>{name.slice(0,1)}</i><i><img src={workAvatar} alt={agent}/></i></span>2
  </button>;
}

export function ConversationMemberList({name,agent,children,agentRole="专职智能体"}: {name:string; agent:string;children?:ReactNode;agentRole?:string}) {
  return <section><h3><Users size={16}/>参与成员<small>2</small></h3>
    <div className="room-member-list"><div><i className="room-avatar">{name.slice(0,1)}</i><span>{name}（你）<small>协作成员</small></span></div>
      <div><i className="room-avatar"><img src={workAvatar} alt=""/></i><span>{agent}<small>{agentRole}</small></span></div>
    </div>{children}
  </section>;
}

export function ConversationManagement({settings,close,children,className=""}: {settings?:boolean; close:()=>void; children:ReactNode;className?:string}) {
  const title=settings ? "会话设置" : "参与成员";
  return <aside className={"room-management "+className} role="dialog" aria-label={title} onKeyDown={event=>{if(event.key==="Escape"&&!event.defaultPrevented&&!event.nativeEvent.isComposing){event.stopPropagation();close();}}}>
    <header><h2>{title}</h2><button aria-label={"关闭"+title} onClick={close}><X size={16}/></button></header>
    <div className="room-management-scroll">{children}</div>
  </aside>;
}


export function ConversationInformation({title,onTitleChange,onSave,disabled,hint,onCopy,onCompositionChange}: {
  title:string;onTitleChange?:(value:string)=>void;onSave?:()=>void;disabled?:boolean;hint:string;onCopy:()=>void;onCompositionChange?:(composing:boolean)=>void;
}) {
  return <section><h3><MessageSquare size={16}/>会话信息</h3>
    <label className="team-field">会话名称<input aria-label="会话名称" aria-invalid={!!onTitleChange&&!title.trim()} maxLength={100} value={title} readOnly={!onTitleChange} disabled={disabled}
      onChange={event=>onTitleChange?.(event.target.value)} onBlur={onSave} onCompositionStart={()=>onCompositionChange?.(true)} onCompositionEnd={()=>onCompositionChange?.(false)}
      onKeyDown={event=>{if(event.key==="Enter"&&!event.nativeEvent.isComposing){event.preventDefault();onSave?.();}}}/></label>
    {!!onTitleChange&&!disabled&&!title.trim()&&<p role="alert" className="room-task-error">请输入会话名称</p>}
    <div className="room-setting-inline room-share"><small>{hint}</small><button type="button" onClick={onCopy}>复制会话链接</button></div>
  </section>;
}

export function ConversationProject({value,projects,disabled,onChange,newProject,onNewProject,onCreate}: {
  value:string;projects:readonly {id:string;title:string}[];disabled?:boolean;onChange:(id:string)=>void;
  newProject?:string;onNewProject?:(title:string)=>void;onCreate?:()=>void;
}) {
  const workdir = useProjectWorkdir(value || undefined);
  const path = workdir.data?.path || "";
  return <section><h3><Folder size={16}/>所属项目</h3>
    <select className="room-project-select" aria-label="会话所属项目" value={value} disabled={disabled} onChange={event=>onChange(event.target.value)}>
      <option value="">未关联项目</option>{value&&!projects.some(p=>p.id===value)&&<option value={value}>关联项目</option>}
      {projects.map(p=><option key={p.id} value={p.id}>{p.title}</option>)}
    </select>
    {value ? <p className="room-project-workdir" title={path || "未设置本机工作目录"}>{path || "执行时使用临时目录"}</p> : null}
    {onNewProject&&onCreate&&<div className="room-setting-inline"><input aria-label="新项目名称" placeholder="或创建一个项目" maxLength={100} value={newProject||""} onChange={event=>onNewProject(event.target.value)}/>
      <button type="button" disabled={disabled||!newProject?.trim()} onClick={onCreate}>创建并关联</button></div>}
  </section>;
}
