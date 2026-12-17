import { HostedModelPicker, hostedModelName } from "./hosted-model-picker";
import {toolAvailabilityHint,AgentResourcePicker,emptyAgentResources,prepareAgentResources} from "./agent-resources";
import { Dialog } from "@base-ui/react/dialog";
import type { AgentRuntime, CreateAgentRequest, RuntimeModel } from "@multica/core/types";
import { providerDisplayName } from "@multica/core/runtimes/display";
import { Bot, Check, Monitor, Search, Server, X } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { teamApi, useTeam, useTeamAction, useTeamQuery } from "./client";
import { ModelPicker } from "./model-picker";
import { RunnerPairModal, useRemoteAssistants } from "./remote-host";
import { machineKey, machineName, ProviderLogo, runtimeName } from "./runtime-directory";
import { Action, Failure, Field, Input, Textarea } from "./ui";
import { directoryAvatarImage, directoryAvatarPalette } from "./directory-avatar";
import { AvatarArtwork } from "./workspace-avatar";
import { findDuplicateMachineGroups } from "./daemon-registry";
import { readModelCatalog, pruneStaleRuntimes } from "./model-catalog-api";
import { useWorkModelReadiness } from "../workbench/model-availability";

export function AgentCreate({ runtimes, unavailableMachineCount, loading, error, retry, members, ownerName, daemonId, manage, trigger, initialResource, initialInstructions, close, openAgent }: {
  initialResource?:string;
  runtimes: AgentRuntime[];
  unavailableMachineCount: number;
  loading: boolean;
  error: unknown;
  retry: () => void;
  members: { id: string; name: string }[];
  ownerName: (id: string | null) => string;
  daemonId?: string;
  manage: boolean;
  trigger: HTMLElement | null;
  initialInstructions?: string;
  close: () => void;
  openAgent: (id: string) => void;
}) {
  const { workspace, user } = useTeam();
  const workModel = useWorkModelReadiness();
  const platform = workModel?.platformNode;
  const hostedReady = !!platform && workModel?.platformReady === true;
  const remoteNodes = useRemoteAssistants();
  const [step, setStep] = useState(1);
  const [pairOpen, setPairOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [runtimeChoice, setId] = useState<string>();
  const id = runtimeChoice ?? (hostedReady ? platform.agentId : "");
  const hosted = !!platform && id === platform.agentId;
  const [resources,setResources]=useState(()=>({...emptyAgentResources(),skills:initialResource?.startsWith("skill:")?[initialResource.slice(6)]:[]}));
  const [mcpServerIds, setMcpServerIds] = useState<string[]>(()=>initialResource?.startsWith("tool:")?[initialResource.slice(5)]:[]);
  const teamMcp = useTeamQuery(["library", "mcp"], () => teamApi.listWorkspaceMcpServers(workspace.id), !!id);
  const catalog = useTeamQuery(["model-catalog"],()=>readModelCatalog(workspace.id),!!id);
  const [model, setModel] = useState(initialResource?.startsWith("team-model:")?initialResource:"");
  const [tier, setTier] = useState("");
  const [resolvedModel, setResolvedModel] = useState<RuntimeModel>();
  const [avatar, setAvatar] = useState(0);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [starters, setStarters] = useState("");
  const [instructions, setInstructions] = useState(initialInstructions ?? "");
  const [access, setAccess] = useState("private");
  const [grants, setGrants] = useState<string[]>([]);
  const marker = useRef<HTMLSpanElement>(null);
  const [panel,setPanel] = useState<HTMLDivElement|null>(null);
  const body = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const viewAgent = useRef<HTMLButtonElement>(null);
  const selected = runtimes.find((r) => r.id === id);
  const remote = remoteNodes.data?.find(item => item.id === id);
  const available = hosted ? hostedReady : remote ? remote.status === "online" : selected?.status === "online";
  const memberMachine = !hosted && !remote && !!selected;
  const otherMembersMachine = (runtime: AgentRuntime) =>
    !!runtime.owner_id && runtime.owner_id !== user.id;
  const privateRuntimeConflict = access === "private" && !!selected && otherMembersMachine(selected);
  const machines = new Map<string, AgentRuntime[]>();
  for (const runtime of runtimes) {
    if (runtime.provider === "qoder_cloud" || runtime.id === platform?.agentId) continue;
    const key = machineKey(runtime);
    machines.set(key, [...(machines.get(key) ?? []), runtime]);
  }
  const liveDuplicates = findDuplicateMachineGroups(runtimes);
  const showDaemonCleanup = liveDuplicates.length > 0;
  const local = !!daemonId && selected?.daemon_id === daemonId && selected?.owner_id === user.id;
  const tokens = starters.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const speedOptions = resolvedModel?.service_tiers ?? [];
  const supportsStandard = resolvedModel?.supports_explicit_standard_service_tier;
  const speed = tier && (speedOptions.some((option) => option.id === tier) || (tier === "default" && supportsStandard)) ? tier : "";
  const save = useTeamAction(async(data: CreateAgentRequest) => {
    return teamApi.createAgent({...data,...prepareAgentResources(resources),mcp_server_ids:mcpServerIds});
  });
  const clean = useTeamAction(async () => {
    const selectedDaemon = selected?.daemon_id;
    const offlineDaemonIds = new Set(liveDuplicates.flatMap((item) => item.offlineDaemonIds));
    await pruneStaleRuntimes(workspace.id);
    if (selectedDaemon && offlineDaemonIds.has(selectedDaemon)) setId("");
    retry();
  });
  const mountedToolsValid = mcpServerIds.every(id=>teamMcp.data?.some(t=>t.id===id && ["allowed","project"].includes(t.team_availability?.state??"")));
  const isTeamModel = model.startsWith("team-model:");
  const selectedModel = catalog.data?.models.find(m=>`team-model:${m.id}`===model);
  const modelValid = (!hosted && !isTeamModel) || !model || (selectedModel?.enabled && catalog.data?.providers.some(p=>p.id===selectedModel.providerId && p.hasApiKey));
  const draftValid = available && mountedToolsValid && modelValid && !privateRuntimeConflict && !!name.trim() && tokens.length <= 3 && tokens.every((line) => [...line].length <= 4000) && (access !== "members" || grants.length > 0);
  const updateRuntime = (runtimeId: string) => {
    if (id !== runtimeId) {
      setId(runtimeId);
      setModel("");
      setTier("");
      setResolvedModel(undefined);
    }
  };
  const updateSelection = (runtime: AgentRuntime) => updateRuntime(runtime.id);
  const submit = () => {
    if (step === 1 && available) setStep(2);
    if (step !== 2 || !draftValid || save.isPending) return;
    save.mutate({
      runtime_id: id,
      avatar_url: directoryAvatarImage(avatar),
      name: name.trim(),
      description: description.trim(),
      instructions,
      conversation_starters: tokens.map((line) => ({ label: [...line].slice(0, 80).join(""), prompt: line })),
      model: model.trim(),
      ...(speed ? { service_tier: speed } : {}),
      permission_mode: access === "private" ? "private" : "public_to",
      invocation_targets: access === "workspace" ? [{ target_type: "workspace" }]
        : access === "members" ? grants.map((target_id) => ({ target_type: "member", target_id })) : [],
    }, { onSuccess: () => setStep(3) });
  };
  const dismiss = () => { if (!save.isPending && !clean.isPending) close(); };
  useLayoutEffect(() => {
    const anchor = marker.current?.closest(".wb-main");
    if (!anchor || !panel) return;
    // The portalled dialog may mount a render after the workspace marker.
    const place = () => {
      const rect = anchor.getBoundingClientRect();
      Object.assign(panel.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(anchor);
    window.addEventListener("resize", place);
    return () => { observer.disconnect(); window.removeEventListener("resize", place); };
  }, [panel]);
  useLayoutEffect(() => {
    if (body.current) body.current.scrollTop = 0;
    if (step === 1) searchInput.current?.focus({ preventScroll: true });
    if (step === 2) nameInput.current?.focus({ preventScroll: true });
    if (step === 3) viewAgent.current?.focus({ preventScroll: true });
  }, [step]);
  const filter = search.trim().toLocaleLowerCase();
  const match = (...values: string[]) => values.join(" ").toLocaleLowerCase().includes(filter);
  function runtimeOption(runtime: AgentRuntime, label = runtimeName(runtime)) {
    const version = runtime.metadata?.cli_version;
    const onlyShared = otherMembersMachine(runtime);
    return <label className="mw-agent-runtime-option" key={runtime.id} data-checked={runtime.id === id}>
      <ProviderLogo provider={runtime.provider === "qoder_cloud" ? "qoder" : runtime.provider} size={22}/>
      <strong>{label}</strong>
      {typeof version === "string" && <small>{version}</small>}
      {runtime.status !== "online" && <small>离线</small>}
      {onlyShared && <small>仅供团队共享智能体</small>}
      <input type="radio" name="agent-runtime" aria-label={label} checked={id === runtime.id} disabled={runtime.status !== "online" || (onlyShared && !manage)} onChange={() => updateSelection(runtime)}/>
    </label>;
  }
  return <>
    <span hidden ref={marker}/>
    <Dialog.Root open onOpenChange={(open) => { if (!open) dismiss(); }}>
      <Dialog.Portal>
        <Dialog.Backdrop className="mw-agent-wizard-backdrop"/>
        <Dialog.Popup ref={setPanel} className="mw-agent-wizard" initialFocus={() => searchInput.current} finalFocus={() => trigger?.isConnected ? trigger : null}>
          <form onSubmit={(event) => { event.preventDefault(); submit(); }}>
            <header>
              <Dialog.Title>创建智能体</Dialog.Title>
              <ol aria-label="创建智能体步骤">
                {["选择运行端与 Agent Harness", "配置职责与权限", "完成"].map((label, i) => <li key={label} aria-current={step === i + 1 ? "step" : undefined} data-done={step > i + 1}><span>{step > i + 1 ? <Check size={13}/> : i + 1}</span>{label}</li>)}
              </ol>
              <button type="button" className="mw-agent-wizard-close" aria-label="关闭弹窗" disabled={save.isPending || clean.isPending} onClick={dismiss}><X size={20}/></button>
            </header>
            <div className="mw-agent-wizard-body" ref={body}>
              {step === 1 && <>
                <div className="mw-agent-wizard-title"><h2>这个智能体在哪里运行？</h2><label><Search size={16}/><input ref={searchInput} value={search} onChange={(e) => setSearch(e.target.value)} placeholder="搜索 harness 或机器" aria-label="搜索 harness 或机器"/></label></div>
                {showDaemonCleanup && (
                  <div className="mw-daemon-cleanup" role="status">
                    <div>
                      <strong>检测到重复的本机 harness 注册</strong>
                      <p>
                        「{liveDuplicates[0]?.machineName || "本机"}」同时出现全离线与部分可用两套列表，通常是拉代码 / 切分支后旧守护进程未注销。可删除失效离线运行时，或到团队设置 → 守护进程管理。
                      </p>
                    </div>
                    <Action disabled={clean.isPending} onClick={() => clean.mutate()}>
                      {clean.isPending ? "清理中…" : "清理失效注册"}
                    </Action>
                  </div>
                )}
                <Failure error={clean.error}/>
                <div role="radiogroup" aria-label="运行时">
                  {platform && match("团队云端执行节点 平台托管 MobileWork") && <section className="mw-agent-runtime-group">
                    <h3>团队云端执行节点</h3>
                    <div className="mw-agent-machine"><label className="mw-agent-runtime-option" data-checked={hosted}>
                      <Server size={22}/><strong>团队云端执行节点</strong>
                      <small>{hostedReady ? "平台托管 · 默认" : "执行端未就绪"}</small>
                      <input type="radio" name="agent-runtime" aria-label="团队云端执行节点" checked={hosted} disabled={!hostedReady} onChange={() => updateRuntime(platform.agentId)}/>
                    </label></div>
                  </section>}
                  {!!remoteNodes.data?.length && <section className="mw-agent-runtime-group">
                    <h3>远程 24 小时助手</h3>
                    {remoteNodes.data.filter(item => match(item.name, item.capabilities.model || "")).map(item => <label key={item.id} className="mw-agent-runtime-option" data-checked={id === item.id}>
                      <Server size={22}/><strong>{item.name}</strong>
                      <small>{item.status === "online" ? item.capabilities.model || "在线" : "未就绪"}</small>
                      <input type="radio" name="agent-runtime" aria-label={item.name} checked={id === item.id} disabled={item.status !== "online"} onChange={() => updateRuntime(item.id)}/>
                    </label>)}
                  </section>}
                  <Failure error={remoteNodes.error}/>
                  <section className="mw-agent-runtime-group"><h3>机器 <span>{machines.size}</span></h3>
                    <p>成员机器通过系统级读取隔离验证后才能领取团队任务。当前可选团队云端执行节点。</p>
                    <Failure error={error} retry={retry}/>
                    {loading && <p role="status">正在读取运行时…</p>}
                    {[...machines].map(([key, rows]) => {
                      const machine = machineName(rows);
                      const visible = rows.filter((r) => match(machine, runtimeName(r), r.provider));
                      if (!visible.length) return null;
                      const online = rows.some((r) => r.status === "online");
                      return <div className="mw-agent-machine" key={key}>
                        <div className="mw-agent-machine-heading"><Monitor size={20}/><strong>{machine}</strong><small>{rows[0].owner_id === user.id ? "你" : ownerName(rows[0].owner_id)} · {rows.length} 个 harness</small><span className="mw-agent-online" data-online={online}><i/>{online ? "在线" : "离线"}</span></div>
                        {visible.map((r) => runtimeOption(r))}
                      </div>;
                    })}
                    {!loading && ![...machines.values()].some((rows) => rows.some((r) => match(machineName(rows), runtimeName(r), r.provider))) && <p>{filter ? "未找到匹配的机器" : "暂无可用机器"}</p>}
                    <div className="mw-agent-runtime-help"><span>{unavailableMachineCount > 0 ? `另有 ${unavailableMachineCount} 台机器未向你开放` : ""}</span></div>
                  </section>
                </div>
              </>}
              {step === 2 && <fieldset className="mw-agent-config" disabled={save.isPending}>
                <h2>配置专职智能体</h2>
                <section><h3>身份与职责指令</h3>
                  <div className="mw-agent-colors" role="group" aria-label="智能体头像">{directoryAvatarPalette.map(([label, background, color], i) => <button type="button" key={label} aria-label={`选择${label}头像`} aria-pressed={avatar === i} onClick={() => setAvatar(i)}><span style={{ background, color }}><Bot size={22}/></span></button>)}</div>
                  <Field label="名称"><Input ref={nameInput} aria-label="名称" required value={name} maxLength={50} placeholder="例如：发布复盘分析智能体" onChange={(e) => setName(e.target.value)}/></Field>
                  <Field label="职责描述"><Textarea className="mw-agent-description" rows={3} maxLength={255} value={description} placeholder="一句话说明它擅长处理什么工作" onChange={(e) => setDescription(e.target.value)}/></Field>
                  <Field label="工作指令（工作规范与交付标准）"><Textarea rows={3} value={instructions} placeholder="告诉智能体如何工作、需要遵守哪些口径与交付要求…" onChange={(e) => setInstructions(e.target.value)}/></Field>
                </section>
                <section><h3>运行引擎、工具能力与可见权限</h3>
                  <div className="mw-agent-selected-runtime">{hosted ? <Server size={18}/> : <Monitor size={18}/>}<div><strong>{hosted ? "MobileWork 云端" : remote ? remote.name : selected ? runtimeName(selected) : "运行时不可用"}</strong><small>{hosted ? "团队云端执行节点" : remote ? "远程 24 小时助手" : selected ? (selected.provider === "qoder_cloud" ? "云端工作区" : machineName(machines.get(machineKey(selected)) ?? [selected])) : "请重新选择"}</small></div><Action type="button" onClick={() => setStep(1)}>更换运行端 / Harness</Action></div>
                  <div className="mw-agent-config-grid">
                    {hosted ? <Field label="默认模型"><HostedModelPicker value={model} onChange={setModel}/></Field> : remote
                      ? <Field label="默认模型"><HostedModelPicker value={model} onChange={setModel} defaultLabel={remote.capabilities.model ? `节点默认（${remote.capabilities.model}）` : "节点默认模型"}/></Field>
                      : <>
                        <div className="team-field"><span>模型</span><ModelPicker key={id} runtimeId={id} online={available} provider={selected?.provider} local={local} value={model} onChange={(value) => { setModel(value); setTier(""); }} onResolvedModel={setResolvedModel}/></div>
                        <Field label="速度"><select value={speed} onChange={(e) => setTier(e.target.value)} disabled={!speedOptions.length && !supportsStandard}><option value="">运行时默认</option>{speedOptions.map((item) => <option key={item.id} value={item.id}>{["priority", "fast"].includes(item.id) ? "快速" : item.name}</option>)}{supportsStandard && !speedOptions.some((item) => item.id === "default") && <option value="default">标准</option>}</select></Field>
                      </>}
                    <Field label="可见范围与权限"><select value={access} onChange={(e) => setAccess(e.target.value)}><option value="private">仅自己（个人私有）</option>{manage && <><option value="workspace">整个工作区（团队共享）</option><option value="members">指定成员</option></>}</select></Field>
                  </div>
                  {!modelValid && <p role="alert">当前模型不可用，请重新选择。</p>}
                  {privateRuntimeConflict && <p role="alert">私有智能体无法绑定其他成员的机器。请选择自己的机器、团队云端执行节点或调整智能体的共享范围。</p>}
                  {access === "members" && <fieldset className="mw-agent-access"><legend>选择可运行此智能体的成员</legend>{members.length ? members.map((member) => <label key={member.id}><input type="checkbox" checked={grants.includes(member.id)} onChange={(e) => setGrants(e.target.checked ? [...grants, member.id] : grants.filter((grant) => grant !== member.id))}/>{member.name}</label>) : <p>暂无可选成员</p>}</fieldset>}
                  <section className="mw-agent-tool-picker">
                    <Failure error={teamMcp.error}/>
                    {!mountedToolsValid && <p role="alert">有工具不再可用。<button type="button" onClick={()=>setMcpServerIds([])}>清空工具选择</button></p>}
                    <fieldset disabled={save.isPending || teamMcp.isPending}>
                      <legend>工具与 MCP · 已选 {mcpServerIds.length}/16</legend>
                      {teamMcp.data?.filter(tool => tool.transport === "http").map(tool =>
                        <label key={tool.id}>
                          <input type="checkbox" disabled={!mcpServerIds.includes(tool.id) && (mcpServerIds.length>=16 || !["allowed","project"].includes(tool.team_availability?.state??""))} checked={mcpServerIds.includes(tool.id)} onChange={event => {
                            const enabled = event.target.checked;
                            setMcpServerIds(ids => enabled ? [...ids, tool.id] : ids.filter(id => id !== tool.id));
                          }}/>
                          <span>{tool.name}{toolAvailabilityHint(tool.team_availability?.state)}</span>
                        </label>)}
                      {teamMcp.data && !teamMcp.data.some(tool => tool.transport === "http") && <p>暂无可挂载的团队工具。</p>}
                    </fieldset>
                  </section>
                  <AgentResourcePicker value={resources} onChange={setResources} disabled={save.isPending}/>
                </section>
                <section>
                  <Field label="对话开场建议（可选）"><Textarea rows={2} value={starters} maxLength={12000} placeholder="每行一条开场建议" onChange={(e) => setStarters(e.target.value)}/></Field>
                  {tokens.length > 3 && <p role="alert">最多添加三条开场建议</p>}
                  {tokens.some((line) => [...line].length > 4000) && <p role="alert">每条开场建议最多 4000 个字符</p>}
                </section>
                {!available && <p role="alert">运行时当前不可用，请重新选择。</p>}
                <Failure error={save.error}/>
              </fieldset>}
              {step === 3 && save.data && <div className="mw-agent-success">
                <span><Check size={30}/></span><h2>{memberMachine ? "智能体已创建" : "智能体已准备就绪"}</h2><p>{memberMachine
                  ? `${save.data.name} 已绑定机器，正在等待系统级读取隔离验证。`
                  : `${save.data.name} 已创建，可以开始对话或分配工作。`}</p>
                <div><AvatarArtwork value={save.data.avatar_url} size={44} fallback={<Bot size={22}/>}/><strong>{save.data.name}</strong><small>{hosted ? "团队云端执行节点" : remote ? "远程 24 小时助手" : selected ? providerDisplayName(selected.provider) : "运行时"} · {hosted ? hostedModelName(catalog.data,save.data.model) : save.data.model || "运行时默认"}</small></div>
              </div>}
            </div>
            {step === 2 && memberMachine && <p className="mw-agent-dispatch-status" role="status">
              当前机器可绑定，暂不能领取团队任务。需要立即执行时，请更换为团队云端执行节点。
            </p>}
            <footer><small>第 {step} 步，共 3 步</small>
              {step === 1 && <Action type="button" onClick={() => setPairOpen(true)}>接入新运行时</Action>}
              {step === 2 && <Action type="button" disabled={save.isPending} onClick={() => setStep(1)}>上一步</Action>}
              {step < 3 && <Action type="button" disabled={save.isPending} onClick={dismiss}>取消</Action>}
              {step < 3 ? <Action primary type="submit" disabled={step === 1 ? !available : !draftValid || save.isPending}>{step === 1 ? "下一步" : save.isPending ? "正在创建…" : "创建智能体"}</Action>
                : <button type="button" ref={viewAgent} className="mw-agent-view" onClick={() => { if (save.data) openAgent(save.data.id); }}>查看智能体</button>}
            </footer>
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
    {pairOpen && <RunnerPairModal manage={manage} close={() => setPairOpen(false)} onClaimed={(claimed) => {
      void remoteNodes.refetch();
      updateRuntime(claimed.id);
    }}/>}
  </>;
}
