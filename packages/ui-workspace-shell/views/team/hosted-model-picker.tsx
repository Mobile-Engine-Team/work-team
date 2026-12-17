import { useState } from "react";
import { useTeam, useTeamQuery } from "./client";
import { readModelCatalog } from "./model-catalog-api";
import { providerLabel, type ModelCatalog } from "./configured-models";
import { Failure } from "./ui";

export function hostedModelName(catalog: ModelCatalog | undefined, value?: string | null) {
  if (!value) return "平台模型";
  if (!value.startsWith("team-model:")) return value;
  const model = catalog?.models.find(m=>`team-model:${m.id}`===value);
  if (!model || !catalog) return catalog ? "模型不可用" : "团队模型";
  return `${providerLabel(catalog.providers,model.providerId)} · ${model.name}${model.enabled ? "" : "（已停用）"}`;
}

export function HostedModelPicker({value,onChange,defaultLabel="平台托管 · 平台模型"}:{value:string;onChange:(model:string)=>void;defaultLabel?:string}) {
  const {workspace} = useTeam();
  const catalog = useTeamQuery(["model-catalog"],()=>readModelCatalog(workspace.id));
  const [filter, setFilter] = useState("");
  const models = catalog.data?.models ?? [];
  const needle = filter.trim().toLowerCase();
  const groups = catalog.data?.providers.map(provider=>({
    provider,
    models:models.filter(m=>m.providerId===provider.id && (
      value===`team-model:${m.id}` || `${provider.name} ${m.name} ${m.modelId}`.toLowerCase().includes(needle)
    )),
  })).filter(group=>group.models.length);

  return <>
    {models.length > 8 && <input type="search" aria-label="筛选团队模型" placeholder="筛选供应商、模型或 ID" value={filter} onChange={e=>setFilter(e.target.value)}/>}
    <select aria-label="默认模型" value={value} onChange={e=>onChange(e.target.value)}>
      <option value="">{defaultLabel}</option>
      {value && !models.some(m=>`team-model:${m.id}`===value) && <option disabled value={value}>{catalog.isPending ? "读取模型中…" : "模型不可用，请重新选择"}</option>}
      {groups?.map(({provider:p,models})=><optgroup key={p.id} label={p.name}>
        {models.map(m=><option key={m.id} value={`team-model:${m.id}`} disabled={!m.enabled || !p.hasApiKey}>
          {p.name} · {m.name} ({m.modelId}){!m.enabled ? " · 已停用" : !p.hasApiKey ? " · 缺少密钥" : ""}
        </option>)}
      </optgroup>)}
    </select>
    <Failure error={catalog.error}/>
    {needle && groups?.length===0 && <small>没有匹配的团队模型。</small>}
    {catalog.data && !models.length && <small>可在「能力库 → 大模型供应商」添加团队模型。</small>}
    {value && <small>任务上下文与工具结果会发送给所选供应商。</small>}
  </>;
}
