import {useSearchParams} from "react-router-dom";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Cloud, Plus, Search } from "lucide-react";
import { apiKeyHint, providerKindOptions, type ConfiguredProvider, type ConfiguredModel, type ModelProviderKind } from "../team/configured-models";
import { checkCatalogModel, createModelEntry, createModelProvider, deleteModelEntry, deleteModelProvider, importModelEntries, patchModelEntry, readModelCatalog, updateModelProvider } from "../team/model-catalog-api";
import { Failure } from "../team/ui";

type Editor = { type: "provider"; item?: ConfiguredProvider } | { type: "model"; parent: ConfiguredProvider; item?: ConfiguredModel } | { type: "import"; parent: ConfiguredProvider };

export function TeamProviders({workspaceId,manage,search}:{workspaceId:string;manage:boolean;search:string}) {
  const [,navigate]=useSearchParams();
  const [editor,edit] = useState<Editor>();
  const [notice, setNotice] = useState("");
  const [formError, setFormError] = useState("");
  const client = useQueryClient();
  const queryKey = ["team",workspaceId,"model-catalog"];
  const catalog = useQuery({queryKey,queryFn:()=>readModelCatalog(workspaceId)});
  const check = useMutation({mutationFn:(id:string)=>checkCatalogModel(workspaceId,id),retry:false});
  const save = useMutation({gcTime:0,mutationFn:(run:()=>Promise<unknown>)=>run(),onMutate:()=>setNotice(""),onSuccess:async(result)=>{
    if (result && typeof result === "object" && "added" in result && "skipped" in result) setNotice(`已添加 ${result.added} 个模型，跳过 ${result.skipped} 个重复项。`);
    edit(undefined);
    check.reset();
    await client.invalidateQueries({queryKey});
  }});
  const needle = search.trim().toLowerCase();
  const byProvider = new Map<string, ConfiguredModel[]>();
  for (const model of catalog.data?.models ?? []) {
    const group = byProvider.get(model.providerId) ?? [];
    group.push(model);
    byProvider.set(model.providerId, group);
  }
  const matchesProvider = (p: ConfiguredProvider) => `${p.name} ${p.kind}`.toLowerCase().includes(needle);
  const providers = catalog.data?.providers.filter(p=>matchesProvider(p) || byProvider.get(p.id)?.some(m=>matchesModel(m,needle)));
  const problem = save.error || check.error;
  const busy = save.isPending || check.isPending || !!editor;
  return <div className="v4-library-catalog team-providers">
    <div className="v4-library-item-actions"><p>连接供应商后，添加并测试模型。已启用的模型可直接用于团队智能体。</p>
      {manage && <button className="lib-primary" disabled={busy} onClick={()=>edit({type:"provider"})}><Plus size={14}/>添加供应商</button>}
    </div>
    <Failure error={catalog.error}/>
    {problem && <p role="alert" className="provider-notice">{problem.message}</p>}
    {notice && <p className="provider-notice" role="status">{notice}</p>}
    {editor && manage && <form key={editor.type === "provider" ? editor.item?.id ?? "new" : `${editor.type}:${editor.parent.id}`} className="v4-library-tool-form" onSubmit={event=>{
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      const get = (key:string)=>String(fields.get(key)??"").trim();
      setFormError("");
      const name = get("name");
      if (editor.type === "import") {
        const rows = get("models").split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
        if (!rows.length || rows.length > 500) { setFormError("每次请导入 1–500 个模型。"); return; }
        const entries = rows.map(line=>{
          const split = line.indexOf("|");
          return split < 0 ? {modelId:line,name:""} : {modelId:line.slice(0,split).trim(),name:line.slice(split+1).trim()};
        });
        const invalid = entries.findIndex(row=>!row.modelId || [...row.modelId].length>120 || [...row.name].length>64);
        if (invalid!==-1) { setFormError(`第 ${invalid+1} 个模型的名称或 ID 无效。`); return; }
        save.mutate(()=>importModelEntries(workspaceId,editor.parent.id,entries,fields.has("enabled")));
        return;
      }
      if(editor.type==="provider") {
        const input = {name,kind:get("kind") as ModelProviderKind,baseUrl:get("baseUrl"),apiKey:get("key")};
        save.mutate(()=>editor.item ? updateModelProvider(workspaceId,editor.item.id,input) : createModelProvider(workspaceId,input));
      } else {
        const input = {name,providerId:editor.parent.id,modelId:get("modelId"),enabled:editor.item?.bound ? editor.item.enabled : fields.has("enabled")};
        save.mutate(()=>editor.item ? patchModelEntry(workspaceId,editor.item.id,input) : createModelEntry(workspaceId,input));
      }
    }}>
      {editor.type!=="import" && <h3>{editor.item?"编辑":"添加"}{editor.type==="provider"?"供应商":`模型 · ${editor.parent.name}`}</h3>}
      {editor.type === "import" ? <><h3>批量添加模型 · {editor.parent.name}</h3>
        <label>每行一个模型 ID，可在「|」后填写显示名称。重复 ID 会自动跳过。<textarea name="models" rows={7} required maxLength={95000} placeholder={"model-id\nmodel-id-2 | 显示名称"}/></label>
        <label><input type="checkbox" name="enabled" defaultChecked/>添加后启用</label>
      </> : <><label>{editor.type==="provider" ? "供应商名称" : `${editor.parent.name} · 模型名称`}<input required maxLength={64} name="name" autoFocus defaultValue={editor.item?.name}/></label>
      {editor.type==="provider" ? <>
        <label>供应商类型<select name="kind" defaultValue={editor.item?.kind}>{providerKindOptions.map(k=><option key={k.value} value={k.value}>{k.label}</option>)}</select></label>
        <label>OpenAI 兼容接口根地址<input type="url" name="baseUrl" required maxLength={300} pattern="https://.*" placeholder="https://api.example.com/v1" defaultValue={editor.item?.baseUrl}/></label>
        <label>API Key（旗下模型共用）<input type="password" name="key" autoComplete="new-password" required={!editor.item?.hasApiKey} placeholder={editor.item?.hasApiKey ? "留空保留原密钥，换地址须重新填写" : "仅提交到云端"}/></label>
      </> : <>
        <label>模型 ID<input name="modelId" readOnly={!!editor.item?.bound} required maxLength={120} defaultValue={editor.item?.modelId} placeholder="供应商提供的模型标识"/></label>
        <label><input name="enabled" type="checkbox" disabled={!!editor.item?.bound} defaultChecked={editor.item?.enabled??true}/>启用模型{editor.item?.bound ? ` · ${editor.item.bound} 个智能体使用中，请先切换其模型再停用或更改 ID。` : ""}</label>
      </>}</>}
      {formError && <p role="alert">{formError}</p>}
      <div><button type="button" disabled={save.isPending} onClick={()=>{edit(undefined);save.reset();setFormError("")}}>取消</button><button className="lib-primary" disabled={save.isPending}>{editor.type==="import" ? "导入模型" : editor.type==="provider" ? "保存供应商" : "保存模型"}</button></div>
    </form>}
    <small className="provider-privacy">运行时，任务上下文和工具结果会发送给所选供应商。</small>
    {catalog.isPending && <p role="status">正在读取供应商…</p>}
    {providers?.length===0 && <div className="lib-empty">{needle ? "未找到匹配的供应商或模型" : "尚未连接供应商。添加接口地址与密钥后，即可导入模型。"}</div>}
    <div className="v4-library-items">{providers?.map(p=>{
      const models = byProvider.get(p.id) ?? [];
      const filter = needle && !matchesProvider(p) ? needle : "";
      return <article key={p.id}>
        <header><span className="v4-library-item-icon"><Cloud size={18}/></span><div><h3>{p.name}</h3><small>{providerKindOptions.find(k=>k.value===p.kind)?.label} · {models.filter(m=>m.enabled).length} / {models.length} 个模型已启用 · {manage ? apiKeyHint(p) : p.hasApiKey ? "已配置" : "待配置"}</small></div></header>
        {manage && <p>{p.baseUrl}</p>}
        <details className="provider-model-section" key={filter ? "filtered" : "all"} open={filter || providers?.length===1 ? true : undefined}>
          <summary><ChevronDown size={15}/>旗下模型 <small>{models.length}</small></summary>
          <ProviderModelList models={models} filter={filter} render={m=><div className="provider-model" key={m.id}><span>{m.name}<small>{m.modelId}{m.bound ? ` · ${m.bound} 个智能体使用中` : ""}</small></span>
          {m.enabled && p.hasApiKey && <button type="button" disabled={busy} onClick={()=>navigate({view:"agents",mount:"team-model:"+m.id})}>创建智能体</button>}
          {manage ? <><label><input type="checkbox" checked={m.enabled} disabled={busy||!!m.bound} title={m.bound?"请先切换智能体使用的模型":undefined} onChange={()=>save.mutate(()=>patchModelEntry(workspaceId,m.id,{enabled:!m.enabled}))}/>启用</label>
            <button disabled={busy || !p.hasApiKey || !m.enabled} title="向当前模型发送固定测试请求，不包含团队数据" onClick={()=>check.mutate(m.id)}>{check.variables===m.id && check.isPending ? "测试中…" : check.variables===m.id && check.isSuccess ? "测试通过" : "测试"}</button>
            <button disabled={busy} onClick={()=>edit({type:"model",parent:p,item:m})}>编辑</button>
            <button disabled={busy||!!m.bound} title={m.bound?"请先切换智能体使用的模型":undefined} onClick={()=>{if(window.confirm(`确认删除模型「${m.name}」？`))save.mutate(()=>deleteModelEntry(workspaceId,m.id))}}>删除</button></> : m.enabled ? "已启用" : "已停用"}
        </div>}/>
        </details>
        {manage && <footer className="v4-library-item-footer"><button disabled={busy} onClick={()=>edit({type:"model",parent:p})}>＋ 添加模型</button><button disabled={busy} onClick={()=>edit({type:"import",parent:p})}>批量添加模型</button><button disabled={busy} onClick={()=>edit({type:"provider",item:p})}>编辑供应商</button><button disabled={busy||models.some(m=>!!m.bound)} title={models.some(m=>!!m.bound)?"请先切换智能体使用的模型":undefined} onClick={()=>{if(window.confirm(`确认删除「${p.name}」和旗下 ${models.length} 个模型？`))save.mutate(()=>deleteModelProvider(workspaceId,p.id))}}>删除供应商</button></footer>}
      </article>;
    })}</div>
  </div>;
}

