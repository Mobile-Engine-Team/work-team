import { useEffect, useRef, useState, type ReactNode } from "react";
import { ApiError, errorCode } from "@multica/core/api";
import { providerDisplayName } from "@multica/core/runtimes/display";
import { RuntimeAccessRevocationPlanSchema } from "@multica/core/api/schemas";
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { request } from "../workbench/api";
import { useWorkModelReadiness } from "../workbench/model-availability";
import { useSearchParams } from "react-router-dom";
import { SquareTerminal, Bot, Check, ChevronDown, ChevronRight, Pencil, MoreHorizontal, RefreshCw, ScrollText, ShieldCheck, Square, Cpu, Laptop, PanelRight, Plus, Server, Wifi, WifiOff } from "../icons";
import type { Agent, AgentRuntime } from "@multica/core/types";
import { teamApi, text, useTeam, useTeamAction, useTeamQuery } from "./client";
import { memberPrimary, memberSearchText } from "./member-display";
import {
  enableTeamDaemon,
  readDaemonLog,
  readTeamDaemon,
  stopTeamDaemon,
} from "./desktop";
import { Action, Failure, Field, Input, Modal } from "./ui";
import { QoderConnection } from "./qoder-connection";
import { RuntimeProfileForm } from "./runtime-profiles";
import { RemoteHost } from "./remote-host";
import { AvatarArtwork } from "./workspace-avatar";
import { Users } from "lucide-react";
import { findDuplicateMachineGroups } from "./daemon-registry";
import { useDevicePreferences } from "./device-preferences";
import { pruneStaleRuntimes } from "./model-catalog-api";

import codexLogo from "../../../../desktop/renderer/assets/codex.svg?inline";
import claudeLogo from "../../../../desktop/renderer/assets/claude.svg?inline";
import cursorLogo from "../../../../desktop/renderer/assets/cursor.svg?inline";
import qoderLogo from "../../../../desktop/renderer/assets/qoder.svg?inline";

