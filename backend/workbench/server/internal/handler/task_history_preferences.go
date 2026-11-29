package handler

import (
	"encoding/json"
	"errors"
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

func (h *Handler) WorkbenchTaskHistoryPins(w http.ResponseWriter, r *http.Request) {
	member, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	var ids json.RawMessage
	err := h.DB.QueryRow(r.Context(), `SELECT coalesce(jsonb_agg(p.issue_id),'[]'::jsonb)
		FROM archived_issue_preference p JOIN archived_issue i ON i.id=p.issue_id
		WHERE p.user_id=$1 AND p.kind='pin' AND i.workspace_id=$2`, member.UserID, member.WorkspaceID).Scan(&ids)
	if err != nil {
		roomError(w, err)
		return
	}
	writeJSON(w, 200, ids)
}

func (h *Handler) WorkbenchTaskHistorySubscribers(w http.ResponseWriter, r *http.Request) {
	member, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "id")
	if !ok {
		return
	}
	var subscribers json.RawMessage
	err := h.DB.QueryRow(r.Context(), `SELECT coalesce((SELECT jsonb_agg(p.user_id ORDER BY p.user_id)
		FROM archived_issue_preference p JOIN member m ON m.workspace_id=i.workspace_id AND m.user_id=p.user_id
		WHERE p.issue_id=i.id AND p.kind='subscription' AND m.role<>'guest'),'[]'::jsonb)
		FROM archived_issue i WHERE i.id=$1 AND i.workspace_id=$2`, id, member.WorkspaceID).Scan(&subscribers)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, 404, "归档任务不存在")
		return
	}
	if err != nil {
		roomError(w, err)
		return
	}
	writeJSON(w, 200, subscribers)
}

func (h *Handler) WorkbenchTaskHistoryPreference(w http.ResponseWriter, r *http.Request) {
	member, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "id")
	if !ok {
		return
	}
	var req struct {
		Kind    string `json:"kind"`
		Enabled *bool  `json:"enabled"`
		UserID  string `json:"user_id"`
	}
	if !decodePlan(w, r, &req) {
		return
	}
	if req.Enabled == nil || (req.Kind != "pin" && req.Kind != "subscription") || (req.Kind == "pin" && req.UserID != "") {
		writeError(w, 400, "无效的归档任务操作")
		return
	}
	target := member.UserID
	if req.UserID != "" {
		target, ok = parseUUIDOrBadRequest(w, req.UserID, "user id")
		if !ok {
			return
		}
	}
	ctx := r.Context()
	var exists bool
	err := h.DB.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM archived_issue WHERE id=$1 AND workspace_id=$2)
		AND EXISTS(SELECT 1 FROM member WHERE workspace_id=$2 AND user_id=$3 AND role<>'guest')`, id, member.WorkspaceID, target).Scan(&exists)
	if err != nil {
		roomError(w, err)
		return
	}
	if !exists {
		writeError(w, 404, "归档任务或成员不存在")
		return
	}
	if *req.Enabled {
		_, err = h.DB.Exec(ctx, `INSERT INTO archived_issue_preference(issue_id,user_id,kind)
			SELECT i.id,m.user_id,$4 FROM archived_issue i JOIN member m ON m.workspace_id=i.workspace_id
			WHERE i.id=$1 AND i.workspace_id=$2 AND m.user_id=$3 AND m.role<>'guest' ON CONFLICT DO NOTHING`, id, member.WorkspaceID, target, req.Kind)
	} else {
		_, err = h.DB.Exec(ctx, `DELETE FROM archived_issue_preference p USING archived_issue i
			WHERE p.issue_id=i.id AND i.id=$1 AND i.workspace_id=$2 AND p.user_id=$3 AND p.kind=$4`, id, member.WorkspaceID, target, req.Kind)
	}
	if err != nil {
		roomError(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
