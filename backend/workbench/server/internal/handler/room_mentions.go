package handler

import (
	"context"
	"errors"
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type roomMention struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Label    string `json:"label,omitempty"`
	Nickname string `json:"nickname,omitempty"`
	Builtin  bool   `json:"builtin"`
	Joined   bool   `json:"joined"`
	Online   bool   `json:"online"`
	HostID   string `json:"host_id,omitempty"`
}

type roomWorkHost struct {
	UserID string `json:"user_id"`
	Name   string `json:"name"`
}

var errRoomMentionChanged = errors.New("selected agent mention changed")

func (h *Handler) RoomMentions(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	room, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "room")
	if !ok {
		return
	}
	ctx := r.Context()
	var squad pgtype.UUID
	var kind string
	if err := h.DB.QueryRow(ctx, "SELECT r.kind,r.squad_id"+visibleRoom+" AND r.id=$3", m.WorkspaceID, m.UserID, room).Scan(&kind, &squad); err != nil {
		roomError(w, err)
		return
	}
	agents, err := h.Queries.ListAgents(ctx, m.WorkspaceID)
	if err != nil {
		roomError(w, err)
		return
	}
	uid, ws := uuidToString(m.UserID), uuidToString(m.WorkspaceID)
	allowed := map[pgtype.UUID]bool{}
	if squad.Valid {
		rows, err := h.DB.Query(ctx, `SELECT leader_id FROM squad WHERE id=$1 AND workspace_id=$2 AND archived_at IS NULL UNION SELECT sm.member_id FROM squad_member sm JOIN squad s ON s.id=sm.squad_id AND s.archived_at IS NULL WHERE s.id=$1 AND s.workspace_id=$2 AND sm.member_type='agent'`, squad, m.WorkspaceID)
		if err != nil {
			roomError(w, err)
			return
		}
		for rows.Next() {
			var id pgtype.UUID
			if err = rows.Scan(&id); err != nil {
				rows.Close()
				roomError(w, err)
				return
			}
			allowed[id] = true
		}
		err = rows.Err()
		rows.Close()
		if err != nil {
			roomError(w, err)
			return
		}
	}
	joined, err := h.DB.Query(ctx, `SELECT ra.agent_id, coalesce(ra.nickname,'') FROM collaboration_room_agent ra JOIN collaboration_room r ON r.id=ra.room_id JOIN collaboration_participant p ON p.room_id=r.id WHERE r.workspace_id=$1 AND p.member_id=$2 AND r.id=$3`, m.WorkspaceID, m.ID, room)
	if err != nil {
		roomError(w, err)
		return
	}
	memberIDs := map[pgtype.UUID]bool{}
	nicknames := map[pgtype.UUID]string{}
	for joined.Next() {
		var id pgtype.UUID
		var nick string
		if err = joined.Scan(&id, &nick); err != nil {
			joined.Close()
			roomError(w, err)
			return
		}
		memberIDs[id] = true
		if nick != "" {
			nicknames[id] = nick
		}
	}
	err = joined.Err()
	joined.Close()
	if err != nil {
		roomError(w, err)
		return
	}
	var callerName string
	if err = h.DB.QueryRow(ctx, `SELECT coalesce(nullif(nullif(me.real_name,''),u.name),u.email)
		FROM member me JOIN "user" u ON u.id=me.user_id WHERE me.id=$1`, m.ID).Scan(&callerName); err != nil {
		roomError(w, err)
		return
	}
	hosts, err := h.listRoomWorkHosts(ctx, room)
	if err != nil {
		roomError(w, err)
		return
	}
	hostByUser := map[string]roomWorkHost{}
	for _, host := range hosts {
		hostByUser[host.UserID] = host
	}
	result := []roomMention{}
	for _, a := range agents {
		builtin := a.SystemKey.Valid && a.SystemKey.String == "mobilework"
		if a.ArchivedAt.Valid || (squad.Valid && !allowed[a.ID]) || (builtin && kind != "group") || !h.canInvokeAgent(ctx, a, "member", uid, uid, ws) {
			continue
		}
		agentID := uuidToString(a.ID)
		online := false
		if a.RuntimeID.Valid {
			_ = h.DB.QueryRow(ctx, `SELECT status='online' AND coalesce(last_seen_at, now()-interval '1 day')>now()-interval '2 minutes' FROM agent_runtime WHERE id=$1`, a.RuntimeID).Scan(&online)
		}
		if builtin {
			_, selfHosted := hostByUser[uid]
			result = append(result, roomMention{
				ID:      agentID,
				Name:    "Work",
				Label:   callerName + "的 Work 助手",
				Builtin: true,
				Joined:  selfHosted,
				Online:  online,
				HostID:  uid,
			})
			for _, host := range hosts {
				if host.UserID == uid {
					continue
				}
				result = append(result, roomMention{
					ID:      agentID,
					Name:    host.Name + "的 Work 助手",
					Label:   host.Name + "的 Work 助手",
					Builtin: true,
					Joined:  true,
					Online:  online,
					HostID:  host.UserID,
				})
			}
			continue
		}
		nick := nicknames[a.ID]
		display := a.Name
		if nick != "" {
			display = nick
		}
		result = append(result, roomMention{ID: agentID, Name: display, Nickname: nick, Label: a.Name, Builtin: false, Joined: memberIDs[a.ID], Online: online})
	}
	writeJSON(w, 200, result)
}

