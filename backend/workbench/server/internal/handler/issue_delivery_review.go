package handler

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/service"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

const freshAgentOutputSQL = `EXISTS (
  SELECT 1 FROM attachment a
  JOIN LATERAL jsonb_array_elements(issue_delivery_files(i.id)) f ON f->>'id'=a.id::text
  WHERE a.issue_id=i.id AND a.workspace_id=i.workspace_id AND a.comment_id IS NOT NULL
  AND a.uploader_type='agent' AND a.uploader_id=CASE WHEN i.assignee_type='squad'
    THEN (SELECT leader_id FROM squad WHERE id=i.assignee_id AND workspace_id=i.workspace_id)
    ELSE i.assignee_id END
  AND a.created_at>coalesce((SELECT max(submitted_at) FROM issue_delivery_review WHERE issue_id=i.id),'-infinity')
) AND NOT EXISTS (
  SELECT 1 FROM agent_task_queue q WHERE q.issue_id=i.id AND q.trigger_comment_id IS NULL
  AND q.status NOT IN ('completed','failed','cancelled')
)`

func (h *Handler) IssueDeliveryReview(w http.ResponseWriter, r *http.Request) {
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
	if r.Method == http.MethodGet {
		var payload json.RawMessage
		err := h.DB.QueryRow(ctx, `SELECT jsonb_build_object(
			'required',i.review_required, 'mustReview',issue_requires_review(i),
			 'owner',coalesce(i.owner_member_id=$3,false),
      'canAcceptAgentOutput',coalesce(i.owner_member_id=$3 AND i.assignee_type IN ('agent','squad')
        AND i.status='in_progress' AND blueprint_prerequisite_reason(i.id,i.workspace_id,i.project_id)=''
        AND `+freshAgentOutputSQL+`,false),
			'canConfigure',coalesce(i.owner_member_id=$3,false) OR EXISTS(SELECT 1 FROM project p
				WHERE p.id=i.project_id AND p.workspace_id=i.workspace_id AND p.lead_type='member' AND p.lead_id=$3),
			'canReopen',i.status='done' AND (coalesce(i.owner_member_id=$3,false) OR EXISTS(SELECT 1 FROM project p
				WHERE p.id=i.project_id AND p.workspace_id=i.workspace_id AND p.lead_type='member' AND p.lead_id=$3)),
			'prerequisiteReviewId',(SELECT pending.generation FROM blueprint_prerequisite_review pending
				WHERE pending.issue_id=i.id AND pending.project_id=i.project_id),
			'prerequisiteReason',blueprint_prerequisite_reason(i.id,i.workspace_id,i.project_id),
			'supplement',(SELECT jsonb_build_object('id',s.id,'attachments',s.attachments,'mine',s.submitted_by=$3)
			FROM issue_delivery_supplement s WHERE s.issue_id=i.id AND s.confirmed_at IS NULL AND s.withdrawn_at IS NULL
			AND (s.submitted_by=$3 OR i.owner_member_id=$3)),
			'executor',coalesce(i.assignee_type='member' AND i.assignee_id=$3,false) OR coalesce(i.assignee_id IS NULL AND i.owner_member_id=$3,false),
			'manualReceipts',(SELECT coalesce(jsonb_agg(jsonb_build_object(
                'id',c.id,'url',c.receipt_url,'attachmentId',f.id,'filename',f.filename,
                'sentAt',c.receipt_at,'senderName',coalesce(u.name,'')
            ) ORDER BY c.receipt_at DESC),'[]') FROM team_mcp_confirmation c
            LEFT JOIN attachment f ON f.id=c.receipt_attachment_id AND f.issue_id=i.id
            LEFT JOIN "user" u ON u.id=c.manual_sender_id
            WHERE c.issue_id=i.id AND c.workspace_id=i.workspace_id AND c.receipt_at IS NOT NULL),
            'versions',(SELECT coalesce(jsonb_agg(jsonb_build_object(
				'version',d.version,'attachments',d.attachments,'decision',d.decision,
				'note',d.decision_note,'submittedAt',d.submitted_at,'decidedAt',d.decided_at,
				'submittedBy',d.submitted_by,'decidedBy',d.decided_by,'ownerId',d.owner_member_id,'configuredBy',d.review_configured_by
			) ORDER BY d.version DESC),'[]') FROM issue_delivery_review d WHERE d.issue_id=i.id))
			FROM issue i WHERE i.workspace_id=$1 AND i.id=$2`, m.WorkspaceID, issue.ID, m.UserID).Scan(&payload)
		if err != nil {
			roomError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, payload)
		return
	}
	var req struct {
		Action               string   `json:"action"`
		Note                 string   `json:"note"`
		Required             *bool    `json:"required"`
		RequestID            string   `json:"requestId"`
		AttachmentIDs        []string `json:"attachmentIds"`
		PrerequisiteReviewID string   `json:"prerequisiteReviewId"`
	}
	if !decodePlan(w, r, &req) {
		return
	}
	if actor, _ := h.resolveActor(r, uuidToString(m.UserID), uuidToString(m.WorkspaceID)); actor != "member" {
		writeError(w, http.StatusForbidden, "此操作需要人在桌面端确认")
		return
	}
	req.Note = strings.TrimSpace(req.Note)
	if len([]rune(req.Note)) > 2000 || (req.Action == "reject" && req.Note == "") {
		writeError(w, http.StatusUnprocessableEntity, "请填写打回意见（最多 2000 字）")
		return
	}
	tx, err := h.beginWakeupWrite(ctx)
	if err != nil {
		roomError(w, err)
		return
	}
	defer tx.Rollback(ctx)
	var supplement pgtype.UUID
	var supplementFiles []pgtype.UUID
	switch req.Action {
	case "request_supplement", "confirm_supplement", "withdraw_supplement":
		supplement, ok = parseUUIDOrBadRequest(w, req.RequestID, "request")
		if !ok {
			return
		}
	}
	if req.Action == "request_supplement" {
		if len(req.AttachmentIDs) < 1 || len(req.AttachmentIDs) > 12 {
			writeError(w, http.StatusUnprocessableEntity, "请选择 1–12 个补件文件")
			return
		}
		for _, value := range req.AttachmentIDs {
			id, ok := parseUUIDOrBadRequest(w, value, "attachment")
			if !ok {
				return
			}
			supplementFiles = append(supplementFiles, id)
		}
	}
	if req.Action == "confirm_supplement" {
		err = tx.QueryRow(ctx, `SELECT attachment_ids FROM issue_delivery_supplement WHERE id=$1 AND issue_id=$2`,
			supplement, issue.ID).Scan(&supplementFiles)
		if err != nil {
			roomError(w, err)
			return
		}
	}
	// Follow the issue update lock order for unbound uploads.
	if len(supplementFiles) > 0 {
		_, err = h.Queries.WithTx(tx).LockAttachmentsForIssueLink(ctx, db.LockAttachmentsForIssueLinkParams{
			WorkspaceID: m.WorkspaceID, AttachmentIds: supplementFiles,
		})
		if err != nil {
			roomError(w, err)
			return
		}
	}
	var projectLead pgtype.UUID
	if (req.Action == "configure" || req.Action == "reopen") && issue.ProjectID.Valid {
		err = tx.QueryRow(ctx, `SELECT CASE WHEN lead_type='member' THEN lead_id END FROM project
			WHERE id=$1 AND workspace_id=$2 FOR SHARE`, issue.ProjectID, issue.WorkspaceID).Scan(&projectLead)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			roomError(w, err)
			return
		}
	}
	var owner, executor, projectID pgtype.UUID
	var executorType, status, title string
	var required bool
	err = tx.QueryRow(ctx, `SELECT i.owner_member_id,i.assignee_id,coalesce(i.assignee_type,'member'),i.status,i.title,issue_requires_review(i),i.project_id
		FROM issue i JOIN member m ON m.workspace_id=i.workspace_id AND m.id=$3 AND m.role<>'guest'
		WHERE i.id=$1 AND i.workspace_id=$2 FOR UPDATE OF i FOR SHARE OF m`, issue.ID, m.WorkspaceID, m.ID).
		Scan(&owner, &executor, &executorType, &status, &title, &required, &projectID)
	if err != nil {
		roomError(w, err)
		return
	}
	var pendingReview pgtype.UUID
	err = tx.QueryRow(ctx, `SELECT generation FROM blueprint_prerequisite_review WHERE issue_id=$1 AND project_id=$2 FOR UPDATE`,
		issue.ID, projectID).Scan(&pendingReview)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		roomError(w, err)
		return
	}
	err = nil
	var next, audit string
	switch req.Action {
	case "configure":
		if owner != m.UserID && (projectID != issue.ProjectID || projectLead != m.UserID) {
			writeError(w, http.StatusForbidden, "只有任务负责人或项目负责人可设置验收")
			return
		}
		if status == "in_review" || status == "done" || status == "cancelled" || req.Required == nil {
			writeError(w, http.StatusConflict, "请先完成本轮验收")
			return
		}
		_, err = tx.Exec(ctx, `UPDATE issue SET review_required=$2,review_configured_by=$3,updated_at=now(),revision=revision+1 WHERE id=$1`, issue.ID, *req.Required, m.UserID)
	case "submit", "accept_agent_output":
		accepting := req.Action == "accept_agent_output"
		if accepting {
			if owner != m.UserID || (executorType != "agent" && executorType != "squad") {
				writeError(w, http.StatusForbidden, "只有当前负责人可接收智能体交付")
				return
			}
			var eligible bool
			if err := tx.QueryRow(ctx, `SELECT `+freshAgentOutputSQL+`
        AND blueprint_prerequisite_reason(i.id,i.workspace_id,i.project_id)=''
        FROM issue i WHERE i.id=$1`, issue.ID).Scan(&eligible); err != nil {
				roomError(w, err)
				return
			}
			if status != "in_progress" || !eligible {
				writeError(w, http.StatusConflict, "请确认有可接收的最新智能体产出、前置已就绪且运行已结束")
				return
			}
		} else if executorType != "member" || (executor.Valid && executor != m.UserID) || (!executor.Valid && owner != m.UserID) {
			writeError(w, http.StatusForbidden, "只有当前任务执行者可提交交付")
			return
		}
		if status != "in_progress" && status != "todo" {
			writeError(w, http.StatusConflict, "当前任务状态不能提交")
			return
		}
		next = "done"
		audit = "completed"
		if accepting || required || pendingReview.Valid {
			next = "in_review"
			audit = ""
		}
		err = insertIssueDelivery(ctx, tx, issue.ID, executorType, executor, m.UserID, audit)
		if err == nil && next == "in_review" && owner.Valid {
			_, err = tx.Exec(ctx, `INSERT INTO inbox_item(workspace_id,recipient_type,recipient_id,type,severity,issue_id,title,body)
				VALUES($1,'member',$2,'review_requested','action_required',$3,'任务待验收',$4)`, m.WorkspaceID, owner, issue.ID, title)
		}
	case "approve", "reject":
		if owner != m.UserID {
			writeError(w, http.StatusForbidden, "只有当前任务负责人可验收")
			return
		}
		if status != "in_review" {
			writeError(w, http.StatusConflict, "任务未处于待验收")
			return
		}
		if req.Action == "approve" && (pendingReview.Valid || req.PrerequisiteReviewID != "") {
			if !settlePrerequisiteReview(w, ctx, tx, issue, projectID, m.UserID, pendingReview, req.PrerequisiteReviewID, "approve") {
				return
			}
		}
		next, audit = "done", "approved"
		if req.Action == "reject" {
			next, audit = "in_progress", "returned"
		}
		// Legacy issues that were already in review before version tracking
		// still retain their historical workflow and get a first audit row.
		_, err = tx.Exec(ctx, `INSERT INTO issue_delivery_review(issue_id,version,executor_type,executor_id,attachments,owner_member_id,review_configured_by)
			SELECT $1,1,$2,$3,issue_delivery_files($1),i.owner_member_id,i.review_configured_by FROM issue i
			WHERE i.id=$1 AND NOT EXISTS(SELECT 1 FROM issue_delivery_review WHERE issue_id=$1)`,
			issue.ID, executorType, executor)
		if err == nil {
			_, err = tx.Exec(ctx, `UPDATE issue_delivery_review SET decision=$2,decision_note=$3,decided_by=$4,decided_at=now()
				WHERE issue_id=$1 AND version=(SELECT max(version) FROM issue_delivery_review WHERE issue_id=$1) AND decision IS NULL`,
				issue.ID, audit, req.Note, m.UserID)
		}
		if err == nil {
			_, err = tx.Exec(ctx, `UPDATE inbox_item SET read=true,archived=true
				WHERE workspace_id=$1 AND issue_id=$2 AND recipient_id=$3 AND type='review_requested'`, m.WorkspaceID, issue.ID, m.UserID)
		}
	case "confirm_prerequisites", "reopen":
		allowed := owner == m.UserID || (req.Action == "reopen" && !pendingReview.Valid &&
			projectID == issue.ProjectID && projectLead == m.UserID)
		if !allowed {
			writeError(w, http.StatusForbidden, "当前角色不能确认前置复核或重开任务")
			return
		}
		if status != "done" {
			writeError(w, http.StatusConflict, "此操作需要任务处于已完成状态")
			return
		}
		if pendingReview.Valid || req.Action == "confirm_prerequisites" || req.PrerequisiteReviewID != "" {
			decision := "confirm"
			if req.Action == "reopen" {
				decision = "reopen"
			}
			if !settlePrerequisiteReview(w, ctx, tx, issue, projectID, m.UserID, pendingReview, req.PrerequisiteReviewID, decision) {
				return
			}
		}
		if req.Action == "reopen" {
			next = "in_progress"
			_, err = tx.Exec(ctx, `SELECT set_config('mobilework.reopen_issue',$1,true)`, uuidToString(issue.ID))
		}
	case "request_supplement", "confirm_supplement", "withdraw_supplement":
		if status != "done" {
			writeError(w, http.StatusConflict, "仅已完成的任务可办理补件")
			return
		}
		if req.Action == "request_supplement" {
			if executorType != "member" || (executor.Valid && executor != m.UserID) || (!executor.Valid && owner != m.UserID) || !owner.Valid {
				writeError(w, http.StatusForbidden, "只有当前人类执行者可申请补件，任务须有负责人")
				return
			}
			err = requestIssueSupplement(ctx, tx, issue, m.UserID, owner, supplement, supplementFiles, title)
		} else if req.Action == "confirm_supplement" {
			if owner != m.UserID {
				writeError(w, http.StatusForbidden, "只有当前任务负责人可确认补件")
				return
			}
			err = confirmIssueSupplement(ctx, tx, issue, m.UserID, supplement)
		} else {
			var changed int64
			result, withdrawErr := tx.Exec(ctx, `UPDATE issue_delivery_supplement SET withdrawn_at=now()
				WHERE id=$1 AND issue_id=$2 AND submitted_by=$3 AND confirmed_at IS NULL AND withdrawn_at IS NULL`,
				supplement, issue.ID, m.UserID)
			if withdrawErr == nil {
				changed = result.RowsAffected()
			}
			err = withdrawErr
			if err == nil && changed == 0 {
				writeError(w, http.StatusConflict, "补件申请已失效或不可撤回")
				return
			}
		}
		if err == nil && req.Action != "request_supplement" {
			_, err = tx.Exec(ctx, `UPDATE inbox_item SET archived=true WHERE workspace_id=$1 AND issue_id=$2
				AND type='delivery_supplement' AND details->>'request_id'=$3`, m.WorkspaceID, issue.ID, uuidToString(supplement))
		}
	default:
		writeError(w, http.StatusUnprocessableEntity, "无效的交付操作")
		return
	}
	if err == nil && next != "" {
		_, err = tx.Exec(ctx, `SELECT set_config('mobilework.review_issue',$1,true)`, uuidToString(issue.ID))
		if err == nil {
			_, err = tx.Exec(ctx, `UPDATE issue SET status=$2,updated_at=now(),revision=revision+1 WHERE id=$1`, issue.ID, next)
		}
	}
	if err != nil {
		if errors.Is(err, errIssueSupplementConflict) {
			writeError(w, http.StatusConflict, "已有待确认的补件，或所选文件已失效")
			return
		}
		if !writeIssueReviewGuardError(w, err) {
			roomError(w, err)
		}
		return
	}
	updated, err := h.Queries.WithTx(tx).GetIssueInWorkspace(ctx, db.GetIssueInWorkspaceParams{
		ID: issue.ID, WorkspaceID: m.WorkspaceID,
	})
	if err != nil {
		roomError(w, err)
		return
	}
	var stoppedWakeups []db.AgentTaskQueue
	if next == "done" {
		stoppedWakeups, err = service.StopClosedIssueWakeups(ctx, h.Queries.WithTx(tx), updated)
		if err != nil {
			roomError(w, err)
			return
		}
	}
	if err = tx.Commit(ctx); err != nil {
		roomError(w, err)
		return
	}
	h.broadcastCancelledWakeups(ctx, m.WorkspaceID, stoppedWakeups)
	if req.Action == "confirm_supplement" {
		h.publish(protocol.EventIssueAttachmentsChanged, uuidToString(m.WorkspaceID), "member", uuidToString(m.UserID),
			map[string]any{"issue_id": uuidToString(issue.ID), "issue_revision": updated.Revision})
	}
	response := issueToResponse(updated, h.getIssuePrefix(ctx, m.WorkspaceID))
	response.OwnerMemberID = uuidToPtr(owner)
	h.fillStatusCategory(ctx, m.WorkspaceID, &response)
	h.publish(protocol.EventIssueUpdated, uuidToString(m.WorkspaceID), "member", uuidToString(m.UserID),
		map[string]any{"issue": response, "status_changed": next != "", "prev_status": status})
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func insertIssueDelivery(ctx context.Context, tx pgx.Tx, issue pgtype.UUID, executorType string, executor, actor pgtype.UUID, decision string) error {
	_, err := tx.Exec(ctx, `INSERT INTO issue_delivery_review
		(issue_id,version,executor_type,executor_id,attachments,submitted_by,decision,decided_at,decided_by,owner_member_id,review_configured_by)
		SELECT i.id,(SELECT coalesce(max(version),0)+1 FROM issue_delivery_review WHERE issue_id=i.id),
			$2,$3,issue_delivery_files(i.id),$4::uuid,nullif($5::text,''),
			CASE WHEN $5<>'' THEN now() END,CASE WHEN $5<>'' THEN $4::uuid END,i.owner_member_id,i.review_configured_by
		FROM issue i WHERE i.id=$1`, issue, executorType, executor, actor, decision)
	return err
}

func writeIssueReviewGuardError(w http.ResponseWriter, err error) bool {
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) || pgErr.Code != "23514" || pgErr.ConstraintName != "mobilework_issue_review_guard" {
		return false
	}
	writeError(w, http.StatusConflict, pgErr.Message)
	return true
}
