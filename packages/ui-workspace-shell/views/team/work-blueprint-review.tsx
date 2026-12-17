import {z} from 'zod';

const item = z.looseObject({id:z.string()});
const schema = z.object({nodes:z.array(item),edges:z.array(item)});
type Item = z.infer<typeof item>;
const fields:Record<string,string> = {title:'标题',requirements:'交付要求',assignee_type:'执行者类型',assignee_id:'执行者',due_date:'截止日',issue_id:'关联任务',position:'画布位置',baseline:'任务基线',from:'前置节点',to:'后续节点',handoff:'交接要求',requires_delivery:'必须验收'};

export function WorkBlueprintReview({base,next,display}:{base:unknown;next:unknown;display:(key:string,v:unknown)=>string}) {
  const before=schema.safeParse(base),after=schema.safeParse(next);
  if(!before.success||!after.success)return <p role="alert">草稿已变更或不可用，请拒绝此项后重新生成。</p>;
  const titles=(nodes:Item[])=>new Map(nodes.map(n=>[n.id,String(n.title)]));
  const oldNames=titles(before.data.nodes),newNames=titles(after.data.nodes);
  function format(key:string,value:unknown,names:Map<string,string>){
    if(value==null||value==='')return '未设置';
    if(key==='from'||key==='to')return names.get(String(value))??String(value);
    if(typeof value==='boolean')return value?'是':'否';
    return display(key,value);
  }
  function section(kind:'nodes'|'edges'){
    const old=new Map(before.data![kind].map(n=>[n.id,n])),updated=new Map(after.data![kind].map(n=>[n.id,n]));
    const rows=Array.from(new Set([...old.keys(),...updated.keys()])).map(id=>{
      const a=old.get(id),b=updated.get(id),current=(b??a)!;
      const names=b?newNames:oldNames;
      const title=kind==='nodes'?String(current.title):`${names.get(String(current.from))} → ${names.get(String(current.to))}`;
      const changes=Object.keys(fields).flatMap(key=>{
        const left=format(key,a?.[key],oldNames),right=format(key,b?.[key],newNames);
        if(left===right||(!a&&key==='title')||(!b&&key==='title'))return [];
        return [<div key={key}><small>{fields[key]}：</small>{a&&b?`${left} → ${right}`:b?right:left}</div>];
      });
      if(a&&b&&!changes.length)return null;
      return <li key={id}><strong>{!a?'新增':!b?'移除':'调整'} · {title}</strong>{changes}</li>;
    }).filter(Boolean);
    return <section><strong>{kind==='nodes'?'任务节点':'依赖关系'} · {old.size} → {updated.size}</strong>{rows.length?<ul>{rows}</ul>:<small>　无变更</small>}</section>;
  }
  return <div className="work-blueprint-review"><p>仅保存草稿，不发布蓝图或创建任务。</p>{section('nodes')}{section('edges')}<details><summary>查看完整草稿数据</summary>{JSON.stringify(next,null,2)}</details></div>;
}