func (h *Handler) listRoomWorkHosts(ctx context.Context, room pgtype.UUID) ([]roomWorkHost, error) {
	rows, err := h.DB.Query(ctx, `SELECT u.id::text, coalesce(nullif(nullif(me.real_name,''),u.name),u.email)
		FROM collaboration_room_work_host h
		JOIN member me ON me.id=h.member_id
		JOIN "user" u ON u.id=me.user_id
		WHERE h.room_id=$1
		ORDER BY coalesce(nullif(me.real_name,''),u.name),u.id`, room)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (roomWorkHost, error) {
		var host roomWorkHost
		err := row.Scan(&host.UserID, &host.Name)
		return host, err
	})
}

func (h *Handler) workMentionMatches(ctx context.Context, tx pgx.Tx, room pgtype.UUID, caller pgtype.UUID, body, canonical string) (bool, error) {
	if body == "" {
		return true, nil
	}
	var matches bool
	err := tx.QueryRow(ctx, `SELECT room_names_agent($1,$2)
		OR EXISTS(
			SELECT 1 FROM member me JOIN "user" u ON u.id=me.user_id
			WHERE u.id=$3 AND me.workspace_id=(SELECT workspace_id FROM collaboration_room WHERE id=$4)
			  AND room_names_agent($1, coalesce(nullif(nullif(me.real_name,''),u.name),u.email) || '的 Work 助手')
		)
		OR EXISTS(
			SELECT 1 FROM collaboration_room_work_host h
			JOIN member me ON me.id=h.member_id
			JOIN "user" u ON u.id=me.user_id
			WHERE h.room_id=$4 AND room_names_agent($1, coalesce(nullif(nullif(me.real_name,''),u.name),u.email) || '的 Work 助手')
		)`, body, canonical, caller, room).Scan(&matches)
	return matches, err
}

// A selected ID is reauthorized at send time. The caller's committed receipt
// is checked first, so a replay after a squad change cannot create another run.
func (h *Handler) authorizedRoomAgent(ctx context.Context, tx pgx.Tx, m db.Member, room, agent pgtype.UUID, mention *string) (db.Agent, error) {
	q := h.Queries.WithTx(tx)
	a, err := q.GetAgentInWorkspace(ctx, db.GetAgentInWorkspaceParams{ID: agent, WorkspaceID: m.WorkspaceID})
	if err != nil {
		return a, err
	}
	uid := uuidToString(m.UserID)
	if a.ArchivedAt.Valid || !h.canInvokeAgent(ctx, a, "member", uid, uid, uuidToString(m.WorkspaceID)) {
		return a, pgx.ErrNoRows
	}
	name := a.Name
	builtin := a.SystemKey.Valid && a.SystemKey.String == "mobilework"
	if builtin {
		name = "Work"
	}
	var allowed bool
	err = tx.QueryRow(ctx, `SELECT (r.squad_id IS NULL OR EXISTS(SELECT 1 FROM squad s WHERE s.id=r.squad_id AND s.archived_at IS NULL AND (s.leader_id=$2 OR EXISTS(SELECT 1 FROM squad_member sm WHERE sm.squad_id=s.id AND sm.member_type='agent' AND sm.member_id=$2)))) AND (r.kind='group' OR NOT $3)
		FROM collaboration_room r WHERE r.id=$1 AND r.workspace_id=$4`, room, agent, builtin, m.WorkspaceID).Scan(&allowed)
	if err != nil {
		return a, err
	}
	if !allowed {
		return a, pgx.ErrNoRows
	}
	if mention != nil {
		var matches bool
		if builtin {
			matches, err = h.workMentionMatches(ctx, tx, room, m.UserID, *mention, name)
		} else {
			err = tx.QueryRow(ctx, `SELECT room_names_agent($1,$2)`, *mention, name).Scan(&matches)
		}
		if err != nil {
			return a, err
		}
		if !matches {
			return a, errRoomMentionChanged
		}
	}
	return a, nil
}
