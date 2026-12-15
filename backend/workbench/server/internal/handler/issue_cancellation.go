package handler

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/service"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

const cancellationDescendants = `WITH RECURSIVE edges AS MATERIALIZED (
	SELECT upstream,downstream FROM blueprint_issue_edges($1,$2)
), affected(id) AS (
	SELECT downstream FROM edges WHERE upstream=$3
	UNION
	SELECT e.downstream FROM affected a JOIN edges e ON e.upstream=a.id
)`

func (h *Handler) ProjectCancellations(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	p, ok := h.loadProjectForResource(w, r, chi.URLParam(r, "id"))
	if !ok {
		return
	}
	var payload json.RawMessage
	err := h.DB.QueryRow(r.Context(), `SELECT coalesce(jsonb_agg(jsonb_build_object(
		'id',c.id,'issueId',i.id,'title',i.title,'version',v.number,'downstreamCount',(
			WITH RECURSIVE edges AS MATERIALIZED (
				SELECT upstream,downstream FROM blueprint_issue_edges(p.workspace_id,p.id)
			), affected(id) AS (
				SELECT downstream FROM edges WHERE upstream=i.id
				UNION SELECT e.downstream FROM affected a JOIN edges e ON e.upstream=a.id
			) SELECT count(*) FROM affected
		)) ORDER BY c.requested_at),'[]')
		FROM blueprint_cancellation c
		JOIN issue i ON i.id=c.issue_id AND i.project_id=c.project_id
		JOIN project p ON p.id=c.project_id
		JOIN LATERAL (SELECT number FROM project_blueprint_version WHERE project_id=p.id AND workspace_id=p.workspace_id
			ORDER BY number DESC LIMIT 1) v ON true
		WHERE c.project_id=$1 AND p.workspace_id=$2 AND p.lead_type='member' AND p.lead_id=$3
		AND c.decision IS NULL AND EXISTS(SELECT 1 FROM member WHERE id=$4 AND role<>'guest')`,
		p.ID, m.WorkspaceID, m.UserID, m.ID).Scan(&payload)
	if err != nil {
		roomError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, payload)
}

