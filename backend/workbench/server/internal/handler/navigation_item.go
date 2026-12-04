package handler

import (
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
)

func navigationKind(kind string) bool {
	return kind == "room" || kind == "work" || kind == "agent"
}

// NavigationRename renames a sidebar conversation for the current member.
func (h *Handler) NavigationRename(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	kind := chi.URLParam(r, "kind")
	if !navigationKind(kind) {
		writeError(w, 400, "无效的会话类型")
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "id")
	if !ok {
		return
	}
	var req struct {
		Title string `json:"title"`
	}
	if !decodePlan(w, r, &req) {
		return
	}
	req.Title = strings.TrimSpace(req.Title)
	if req.Title == "" || len([]rune(req.Title)) > 100 {
		writeError(w, 422, "请填写有效的会话名称")
		return
	}
	ctx := r.Context()
	var result interface{ RowsAffected() int64 }
	var err error
	switch kind {
	case "room":
		result, err = h.DB.Exec(ctx, `UPDATE collaboration_room SET title=$4,revision=revision+1
			WHERE id=$3 AND workspace_id=$1 AND owner_id=$2
			  AND EXISTS(SELECT 1 FROM collaboration_participant p JOIN member hm ON hm.id=p.member_id
				WHERE p.room_id=$3 AND hm.workspace_id=$1 AND hm.user_id=$2)`, m.WorkspaceID, m.UserID, id, req.Title)
	case "work":
		result, err = h.DB.Exec(ctx, `UPDATE workbench_conversation
			SET title=$4 WHERE id=$3 AND workspace_id=$1 AND owner_id=$2 AND room_id IS NULL AND archived_at IS NULL`,
			m.WorkspaceID, m.UserID, id, req.Title)
	case "agent":
		result, err = h.DB.Exec(ctx, `UPDATE chat_session
			SET title=$4,updated_at=now() WHERE id=$3 AND workspace_id=$1 AND creator_id=$2 AND status='active'`,
			m.WorkspaceID, m.UserID, id, req.Title)
	}
	if err != nil {
		roomError(w, err)
		return
	}
	if result.RowsAffected() == 0 {
		writeError(w, 404, "会话不可用或无权重命名")
		return
	}
	writeJSON(w, 200, map[string]string{"status": "ok", "title": req.Title})
}

// NavigationArchive archives or restores a sidebar conversation for the current member.
// Rooms are hidden per-user; Work and agent chats are archived for their owner.
func (h *Handler) NavigationArchive(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	kind := chi.URLParam(r, "kind")
	if !navigationKind(kind) {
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
		writeError(w, 400, "无效的归档操作")
		return
	}
	ctx := r.Context()
	var err error
	switch kind {
	case "room":
		var exists bool
		err = h.DB.QueryRow(ctx, `SELECT EXISTS(SELECT 1`+visibleRoom+` AND r.id=$3)`, m.WorkspaceID, m.UserID, id).Scan(&exists)
		if err != nil {
			roomError(w, err)
			return
		}
		if !exists {
			writeError(w, 404, "会话不可用")
			return
		}
		if *req.Enabled {
			_, err = h.DB.Exec(ctx, `INSERT INTO navigation_archive(workspace_id,user_id,item_kind,item_id)
				VALUES($1,$2,'room',$3) ON CONFLICT DO NOTHING`, m.WorkspaceID, m.UserID, id)
			if err == nil {
				_, err = h.DB.Exec(ctx, `DELETE FROM navigation_pin
					WHERE workspace_id=$1 AND user_id=$2 AND item_kind='room' AND item_id=$3`, m.WorkspaceID, m.UserID, id)
			}
		} else {
			_, err = h.DB.Exec(ctx, `DELETE FROM navigation_archive
				WHERE workspace_id=$1 AND user_id=$2 AND item_kind='room' AND item_id=$3`, m.WorkspaceID, m.UserID, id)
		}
	case "work":
		var result interface{ RowsAffected() int64 }
		if *req.Enabled {
			result, err = h.DB.Exec(ctx, `UPDATE workbench_conversation SET archived_at=now()
				WHERE id=$3 AND workspace_id=$1 AND owner_id=$2 AND room_id IS NULL AND archived_at IS NULL`,
				m.WorkspaceID, m.UserID, id)
		} else {
			result, err = h.DB.Exec(ctx, `UPDATE workbench_conversation SET archived_at=NULL
				WHERE id=$3 AND workspace_id=$1 AND owner_id=$2 AND room_id IS NULL AND archived_at IS NOT NULL`,
				m.WorkspaceID, m.UserID, id)
		}
		if err != nil {
			roomError(w, err)
			return
		}
		if result.RowsAffected() == 0 {
			writeError(w, 404, "会话不可用")
			return
		}
		if *req.Enabled {
			_, err = h.DB.Exec(ctx, `DELETE FROM navigation_pin
				WHERE workspace_id=$1 AND user_id=$2 AND item_kind='work' AND item_id=$3`, m.WorkspaceID, m.UserID, id)
		}
	case "agent":
		var result interface{ RowsAffected() int64 }
		status := "archived"
		if !*req.Enabled {
			status = "active"
		}
		result, err = h.DB.Exec(ctx, `UPDATE chat_session SET status=$4,updated_at=now()
			WHERE id=$3 AND workspace_id=$1 AND creator_id=$2 AND status=ANY($5::text[])`,
			m.WorkspaceID, m.UserID, id, status, []string{"active", "archived"})
		if err != nil {
			roomError(w, err)
			return
		}
		if result.RowsAffected() == 0 {
			writeError(w, 404, "会话不可用")
			return
		}
		if *req.Enabled {
			_, err = h.DB.Exec(ctx, `DELETE FROM navigation_pin
				WHERE workspace_id=$1 AND user_id=$2 AND item_kind='agent' AND item_id=$3`, m.WorkspaceID, m.UserID, id)
		}
	}
	if err != nil {
		roomError(w, err)
		return
	}
	writeJSON(w, 200, map[string]string{"status": "ok"})
}
