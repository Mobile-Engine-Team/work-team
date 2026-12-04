package handler

import (
	"net/http"

	"github.com/go-chi/chi/v5"
)

// MessageReceipts returns who has read / not read a room message (Feishu-style).
// Source of truth is the per-recipient inbox_item rows created on delivery.
func (h *Handler) MessageReceipts(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	room, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "room")
	if !ok {
		return
	}
	msg, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "messageId"), "message")
	if !ok {
		return
	}
	var allowed bool
	err := h.DB.QueryRow(r.Context(), `SELECT EXISTS(
		SELECT 1 FROM collaboration_message cm
		WHERE cm.id=$3 AND cm.room_id=$4 AND EXISTS(SELECT r.id`+visibleRoom+` AND r.id=$4)
	)`, m.WorkspaceID, m.UserID, msg, room).Scan(&allowed)
	if err != nil {
		roomError(w, err)
		return
	}
	if !allowed {
		writeError(w, 404, "对象不可用")
		return
	}
	rows, err := h.DB.Query(r.Context(), `
		SELECT n.recipient_id::text,
			coalesce(nullif(me.real_name,''), nullif(u.name,''), u.email) AS name,
			n.read
		FROM inbox_item n
		JOIN "user" u ON u.id=n.recipient_id
		LEFT JOIN member me ON me.user_id=u.id AND me.workspace_id=n.workspace_id
		WHERE n.type='room_message' AND NOT n.archived
			AND n.workspace_id=$1
			AND n.details->>'room_id'=$2::uuid::text
			AND n.details->>'message_id'=$3::uuid::text
		ORDER BY n.read DESC, name, n.recipient_id`, m.WorkspaceID, room, msg)
	if err != nil {
		roomError(w, err)
		return
	}
	defer rows.Close()
	type person struct {
		UserID string `json:"user_id"`
		Name   string `json:"name"`
	}
	read, unread := make([]person, 0), make([]person, 0)
	for rows.Next() {
		var id, name string
		var seen bool
		if err = rows.Scan(&id, &name, &seen); err != nil {
			roomError(w, err)
			return
		}
		item := person{UserID: id, Name: name}
		if seen {
			read = append(read, item)
		} else {
			unread = append(unread, item)
		}
	}
	if err = rows.Err(); err != nil {
		roomError(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{"read": read, "unread": unread})
}
