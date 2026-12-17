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

const claimedRunnerSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  status: z.string(),
  scope: z.enum(["workspace", "member"]),
});

export async function claimRunnerPairing(
  workspaceId: string,
  payload: { pairing_input: string; scope: "workspace" | "member"; name?: string },
) {
  const response = await teamFetch(`${teamServer}/api/workspaces/${workspaceId}/runners/claim`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = z.object({ error: z.string() }).safeParse(data);
    throw new Error(error.success ? error.data.error : `接入运行时失败（${response.status}）`);
  }
  return claimedRunnerSchema.parse(data);
}

// The renderer origin is a protected DSH transport, not the API used by a runner.
function useRunnerServer(){
  const info=useQuery({queryKey:["remote-assistant-server-info"],queryFn:async()=>{
    const result=await teamDesktopBridge().invoke("team:serverInfo",{});
    if(!result.ok||!result.serverUrl)return "";
    const url=new URL(result.serverUrl);
    if(url.username||url.password||url.search||url.hash||url.href.includes("'")||!(url.protocol==="https:"||(url.protocol==="http:"&&["localhost","127.0.0.1","[::1]"].includes(url.hostname))))return "";
    return url.href.replace(/\/$/,"");
  }});
  return info.data||"";
}

export function RunnerPairModal({
  manage,
  close,
  onClaimed,
}: {
  manage: boolean;
  close: () => void;
  onClaimed: (node: z.infer<typeof claimedRunnerSchema>) => void;
}) {
  const { workspace } = useTeam();
  const [pairingInput, setPairingInput] = useState("");
  const [scope, setScope] = useState<"member" | "workspace">(manage ? "workspace" : "member");
  const [name, setName] = useState("");
  const [copied, setCopied] = useState("");
  const serverUrl=useRunnerServer();
  const local=serverUrl && ["localhost","127.0.0.1","[::1]"].includes(new URL(serverUrl).hostname);
  const startCmd = serverUrl ? `workteam-runner -server '${serverUrl}'` : "";
  const dockerUrl=local?serverUrl.replace(/^(https?:\/\/)(localhost|127\.0\.0\.1|\[::1\])(?=[:/]|$)/,"$1host.docker.internal"):serverUrl;
  const dockerCmd = `export SERVER_URL='${dockerUrl}' && docker compose -f deploy/workteam-runner/compose.yaml up -d --build && docker compose -f deploy/workteam-runner/compose.yaml logs -f`;
  const copyText = async (content: string) => {
    try {
      await navigator.clipboard.writeText(content);
      setCopied(content);
      window.setTimeout(() => setCopied(""), 1800);
    } catch {
      /* ignore clipboard denial */
    }
  };

  const claim = useTeamAction(async () => {
    const res = await claimRunnerPairing(workspace.id, {
      pairing_input: pairingInput.trim(),
      scope,
      name: name.trim() || undefined,
    });
    onClaimed(res);
    close();
  });

  return (
    <Modal title="接入新机器（开箱内置 Mobile Coder · 全部技能 · workteam CLI）" onClose={close} className="rt-connect-dialog">
      <Field label="1. 选择部署方案与权限模式">
        <select value={scope} onChange={(e) => setScope(e.target.value as "member" | "workspace")}>
          {manage && <option value="workspace">团队助手 / 24h 共享节点（不绑个人 · CLI 权限随当前提问人实时切换）</option>}
          <option value="member">个人专职智能体节点（绑定当前账号 · 仅查本人可见数据 · 开箱即用）</option>
        </select>
        <small>
          {scope === "workspace"
            ? "适合部署在服务器/云端供团队全员使用。每次执行由服务端按提问人签发短效令牌，互不越权、跑完自动清痕。"
            : "适合部署在个人电脑或专属机器，自动继承你的工作区权限并扫描本机执行器（mc / claude / codex）。"}
        </small>
      </Field>
      <Field label="2. 在目标机器运行守护进程（自动释放内置技能并输出配对码）">
        <Input readOnly value={startCmd} placeholder="正在获取团队 API 地址…" />
        {local&&<small>当前为本机 API。跨机器接入请使用目标机器可访问的团队 HTTPS 服务地址，不能直接复制本机回环地址。</small>}
        <div className="rt-remote-actions" style={{ marginTop: 6 }}>
          <Action type="button" disabled={!serverUrl} onClick={() => void copyText(startCmd)}>{copied===startCmd ? "已复制" : "复制二进制启动命令"}</Action>
          <Action type="button" disabled={!serverUrl} onClick={() => void copyText(dockerCmd)}>{copied===dockerCmd?"已复制":"复制 Docker 一键命令"}</Action>
        </div>
      </Field>
      <Field label="3. 粘贴终端输出的配对地址或配对码">
        <Input
          autoFocus
          placeholder="例如：workteam://pair?code=WT-XXXX-XXXX 或 WT-XXXX-XXXX"
          value={pairingInput}
          onChange={(e) => setPairingInput(e.target.value)}
        />
      </Field>
      <Field label="机器名称（可选）">
        <Input placeholder="留空则自动使用主机名" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Failure error={claim.error} />
      <footer className="rt-connect-footer">
        <Action type="button" disabled={claim.isPending} onClick={close}>取消</Action>
        <Action primary type="button" disabled={claim.isPending || !pairingInput.trim()} onClick={() => claim.mutate()}>
          {claim.isPending ? "接入中…" : "确认接入"}
        </Action>
      </footer>
    </Modal>
  );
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
  const detected=useRunnerServer(); const [override,setServer]=useState<string>(); const server=override??detected;
  const [status, setStatus] = useState("");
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
  const [pairOpen, setPairOpen] = useState(false);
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
  return <section className="rt-remote-assistants" aria-label="云端与远程运行机器">
    <header>
      <h3><Server size={16}/>云端 / 远程机器（含 24 小时助手）</h3>
      <Action primary onClick={() => setPairOpen(true)}><Plus size={15}/>接入新机器</Action>
    </header>
    <Failure error={nodes.error || (!confirm && change.error)} retry={nodes.isError ? () => void nodes.refetch() : undefined}/>
    {nodes.isPending && <p role="status">正在读取远程机器…</p>}
    {nodes.data?.length === 0 && <p>暂无已接入的远程/云端机器。在目标服务器运行 <code>workteam-runner</code>，点击右上角「接入新机器」粘贴配对码即可上线。</p>}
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
    {pairOpen && <RunnerPairModal manage={manage} close={() => setPairOpen(false)} onClaimed={() => { void nodes.refetch(); }}/>}
    {secret && <Setup secret={secret} close={() => setSecret(undefined)}/>}
  </section>;
}
