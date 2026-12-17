import {useState} from "react";
import {Check,Plug,Sparkles} from "lucide-react";
import {skills,loadPack} from "./official-packs";
import {teamApi,useTeamAction} from "../team/client";
import {Failure} from "../team/ui";

const templates=[
  {name:"read-only",label:"只读查询",description:"接入 HTTPS MCP 服务，指定允许智能体查询的工具。"},
  {name:"human-review",label:"人工确认后发送",description:"接入团队服务账号，配置外发目标、正文参数与审批人。"},
];
export function BrowserCatalog({teamName,account,query,personal,tools,manage,openTeam,openMarket,connect,installed}:{
  teamName?:string;account:string;query:string;personal:boolean;tools:boolean;manage:boolean;openTeam:()=>void;openMarket:()=>void;connect:(write:boolean)=>void;installed:string[];
}){
  const key=`mw:local-catalog:${account}`;
  const [saved,setSaved]=useState<string[]>(()=>{try{const ids=JSON.parse(localStorage.getItem(key)||"[]");return Array.isArray(ids)?ids:[]}catch{return []}});
  const [error,setError]=useState("");
  const [loading,busy]=useState("");
  const [preview,show]=useState<Record<string,string>>({});
  const packKey=(name:string)=>`${key}:pack:${name}`;
  const toggle=async(id:string)=>{
    const remove=saved.includes(id);
    const ids=remove?saved.filter(x=>x!==id):[...saved,id];
    busy(id);setError("");
    try{
      if(!tools&&!remove)localStorage.setItem(packKey(id),JSON.stringify(await loadPack(id)));
      localStorage.setItem(key,JSON.stringify(ids));setSaved(ids);
      if(remove)localStorage.removeItem(packKey(id));
    }catch{setError("无法保存，请检查网络或浏览器存储空间。")}
    finally{busy("")}
  };
  const install=useTeamAction(async(name:string)=>{
    const current=await loadPack(name);
    const local=localStorage.getItem(packKey(name));
    if(local && local!==JSON.stringify(current))throw Error("本机安装包已变更，请先移除再重新下载。");
    await teamApi.createSkill(local?JSON.parse(local):current);
  });
  const entries=(tools?templates:skills).filter(s=>(!personal||saved.includes(s.name))&&[s.label,s.description,s.name].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  return <div className="v4-library-catalog">
    <p>{personal?"保存在本机的预置能力。团队使用需由管理员单独安装。":tools?"连接模板不包含账号或密钥。":"MobileWork 随附技能 · 可先保存到本机，再安装到团队。"}</p>
    <Failure error={install.error}/>{error&&<p role="alert">{error}</p>}
    <div className="v4-library-items" data-section={tools?"tools":"skills"}>{entries.map(item=><article key={item.name}>
      <header><span className="v4-library-item-icon">{tools?<Plug size={18}/>:<Sparkles size={18}/>}</span><div><h3>{item.label}</h3><small>{item.name} · {tools?"连接模板":"官方精选技能"}</small></div></header>
      <p>{item.description}</p>
      {"files" in item&&<details onToggle={event=>{if(event.currentTarget.open&&!preview[item.name])void loadPack(item.name).then(pack=>show(old=>({...old,[item.name]:pack.content}))).catch(()=>setError("技能说明加载失败，请重试。"))}}><summary>查看技能说明</summary><pre style={{whiteSpace:"pre-wrap",maxHeight:220,overflow:"auto",fontSize:12}}>{preview[item.name]||"加载中…"}</pre></details>}
      <footer className="v4-library-item-footer catalog-install">
        {manage&&<div><span>安装到 {teamName}</span>{tools?<button onClick={()=>connect(item.name==="human-review")}>配置团队连接</button>:installed.includes(item.name)?<button className="v4-library-skill-installed" onClick={openTeam}><Check size={12}/>团队已安装</button>:<button disabled={install.isPending} onClick={()=>install.mutate(item.name,{onSuccess:openTeam})}>安装到本团队</button>}</div>}
        <div><span>保存到个人能力库（本机）</span>
        {saved.includes(item.name)?<span className="catalog-saved"><Check size={12}/>已保存 <button disabled={!!loading} onClick={()=>void toggle(item.name)}>从本机移除</button></span>:<button disabled={!!loading} onClick={()=>void toggle(item.name)}>{loading===item.name?"正在保存…":"保存到本机"}</button>}</div>
      </footer>
    </article>)}</div>
    {!entries.length&&<div className="lib-empty">{query?"没有匹配结果":<>尚未保存能力 · <button onClick={openMarket}>浏览市场</button></>}</div>}
  </div>;
}