func (h *Handler) IssueCancellation(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	issue, ok := h.loadIssueForUser(w, r, chi.URLParam(r, "id"))
	if !ok {
		return
	}
	if issue.WorkspaceID != m.WorkspaceID {
		writeError(w, http.StatusNotFound, "任务不可用")
		return
	}
	r = h.withWakeupActor(r)
	ctx := r.Context()
	if r.Method == http.MethodGet && m.Role == "guest" {
		writeJSON(w, http.StatusOK, map[string]string{"action": ""})
		return
	}
	if actor, _ := h.resolveActor(r, uuidToString(m.UserID), uuidToString(m.WorkspaceID)); actor != "member" || m.Role == "guest" {
		writeError(w, http.StatusForbidden, "此操作需要团队成员确认")
		return
	}
	if r.Method == http.MethodGet {
		var action string
		err := h.DB.QueryRow(ctx, `SELECT CASE
			WHEN i.status='cancelled' THEN ''
			WHEN EXISTS(SELECT 1 FROM blueprint_cancellation c
				WHERE c.issue_id=i.id AND c.project_id=i.project_id AND c.decision IS NULL) THEN 'pending'
			WHEN EXISTS(SELECT 1 FROM blueprint_issue_edges(i.workspace_id,i.project_id) WHERE upstream=i.id)
				THEN CASE WHEN i.owner_member_id=$2 THEN 'request' ELSE '' END
			WHEN i.owner_member_id=$2 OR (p.lead_type='member' AND p.lead_id=$2) THEN 'direct'
			ELSE '' END FROM issue i LEFT JOIN project p ON p.id=i.project_id AND p.workspace_id=i.workspace_id
			WHERE i.id=$1 AND i.workspace_id=$3`, issue.ID, m.UserID, m.WorkspaceID).Scan(&action)
		if err != nil {
			roomError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"action": action})
		return
	}
	var req struct {
		Action    string `json:"action"`
		RequestID string `json:"requestId"`
		Version   int    `json:"version"`
	}
	if !decodePlan(w, r, &req) {
		return
	}
	switch req.Action {
	case "direct", "request", "reconnect", "skip", "cascade":
	default:
		writeError(w, http.StatusUnprocessableEntity, "无效的取消操作")
		return
	}
	adjudicating := req.Action != "request" && req.Action != "direct"
	var requestID pgtype.UUID
	if adjudicating {
		requestID, ok = parseUUIDOrBadRequest(w, req.RequestID, "request")
		if !ok {
			return
		}
	}
	tx, err := h.beginWakeupWrite(ctx)
	if err != nil {
		roomError(w, err)
		return
	}
	defer tx.Rollback(ctx)
	var lead pgtype.UUID
	if issue.ProjectID.Valid {
		err = tx.QueryRow(ctx, `SELECT CASE WHEN lead_type='member' THEN lead_id END FROM project
			WHERE id=$1 AND workspace_id=$2 FOR UPDATE`, issue.ProjectID, issue.WorkspaceID).Scan(&lead)
		if err != nil {
			roomError(w, err)
			return
		}
	}
	var owner, project pgtype.UUID
	var status, title string
	err = tx.QueryRow(ctx, `SELECT i.owner_member_id,i.project_id,i.status,i.title FROM issue i
		JOIN member m ON m.workspace_id=i.workspace_id AND m.id=$3 AND m.role<>'guest'
		WHERE i.id=$1 AND i.workspace_id=$2 FOR UPDATE OF i FOR SHARE OF m`, issue.ID, m.WorkspaceID, m.ID).
		Scan(&owner, &project, &status, &title)
	if err != nil {
		roomError(w, err)
		return
	}
	if project != issue.ProjectID {
		writeError(w, http.StatusConflict, "任务所属项目已变更，请刷新")
		return
	}
	isLead, isOwner := lead.Valid && lead == m.UserID, owner.Valid && owner == m.UserID
	if (adjudicating && !isLead) || (req.Action == "request" && !isOwner) || (req.Action == "direct" && !isLead && !isOwner) {
		writeError(w, http.StatusForbidden, "当前成员没有此取消操作权限")
		return
	}

	if adjudicating {
		var previous pgtype.Text
		err = tx.QueryRow(ctx, `SELECT decision FROM blueprint_cancellation WHERE id=$1 AND issue_id=$2 AND project_id=$3 FOR UPDATE`,
			requestID, issue.ID, project).Scan(&previous)
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && previous.Valid && previous.String != req.Action) {
			writeError(w, http.StatusConflict, "取消申请已失效或已裁决")
			return
		}
		if err != nil {
			roomError(w, err)
			return
		}
		if previous.Valid {
			writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
			return
		}
	}
	if status == "cancelled" {
		if req.Action == "direct" {
			writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
		} else {
			writeError(w, http.StatusConflict, "任务已取消")
		}
		return
	}
	var affected []pgtype.UUID
	err = tx.QueryRow(ctx, cancellationDescendants+` SELECT ARRAY(SELECT id FROM affected ORDER BY id)`,
		m.WorkspaceID, project, issue.ID).Scan(&affected)
	if err != nil {
		roomError(w, err)
		return
	}
	if !adjudicating && ((req.Action == "direct") != (len(affected) == 0)) {
		writeError(w, http.StatusConflict, "任务下游依赖已变更，请刷新后重新确认")
		return
	}
	if req.Action == "request" {
		err = requestBlueprintCancellation(ctx, tx, issue, m.UserID, lead, title)
		if err == nil {
			err = tx.Commit(ctx)
		}
		if err != nil {
			roomError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
		return
	}
	cancelled := []pgtype.UUID{issue.ID}
	if req.Action == "cascade" {
		cancelled = append(cancelled, affected...)
	}
	if adjudicating {
		var version int
		err = tx.QueryRow(ctx, `SELECT number FROM project_blueprint_version WHERE project_id=$1 AND workspace_id=$2 ORDER BY number DESC LIMIT 1`,
			project, m.WorkspaceID).Scan(&version)
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && version != req.Version) {
			writeError(w, http.StatusConflict, "施工蓝图版本已变更，请刷新后重新裁决")
			return
		}
		if err != nil {
			roomError(w, err)
			return
		}
		err = publishCancellationVersion(ctx, tx, issue, m.UserID, requestID, cancelled, req.Action, version)
		if err != nil {
			if !writeIssueReviewGuardError(w, err) {
				roomError(w, err)
			}
			return
		}
	}
	updates, wakeups, err := h.cancelBlueprintIssues(ctx, tx, m, cancelled)
	if err == nil {
		err = finishCancellation(ctx, tx, issue, m.UserID, requestID, cancelled, req.Action, req.Version)
	}
	if err == nil {
		err = tx.Commit(ctx)
	}
	if err != nil {
		if !writeIssueReviewGuardError(w, err) {
			roomError(w, err)
		}
		return
	}
	h.broadcastCancelledWakeups(ctx, m.WorkspaceID, wakeups)
	h.publishCancelledIssues(ctx, m.WorkspaceID, m.UserID, updates, false)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func requestBlueprintCancellation(ctx context.Context, tx pgx.Tx, issue db.Issue, actor, lead pgtype.UUID, title string) error {
	_, err := tx.Exec(ctx, `WITH pending AS (
		INSERT INTO blueprint_cancellation(issue_id,project_id,requested_by)
		VALUES($1,$2,$3) ON CONFLICT(issue_id) WHERE decision IS NULL DO NOTHING RETURNING id
	)
	INSERT INTO inbox_item(workspace_id,recipient_type,recipient_id,type,severity,issue_id,title,body,actor_type,actor_id,details)
	SELECT $4,'member',m.user_id,'blueprint_cancellation','action_required',$1,'蓝图任务取消待裁决',$5,
		'member',$3,jsonb_build_object('project_id',$2::uuid,'request_id',pending.id)
	FROM pending JOIN member m ON m.workspace_id=$4 AND m.user_id=$6 AND m.role<>'guest'`,
		issue.ID, issue.ProjectID, actor, issue.WorkspaceID, title, lead)
	return err
}

