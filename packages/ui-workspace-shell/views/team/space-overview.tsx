import {useWorkModelReadiness} from "../workbench/model-availability";
import type { LucideIcon } from "lucide-react";
import {
  ArrowLeft,
  ArrowUpRight,
  Bot,
  Check,
  Copy,
  Info,
  MonitorCog,
  Pencil,
  Server,
  ShieldCheck,
  Users,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { teamApi, useTeam, useTeamQuery } from "./client";
import { Failure } from "./ui";
import { TeamSettings } from "./team-settings";
import { useTeamPeople } from "./tasks";
import { AvatarArtwork } from "./workspace-avatar";
import { settingsRuntimeList } from "./settings-scope";
import { WorkPatrolSettings } from "./work-patrol";
import "./space-overview.css";
function Metric({
  icon: Icon,
  label,
  value,
  hint,
  action,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  value: number | string;
  hint: string;
  action: string;
  onClick: () => void;
}) {
  return (
    <button type="button" className="space-metric" onClick={onClick}>
      <span className="space-metric-main">
        <Icon size={18} className="space-metric-icon" />
        <span>
          <span className="space-metric-value"><strong>{value}</strong><small>{label}</small></span>
          <span className="space-metric-hint">{hint}</span>
        </span>
      </span>
      <span className="space-metric-action">{action}<ArrowUpRight size={13}/></span>
    </button>
  );
}

export function SpaceOverview({
  edit,
  members,
  daemon,
}: {
  edit: () => void;
  members: () => void;
  daemon: () => void;
}) {
  const workModel = useWorkModelReadiness();
  const { workspace: team, user } = useTeam(),
    people = useTeamPeople();
  const runtimes = useTeamQuery(["runtimes"], () =>
    teamApi.listRuntimes({ workspace_id: team.id }),
  );
  // Trust ListAgents visibility for roster counts — same as the agents directory.
  const agents = (people.agents.data || []).filter(
    (a) =>
      !a.archived_at &&
      (a.system_key !== "mobilework" || (team.kind==="personal" ? !!a.owner_id : !a.owner_id)),
  );
  const squads = (people.squads.data || []).filter((s) => !s.archived_at);
  const machines = new Map<string, boolean>();
  for (const runtime of settingsRuntimeList(runtimes.data || [], user.id)) {
    if (team.kind !== "personal" && runtime.provider === "qoder_cloud") continue;
    if (runtime.id === workModel?.platformNode?.agentId) continue;
    const key = runtime.daemon_id || runtime.id;
    machines.set(key, machines.get(key) || runtime.status === "online");
  }
  if (workModel?.platformNode) machines.set(workModel.platformNode.agentId, workModel.platformReady === true);
  const activeAgents = agents.filter(
    (a) =>
      (a.system_key === "mobilework" && workModel?.modelReady === true) ||
      (runtimes.data?.find((r) => r.id === a.runtime_id)?.status ||
        a.runtime_availability) === "online",
  ).length;
  const onlineMachines = [...machines.values()].filter(Boolean).length;
  const manage = people.role === "owner" || people.role === "admin";
  const role =
    people.role === "owner"
      ? "所有者"
      : people.role === "admin"
        ? "管理员"
        : "成员";
  const memberCount = people.members.data?.length ?? "—";
  const [copyState, setCopyState] = useState("");
  const [params, setParams] = useSearchParams();
  const runtimeSection = useRef<HTMLElement>(null);
  useEffect(() => {
    if (params.get("section") === "work-patrol") {
      document.getElementById("work-patrol-settings")?.scrollIntoView({block:"nearest"});
    }
  }, [params]);
  useEffect(() => {
    if (copyState !== "已复制") return;
    const timer = window.setTimeout(() => setCopyState(""), 1600);
    return () => window.clearTimeout(timer);
  }, [copyState]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(team.id);
      setCopyState("已复制");
    } catch {
      setCopyState("复制失败，可选择空间标识手动复制");
    }
  }
  const teamRuntime = team.kind !== "personal";
  if (teamRuntime && (params.get("section") === "runtime" || params.has("machine"))) {
    return (
      <div className="space-page space-machine-page">
        <button type="button" className="space-secondary-action space-machine-back" onClick={() => {
          setParams({view: "settings"});
        }}>
          <ArrowLeft size={14} />返回协作空间
        </button>
        <header className="space-machine-heading">
          <div>
            <h1>运行机器与运行时</h1>
            <p>管理当前团队接入的本机、远程机器及其承载的执行引擎与运行时状态。</p>
          </div>
          {runtimes.data && <span className="space-runtime-status"><i />{onlineMachines} / {machines.size} 台机器在线</span>}
        </header>
        <div className="space-runtime-frame">
          <TeamSettings section="runtime" embedded />
        </div>
      </div>
    );
  }
  return (
    <div className="space-page">
      <header className="design-module-header space-module-header">
        <div>
          <h1>协作空间</h1>
          <p>查看当前团队的协作资源入口、空间背景资料与运行状态。</p>
        </div>
        <span className="space-role"><ShieldCheck size={14} />{role}</span>
      </header>
      <div className="space-body">
        <Failure
          error={
            people.members.error ||
            people.agents.error ||
            people.squads.error ||
            runtimes.error
          }
        />
        <section className="space-identity">
          <div className="space-avatar" data-tone={"blue"}>
            <AvatarArtwork value={team.avatar_url} fallback={team.name.slice(0, 1)} />
          </div>
          <div className="space-identity-copy">
            <div>
              <h2>{team.name}</h2>
            </div>
            <p>
              {team.description ||
                "尚未填写团队简介。"}
            </p>
          </div>
          <button className="space-secondary-action" onClick={edit}>
            <Pencil size={15} />
            {manage ? "编辑空间资料" : "查看空间资料"}
          </button>
        </section>
        <div className="space-metrics">
          <Metric
            icon={Users}
            label="协作成员"
            value={memberCount}
            hint={user.name + " 当前在线"}
            action={manage ? "管理成员" : "查看成员"}
            onClick={members}
          />
          <Metric
            icon={Bot}
            label="智能体"
            value={people.agents.data ? agents.length : "—"}
            hint={activeAgents + " 个在线（含云端 Work）"}
            action="查看智能体"
            onClick={() => setParams({view:"agents"})}
          />
          <Metric
            icon={Users}
            label="小队"
            value={people.squads.data ? squads.length : "—"}
            hint="按目标组织协作"
            action="查看小队"
            onClick={() => setParams({view:"squads"})}
          />
          <Metric
            icon={MonitorCog}
            label="运行机器"
            value={runtimes.data ? machines.size : "—"}
            hint={onlineMachines + " 台在线"}
            action="管理机器与运行时"
            onClick={() => {
              if (teamRuntime) setParams({view: "settings", section: "runtime"});
              else {
                runtimeSection.current?.scrollIntoView();
                runtimeSection.current?.focus({preventScroll: true});
              }
            }}
          />
        </div>
          <section className="space-panel">
            <header>
              <span className="space-panel-icon">
                <Info size={17} />
              </span>
              <div>
                <h3>空间资料</h3>
                <p>成员与智能体共享的团队背景与协作默认约定{manage ? "（点击右上角「编辑空间资料」维护）" : ""}。</p>
              </div>
            </header>
            <dl className="space-facts">
              <div>
                <dt>空间名称</dt>
                <dd>{team.name}</dd>
              </div>
              <div>
                <dt>空间标识</dt>
                <dd>
                  <code>{team.id}</code>
                  <button
                    aria-label="复制空间标识"
                    title={copyState || "复制空间标识"}
                    onClick={copy}
                  >
                    {copyState === "已复制" ? (
                      <Check size={14} />
                    ) : (
                      <Copy size={14} />
                    )}
                  </button>
                  <span role="status" className="space-copy-feedback">{copyState}</span>
                </dd>
              </div>
              <div>
                <dt>智能体上下文</dt>
                <dd>
                  {team.context ||
                    "尚未设置。可补充业务背景、目标用户与团队协作约定。"}
                </dd>
              </div>
              <WorkPatrolSettings manage={manage}/>
            </dl>
          </section>
        {!teamRuntime && <section
          ref={runtimeSection}
          tabIndex={-1}
          className="space-runtime"
          aria-labelledby="space-runtime-title"
        >
          <header>
            <div className="space-runtime-title">
              <span>
                <Server size={18} />
              </span>
              <div>
                <h2 id="space-runtime-title">运行时</h2>
                <p>配置本机、远程机器与云端执行环境，查看连接状态与负载。</p>
              </div>
            </div>
            <div className="space-runtime-aside">
              <span className="space-runtime-status"><i />{onlineMachines} 台机器在线</span>
              <button type="button" className="space-secondary-action" onClick={daemon} data-guide-target="space-daemon">
                <Server size={15} />守护进程管理
              </button>
            </div>
          </header>
          <div className="space-runtime-frame">
            <TeamSettings section="runtime" embedded />
          </div>
        </section>}
      </div>
    </div>
  );
}
