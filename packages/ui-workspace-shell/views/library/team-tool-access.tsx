import { useState } from "react";
import { z } from "zod";
import { useTeam, useTeamAction, useTeamQuery } from "../team/client";
import { Failure } from "../team/ui";
import { request } from "../workbench/api";

const policySchema = z.object({
  scope: z.enum(["all", "restricted", "admins"]),
  allowedUsers: z.array(z.string()),
  allowProjectLeads: z.boolean(),
  teamEnabled: z.boolean(),
  approvalUsers: z.array(z.string()).nullable(),
});
type Policy = z.infer<typeof policySchema>;
type MemberChoice = { id: string; name: string };

export function TeamToolAccess({ toolId, members }: { toolId: string; members: MemberChoice[] }) {
  const { workspace } = useTeam();
  const path = "/team-mcp/" + encodeURIComponent(toolId) + "/access";
  const query = useTeamQuery(["library", "mcp-access", toolId], () => request(workspace.id, path, policySchema));
  const save = useTeamAction((policy: Policy) => request(workspace.id, path, policySchema, policy, "PUT"));
  const [draft, setDraft] = useState<Policy>();
  const policy = draft ?? query.data;
  if (!policy) return <Failure error={query.error} />;

  return <form className="v4-library-access" onSubmit={async event => {
    event.preventDefault();
    if (policy.approvalUsers?.length === 0) return;
    await save.mutateAsync(policy).then(() => setDraft(undefined), () => undefined);
  }}>
    <label>可使用成员范围
      <select aria-label="可使用成员范围" value={policy.scope} disabled={save.isPending} onChange={event => {
        const scope = policySchema.shape.scope.parse(event.target.value);
        setDraft({ ...policy, scope, allowedUsers: [], allowProjectLeads: false });
      }}>
        <option value="all">全员（本团队全体成员）</option>
        <option value="restricted">指定成员或项目负责人</option>
        <option value="admins">仅管理员（所有者/管理员）</option>
      </select>
    </label>
    {policy.scope === "restricted" && <fieldset disabled={save.isPending}>
      <legend>指定成员</legend>
      {members.map(member => <label key={member.id}><input type="checkbox"
        checked={policy.allowedUsers.includes(member.id)}
        onChange={event => setDraft({
          ...policy,
          allowedUsers: event.target.checked
            ? [...policy.allowedUsers, member.id]
            : policy.allowedUsers.filter(id => id !== member.id),
        })}
      />{member.name}</label>)}
      <label><input type="checkbox" checked={policy.allowProjectLeads}
        onChange={event => setDraft({ ...policy, allowProjectLeads: event.target.checked })}
      />允许当前项目负责人</label>
    </fieldset>}
    <label>对外发送审批人
      <select value={policy.approvalUsers === null ? "default" : "members"} disabled={save.isPending}
        onChange={event => setDraft({ ...policy, approvalUsers: event.target.value === "default" ? null : [] })}>
        <option value="default">任务负责人、项目负责人和团队管理员</option>
        <option value="members">指定审批人</option>
      </select>
    </label>
    {policy.approvalUsers !== null && <fieldset disabled={save.isPending}>
      <legend>指定审批人</legend>
      {members.map(member => {
        const approvalUsers = policy.approvalUsers ?? [];
        return <label key={member.id}><input type="checkbox" checked={approvalUsers.includes(member.id)}
          onChange={event => setDraft({
            ...policy,
            approvalUsers: event.target.checked
              ? [...approvalUsers, member.id]
              : approvalUsers.filter(id => id !== member.id),
          })}
        />{member.name}</label>;
      })}
    </fieldset>}
    <label>团队启用状态
      <select value={String(policy.teamEnabled)} disabled={save.isPending}
        onChange={event => setDraft({ ...policy, teamEnabled: event.target.value === "true" })}>
        <option value="true">团队已启用</option>
        <option value="false">未启用</option>
      </select>
    </label>
    {draft && <div className="v4-library-access-actions">
      <button type="button" disabled={save.isPending} onClick={() => setDraft(undefined)}>取消</button>
      <button type="submit" className="lib-primary" disabled={save.isPending || policy.approvalUsers?.length === 0}>保存权限</button>
    </div>}
    <Failure error={save.error || query.error} />
  </form>;
}
