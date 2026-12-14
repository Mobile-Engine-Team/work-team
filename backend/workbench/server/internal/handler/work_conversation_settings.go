package handler

import (
	"encoding/json"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgtype"
)

// WorkConversationSettings keeps private Work titles and task links owner-scoped.
func (h *Handler) WorkConversationSettings(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "conversation")
	if !ok {
		return
	}
	if r.Method == http.MethodPut {
		var body struct {
			Title string `json:"title"`
		}
		if !decodePlan(w, r, &body) {
			return
		}
		body.Title = strings.TrimSpace(body.Title)
		if body.Title == "" || len([]rune(body.Title)) > 120 {
			writeError(w, 422, "请填写有效的会话名称")
			return
		}
		result, err := h.DB.Exec(r.Context(), `UPDATE workbench_conversation SET title=$4 WHERE id=$1 AND workspace_id=$2 AND owner_id=$3`, id, m.WorkspaceID, m.UserID, body.Title)
		if err != nil {
			roomError(w, err)
			return
		}
		if result.RowsAffected() == 0 {
			writeError(w, 404, "会话不可访问")
			return
		}
		writeJSON(w, 200, map[string]string{"status": "ok"})
		return
	}
	var title string
	var room pgtype.UUID
	var tasks json.RawMessage
	err := h.DB.QueryRow(r.Context(), `SELECT c.title,c.room_id,coalesce((SELECT jsonb_agg(jsonb_build_object('id',t.id,'title',t.title) ORDER BY t.created_at DESC,t.id) FROM issue t WHERE t.workspace_id=c.workspace_id AND EXISTS (SELECT 1 FROM work_message_task link JOIN workbench_message msg ON msg.id=link.message_id WHERE link.issue_id=t.id AND msg.conversation_id=c.id AND msg.workspace_id=c.workspace_id AND msg.owner_id=c.owner_id)),'[]'::jsonb) FROM workbench_conversation c WHERE c.id=$1 AND c.workspace_id=$2 AND c.owner_id=$3`, id, m.WorkspaceID, m.UserID).Scan(&title, &room, &tasks)
	if err != nil {
		roomError(w, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	out := map[string]any{"title": title, "tasks": tasks}
	if r.URL.Query().Get("share_preview") == "true" && !room.Valid {
		turns, err := loadWorkHistory(r.Context(), h.DB, m, id)
		if err != nil {
			roomError(w, err)
			return
		}
		revision, excerpt, ids := summarizeWorkHistory(id, turns)
		sources, err := h.sideWorkSourceRooms(r.Context(), m, ids)
		if err != nil {
			roomError(w, err)
			return
		}
		out["share_preview"] = map[string]any{"revision": revision, "excerpt": excerpt, "sources": sources}
	}
	if room.Valid {
		out["room_id"] = uuidToString(room)
	}
	writeJSON(w, 200, out)
}
