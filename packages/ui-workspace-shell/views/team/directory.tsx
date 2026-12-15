import { useState, type MouseEvent } from "react";
import { ArrowRight, Bot, ChevronRight, Crown, List, Monitor, Plus, Search, Sparkles, Users } from "../icons";
import { Grid2X2 } from "lucide-react";
import { Action } from "./ui";
import { AvatarArtwork } from "./workspace-avatar";
import "./directory.css";

export interface DirectoryItem {
  id: string;
  name: string;
  description: string;
  owner: string;
  mine: boolean;
  first: string;
  second: string;
  status?: "在线" | "离线" | "已归档" | "状态未知";
  builtin?: boolean;
  archived?: boolean;
  members?: number;
  people?: {id:string;label:string;agent:boolean}[];
  squadCount?:number;
  avatar?: string | null;
  visibility?: string;
  capabilities?: string[];
}

const workSummary = "团队自带的云端智能体，全天候在线、开箱即用，负责进展查询与实时看板、群聊总结与建任务、后台主动巡检与操作引导。默认不访问个人本地文件，不代办成员与团队权限变更。";

export function Directory({
  kind,
  items,
  scope,
  onScope,
  onCreate,
  onAssist,
  onOpen,
  loading,
  teamAgents = false,
}: {
  kind: "智能体" | "小队";
  items: DirectoryItem[];
  scope: string;
  onScope: (scope: string) => void;
  onCreate?: (target: HTMLElement) => void;
  onAssist?: () => void;
  onOpen: (id: string) => void;
  loading: boolean;
  teamAgents?: boolean;
}) {
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("全部状态");
  const [layout, setLayout] = useState("grid");
  const squads = kind === "小队";
  const Icon = squads ? Users : Bot;
  const all = "全部" + kind;
  const scopes = squads ? [all, "我创建的"] : [all, "我的", "已归档"];
  const visible = items.filter((item) => {
    if (!!item.archived !== (scope === "已归档")) return false;
    if (scope !== all && scope !== "已归档" && !item.mine) return false;
    if (
      !squads &&
      scope !== "已归档" &&
      status !== "全部状态" &&
      item.status !== status
    )
      return false;
    return [item.name, item.description, item.second, item.visibility, item.builtin ? workSummary : "", ...(item.capabilities ?? [])]
      .join(" ")
      .toLocaleLowerCase()
      .includes(search.trim().toLocaleLowerCase());
  });
  function clear() {
    setSearch("");
    setStatus("全部状态");
  }
  const filtered = !!search || status !== "全部状态";
  const work = teamAgents ? visible.find((item) => item.builtin) : undefined;
  const cards = visible.filter((item) => item !== work);
  const onlineCount = visible.filter((item) => item.status === "在线").length;
  return (
    <section className="mw-directory" data-team-agents={teamAgents || undefined} data-squads={squads || undefined}>
      <header data-guide-target={squads ? "squads-header" : "agents-header"}>
        <div>
          <h1>{squads ? "智能体小队" : kind}</h1>
          {squads && <p>将多个不同专长的专职智能体编成协同小队，并行分工、交叉校对并汇总交付整套成果。</p>}
          {teamAgents && <p>管理当前团队自带的云端智能体（团队助手）与专职智能体，并从「能力库」按需挂载技能与工具。</p>}
        </div>
        <div className="team-actions">
        {onAssist && <Action onClick={onAssist}><Sparkles size={15}/>AI 辅助完善配置</Action>}
        {onCreate && <Action primary onClick={(event) => onCreate(event.currentTarget)} data-guide-target={squads ? "squads-create" : "agents-create"}>
          <Plus size={16} />
          创建{kind}
        </Action>}
        </div>
      </header>
      <div className="directory-toolbar">
        <div className="directory-scopes" role="group" aria-label="查看范围" data-guide-target={squads ? "squads-scopes" : "agents-scopes"}>
          {scopes.map((value) => (
            <button
              type="button"
              key={value}
              aria-pressed={scope === value}
              onClick={() => onScope(value)}
            >
              {value}
            </button>
          ))}
        </div>
        <div className="directory-filters">
          <label>
            <Search size={15} />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={
                squads ? "搜索小队名称、描述" : teamAgents ? "搜索名称、描述或能力" : "搜索名称、描述或模型"
              }
            />
          </label>
          {!squads && scope !== "已归档" && (
            <select
              aria-label="状态"
              value={status}
              onChange={(e) => setStatus(e.target.value)}
            >
              {["全部状态", "在线", "离线", "状态未知"].map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
          )}
          <div className="directory-layout" role="group" aria-label="布局">
            <button
              type="button"
              aria-pressed={layout === "grid"}
              aria-label="卡片"
              onClick={() => setLayout("grid")}
            >
              <Grid2X2 size={15} />
            </button>
            <button
              type="button"
              aria-pressed={layout === "list"}
              aria-label="列表"
              onClick={() => setLayout("list")}
            >
              <List size={15} />
            </button>
          </div>
          {!squads && scope !== "已归档" && (!teamAgents || filtered) && (
            <button type="button" className="directory-clear" disabled={!filtered} onClick={clear}>
              清除
            </button>
          )}
        </div>
      </div>
      <div className="directory-body">
        {(teamAgents || squads) && !loading && <div className="directory-count">
          共 {visible.length} 个{kind}{teamAgents && scope !== "已归档" && <span>{onlineCount} 个在线</span>}
        </div>}
        {loading ? (
          <p className="directory-empty">加载中…</p>
        ) : !visible.length ? (
          <div className="directory-blank">
            <h2>
              {filtered
                ? "没有匹配的" + kind
                : "这里还没有" + kind}
            </h2>
            <p>
              {filtered
                ? "试试其他关键词，或清除筛选条件。"
                : "创建你的协作者，开始组织工作。"}
            </p>
            {(filtered || onCreate) && <Action onClick={(event: MouseEvent<HTMLButtonElement>) => filtered ? clear() : onCreate?.(event.currentTarget)}>
              {filtered ? "清除筛选" : "创建" + kind}
            </Action>}
          </div>
        ) : <>
          {work && <section className="directory-work">
            <div className="directory-group-heading">
              <h2>团队默认云端智能体（团队助手）</h2><b>1</b>
              <span>全天候在线 · 开箱即用，负责进展查询、实时看板、群聊建任务与主动巡检</span>
            </div>
            <button type="button" className="directory-work-card" onClick={() => onOpen(work.id)}>
              <span className="directory-work-avatar"><AvatarArtwork value={work.avatar} size={28} fallback={<Bot size={25}/>}/></span>
              <span className="directory-work-copy">
                <span className="directory-work-title"><strong>{work.name}</strong><b>云端智能体 · 全天候在线</b>
                  <small data-status={work.status}>{work.status}</small></span>
                <span>{work.description || workSummary}</span>
                <span className="directory-tags"><span>开箱即用</span><span>不访问个人本地文件</span><span>不代改成员与权限</span></span>
              </span>
              <span className="directory-work-link">查看配置与指令<ChevronRight size={14}/></span>
            </button>
          </section>}
          {teamAgents && cards.length > 0 && scope !== "已归档" && <div className="directory-specialists">
            <div className="directory-group-heading">
              <h2>专职智能体（跨云端与本机 · 多 Agent Harness 统一纳管）</h2><b>{cards.length}</b>
            </div>
            <p>支持将 MobileWork、Mobile Coder、Claude Code、Codex、OpenClaw 等不同引擎纳管到团队中按需创建，区分团队共享与个人私有</p>
          </div>}
          {cards.length > 0 && (layout === "grid" ? (
          <div className="directory-grid">
            {cards.map((i) => {
              const memberCount = i.members ?? 0;
              const allAgents = !!memberCount && i.people?.length === memberCount && i.people.every((person) => person.agent);
              const squadSize = allAgents ? `${memberCount} 个智能体` : `${memberCount} 位成员`;
              return (
                <button key={i.id} type="button" className="directory-card" onClick={() => onOpen(i.id)}>
                  <div className="directory-card-top">
                    <b className="directory-icon">
                      <AvatarArtwork value={i.avatar} size={22} fallback={<Icon size={22} />}/>
                    </b>
                    <h2>{i.name}</h2>
                    <small data-status={squads?undefined:i.status}>
                      {squads ? squadSize : i.status}
                    </small>
                  </div>
                  <p>{i.description || "尚未添加描述"}</p>
                  {squads ? <>
                    <div className="directory-leader"><Crown size={16}/><span>协调队长</span><b aria-hidden="true"><Bot size={16}/></b><strong>{i.first}</strong></div>
                    <div className="directory-members">{i.people?.slice(0,5).map(person=><span key={person.id} data-human={!person.agent} title={person.label}>{person.agent?<Bot size={13}/>:person.label.slice(0,1)}</span>)}<small>{allAgents ? squadSize + "协同编组" : squadSize}</small></div>
                  </> : <>
                    <div className="directory-tags">
                      {i.builtin && <span>系统内置</span>}
                      {i.visibility && <span data-visibility>{i.visibility}</span>}
                      {i.capabilities?.slice(0, 3).map((label) => <span key={label} title={label}>{label}</span>)}
                    </div>
                    <div className="directory-meta"><span><Monitor size={14}/>{i.first}</span><span><Sparkles size={14}/>{i.second}</span></div>
                  </>}
                  <footer>
                    <span>{i.mine ? "我创建的" : i.owner + " 创建"}{i.squadCount!==undefined&&" · "+i.squadCount+" 个小队"}</span>
                    <span>
                      {squads ? "查看小队" : "查看详情"}{" "}
                      {squads ? <ChevronRight size={13} /> : <ArrowRight size={13} />}
                    </span>
                  </footer>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="directory-table">
            <table>
              <thead>
                <tr>
                  {[
                    kind,
                    squads ? "队长" : "状态",
                    squads ? "成员" : "运行时",
                    squads ? "创建者" : "模型",
                    "",
                  ].map((s, n) => (
                    <th key={n}>{s}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
            {cards.map((i) => (
                  <tr key={i.id}>
                    <td>
                      <button onClick={() => onOpen(i.id)}>
                        <AvatarArtwork value={i.avatar} size={18} fallback={<Icon size={18} />}/>
                        {i.name}
                      </button>
                      <small>{i.description}</small>
                    </td>
                    <td>{squads ? i.first : i.status}</td>
                    <td>{squads ? i.members + " 位成员" : i.first}</td>
                    <td>{squads ? i.owner : i.second}</td>
                    <td>
                      <button
                        aria-label={"查看" + i.name}
                        onClick={() => onOpen(i.id)}
                      >
                        <ArrowRight size={15} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
        </>}
      </div>
    </section>
  );
}