const providerLogos: Record<string,string>={codex:codexLogo,claude:claudeLogo,cursor:cursorLogo,qoder:qoderLogo};
export function ProviderLogo({provider,size=16}:{provider:string;size?:number}) {
  const image=providerLogos[provider.startsWith("qoder") ? "qoder" : provider];
  return <span className="rt-provider-icon" role="img" aria-label={providerDisplayName(provider)} title={providerDisplayName(provider)}>
    {image ? <img src={image} alt="" width={size} height={size}/> : <Cpu size={size}/>}
  </span>;
}
type Runtime = AgentRuntime;
type Props = {
  runtimes: Runtime[];
  agents: Agent[];
  ownerName: (id: string | null) => string;
  manage: boolean;
  loading: boolean;
};
export function machineKey(r: Runtime) {
  return r.daemon_id || r.id;
}
export function machineName(rows: Runtime[]) {
  const first = rows[0];
  const shared =
    first.custom_name && rows.every((r) => r.custom_name === first.custom_name);
  return (
    (shared && first.custom_name) ||
    first.name.match(/\(([^)]+)\)$/)?.[1] ||
    first.device_info ||
    first.name
  );
}
export function runtimeName(r: Runtime) {
  return r.name.replace(/\s+\([^)]+\)$/, "");
}
function ConnectionState({ online }: { online: boolean }) {
  const Icon = online ? Wifi : WifiOff;
  return (
    <span className={"rt-status" + (online ? "" : " rt-offline")}>
      <Icon size={13} /> {online ? "在线" : "离线"}
    </span>
  );
}
function runtimeLimitText(runtimes: Runtime[]) {
  const limits = new Set(runtimes.map((runtime) => runtime.max_concurrent_tasks ?? null));
  if (limits.size > 1) return "按引擎配置";
  const limit = runtimes[0].max_concurrent_tasks;
  if (limit == null) return "未配置上限";
  return runtimes.length > 1 ? `每引擎上限 ${limit}` : `并发上限 ${limit}`;
}
function RuntimeUsage({ id }: { id: string }) {
  const [days, setDays] = useState(7);
  const usage = useTeamQuery(["runtime-usage", id, days], () =>
    teamApi.getRuntimeUsage(id, {
      days,
      tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
    }),
  );
  return (
    <section className="rt-section">
      <header>
        <h3>用量</h3>
        <select
          aria-label="统计周期"
          value={days}
          onChange={(e) => setDays(Number(e.target.value))}
        >
          <option value="7">最近 7 天</option>
          <option value="30">最近 30 天</option>
        </select>
      </header>
      <Failure error={usage.error} />
      {usage.isPending ? (
        <p>正在读取用量…</p>
      ) : usage.data?.length ? (
        <table>
          <thead>
            <tr>
              <th>日期</th>
              <th>模型</th>
              <th>输入 Token</th>
              <th>输出 Token</th>
            </tr>
          </thead>
          <tbody>
            {usage.data.map((v, i) => (
              <tr key={i}>
                <td>{v.date}</td>
                <td>{v.model}</td>
                <td>{v.input_tokens}</td>
                <td>{v.output_tokens}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        !usage.error && <p>此期间没有用量记录</p>
      )}
    </section>
  );
}
function RuntimeSettings({
  runtime,
  editable,
}: {
  runtime: Runtime;
  editable: boolean;
}) {
  const [limit, setLimit] = useState(
    String(runtime.max_concurrent_tasks ?? ""),
  );
  const [error, setError] = useState("");
  const saveLimit = useTeamAction(async () => {
    if (limit && (!/^\d+$/.test(limit) || +limit < 1 || +limit > 50)) {
      setError("请输入 1 至 50 的整数，或留空取消限制");
      return;
    }
    await teamApi.updateRuntime(runtime.id, {
      max_concurrent_tasks: limit ? Number(limit) : null,
    });
  });
  const {workspace,user} = useTeam();
  const [sharing, setSharing] = useState(false);
  const [memberQuery,setMemberQuery] = useState("");
  const [allowed,setAllowed] = useState<string[]>([]);
  const members = useTeamQuery(["members"],() => teamApi.listMembers(workspace.id),sharing);
  const visibility = runtime.visibility === "public" ? "public" : runtime.shared_with?.length ? "members" : "private";
  const openMembers = () => { setAllowed(runtime.shared_with || []);setMemberQuery("");setSharing(true); };
  const [plan, setPlan] =
    useState<z.output<typeof RuntimeAccessRevocationPlanSchema>>();
  const [pendingAllowed,setPendingAllowed] = useState<string[]>([]);
  const share = useTeamAction(
    async (choice: "private" | "public" | "members" | "confirm") => {
      const sharedWith = choice === "confirm" ? pendingAllowed : choice === "members" ? allowed : [];
      setPendingAllowed(sharedWith);
      try {
        if (choice === "confirm") {
          if (!plan) return;
          await teamApi.revokeRuntimeWorkspaceAccess(
            runtime.id,
            plan.agents.map((a) => a.id),
            plan.activeTaskIds,
            sharedWith,
          );
        } else {
          await teamApi.updateRuntime(runtime.id, { visibility: choice === "public" ? "public" : "private", shared_with:sharedWith });
        }
        setPlan(undefined);
        setSharing(false);
      } catch (error) {
        if (error instanceof ApiError && error.status === 409) {
          const parsed = RuntimeAccessRevocationPlanSchema.safeParse(
            error.body,
          );
          if (parsed.success) {
            setPlan(parsed.data);
            return;
          }
        }
        throw error;
      }
    },
  );
  return (
    <>
      <section className="rt-section">
        <header>
          <h3>访问权限</h3>
        </header>
        <div className="rt-card">
          <Field label="可见性">
            <select
              aria-label="运行时可见性"
              disabled={!editable || share.isPending}
              value={visibility}
              onChange={(e) => {
                if (e.target.value === "members") openMembers();
                else share.mutate(e.target.value === "public" ? "public" : "private");
              }}
            >
              <option value="private">私有</option>
              <option value="public">公开</option>
              <option value="members">指定成员</option>
            </select>
          </Field>
          <small>
            {runtime.visibility === "public"
              ? "当前工作区成员可以使用此运行时。"
              : runtime.shared_with?.length
                ? "仅所有者与获授权成员可以使用此运行时。"
                : "仅所有者可以使用此运行时。"}
          </small>
          {visibility === "members" && editable && <div className="rt-access-members"><span>共享给成员 · {runtime.shared_with?.length} 位成员</span><Action size="sm" onClick={openMembers}>编辑</Action></div>}
        </div>
        {!plan && (
          <Failure
            error={share.error}
            message={errorCode(share.error) === "member_machine_already_shared"
              ? "该电脑已共享给其他团队。请先在原团队取消所有运行时共享。"
              : undefined}
          />
        )}
      </section>
      <section className="rt-section">
        <header>
          <h3>并发</h3>
        </header>
        <div className="rt-card">
          <Field label="并发运行数">
            <Input
              aria-label="运行时并发上限"
              inputMode="numeric"
              placeholder="未限制"
              disabled={!editable}
              value={limit}
              onKeyDown={e => { if (e.key === "Enter" && !e.nativeEvent.isComposing && !saveLimit.isPending) saveLimit.mutate(); }}
              onChange={(e) => {
                setLimit(e.target.value);
                setError("");
              }}
            />
          </Field>
          <small>此运行时上所有智能体同时运行的上限（1–50）。留空表示不限制。</small>
          {editable && (
            <Action
              disabled={
                saveLimit.isPending ||
                limit === String(runtime.max_concurrent_tasks ?? "")
              }
              onClick={() => saveLimit.mutate()}
            >
              保存并发上限
            </Action>
          )}
          {error && <p role="alert">{error}</p>}
          <Failure error={saveLimit.error} />
        </div>
      </section>
      {sharing && !plan && <Modal title="共享给成员" onClose={() => { if(!share.isPending) setSharing(false); }}>
        <Input aria-label="搜索成员" placeholder="搜索成员" value={memberQuery} onChange={e => setMemberQuery(e.target.value)}/>
        <div className="rt-member-options">
          {members.data?.filter(m => m.user_id !== user.id && memberSearchText(m).includes(memberQuery.trim().toLowerCase())).map(m =>
            <label key={m.user_id}><input type="checkbox" checked={allowed.includes(m.user_id)} onChange={e => setAllowed(e.target.checked ? [...allowed,m.user_id] : allowed.filter(id => id !== m.user_id))}/><span>{memberPrimary(m) || m.email}</span></label>)}
          {!members.isPending && !members.data?.some(m => m.user_id !== user.id && memberSearchText(m).includes(memberQuery.trim().toLowerCase())) && <p>没有匹配的成员。</p>}
        </div>
        <Failure error={members.error || share.error}/>
        <div className="team-actions"><Action disabled={share.isPending} onClick={() => setSharing(false)}>取消</Action><Action primary disabled={share.isPending || !allowed.length} onClick={() => share.mutate("members")}>完成</Action></div>
      </Modal>}
      {plan && (
        <Modal title="收回运行时访问权限" onClose={() => setPlan(undefined)}>
          <p>
            收回共享会解除以下 {plan.agents.length} 个智能体的绑定，并中止{" "}
            {plan.activeTaskIds.length} 项活动任务。
          </p>
          <ul>
            {plan.agents.map((agent) => (
              <li key={agent.id}>{agent.name}</li>
            ))}
          </ul>
          <Failure error={share.error} />
          <div className="team-actions">
            <Action onClick={() => setPlan(undefined)}>取消</Action>
            <Action
              disabled={share.isPending}
              onClick={() => share.mutate("confirm")}
            >
              确认收回权限
            </Action>
          </div>
        </Modal>
      )}
    </>
  );
}

export function RuntimeDirectory({
  runtimes,
  agents,
  ownerName,
  manage,
  loading,
}: Props) {
  const { workspace, user } = useTeam();
  const personal = workspace.kind === "personal";
  const workModel = useWorkModelReadiness(!personal);
  const platformNode = workModel?.platformNode;
  const platformOnline = !!platformNode && workModel?.platformReady === true;
  const profiles = useTeamQuery(["runtime-profiles"], () =>
    teamApi.listRuntimeProfiles(workspace.id),
  );
  const qoder = useTeamQuery(
    ["qoder"],
    () => teamApi.getQoderConnection(workspace.id),
    manage && personal,
  );
  const [editProfile, setEditProfile] = useState<string | null>(null);
  const loads = useQuery({
    queryKey: ["team", workspace.id, "runtime-load", user.id],
    queryFn: () =>
      request(
        workspace.id,
        "/runtime-load",
        z.record(
          z.string(),
          z.object({ running: z.number(), assigned: z.number() }),
        ),
      ),
    refetchInterval: 5000,
  });
  function loadText(devices: Runtime[]) {
    if (!loads.data || loads.isError || devices.some((r) => !loads.data[r.id]))
      return "—";
    const running = devices.reduce((n, r) => n + loads.data[r.id].running, 0);
    const assigned = devices.reduce((n, r) => n + loads.data[r.id].assigned, 0);
    return (
      [running && `${running} 运行中`, assigned && `${assigned} 已分配`]
        .filter(Boolean)
        .join(" · ") || "全部空闲"
    );
  }
  const menu = useRef<HTMLDetailsElement>(null);
  const scopeMenu = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    function dismiss(event: PointerEvent | KeyboardEvent) {
      if (document.querySelector('[role="dialog"]')) return;
      for (const disclosure of [menu.current, scopeMenu.current]) {
        if (!disclosure?.open) continue;
        if (event instanceof KeyboardEvent) {
          if (event.key !== "Escape") continue;
          disclosure.open = false;
          disclosure.querySelector("summary")?.focus({ preventScroll: true });
        } else if (event.target instanceof Node && !disclosure.contains(event.target)) {
          disclosure.open = false;
        }
      }
    }
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", dismiss);
    };
  }, []);
  const [params, setParams] = useSearchParams();
  const [filter, setFilter] = useState("all");
  const [properties, setProperties] = useState(true);
  const [logsOpen, setLogsOpen] = useState(false);
  const [rename, setRename] = useState(false),
    [name, setName] = useState("");
  const daemon = useTeamQuery(["daemon"], readTeamDaemon);
  const device = useDevicePreferences();
  const control = useTeamAction(
    async (operation: "enable" | "stop" | "restart") => {
      try {
        if (operation !== "enable") await stopTeamDaemon();
        if (operation !== "stop") await enableTeamDaemon({ userId: user.id });
      } finally {
        await daemon.refetch();
      }
    },
  );
  const clean = useTeamAction(async () => {
    await pruneStaleRuntimes(workspace.id);
  });
  const enabled = ["running", "restart_required", "starting"].includes(
    daemon.data?.state || "",
  );
  const liveDuplicates = findDuplicateMachineGroups(runtimes);
  const groups = new Map<string, Runtime[]>();
  for (const runtime of runtimes) {
    if (runtime.provider === "qoder_cloud" || runtime.id === platformNode?.agentId) continue;
    const key = machineKey(runtime);
    const list = groups.get(key);
    if (list) list.push(runtime);
    else groups.set(key, [runtime]);
  }
  const mid = params.get("machine"),
    rid = params.get("runtimeId");
  const group = mid ? groups.get(mid) : undefined;
  const selected = group?.find((r) => r.id === rid);
  const local = !!group && group[0].daemon_id === daemon.data?.daemonId;
  const cliVersion = group
    ?.map((r) => r.metadata?.cli_version)
    .find((v) => typeof v === "string" && v.trim()) as string | undefined;
  const mine = !!group && group[0].owner_id === user.id;
  const logs = useTeamQuery(
    ["device-log", user.id, mid],
    () => readDaemonLog(mid!),
    logsOpen && local && mine,
  );
  const tab = params.get("runtimeTab") || "设置";
  function navigate(machine?: string, runtime?: string, tab?: string) {
    const next = new URLSearchParams(params);
    for (const [key, value] of [
      ["machine", machine],
      ["runtimeId", runtime],
      ["runtimeTab", tab],
    ]) {
      if (value) next.set(key!, value);
      else next.delete(key!);
    }
    setLogsOpen(false);
    setRename(false);
    setParams(next);
  }
  const renameMachine = useTeamAction(async () => {
    if (!group) return;
    await teamApi.updateRuntime(group[0].id, {
      custom_name: name.trim(),
      apply_to_machine: !!group[0].daemon_id,
    });
    setRename(false);
  });
  const visible = [...groups].filter(
    ([, rs]) =>
      filter === "all" ||
      rs.some((r) => r.status === "online") === (filter === "online"),
  );
  const showPlatform = !!platformNode && (filter === "all" || platformOnline === (filter === "online"));
  const visibleCount = visible.length + Number(showPlatform);
  const bound = (rs: Runtime[]) =>
    agents.filter((a) => rs.some((r) => r.id === a.runtime_id));
  const config = runtimes.find((r) => r.provider === "qoder_cloud");
  const registeredLocal = !!daemon.data?.daemonId && groups.has(daemon.data.daemonId);
  const autoCleaned = useRef("");
  const staleKey = liveDuplicates
    .flatMap((item) => item.offlineRuntimeIds)
    .sort()
    .join(",");
  useEffect(() => {
    if (
      mid ||
      !device.data?.daemonAutoMaintain ||
      !staleKey ||
      clean.isPending ||
      autoCleaned.current === staleKey
    ) {
      return;
    }
    autoCleaned.current = staleKey;
    clean.mutate();
  }, [mid, device.data?.daemonAutoMaintain, staleKey, clean.isPending, clean.mutate]);
  const machineCount = groups.size + Number(!!platformNode);
  const onlineCount = [...groups.values()].filter((rs) => rs.some((r) => r.status === "online")).length + Number(platformOnline);
  const filters = [
    { value: "all", label: personal ? "全部运行时" : "全部机器", count: machineCount },
    { value: "online", label: "在线", count: onlineCount },
    { value: "offline", label: "离线", count: machineCount - onlineCount },
  ];
  const focusAdd = () => menu.current?.querySelector("summary") ?? null;
  function closeAdd() { if (menu.current) menu.current.open = false; }
  function menuCopy(label: string, hint?: string): ReactNode {
    return <span className="rt-menu-copy">{label}{hint && <small>{hint}</small>}</span>;
  }
  function localAction(compact=false) {
    return (
      <Action
        disabled={
          daemon.isPending ||
          daemon.data?.state === "unavailable" ||
          control.isPending
        }
        aria-label={text(enabled ? "stopLocal" : "enableLocal")}
        onClick={() => control.mutate(enabled ? "stop" : "enable")}
      >
        {compact && enabled ? <><Square size={12}/>停止</> : text(enabled ? "stopLocal" : "enableLocal")}
      </Action>
    );
  }
  return (
    <section className="rt-surface mw-runtime" aria-label="运行时目录">
      <header className="rt-toolbar">
        {mid ? (
          <>
            <button className="rt-back" onClick={() => navigate()}>运行时</button>
            <ChevronRight size={13} />
            {group && (
              <button onClick={() => navigate(mid)}>
                <Laptop size={14} />
                {machineName(group)}
              </button>
            )}
            {selected && (
              <>
                <ChevronRight size={13} />
                {runtimeName(selected)}
              </>
            )}
          </>
        ) : (
          <>
            <Server size={16} className="rt-scope-icon" />
            <details className="rt-scope" ref={scopeMenu}>
              <summary aria-label="筛选运行时">
                {filters.find((option) => option.value === filter)?.label}<ChevronDown size={13}/>
              </summary>
              <div className="rt-menu rt-scope-menu" role="group" aria-label="运行时范围">
                {filters.map(({value, label, count}) => (
                  <button key={value} type="button" aria-pressed={filter === value} onClick={() => {
                    setFilter(value);
                    if (scopeMenu.current) scopeMenu.current.open = false;
                    scopeMenu.current?.querySelector("summary")?.focus({ preventScroll: true });
                  }}>
                    <span className="rt-menu-copy">{label}</span><small>{count}</small>
                    <Check size={14} className={filter === value ? "" : "rt-menu-unselected"}/>
                  </button>
                ))}
              </div>
            </details>
          </>
        )}
        <div className="rt-tools">
          {!mid ? (
            <details ref={menu}>
              <summary className="rt-add-trigger" aria-label="添加运行时" title="添加运行时">
                <Plus size={17} />
              </summary>
              <div className="rt-menu rt-add-menu" role="group" aria-label="运行时连接方式">
                <div className="rt-menu-heading">机器</div>
                <button type="button" disabled={enabled || daemon.isPending || daemon.data?.state === "unavailable" || control.isPending}
                  aria-label={enabled ? "这台电脑，已连接" : text("enableLocal")}
                  onClick={() => { closeAdd(); focusAdd()?.focus({ preventScroll: true }); control.mutate("enable"); }}>
                  <Laptop size={16}/>{menuCopy("这台电脑", enabled ? undefined : "启用本机执行端")}
                  {enabled && <Check size={14}/>}
                </button>
                {workspace.kind !== "personal" && params.get("view") === "settings" && (
                  <button type="button" data-guide-target="space-daemon" onClick={() => {
                    closeAdd();
                    const next = new URLSearchParams(params);
                    next.set("manage", "daemon");
                    setParams(next);
                  }}>
                    <Server size={16} />守护进程管理
                  </button>
                )}
                {enabled && !registeredLocal && <button type="button" disabled={control.isPending}
                  onClick={() => { closeAdd(); focusAdd()?.focus({ preventScroll: true }); control.mutate("stop"); }}>
                  <Square size={14}/>{menuCopy(text("stopLocal"))}
                </button>}
                <RemoteHost trigger={(open) => <button type="button" onClick={() => { closeAdd(); open(); }}>
                  <SquareTerminal size={16}/>{menuCopy("其他机器或服务器", "通过 SSH 连接远程执行端")}
                </button>} finalFocus={focusAdd}/>
                {personal && <>
                <div className="rt-menu-heading rt-menu-divider">云服务</div>
                {manage ? <QoderConnection manage trigger={(open) => <button type="button" onClick={() => { closeAdd(); open(); }}>
                  <Server size={16}/>{menuCopy("Qoder Cloud Agents")}
                </button>} finalFocus={focusAdd}/> : <button type="button" disabled><Server size={16}/>{menuCopy("Qoder Cloud Agents")}<small>需管理员</small></button>}
                <button type="button" disabled><Server size={16}/>{menuCopy("Cursor Cloud Agents")}<small>即将推出</small></button>
                <button type="button" disabled><Server size={16}/>{menuCopy("Claude Managed Agents")}<small>即将推出</small></button>
                </>}
                {manage && <div className="rt-menu-divider rt-menu-extension"><button type="button" onClick={() => { closeAdd(); setEditProfile("new"); }}>
                  <Plus size={16}/>{menuCopy("添加自定义运行时")}
                </button></div>}
              </div>
            </details>
          ) : (
            <>
              {group && !selected && mine && (
                <details ref={menu}><summary aria-label="机器操作"><MoreHorizontal size={16}/></summary><div className="rt-menu">
                  <button onClick={()=>{if(menu.current) menu.current.open=false;setName(machineName(group));setRename(true);}}><Pencil size={15}/>重命名机器</button>
                </div></details>
              )}
              <button
                aria-label="切换属性面板"
                aria-pressed={properties}
                onClick={() => setProperties(!properties)}
              >
                <PanelRight size={16} />
              </button>
            </>
          )}
        </div>
      </header>
      <Failure error={daemon.error || control.error || clean.error} />
      {!mid && liveDuplicates.length > 0 && (
        <div className="mw-daemon-cleanup rt-daemon-cleanup" role="status">
          <div>
            <strong>检测到失效重复注册</strong>
            <p>
              {liveDuplicates.length} 组同名机器同时存在离线与在线记录。清理会删除失效的离线运行时；也可在团队设置 → 守护进程管理开启自动维护。
            </p>
          </div>
          <Action disabled={clean.isPending} onClick={() => clean.mutate()}>
            {clean.isPending ? "清理中…" : "清理失效注册"}
          </Action>
        </div>
      )}
      {!mid ? (
        <div className="rt-list-scroll">
          {!personal && (
            <aside className="rt-sandbox-notice">
              <strong><ShieldCheck size={14} />多 Agent Harness 统一纳管与本机安全沙箱说明</strong>
              <p>在同一协作空间查看机器连接状态和已接入的执行引擎，并在机器详情中查看各引擎的并发设置。团队任务要求系统级读取隔离，只能访问授权的团队目录，每次执行使用独立工作区并隔离机主账号与凭据。验证系统级读取隔离前，成员电脑无法领取团队任务，请使用团队云端执行节点。共享本机同一时刻只绑定一个团队。</p>
            </aside>
          )}
          <div className="rt-table" role="grid" aria-label="运行时列表">
            <div className="rt-grid rt-table-head" role="row">
              {(personal
                ? ["名称", "Harness", "智能体", "负载", "状态"]
                : ["设备名称与安全隔离", "已纳管 Agent Harness", "智能体", "并发上限", "状态"]
              ).map((v) => (
                <span key={v} role="columnheader">
                  {v}
                </span>
              ))}
            </div>
            {(visibleCount > 0 || filter === "all") && <div className="rt-group" role="row">
              <span role="rowheader">
                {personal ? "机器" : "运行机器"} <small>{visibleCount}</small>
              </span>
            </div>}
            {platformNode && showPlatform && (
              <button
                type="button"
                className="rt-grid rt-machine-row"
                role="row"
                onClick={() => setParams({view: "agents", agent: platformNode.agentId})}
              >
                <span role="gridcell" className="rt-name-stack">
                  <span className="rt-name">
                    <Server size={16} />
                    <strong>团队云端执行节点</strong>
                    <small>云端托管</small>
                  </span>
                  <span className="rt-platform-state">团队 Work 服务</span>
                </span>
                <span role="gridcell" className="rt-harness">
                  <span className="rt-harness-chip">
                    <span aria-hidden="true"><Bot size={12} /></span>MobileWork 云端
                  </span>
                </span>
                <span className="rt-agent-count" role="gridcell">
                  {agents.filter((agent) => agent.runtime_id === platformNode.agentId && !agent.archived_at).length}
                </span>
                <span className="rt-load" role="gridcell">并发上限 {platformNode.maxConcurrentTasks}</span>
                <span role="gridcell"><ConnectionState online={platformOnline} /></span>
              </button>
            )}
            {visible.map(([key, rs]) => {
              const isLocal = rs[0].daemon_id === daemon.data?.daemonId;
              const load = loadText(rs);
              const machineTitle = <>
                {isLocal ? <Laptop size={16} /> : <SquareTerminal size={16} />}
                <strong>{machineName(rs)}</strong>
                {isLocal && <small className="rt-local-tag">本机</small>}
                <small>{rs[0].owner_id === user.id ? "你" : ownerName(rs[0].owner_id)}</small>
              </>;
              return <button
                key={key}
                className="rt-grid rt-machine-row"
                role="row"
                onClick={() => navigate(key)}
              >
                <span role="gridcell" className={personal ? "rt-name" : "rt-name-stack"}>
                  {personal ? machineTitle : <span className="rt-name">{machineTitle}</span>}
                  {!personal && rs.some((runtime) => runtime.runtime_mode === "local") && (
                    <span className="rt-isolation-state">安全沙箱读取隔离待验证</span>
                  )}
                </span>
                <span role="gridcell" className="rt-harness">
                  {[...new Set(rs.map((r) => r.provider))].map((provider) => personal
                    ? <ProviderLogo key={provider} provider={provider} />
                    : <span className="rt-harness-chip" key={provider}>
                        <span aria-hidden="true"><ProviderLogo provider={provider} size={12} /></span>
                        {providerDisplayName(provider)}
                      </span>
                  )}
                </span>
                <span className="rt-agent-count" role="gridcell">{bound(rs).length}</span>
                <span className="rt-load" role="gridcell" title={load}>
                  {personal ? load : runtimeLimitText(rs)}
                  {!personal && !["—", "全部空闲"].includes(load) && <small>{load}</small>}
                </span>
                <span role="gridcell"><ConnectionState online={rs.some((r) => r.status === "online")}/></span>
              </button>;
            })}
            {!visibleCount && (
              <p className="rt-empty">
                {loading
                  ? "正在读取运行时…"
                  : filter === "all"
                    ? "暂无已注册的机器"
                    : "没有符合此状态的机器"}
              </p>
            )}
            {personal && filter === "all" && <>
              <div className="rt-group" role="row">
                <span role="rowheader">
                  云服务 <small>{qoder.data?.enabled || config ? 1 : 0}</small>
                </span>
              </div>
              <div className="rt-grid rt-cloud-row" role="row">
                <span role="gridcell" className="rt-name">
                  <ProviderLogo provider="qoder"/><strong>Qoder Cloud Agents</strong><small>Qoder 提供</small>
                  {manage && <QoderConnection manage/>}
                </span>
                <span>—</span>
                <span className="rt-agent-count">{config ? bound([config]).length : "—"}</span>
                <span>—</span>
                <span>
                  {config ? (
                    <ConnectionState online={config.status === "online"} />
                  ) : qoder.isError ? (
                    "状态不可用"
                  ) : qoder.data?.hasToken ? (
                    qoder.data.enabled ? (
                      "等待注册"
                    ) : (
                      "已停用"
                    )
                  ) : manage ? (
                    <small className="rt-badge rt-warning">未连接</small>
                  ) : (
                    "无可用连接"
                  )}
                </span>
              </div>
              {["Cursor Cloud Agents", "Claude Managed Agents"].map((v, i) => (
                <div
                  key={v}
                  role="row"
                  aria-disabled="true"
                  className="rt-grid rt-cloud-row"
                >
                  <span role="gridcell" className="rt-name">
                    <ProviderLogo provider={i ? "claude" : "cursor"}/>
                    <strong>{v}</strong>
                    <small>{i ? "Anthropic" : "Cursor"} 提供</small>
                  </span>
                  <span className="rt-cloud-status"><small className="rt-badge">即将推出</small></span>
                </div>
              ))}
            </>}
            {!!profiles.data?.length && (
              <>
                <div className="rt-group">
                  工作区运行时配置 <small>{profiles.data.length}</small>
                </div>
                {profiles.data.map((p) => (
                  <div key={p.id} className="rt-grid rt-cloud-row" role="row">
                    <span role="gridcell">
                      <Cpu size={16} />
                      {manage ? (
                        <button onClick={() => setEditProfile(p.id)}>
                          {p.display_name}
                        </button>
                      ) : (
                        p.display_name
                      )}
                    </span>
                    <span>{p.protocol_family}</span>
                    <span>—</span>
                    <span>—</span>
                    <span>{p.enabled ? "已启用配置" : "已停用配置"}</span>
                  </div>
                ))}
              </>
            )}
            <Failure error={profiles.error || loads.error} />
          </div>
        </div>
      ) : !group || (rid && !selected) ? (
        <p className="rt-empty">
          {loading ? "正在读取运行时…" : "此运行时不可用"}
        </p>
      ) : (
        <div className="rt-objects">
          <div className="rt-object-body">
            <div className="rt-identity">
              <span className="rt-object-icon">{selected ? <ProviderLogo provider={selected.provider} size={28}/> : <Laptop size={26}/>}</span>
              <div>
                <h2>{selected ? runtimeName(selected) : machineName(group)}{!selected && local && <small className="rt-local-tag">本机</small>}</h2>
                <small>
                  {selected
                    ? machineName(group) +
                      " · " +
                      (selected.profile_id ? "自定义运行时" : "内置运行时")
                    : ownerName(group[0].owner_id) +
                      (local ? " · 本地守护进程" : " · 远程机器") + (group.some(r=>r.status==="online") ? " · 在线" : " · 离线")}
                </small>
              </div>
            </div>
            {!selected ? (
              <>
                <section className="rt-section">
                  <header>
                    <h3>守护进程</h3>
                    {local && mine && (
                      <div className="rt-local-controls">
                        <Action aria-label="查看日志" title="查看日志" onClick={() => setLogsOpen(true)}><ScrollText size={15}/></Action>
                        {enabled && (
                          <Action
                            disabled={control.isPending}
                            aria-label="重启本机执行端" title="重启守护进程"
                            onClick={() => control.mutate("restart")}
                          >
                            <RefreshCw size={15}/>
                          </Action>
                        )}
                        {localAction(true)}
                      </div>
                    )}
                  </header>
                  <div className="rt-card rt-cli-info">
                    <span>CLI 版本：{cliVersion || "未上报"}</span>
                    {local && <small>由桌面端管理</small>}
                  </div>
                </section>
                <section className="rt-section">
                  <header>
                    <h3>
                      运行时 <small>{group.length}</small>
                    </h3>
                    {manage && (
                      <Action onClick={() => setEditProfile("new")}>
                        添加自定义运行时
                      </Action>
                    )}
                  </header>
                  <div className="rt-child-grid rt-table-head">
                    <span>运行时</span>
                    <span>健康度</span>
                    <span>智能体</span>
                    <span>CLI</span>
                  </div>
                  {group.map((r) => (
                    <button
                      key={r.id}
                      className="team-cli-row rt-endpoint rt-child-grid"
                      onClick={() => navigate(mid, r.id)}
                    >
                      <span>
                        <ProviderLogo provider={r.provider}/>
                        <strong>{runtimeName(r)}</strong>
                      </span>
                      <ConnectionState online={r.status === "online"} />
                      <span>{bound([r]).length}</span>
                      <small>
                        {local
                          ? "桌面端"
                          : typeof r.metadata?.cli_version === "string"
                            ? r.metadata.cli_version
                            : "未上报"}{" "}
                        <ChevronRight size={14} />
                      </small>
                    </button>
                  ))}
                </section>
              </>
            ) : (
              <>
                <div className="rt-tabs" role="tablist">
                  {["设置", "智能体", "用量"].map((v) => (
                    <button
                      role="tab"
                      key={v}
                      aria-selected={tab === v}
                      onClick={() => navigate(mid, selected.id, v)}
                    >
                      {v}
                    </button>
                  ))}
                </div>
                {tab === "智能体" ? (
                  <section className="rt-section">
                    <header>
                      <h3>智能体</h3>
                    </header>
                    {bound([selected]).map((a) => (
                      <button type="button" className="rt-card rt-endpoint rt-agent-item" key={a.id} onClick={() => setParams({view:"agents",agent:a.id})}>
                        <AvatarArtwork value={a.avatar_url} size={26} fallback={<Bot size={17}/>}/><strong>{a.name}</strong>
                        <small>{a.owner_id === user.id ? "我" : ownerName(a.owner_id)}</small><ChevronRight size={14}/>
                      </button>
                    ))}
                    {!bound([selected]).length && <div className="rt-empty rt-agent-empty"><Users size={26}/><p>还没有智能体绑定到这个运行时。</p></div>}
                  </section>
                ) : tab === "用量" ? (
                  <RuntimeUsage id={selected.id} />
                ) : (
                  <RuntimeSettings
                    key={selected.id + ":" + selected.updated_at}
                    runtime={selected}
                    editable={mine}
                  />
                )}
              </>
            )}
          </div>
          {properties && (
            <aside className="rt-properties">
              <h3>属性</h3>
              <dl>
                <dt>状态</dt>
                <dd>
                  <ConnectionState
                    online={
                      selected
                        ? selected.status === "online"
                        : group.some((r) => r.status === "online")
                    }
                  />
                </dd>
                <dt>所有者</dt>
                <dd>{ownerName(group[0].owner_id)}</dd>
                {selected ? <>
                  <dt>运行时</dt><dd>{runtimeName(selected)}</dd>
                  <dt>可见性</dt><dd>{selected.visibility==="public"?"公开":selected.shared_with?.length?"指定成员":"私有"}</dd>
                  <dt>CLI</dt><dd>{typeof selected.metadata?.cli_version==="string"?selected.metadata.cli_version:"未上报"}</dd>
                </> : <>
                  <dt>设备</dt><dd>{group[0].device_info || "未上报"}</dd>
                  <dt>Harness</dt><dd className="rt-harness">{[...new Set(group.map(r=>r.provider))].map(provider=><ProviderLogo key={provider} provider={provider}/>)}</dd>
                  <dt>负载</dt><dd>{loadText(group)}</dd>
                  <dt>守护进程 ID</dt><dd className="rt-short-id" title={group[0].daemon_id || undefined}>{group[0].daemon_id || "—"}</dd>
                </>}
              </dl>
            </aside>
          )}
        </div>
      )}
      {logsOpen && local && mine && (
        <Modal title="守护进程日志" onClose={() => setLogsOpen(false)}>
          <p>当前执行端最近 200 行日志中的启停、注册和心跳记录。</p>
          <Failure error={logs.error} />
          {logs.data?.length ? (
            <ol className="mw-runtime-log">
              {logs.data.map((entry, index) => (
                <li key={index}>
                  <time>{entry.time}</time>
                  <small>{entry.level}</small>
                  {entry.event}
                </li>
              ))}
            </ol>
          ) : (
            !logs.error && (
              <p>{logs.isPending ? "正在读取日志…" : "最近没有运行状态记录"}</p>
            )
          )}
          <div className="team-actions">
            <Action onClick={() => logs.refetch()}>刷新</Action>
            <Action onClick={() => setLogsOpen(false)}>关闭</Action>
          </div>
        </Modal>
      )}
      {editProfile !== null && (
        <RuntimeProfileForm
          profile={profiles.data?.find((p) => p.id === editProfile)}
          close={() => setEditProfile(null)}
        />
      )}
      {rename && (
        <Modal title="重命名机器" finalFocus={focusAdd} onClose={() => setRename(false)}>
          <p className="rt-connect-intro">用于这台机器及其所有运行时。</p>
          <Field label="机器名称">
            <Input
              aria-label="机器名称"
              value={name}
              maxLength={100}
              placeholder="留空恢复默认名称"
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <Failure error={renameMachine.error} />
          <div className="team-actions">
            <Action onClick={() => setRename(false)}>取消</Action>
            <Action
              primary
              disabled={renameMachine.isPending}
              onClick={() => renameMachine.mutate()}
            >
              保存
            </Action>
          </div>
        </Modal>
      )}
    </section>
  );
}