func publishCancellationVersion(ctx context.Context, tx pgx.Tx, issue db.Issue, actor, request pgtype.UUID,
	cancelled []pgtype.UUID, decision string, version int) error {
	if decision == "reconnect" {
		_, err := tx.Exec(ctx, `SELECT mark_blueprint_prerequisites($1,$2,$3)`, issue.WorkspaceID, issue.ProjectID, issue.ID)
		if err != nil {
			return err
		}
	}
	reasons := map[string]string{"reconnect": "移出节点并重连上下游", "skip": "确认跳过放行下游", "cascade": "连同下游一并取消"}
	_, err := tx.Exec(ctx, `INSERT INTO project_blueprint_version(id,project_id,workspace_id,number,graph,request_id,reason,published_by)
	SELECT gen_random_uuid(),project_id,workspace_id,number+1,new.graph,'cancellation:' || $5::uuid::text,$6,$7
	FROM project_blueprint_version
	CROSS JOIN LATERAL (SELECT adjudicate_blueprint_graph(graph,$3,$4,$8)) new(graph)
	WHERE project_id=$1 AND workspace_id=$2 AND number=$9`,
		issue.ProjectID, issue.WorkspaceID, issue.ID, cancelled, request, reasons[decision], actor, decision, version)
	return err
}

type cancelledBlueprintIssue struct {
	issue    db.Issue
	previous string
}

