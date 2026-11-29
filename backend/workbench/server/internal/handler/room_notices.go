package handler

import (
	"encoding/json"
	"net/http"
)

// RoomNotices resolves display metadata at read time, never copying private
// messages into durable inbox rows. Both inbox ownership and current room
// participation are required; workspace/project access alone grants nothing.
func (h *Handler) RoomNotices(w http.ResponseWriter, r *http.Request) {
	member, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	var data json.RawMessage
	err := h.DB.QueryRow(r.Context(), `WITH rooms AS (SELECT r.id,r.title`+visibleRoom+`)
	SELECT coalesce(jsonb_object_agg(n.id,jsonb_build_object('source',r.title,
		'actor',coalesce(nullif(u.name,''),u.email,''),
		'preview',left(coalesce(nullif(btrim(msg.content),''),files.names,'附件'),220))), '{}')
	FROM inbox_item n JOIN rooms r ON n.details->>'room_id'=r.id::text
	JOIN collaboration_message msg ON msg.room_id=r.id AND msg.id::text=n.details->>'message_id'
	LEFT JOIN "user" u ON u.id=msg.sender_id
	LEFT JOIN LATERAL (SELECT string_agg(f.filename,'、' ORDER BY f.position) AS names
		FROM collaboration_file f WHERE f.message_id=msg.id) files ON btrim(msg.content)=''
	WHERE n.type='room_message' AND n.workspace_id=$1 AND n.recipient_type='member'
		AND n.recipient_id=$2 AND NOT n.archived`, member.WorkspaceID, member.UserID).Scan(&data)
	if err != nil {
		roomError(w, err)
		return
	}
	writeJSON(w, 200, data)
}
