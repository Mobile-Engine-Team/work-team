import {teamApi} from "./client";
import {ensureAgentAuth} from "./model-auth";
import {UserActionError} from "./action-error";

// An unconfigured custom agent can use its owner's single online local runtime
// (Codex, Claude, Mobile Coder, …). Never substitute another person's endpoint.
export async function prepareMentionAgents(workspace: string, user: string, targets: {kind: string; id: string}[]) {
  const ids = new Set(targets.filter(t => t.kind === "agent").map(t => t.id));
  if (targets.some(t => t.kind === "squad")) {
    const squads = await teamApi.listSquads();
    for (const target of targets.filter(t => t.kind === "squad")) {
      const squad = squads.find(s => s.id === target.id && !s.archived_at);
      if (!squad?.leader_id) throw new UserActionError("小队尚未设置可用的队长，请先完成小队配置。");
      ids.add(squad.leader_id);
    }
  }
  if (!ids.size) return;
  const [agents, runtimes] = await Promise.all([teamApi.listAgents({workspace_id:workspace}), teamApi.listRuntimes({workspace_id:workspace})]);
  for (const id of ids) {
    const agent = agents.find(a => a.id === id && !a.archived_at);
    if (!agent) throw new UserActionError("提及的智能体已不可用，请重新选择。");
    if (agent.system_key === "mobilework") continue;
    if (!agent.runtime_id) {
      const local = runtimes.filter(r => r.owner_id === user && r.runtime_mode === "local" && r.status === "online" && r.provider !== "qoder_cloud" && r.provider !== "mobilework");
      if (agent.owner_id !== user || local.length !== 1) throw new UserActionError(`${agent.name} 尚未绑定运行环境，请在智能体设置中选择运行环境后发送。`);
      await teamApi.updateAgent(id, {runtime_id:local[0].id});
    }
    await ensureAgentAuth(id,user,workspace);
  }
}

export function commentMentionTargets(content: string) {
  return [...content.matchAll(/\]\(mention:\/\/(agent|squad)\/([0-9a-f-]{36})\)/gi)].map(match => ({kind:match[1],id:match[2]}));
}

export function dispatchReason(reason: string) {
  return ({invocation_not_allowed:"没有调用权限", target_unavailable:"智能体或小队已不可用", agent_runtime_required:"尚未绑定运行环境", runtime_offline:"运行环境离线", runtime_unusable:"运行环境中的执行器不可用", runtime_access_denied:"无权使用该运行环境", runtime_profile_missing:"执行器缺少运行配置", invocation_scope_conflict:"此回复中有其他协作正在执行", attribution_blocked:"无法确认执行发起人", internal_error:"执行调度失败，请重试"} as Record<string,string>)[reason] || "暂时无法启动，请查看智能体配置";
}
