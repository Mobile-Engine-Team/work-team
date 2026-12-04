package handler

import (
	"net/http"

	"github.com/go-chi/chi/v5"
)

// NavigationPin pins or unpins a sidebar conversation for the current member.
func (h *Handler) NavigationPin(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	kind := chi.URLParam(r, "kind")
	if kind != "room" && kind != "work" && kind != "agent" {
		writeError(w, 400, "无效的会话类型")
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "id")
	if !ok {
		return
	}
	var req struct {
		Enabled *bool `json:"enabled"`
	}
	if !decodePlan(w, r, &req) {
		return
	}
	if req.Enabled == nil {
		writeError(w, 400, "无效的置顶操作")
		return
	}
	ctx := r.Context()
	var exists bool
	var err error
	switch kind {
	case "room":
		err = h.DB.QueryRow(ctx, `SELECT EXISTS(SELECT 1`+visibleRoom+` AND r.id=$3)`, m.WorkspaceID, m.UserID, id).Scan(&exists)
	case "work":
		err = h.DB.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM workbench_conversation
			WHERE id=$3 AND workspace_id=$1 AND owner_id=$2 AND room_id IS NULL AND archived_at IS NULL)`, m.WorkspaceID, m.UserID, id).Scan(&exists)
	case "agent":
		err = h.DB.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM chat_session
			WHERE id=$3 AND workspace_id=$1 AND creator_id=$2 AND status='active')`, m.WorkspaceID, m.UserID, id).Scan(&exists)
	}
	if err != nil {
		roomError(w, err)
		return
	}
	if !exists {
		writeError(w, 404, "会话不可用")
		return
	}
	if *req.Enabled {
		_, err = h.DB.Exec(ctx, `INSERT INTO navigation_pin(workspace_id,user_id,item_kind,item_id)
			VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`, m.WorkspaceID, m.UserID, kind, id)
	} else {
		_, err = h.DB.Exec(ctx, `DELETE FROM navigation_pin
			WHERE workspace_id=$1 AND user_id=$2 AND item_kind=$3 AND item_id=$4`, m.WorkspaceID, m.UserID, kind, id)
	}
	if err != nil {
		roomError(w, err)
		return
	}
	writeJSON(w, 200, map[string]string{"status": "ok"})
}
