import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Plus, Server } from "lucide-react";
import { z } from "zod";
import { teamApi, teamServer, useTeam, useTeamAction, useTeamQuery } from "./client";
import { teamDesktopBridge } from "./desktop";
import { teamFetch } from "./request-transport";
import { Action, Failure, Field, Input, Modal, Textarea } from "./ui";

const config = z.object({
  name: z.string(),
  description: z.string(),
  max_concurrent_tasks: z.number(),
  access_scope: z.enum(["workspace", "members"]),
  member_ids: z.array(z.string()).optional(),
  enabled: z.boolean(),
});
const node = z.object({
  id: z.uuid(),
  name: z.string(),
  description: z.string().optional(),
  status: z.enum(["pending", "online", "offline", "disabled"]),
  capabilities: z.object({ harness: z.string(), model: z.string().optional() }),
  config: config.optional(),
});
const credential = z.object({
  id: z.uuid(),
  workspace_id: z.uuid(),
  enrollment_token: z.string(),
  instance_name: z.string(),
  max_concurrency: z.number(),
});
const success = z.object({ status: z.string() });
const statusLabel = { pending: "待接入", online: "在线", offline: "离线", disabled: "已停用" };

type Config = z.infer<typeof config>;
type RemoteNode = z.infer<typeof node>;
type Credential = z.infer<typeof credential>;

const initialConfig: Config = {
  name: "",
  description: "",
  max_concurrent_tasks: 1,
  access_scope: "workspace",
  member_ids: [],
  enabled: true,
};

