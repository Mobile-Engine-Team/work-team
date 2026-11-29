package handler

import (
	"encoding/json"
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// RoomIssueLink changes an explicit relationship, never the originating message
// or its task receipt. The room owner has to still be a participant.
func (h *Handler) RoomIssueLink(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	room, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "room")
	if !ok {
		return
	}
	issue, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "issueId"), "issue")
	if !ok {
		return
	}
	ctx := r.Context()
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		roomError(w, err)
		return
	}
	defer tx.Rollback(ctx)
	var allowed pgtype.UUID
	err = tx.QueryRow(ctx, "SELECT r.id"+visibleRoom+` AND r.id=$3 AND r.owner_id=$2 FOR SHARE OF r,p,m`, m.WorkspaceID, m.UserID, room).Scan(&allowed)
	if err != nil {
		roomError(w, err)
		return
	}
	err = tx.QueryRow(ctx, `SELECT id FROM issue WHERE id=$1 AND workspace_id=$2 FOR SHARE`, issue, m.WorkspaceID).Scan(&allowed)
	if err != nil {
		roomError(w, err)
		return
	}
	if r.Method == http.MethodDelete {
		_, err = tx.Exec(ctx, `DELETE FROM room_issue_link WHERE room_id=$1 AND issue_id=$2`, room, issue)
	} else {
		_, err = tx.Exec(ctx, `INSERT INTO room_issue_link(room_id,issue_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, room, issue)
	}
	if err == nil {
		err = tx.Commit(ctx)
	}
	if err != nil {
		roomError(w, err)
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}

type issueConversation struct {
	ID        string `json:"id"`
	Title     string `json:"title"`
	Kind      string `json:"kind,omitempty"`
	MessageID string `json:"message_id"`
	Preview   string `json:"preview,omitempty"`
	Origin    bool   `json:"origin,omitempty"`
}

// Each room is included only if the caller can read it; sharing an issue or
// belonging to the same project does not grant access to its conversations.
func (h *Handler) issueConversations(w http.ResponseWriter, r *http.Request, m db.Member, issue pgtype.UUID, primary issueConversation) {
	var data json.RawMessage
	err := h.DB.QueryRow(r.Context(), `WITH links AS (
        SELECT room_id,created_at,NULL::uuid AS origin FROM room_issue_link WHERE issue_id=$3
        UNION ALL SELECT msg.room_id,msg.created_at,NULL FROM room_task_receipt t JOIN collaboration_message msg ON msg.id=t.message_id WHERE t.issue_id=$3
        UNION ALL SELECT msg.room_id,msg.created_at,msg.id FROM issue_message_source s JOIN collaboration_message msg ON msg.id=s.message_id WHERE s.issue_id=$3
    ), matches AS (
        SELECT r.id,r.title,'room' AS kind,coalesce((array_agg(l.origin) FILTER (WHERE l.origin IS NOT NULL))[1]::text,'') AS message_id,
            bool_or(l.origin IS NOT NULL) AS origin,max(l.created_at) AS latest,
            coalesce((SELECT left(coalesce(nullif(msg.content,''),msg.filename),160) FROM collaboration_message msg
                WHERE msg.room_id=r.id ORDER BY msg.created_at DESC,msg.id DESC LIMIT 1),'') AS preview
        FROM collaboration_room r JOIN links l ON l.room_id=r.id
        JOIN collaboration_participant p ON p.room_id=r.id AND p.member_id=$2
        WHERE r.workspace_id=$1 GROUP BY r.id
    ) SELECT coalesce(jsonb_agg(to_jsonb(matches)-'latest' ORDER BY latest DESC,id),'[]'::jsonb) FROM matches`, m.WorkspaceID, m.ID, issue).Scan(&data)
	if err != nil {
		roomError(w, err)
		return
	}
	var conversations []issueConversation
	if err := json.Unmarshal(data, &conversations); err != nil {
		roomError(w, err)
		return
	}
	if primary.Kind != "" && primary.ID != "" {
		primary.Origin = true
		conversations = append(conversations, primary)
	}
	writeJSON(w, 200, map[string]any{"conversations": conversations})
}
