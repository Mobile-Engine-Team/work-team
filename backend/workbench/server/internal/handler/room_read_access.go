package handler

import (
	"net/http"

	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// CLI self-fetch is read-only and task-bound. Never relax benchAccess: all
// room writes and private Work/settings endpoints remain human-only.
func (h *Handler) roomReadAccess(w http.ResponseWriter, r *http.Request) (db.Member, pgtype.UUID, pgtype.UUID, bool) {
	ws := h.resolveWorkspaceID(r)
	m, ok := h.requireWorkspaceMember(w, r, ws, "workspace not found")
	if !ok {
		return m, pgtype.UUID{}, pgtype.UUID{}, false
	}
	if m.Role == "guest" {
		writeError(w, 403, "工作台仅对工作区成员开放")
		return m, pgtype.UUID{}, pgtype.UUID{}, false
	}
	actor, _ := h.resolveActor(r, requestUserID(r), ws)
	if actor == "member" {
		return m, pgtype.UUID{}, pgtype.UUID{}, true
	}
	if r.Method != http.MethodGet || r.Header.Get("X-Actor-Source") != "task_token" {
		writeError(w, 403, "会话只读访问需要有效任务身份")
		return m, pgtype.UUID{}, pgtype.UUID{}, false
	}
	task, ok := parseUUIDOrBadRequest(w, r.Header.Get("X-Task-ID"), "task")
	if !ok {
		return m, task, pgtype.UUID{}, false
	}
	agent, ok := parseUUIDOrBadRequest(w, r.Header.Get("X-Agent-ID"), "agent")
	if ok {
		// Task-token self-fetch is already bound to a running agent turn.
		// Do not re-gate on canInvokeAgent: Work agents are private to their
		// host, so invoke checks 403 even when the daemon is answering an @.
		// Use GetAgent (not GetAgentInWorkspace): Work rows are kind=system /
		// legacy null, and GetAgentInWorkspace only returns kind=user — that
		// made every Work CLI session messages call 403 with 智能体已无会话读取权限.
		// roomTaskReadScope still limits which rooms the task may read.
		a, err := h.Queries.GetAgent(r.Context(), agent)
		if err != nil || uuidToString(a.WorkspaceID) != uuidToString(m.WorkspaceID) || a.ArchivedAt.Valid {
			writeError(w, 403, "智能体已无会话读取权限")
			ok = false
		}
	}
	return m, task, agent, ok
}

// $4/$5 are server-authenticated task/agent IDs, not client-selected identities.
// visibleRoom still independently enforces current human participation. A task
// can read only its source room, never every private room its originator sees.
const roomTaskReadScope = ` AND ($4::uuid IS NULL OR EXISTS (
 SELECT 1 FROM agent_task_queue task JOIN agent a ON a.id=task.agent_id
 WHERE task.id=$4 AND a.id=$5 AND a.workspace_id=r.workspace_id
 AND a.archived_at IS NULL AND task.status='running'
 AND (
   EXISTS (SELECT 1 FROM room_agent_turn turn JOIN collaboration_message source ON source.id=turn.message_id
     WHERE turn.task_id=task.id AND turn.agent_id=a.id AND source.room_id=r.id
     AND (EXISTS(SELECT 1 FROM collaboration_room_agent joined WHERE joined.room_id=r.id AND joined.agent_id=a.id)
       OR EXISTS(SELECT 1 FROM squad s WHERE s.id=r.squad_id AND s.archived_at IS NULL AND
         (s.leader_id=a.id OR EXISTS(SELECT 1 FROM squad_member sm WHERE sm.squad_id=s.id AND sm.member_type='agent' AND sm.member_id=a.id)))))
   OR (a.system_key='mobilework' AND EXISTS(SELECT 1 FROM work_daemon_input packet WHERE packet.task_id=task.id
     AND (
       packet.body->>'Room'=r.id::text
       OR packet.body->>'Session'='room:'||r.id::text
       OR split_part(packet.body->>'Session',':',1)=r.id::text
     )))
 )))`
