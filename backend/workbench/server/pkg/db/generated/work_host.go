package db

import "context"

// Managed Work delegates only the invoking member's business-object authority.
// Ordinary agent tasks never qualify, even when run by the same daemon/user.
func (q *Queries) ManagedWorkHostAccess(ctx context.Context, token TaskToken) (managed, allowed bool) {
	err := q.db.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM agent_task_queue t JOIN agent a ON a.id=t.agent_id
 WHERE t.id=$1 AND t.agent_id=$2 AND a.workspace_id=$3 AND a.system_key='mobilework' AND t.context->>'type'='workbench_turn'), EXISTS(
 SELECT 1 FROM agent_task_queue t JOIN agent a ON a.id=t.agent_id
 JOIN work_daemon_input packet ON packet.task_id=t.id
 JOIN member m ON m.workspace_id=a.workspace_id AND m.user_id=$4
 WHERE t.id=$1 AND t.agent_id=$2 AND a.workspace_id=$3
 AND a.system_key='mobilework' AND t.context->>'type'='workbench_turn' AND a.owner_id=$4 AND a.archived_at IS NULL
 AND t.originator_user_id=$4 AND t.initiator_user_id=$4 AND t.status='running'
 AND packet.expires_at>now() AND packet.body->>'Owner'=$4::text
 AND packet.body->>'Workspace'=$3::text AND packet.body->>'Kind'='text'
 AND m.role<>'guest')`, token.TaskID, token.AgentID, token.WorkspaceID, token.UserID).Scan(&managed, &allowed)
	if err != nil {
		return true, false
	}
	return managed, allowed
}

func (q *Queries) IsManagedWorkHost(ctx context.Context, token TaskToken) bool {
	_, allowed := q.ManagedWorkHostAccess(ctx, token)
	return allowed
}
