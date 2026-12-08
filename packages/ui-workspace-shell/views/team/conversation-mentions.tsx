import {useLayoutEffect,useRef,useState,type RefObject,type KeyboardEvent} from "react";
import {AtSign,Bot,Network,Search,X} from "lucide-react";
import type {MentionTarget} from "../workbench/mention-targets";

export function useConversationMentions(input:RefObject<HTMLTextAreaElement|null>,draft:string,update:(value:string)=>void,directory:MentionTarget[]) {
  const [open,setOpen]=useState(false),[term,setTerm]=useState(""),[index,setIndex]=useState(0);
  const [kind,setKind]=useState<"all"|"member"|"agent">("all");
  const range=useRef<{start:number;end:number}|null>(null);
  const cursor=useRef<number|null>(null);
  useLayoutEffect(()=>{if(cursor.current!==null){input.current?.focus();input.current?.setSelectionRange(cursor.current,cursor.current);cursor.current=null;}},[draft,input,open]);
  const choices=directory.filter(target=>(kind==="all"||(kind==="agent"?target.kind!=="member":target.kind==="member"))&&[target.label,...(target.aliases||[])].some(value=>value.toLocaleLowerCase().includes(term.toLocaleLowerCase())));
  const select=(target:MentionTarget)=>{
    const el=input.current,position=range.current||{start:el?.selectionStart??draft.length,end:el?.selectionEnd??draft.length};
    const display=target.label;
    const ambiguous=directory.some(other=>(other.id!==target.id||other.kind!==target.kind)&&other.label===display);
    const insertion="@"+(ambiguous?(target.aliases?.[0]||target.label):display)+" ";
    cursor.current=position.start+insertion.length;
    update(draft.slice(0,position.start)+insertion+draft.slice(position.end));setOpen(false);range.current=null;
  };
  const read=(el:HTMLTextAreaElement)=>{
    const prefix=el.value.slice(0,el.selectionStart),match=prefix.match(/(?:^|\s)@([^@\n]*)$/u);
    const completed=match&&directory.some(target=>[target.label,...(target.aliases||[])].some(label=>match[1].startsWith(label)&&/^\s/u.test(match[1].slice(label.length))));
    if(match&&!completed){range.current={start:el.selectionStart-match[1].length-1,end:el.selectionEnd};setTerm(match[1]);setKind("all");setIndex(0);setOpen(true);}else{range.current=null;setOpen(false);}
  };
  const keyboard=(event:KeyboardEvent)=>{
    if(!open||event.nativeEvent.isComposing)return false;
    if(event.key==="Escape"){event.preventDefault();setOpen(false);return true;}
    if(event.key==="ArrowDown"||event.key==="ArrowUp"){event.preventDefault();setIndex(i=>(i+(event.key==="ArrowDown"?1:-1)+choices.length)%Math.max(1,choices.length));return true;}
    if(event.key==="Enter"){event.preventDefault();if(choices[index])select(choices[index]);return true;}return false;
  };
  const show=(next:typeof kind)=>{range.current=null;setTerm("");setIndex(0);setKind(next);setOpen(true);};
  const menu=open&&<div className="room-mentions" role="dialog" aria-label="提及成员、智能体或小队" data-guide-target="partner-list">
    <header><Search size={15}/><input aria-label="搜索协作者" placeholder="搜索成员、智能体与小队" value={term} onChange={e=>{setTerm(e.target.value);setIndex(0);}} onKeyDown={keyboard}/><button type="button" aria-label="关闭成员选择" onClick={()=>{setOpen(false);input.current?.focus();}}><X size={15}/></button></header>
    <nav aria-label="协作者类型">{([['all','全部'],['member','成员'],['agent','智能体']] as const).map(([value,label])=><button type="button" key={value} aria-pressed={kind===value} onClick={()=>{setKind(value);setIndex(0);}}>{label}</button>)}</nav>
    <div className="room-mention-options" role="listbox" aria-label="选择伙伴">{choices.map((target,i)=>{
      const kindLabel=({member:"成员",agent:"智能体",squad:"智能体小队"})[target.kind];
      const secondary=target.kind==="member" && target.aliases?.[0] && target.aliases[0]!==target.label ? target.aliases[0] : "";
      return <button type="button" role="option" aria-label={target.label+" · "+({member:"成员",agent:"智能体",squad:"小队"})[target.kind]} aria-selected={index===i} key={target.kind+target.id} onMouseDown={e=>e.preventDefault()} onMouseEnter={()=>setIndex(i)} onClick={()=>select(target)}>
      {target.kind==="member"?<AtSign size={16}/>:target.kind==="squad"?<Network size={16}/>:<Bot size={16}/>}
      <span>{target.label}<small>{secondary ? `${secondary} · ${kindLabel}` : kindLabel}</small></span>
    </button>;})}{!choices.length&&<p>没有可提及的协作者</p>}</div><footer>选择只写入草稿，发送后开始协作。</footer>
  </div>;
  return {read,keyboard,show,menu,open,close:()=>setOpen(false)};
}