function matchesModel(model: ConfiguredModel, term: string) {
  return `${model.name} ${model.modelId}`.toLowerCase().includes(term);
}

function ProviderModelList({models,filter,render}: {
  models: ConfiguredModel[];
  filter: string;
  render: (model: ConfiguredModel) => React.ReactNode;
}) {
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const size = 20;
  const term = search.trim().toLowerCase();
  const filtered = models.filter(m=>matchesModel(m,filter) && matchesModel(m,term));
  const pages = Math.max(1,Math.ceil(filtered.length/size));
  const current = Math.min(page,pages-1);
  return <div className="provider-model-list">
    {(models.length>5 || term) && <label className="provider-search"><Search size={15}/><input type="search" aria-label="筛选供应商模型" placeholder="按名称或模型 ID 搜索" value={search} onChange={e=>{setSearch(e.target.value);setPage(0)}}/></label>}
    {!filtered.length && <p>{models.length ? "没有匹配的模型" : "这个供应商还没有模型"}</p>}
    {filtered.slice(current*size,(current+1)*size).map(render)}
    {pages>1 && <nav className="provider-pages" aria-label="模型分页">
      <button disabled={current===0} onClick={()=>setPage(current-1)}>上一页</button>
      <span>{current+1} / {pages} 页 · {filtered.length} 个模型</span>
      <button disabled={current+1===pages} onClick={()=>setPage(current+1)}>下一页</button>
    </nav>}
  </div>;
}