func (h *Handler) cancelBlueprintIssues(ctx context.Context, tx pgx.Tx, m db.Member, ids []pgtype.UUID) ([]cancelledBlueprintIssue, []db.AgentTaskQueue, error) {
	rows, err := tx.Query(ctx, `SELECT id,status FROM issue WHERE id=ANY($1) AND workspace_id=$2
		AND status<>'cancelled' ORDER BY id FOR UPDATE`, ids, m.WorkspaceID)
	if err != nil {
		return nil, nil, err
	}
	type previousIssue struct {
		id     pgtype.UUID
		status string
	}
	locked, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (previousIssue, error) {
		var item previousIssue
		err := row.Scan(&item.id, &item.status)
		return item, err
	})
	if err != nil {
		return nil, nil, err
	}
	queries := h.Queries.WithTx(tx)
	var updates []cancelledBlueprintIssue
	var wakeups []db.AgentTaskQueue
	for _, row := range locked {
		_, err = tx.Exec(ctx, `SELECT set_config('mobilework.cancel_issue',$1,true)`, uuidToString(row.id))
		if err == nil {
			_, err = tx.Exec(ctx, `UPDATE issue SET status='cancelled',updated_at=now(),revision=revision+1 WHERE id=$1`, row.id)
		}
		if err != nil {
			return nil, nil, err
		}
		updated, err := queries.GetIssueInWorkspace(ctx, db.GetIssueInWorkspaceParams{ID: row.id, WorkspaceID: m.WorkspaceID})
		if err != nil {
			return nil, nil, err
		}
		stopped, err := service.StopClosedIssueWakeups(ctx, queries, updated)
		if err != nil {
			return nil, nil, err
		}
		wakeups = append(wakeups, stopped...)
		updates = append(updates, cancelledBlueprintIssue{updated, row.status})
	}
	return updates, wakeups, nil
}

func finishCancellation(ctx context.Context, tx pgx.Tx, issue db.Issue, actor, request pgtype.UUID, ids []pgtype.UUID, decision string, version int) error {
	_, err := tx.Exec(ctx, `WITH closed AS (
		UPDATE blueprint_cancellation SET decision=CASE WHEN id=$2 OR (issue_id=$1 AND $5='direct') THEN $5 ELSE 'superseded' END,
			decided_by=$3,decided_at=now(),version=nullif($6,0),cancelled_issues=$4
		WHERE issue_id=ANY($4) AND decision IS NULL RETURNING id,issue_id
	), audited AS (
		INSERT INTO blueprint_cancellation(issue_id,project_id,requested_by,decided_by,decided_at,decision,cancelled_issues)
		SELECT $1,$7,$3,$3,now(),$5,$4 WHERE $5='direct' AND NOT EXISTS (SELECT 1 FROM closed WHERE issue_id=$1)
	)
	UPDATE inbox_item SET archived=true WHERE workspace_id=$8 AND type IN ('blueprint_cancellation','blueprint_prerequisite_review',
		'blueprint_delivery_missing','delivery_supplement') AND issue_id=ANY($4)`,
		issue.ID, request, actor, ids, decision, version, issue.ProjectID, issue.WorkspaceID)
	return err
}

func (h *Handler) publishCancelledIssues(ctx context.Context, workspace, actor pgtype.UUID, updates []cancelledBlueprintIssue, activityRecorded bool) {
	if len(updates) == 0 {
		return
	}
	prefix := h.getIssuePrefix(ctx, workspace)
	for _, update := range updates {
		response := issueToResponse(update.issue, prefix)
		h.fillStatusCategory(ctx, workspace, &response)
		h.publish(protocol.EventIssueUpdated, uuidToString(workspace), "member", uuidToString(actor),
			map[string]any{"issue": response, "status_changed": true, "prev_status": update.previous, "status_activity_recorded": activityRecorded})
	}
}
