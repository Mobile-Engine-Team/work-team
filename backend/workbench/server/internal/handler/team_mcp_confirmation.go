package handler

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
)

func (h *Handler) TeamMcpConfirmation(w http.ResponseWriter, r *http.Request) {
	member, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "confirmation")
	if !ok {
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	ctx := r.Context()
	if r.Method == http.MethodGet {
		var card json.RawMessage
		err := h.DB.QueryRow(ctx, `SELECT jsonb_build_object(
			'id',c.id,'issueId',c.issue_id,'destination',c.destination,'summary',c.summary,'serviceAccount',c.service_account,
			'expiresAt',c.expires_at,'state',c.state,'manual',c.manual_sender_id IS NOT NULL,
			'canDecide',c.state='pending' AND c.manual_sender_id IS NULL AND c.expires_at>now()
				AND q.status='waiting_mcp_confirmation' AND eligibility.approver,
			'canSendManually',coalesce(c.state='pending' AND c.expires_at>now() AND q.status='waiting_mcp_confirmation'
				AND c.manual_draft IS NOT NULL AND i.owner_member_id=$3
				AND (c.manual_sender_id IS NULL OR c.manual_sender_id=$3)
				AND i.status NOT IN ('done','cancelled','in_review'),false),
			'manualDraft',CASE WHEN c.manual_sender_id=$3 AND i.owner_member_id=$3 AND c.state='pending'
                AND c.expires_at>now() AND q.status='waiting_mcp_confirmation'
                AND i.status NOT IN ('done','cancelled','in_review') THEN c.manual_draft END,
			'receiptUrl',c.receipt_url,'receiptAttachmentId',c.receipt_attachment_id)
			FROM team_mcp_confirmation c
			JOIN agent_task_queue q ON q.id=c.run_id
			LEFT JOIN issue i ON i.id=c.issue_id AND i.workspace_id=c.workspace_id
			CROSS JOIN LATERAL (SELECT EXISTS(SELECT 1
				FROM team_mcp_approval_recipients(c.server_id,c.workspace_id,c.issue_id) a
				WHERE a.user_id=$3) AS approver) eligibility
			WHERE c.id=$1 AND c.workspace_id=$2 AND (eligibility.approver OR i.owner_member_id=$3)
			AND EXISTS(SELECT 1 FROM inbox_item n WHERE n.workspace_id=c.workspace_id AND n.recipient_id=$3
				AND n.recipient_type='member' AND n.type='team_mcp_confirmation'
				AND n.details->>'confirmation_id'=c.id::text)`, id, member.WorkspaceID, member.UserID).Scan(&card)
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, "确认卡不可用")
		} else if err != nil {
			roomError(w, err)
		} else {
			writeJSON(w, http.StatusOK, card)
		}
		return
	}

	var change struct {
		Decision     string `json:"decision"`
		ReceiptURL   string `json:"receiptUrl"`
		AttachmentID string `json:"attachmentId"`
	}
	if !decodePlan(w, r, &change) {
		return
	}
	var changed bool
	var err error
	switch change.Decision {
	case "approve":
		err = h.DB.QueryRow(ctx, "SELECT team_mcp_approve_confirmation($1,$2,$3)",
			id, member.WorkspaceID, member.UserID).Scan(&changed)
	case "reject":
		err = h.DB.QueryRow(ctx, `SELECT coalesce((SELECT team_mcp_abort_confirmation(c.id,'rejected',$3)
			FROM team_mcp_confirmation c WHERE c.id=$1 AND c.workspace_id=$2),false)`,
			id, member.WorkspaceID, member.UserID).Scan(&changed)
	case "manual":
		err = h.DB.QueryRow(ctx, "SELECT team_mcp_begin_manual($1,$2,$3)",
			id, member.WorkspaceID, member.UserID).Scan(&changed)
	case "receipt":
		link := strings.TrimSpace(change.ReceiptURL)
		if (link == "") == (change.AttachmentID == "") {
			writeError(w, http.StatusBadRequest, "请提供一个 HTTPS 链接或一张截图")
			return
		}
		var screenshot pgtype.UUID
		if link != "" {
			parsed, parseErr := url.Parse(link)
			if parseErr != nil || len(link) > 2048 || parsed.Scheme != "https" || parsed.Hostname() == "" || parsed.User != nil {
				writeError(w, http.StatusBadRequest, "请输入有效的 HTTPS 凭证链接")
				return
			}
		} else {
			screenshot, ok = parseUUIDOrBadRequest(w, change.AttachmentID, "attachment")
			if !ok {
				return
			}
		}
		err = h.DB.QueryRow(ctx, "SELECT team_mcp_record_receipt($1,$2,$3,nullif($4,''),$5)",
			id, member.WorkspaceID, member.UserID, link, screenshot).Scan(&changed)
	default:
		writeError(w, http.StatusBadRequest, "请选择确认或拒绝外发")
		return
	}
	if err != nil {
		roomError(w, err)
		return
	}
	if !changed {
		writeError(w, http.StatusConflict, "审批资格或确认卡状态已变更")
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}