async function requestRemoteNode<T>(workspace: string, path: string, schema: z.ZodType<T>, method = "GET", body?: Config) {
  const response = await teamFetch(`${teamServer}/api/workspaces/${workspace}/remote-assistants${path}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = z.object({ error: z.string() }).safeParse(data);
    throw new Error(error.success ? error.data.error : `远程助手请求失败（${response.status}）`);
  }
  return schema.parse(data);
}

export function useRemoteAssistants() {
  const { workspace, user } = useTeam();
  return useQuery({
    queryKey: ["team", workspace.id, "remote-assistants", user.id],
    queryFn: () => requestRemoteNode(workspace.id, "", z.array(node)),
    refetchInterval: 5000,
  });
}

function dotenvValue(value: string) {
  return "'" + value.replace(/[\r\n]/g, " ").replace(/'/g, "\\'") + "'";
}

function Setup({ secret, close }: { secret: Credential; close: () => void }) {
  const [server, setServer] = useState(/^https?:\/\//.test(teamServer) ? teamServer : "");
  const [status, setStatus] = useState("");
  useQuery({
    queryKey: ["remote-assistant-server-info"],
    enabled: !server,
    queryFn: async () => {
      const info = await teamDesktopBridge().invoke("team:serverInfo", {});
      if (info.ok) setServer(value => value || info.serverUrl);
      return info.ok;
    },
  });
  const filename = `node-${secret.id.slice(0, 8)}.env`;
  const values = {
    INSTANCE_NAME: secret.instance_name,
    SERVER_URL: server,
    WORKSPACE_ID: secret.workspace_id,
    NODE_ID: secret.id,
    ENROLLMENT_TOKEN: secret.enrollment_token,
    WORK_DIR: `/var/lib/workteam-remote/${secret.id}`,
    HARNESS_TYPE: "chat-completions",
    MAX_CONCURRENCY: String(secret.max_concurrency),
    MODEL_CONFIG: `/etc/workteam-remote/${secret.id}.json`,
  };
  const env = Object.entries(values).map(([key, value]) => `${key}=${dotenvValue(value)}`).join("\n");
  const compose = `docker compose --env-file ${filename} -p workteam-${secret.id.slice(0, 8)} -f deploy/remote-assistant/compose.yaml up -d --build`;
  const copy = async (content: string) => {
    try {
      await navigator.clipboard.writeText(content);
      setStatus("已复制");
    } catch {
      setStatus("请选中文字手动复制");
    }
  };
  return <Modal title="远程助手接入配置" onClose={close} className="rt-connect-dialog">
    <p>接入码只在此处显示一次。将配置保存到服务器的 {filename}，并准备模型服务的 JSON 配置。</p>
    <Field label="Workbench API 地址"><Input type="url" placeholder="https://workbench.example.com" value={server} onChange={event => setServer(event.target.value)}/></Field>
    <Field label="节点环境配置"><Textarea rows={9} value={env} readOnly/></Field>
    <Action onClick={() => void copy(env)}>复制节点配置</Action>
    <Field label="Docker Compose 启动命令"><Textarea rows={2} value={compose} readOnly/></Field>
    <Action onClick={() => void copy(compose)}>复制启动命令</Action>
    <p>使用独立程序时，在服务器载入相同环境变量后运行 <code>remote-assistant</code>。</p>
    {status && <small role="status">{status}</small>}
    <footer className="rt-connect-footer"><Action primary onClick={close}>完成</Action></footer>
  </Modal>;
}

export function RemoteHost({ manage, agents }: {
  manage: boolean;
  agents: { runtime_id?: string | null }[];
}) {
  const { workspace } = useTeam();
  const nodes = useRemoteAssistants();
  const members = useTeamQuery(["members"], () => teamApi.listMembers(workspace.id), manage);
  const [draft, setDraft] = useState<{ id?: string; config: Config }>();
  const [secret, setSecret] = useState<Credential>();
  const [confirm, setConfirm] = useState<{ node: RemoteNode; action: "rotate" | "remove" | "disable" }>();
  const save = useTeamAction(async () => {
    if (!draft) return;
    if (draft.id) await requestRemoteNode(workspace.id, `/${draft.id}`, success, "PATCH", draft.config);
    else setSecret(await requestRemoteNode(workspace.id, "", credential, "POST", draft.config));
    setDraft(undefined);
  });
  const change = useTeamAction(async (input: { node: RemoteNode; action: "rotate" | "remove" | "enable" | "disable" }) => {
    const path = `/${input.node.id}`;
    if (input.action === "rotate") {
      setSecret(await requestRemoteNode(workspace.id, path + "/rotate-token", credential, "POST"));
    } else if (input.action === "remove") {
      await requestRemoteNode(workspace.id, path, success, "DELETE");
    } else if (input.node.config) {
      await requestRemoteNode(workspace.id, path, success, "PATCH", { ...input.node.config, enabled: input.action === "enable" });
    }
    setConfirm(undefined);
  });
  const update = (value: Partial<Config>) => setDraft(current => current && ({ ...current, config: { ...current.config, ...value } }));
  return <section className="rt-remote-assistants" aria-label="远程 24 小时助手">
    <header>
      <h3><Server size={16}/>远程 24 小时助手</h3>
      {manage && <Action onClick={() => { save.reset(); setDraft({ config: initialConfig }); }}><Plus size={15}/>添加远程 24 小时助手</Action>}
    </header>
    <Failure error={nodes.error || (!confirm && change.error)} retry={nodes.isError ? () => void nodes.refetch() : undefined}/>
    {nodes.isPending && <p role="status">正在读取远程助手…</p>}
    {nodes.data?.length === 0 && <p>{manage ? "暂无远程助手" : "暂无可用的远程助手"}</p>}
    {nodes.data?.map(item => <article key={item.id}>
      <div>
        <strong>{item.name}</strong> <small data-status={item.status}>{statusLabel[item.status]}</small>
        {item.description && <p>{item.description}</p>}
        <small>{[item.capabilities.model, `${agents.filter(agent => agent.runtime_id === item.id).length} 个已绑定智能体`,
          item.config && `并发上限 ${item.config.max_concurrent_tasks}`].filter(Boolean).join(" · ")}</small>
      </div>
      {manage && item.config && <div className="rt-remote-actions">
        <Action onClick={() => { save.reset(); if (item.config) setDraft({ id: item.id, config: item.config }); }}>编辑</Action>
        <Action disabled={change.isPending} onClick={() => { change.reset(); setConfirm({ node: item, action: "rotate" }); }}>轮换接入码</Action>
        <Action disabled={change.isPending} onClick={() => { change.reset(); if (item.config?.enabled) setConfirm({ node: item, action: "disable" }); else change.mutate({ node: item, action: "enable" }); }}>{item.config.enabled ? "停用" : "启用"}</Action>
        <Action disabled={change.isPending} onClick={() => { change.reset(); setConfirm({ node: item, action: "remove" }); }}>删除</Action>
      </div>}
    </article>)}
    {draft && <Modal title={draft.id ? "编辑远程助手" : "添加远程 24 小时助手"} onClose={() => { if (!save.isPending) setDraft(undefined); }} className="rt-connect-dialog">
      <form onSubmit={event => { event.preventDefault(); if (!save.isPending) save.mutate(); }}>
        <fieldset disabled={save.isPending} className="rt-connect-fields">
          <Field label="名称"><Input required maxLength={100} value={draft.config.name} onChange={e => update({ name: e.target.value })}/></Field>
          <Field label="描述"><Textarea maxLength={1000} rows={2} value={draft.config.description} onChange={e => update({ description: e.target.value })}/></Field>
          <Field label="并发上限"><Input type="number" required min={1} max={50} value={draft.config.max_concurrent_tasks || ""} onChange={e => update({ max_concurrent_tasks: Number(e.target.value) })}/></Field>
          <Field label="可用范围"><select value={draft.config.access_scope} onChange={e => update({ access_scope: e.target.value === "members" ? "members" : "workspace", member_ids: [] })}>
            <option value="workspace">全体团队成员</option>
            <option value="members">指定成员</option>
          </select></Field>
          {draft.config.access_scope === "members" && <fieldset className="mw-agent-access">
            <legend>获准使用的成员</legend>
            <Failure error={members.error}/>
            {members.data?.filter(member => String(member.role) !== "guest").map(member => <label key={member.user_id}>
              <input type="checkbox" checked={draft.config.member_ids?.includes(member.user_id) || false} onChange={e => {
                const previous = draft.config.member_ids || [];
                update({ member_ids: e.target.checked ? [...previous, member.user_id] : previous.filter(id => id !== member.user_id) });
              }}/>{member.name || member.email || member.user_id}
            </label>)}
          </fieldset>}
        </fieldset>
        <Failure error={save.error}/>
        <footer className="rt-connect-footer"><Action onClick={() => setDraft(undefined)} disabled={save.isPending}>取消</Action><Action primary type="submit" disabled={save.isPending || !draft.config.name.trim() || (draft.config.access_scope === "members" && !draft.config.member_ids?.length)}>{draft.id ? "保存" : "生成接入配置"}</Action></footer>
      </form>
    </Modal>}
    {confirm && <Modal title={confirm.action === "remove" ? "删除远程助手" : confirm.action === "disable" ? "停用远程助手" : "轮换远程助手接入码"} onClose={() => { if (!change.isPending) setConfirm(undefined); }}>
      <p>「{confirm.node.name}」{confirm.action === "remove" ? "将吊销节点凭证、取消待执行任务并解除智能体绑定。" : confirm.action === "disable" ? "将取消未完成的任务并停止领取新任务。" : "的旧接入码将立即失效，当前任务会被取消。请用新配置重启实例。"}</p>
      <Failure error={change.error}/>
      <footer className="rt-connect-footer"><Action disabled={change.isPending} onClick={() => setConfirm(undefined)}>取消</Action><Action primary disabled={change.isPending} onClick={() => change.mutate(confirm)}>确认</Action></footer>
    </Modal>}
    {secret && <Setup secret={secret} close={() => setSecret(undefined)}/>}
  </section>;
}
