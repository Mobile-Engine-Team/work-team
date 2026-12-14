package handler

import (
	"encoding/json"
	"net/http"

	"github.com/jackc/pgx/v5/pgtype"
)

func (h *Handler) ActionInbox(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	if r.Method == http.MethodGet {
		w.Header().Set("Cache-Control", "private, no-store")
		var resp json.RawMessage
		err := h.DB.QueryRow(ctx, `SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.created_at DESC,t.id DESC),'[]')
			FROM (
			SELECT n.id,n.workspace_id,n.recipient_type,n.recipient_id,n.type,n.severity,n.issue_id,n.title,n.body,
			       n.read,n.archived,n.created_at,n.actor_type,n.actor_id,
			       coalesce(n.details,'{}') ||
			       CASE WHEN room.id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('room_title',room.title) END ||
			       CASE WHEN msg.id IS NULL THEN '{}'::jsonb ELSE
			       jsonb_build_object('message_preview',left(msg.content,280),'sender_name',coalesce(sender.name,sender.email,'')) END AS details,
			       i.status AS issue_status,i.priority AS issue_priority
			FROM inbox_item n
			LEFT JOIN issue i ON i.id=n.issue_id AND i.workspace_id=n.workspace_id
			LEFT JOIN collaboration_room room ON n.type IN ('room_message','work_patrol_help','work_patrol_sync') AND room.workspace_id=n.workspace_id AND room.id::text=n.details->>'room_id'
			LEFT JOIN collaboration_message msg ON n.type='room_message' AND msg.room_id=room.id AND msg.id::text=n.details->>'message_id'
			LEFT JOIN "user" sender ON sender.id=msg.sender_id
			WHERE n.workspace_id=$1 AND n.recipient_type='member' AND n.recipient_id=$2 AND n.archived=$3
			AND (n.type<>'room_message' OR n.details->>'mentioned'='true')
			AND (n.type<>'team_mcp_confirmation' OR $3 OR EXISTS(
				SELECT 1 FROM team_mcp_confirmation c JOIN agent_task_queue q ON q.id=c.run_id
				WHERE c.workspace_id=n.workspace_id AND c.id::text=n.details->>'confirmation_id'
				AND c.state='pending' AND c.expires_at>now() AND q.status='waiting_mcp_confirmation'
				AND (i.owner_member_id=$2 OR EXISTS(
					SELECT 1 FROM team_mcp_approval_recipients(c.server_id,c.workspace_id,c.issue_id) a WHERE a.user_id=$2))))
			AND (NOT(n.details ? 'room_id') OR EXISTS(SELECT 1 FROM collaboration_participant p
				WHERE p.member_id=$4 AND p.room_id::text=n.details->>'room_id') OR n.details ? 'invitation_id')
			AND (n.type<>'blueprint_prerequisite_review' OR $3 OR (
				(i.owner_member_id=$2 OR (i.assignee_type='member' AND i.assignee_id=$2))
				AND EXISTS(SELECT 1 FROM blueprint_prerequisite_review pending WHERE pending.issue_id=i.id AND pending.project_id=i.project_id)))
			AND (n.type<>'blueprint_delivery_missing' OR $3 OR (
				i.status='done' AND issue_delivery_required_by_plan(i)
				AND (i.owner_member_id=$2 OR (i.assignee_type='member' AND i.assignee_id=$2))
				AND NOT issue_has_covered_delivery(i.id)))
			AND (n.type<>'blueprint_ready' OR $3 OR (
				i.assignee_type='member' AND i.assignee_id=$2 AND i.status IN ('backlog','todo')
				AND blueprint_run_can_start(i.id)))
			AND (n.type<>'blueprint_start_overdue' OR $3 OR EXISTS(
				SELECT 1 FROM blueprint_pending_human_start p WHERE p.issue_id=i.id AND p.recipient_id=$2
				AND p.ready_id::text=n.details->>'ready_id'))
			AND (NOT(n.details ? 'time_reminder_cycle') OR $3 OR (
				(i.owner_member_id=$2 OR (i.assignee_type='member' AND i.assignee_id=$2))
				AND EXISTS(SELECT 1 FROM issue_time_reminder_conditions r WHERE r.issue_id=i.id
					AND r.kind=n.type AND r.cycle=n.details->>'time_reminder_cycle')))
			AND (n.type<>'blueprint_cancellation' OR $3 OR EXISTS(
				SELECT 1 FROM blueprint_cancellation c JOIN project p ON p.id=c.project_id AND p.workspace_id=n.workspace_id
				WHERE c.id::text=n.details->>'request_id' AND c.issue_id=i.id AND c.project_id=i.project_id AND c.decision IS NULL
				AND p.lead_type='member' AND p.lead_id=$2))
			AND (n.type<>'delivery_supplement' OR $3 OR (
				i.owner_member_id=$2 AND EXISTS (SELECT 1 FROM issue_delivery_supplement s WHERE s.issue_id=i.id
				AND s.id::text=n.details->>'request_id' AND s.confirmed_at IS NULL AND s.withdrawn_at IS NULL)))
			AND (n.type<>'review_overdue' OR $3 OR (
				i.status='in_review' AND EXISTS (
					SELECT 1 FROM issue_delivery_review d WHERE d.issue_id=i.id AND d.decision IS NULL
					AND d.version::text=n.details->>'version'
					AND NOT EXISTS(SELECT 1 FROM issue_delivery_review newer WHERE newer.issue_id=d.issue_id AND newer.version>d.version))
				AND (i.owner_member_id=$2 OR (n.details->>'round'='2' AND (
					EXISTS(SELECT 1 FROM member admin WHERE admin.id=$4 AND admin.role IN ('owner','admin'))
					OR EXISTS(SELECT 1 FROM project p WHERE p.id=i.project_id AND p.workspace_id=n.workspace_id
						AND p.lead_type='member' AND p.lead_id=$2))))))
			AND (n.type<>'work_patrol_digest' OR $3 OR EXISTS (
				SELECT 1 FROM work_patrol_policy wp WHERE wp.workspace_id=n.workspace_id AND wp.enabled AND wp.digest))
			AND (n.type<>'work_patrol_sync' OR EXISTS (
				SELECT 1 FROM work_patrol_active_sync s JOIN issue i ON i.id=s.issue_id
                LEFT JOIN project p ON p.id=i.project_id AND p.workspace_id=s.workspace_id
                WHERE s.workspace_id=n.workspace_id AND s.id::text=n.details->>'suggestion_id'
				AND NOT EXISTS (SELECT 1 FROM work_patrol_sync_dismissal d WHERE d.suggestion_id=s.id AND d.user_id=$2)
                AND (i.owner_member_id=$2 OR (p.lead_type='member' AND p.lead_id=$2))))
            AND (n.type<>'work_patrol_help' OR EXISTS (
				SELECT 1 FROM work_patrol_review h
				JOIN work_patrol_policy wp ON wp.workspace_id=h.workspace_id AND wp.enabled AND wp.help
				WHERE h.workspace_id=n.workspace_id AND h.dismissed_at IS NULL AND h.analysis<>''
				AND ((h.scope_kind='room' AND h.scope_id::text=n.details->>'room_id' AND h.source_id::text=n.details->>'message_id')
					OR (h.scope_kind='issue' AND h.scope_id=n.issue_id AND h.source_id::text=n.details->>'comment_id'))
				AND NOT EXISTS (SELECT 1 FROM work_patrol_mute mute WHERE (mute.workspace_id,mute.scope_kind,mute.scope_id)=(h.workspace_id,h.scope_kind,h.scope_id))))
			ORDER BY n.created_at DESC,n.id DESC LIMIT CASE WHEN $3 THEN 200 ELSE NULL END
			) t`, m.WorkspaceID, m.UserID, r.URL.Query().Get("processed") == "true", m.ID).Scan(&resp)
		if err != nil {
			roomError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, resp)
		return
	}
	var body struct {
		IDs       []string `json:"ids"`
		Processed bool     `json:"processed"`
	}
	if !decodePlan(w, r, &body) {
		return
	}
	if len(body.IDs) == 0 || len(body.IDs) > 200 {
		writeError(w, http.StatusUnprocessableEntity, "请选择 1–200 条待处理事项")
		return
	}
	ids := make([]pgtype.UUID, 0, len(body.IDs))
	for _, raw := range body.IDs {
		id, ok := parseUUIDOrBadRequest(w, raw, "inbox")
		if !ok {
			return
		}
		ids = append(ids, id)
	}
	_, err := h.DB.Exec(ctx, `UPDATE inbox_item n SET archived=$3 WHERE n.workspace_id=$1
		AND n.recipient_type='member' AND n.recipient_id=$2 AND n.id=ANY($4)
		AND n.type<>'team_mcp_confirmation'
		AND EXISTS(SELECT 1 FROM member WHERE id=$5 AND workspace_id=n.workspace_id AND user_id=n.recipient_id)`,
		m.WorkspaceID, m.UserID, body.Processed, ids, m.ID)
	if err != nil {
		roomError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}
