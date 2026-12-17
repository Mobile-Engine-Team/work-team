package handler

import (
	"context"
	"errors"
	"net/http"
	"slices"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func roomInviteIDs(w http.ResponseWriter, raw []string) ([]pgtype.UUID, bool) {
	values := slices.Clone(raw)
	slices.Sort(values)
	ids := make([]pgtype.UUID, 0, len(values))
	for _, value := range slices.Compact(values) {
		id, ok := parseUUIDOrBadRequest(w, value, "邀请对象")
		if !ok {
			return nil, false
		}
		ids = append(ids, id)
	}
	return ids, true
}

// The caller holds the room lock. Resolve current workspace memberships before
// inserting the message so the normal delivery trigger reaches the new members.
func (h *Handler) inviteRoomMentionTargets(ctx context.Context, tx pgx.Tx, m db.Member, room pgtype.UUID, content string, members, squads []pgtype.UUID) ([]string, []pgtype.UUID, error) {
	invited := []string{}
	var leaders []pgtype.UUID
	if len(members) > 0 {
		var matches bool
		err := tx.QueryRow(ctx, `SELECT count(*)=cardinality($2::uuid[]) AND coalesce(bool_and(room_names_agent($3,u.name) OR room_names_agent($3,u.email)),false)
			FROM member me JOIN "user" u ON u.id=me.user_id WHERE me.workspace_id=$1 AND me.user_id=ANY($2)`, m.WorkspaceID, members, content).Scan(&matches)
		if err != nil {
			return nil, leaders, err
		}
		if !matches {
			return nil, leaders, errRoomMentionChanged
		}
	}
	var agents []pgtype.UUID
	for _, squad := range squads {
		var squadLeader pgtype.UUID
		var matches bool
		err := tx.QueryRow(ctx, `SELECT leader_id,room_names_agent($3,name) FROM squad WHERE id=$1 AND workspace_id=$2 AND archived_at IS NULL FOR SHARE`, squad, m.WorkspaceID, content).Scan(&squadLeader, &matches)
		if err != nil {
			return nil, leaders, err
		}
		if !matches {
			return nil, leaders, errRoomMentionChanged
		}
		if squadLeader.Valid {
			agents = append(agents, squadLeader)
		}
		rows, err := tx.Query(ctx, `SELECT sm.member_type,coalesce(me.user_id,sm.member_id) FROM squad_member sm
			LEFT JOIN member me ON sm.member_type='member' AND me.workspace_id=$2 AND (me.id=sm.member_id OR me.user_id=sm.member_id)
			WHERE sm.squad_id=$1 AND (sm.member_type='agent' OR me.user_id IS NOT NULL) ORDER BY sm.member_id`, squad, m.WorkspaceID)
		if err != nil {
			return nil, leaders, err
		}
		for rows.Next() {
			var kind string
			var id pgtype.UUID
			if err := rows.Scan(&kind, &id); err != nil {
				rows.Close()
				return nil, leaders, err
			}
			if kind == "member" {
				members = append(members, id)
			} else {
				agents = append(agents, id)
			}
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return nil, leaders, err
		}
		if !squadLeader.Valid {
			return nil, nil, errRoomMentionChanged
		}
		if _, err := h.authorizedRoomAgent(ctx, tx, m, room, squadLeader, nil); err != nil {
			return nil, nil, err
		}
		if !slices.Contains(leaders, squadLeader) {
			leaders = append(leaders, squadLeader)
		}
	}
	if len(members) > 0 {
		rows, err := tx.Query(ctx, `WITH added AS (
			INSERT INTO collaboration_participant(room_id,member_id) SELECT $1,id FROM member WHERE workspace_id=$2 AND user_id=ANY($3) ORDER BY id
			ON CONFLICT DO NOTHING RETURNING member_id)
			SELECT coalesce(nullif(u.name,''),u.email) FROM added JOIN member me ON me.id=added.member_id JOIN "user" u ON u.id=me.user_id ORDER BY u.name,u.id`, room, m.WorkspaceID, members)
		if err != nil {
			return nil, leaders, err
		}
		invited, err = pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil {
			return nil, leaders, err
		}
		if len(invited) > 0 {
			_, err = tx.Exec(ctx, "UPDATE collaboration_room SET kind='group',revision=revision+1 WHERE id=$1", room)
			if err != nil {
				return nil, leaders, err
			}
		}
	}
	for _, id := range agents {
		agent, err := h.authorizedRoomAgent(ctx, tx, m, room, id, nil)
		if errors.Is(err, pgx.ErrNoRows) {
			continue
		}
		if err != nil {
			return nil, leaders, err
		}
		if agent.SystemKey.Valid {
			continue
		}
		tag, err := tx.Exec(ctx, "INSERT INTO collaboration_room_agent(room_id,agent_id) VALUES($1,$2) ON CONFLICT DO NOTHING", room, id)
		if err != nil {
			return nil, leaders, err
		}
		if tag.RowsAffected() == 1 {
			invited = append(invited, agent.Name)
		}
	}
	if invited == nil {
		invited = []string{}
	}
	return invited, leaders, nil
}

// Only the leader speaks for a mentioned squad. Explicitly naming the same
// agent as well must not produce a second reply.
func (h *Handler) queueSquadLeaders(ctx context.Context, tx pgx.Tx, m db.Member, room, message pgtype.UUID, leaders []pgtype.UUID) error {
	for _, id := range leaders {
		a, err := h.authorizedRoomAgent(ctx, tx, m, room, id, nil)
		if err != nil {
			return err
		}
		if a.SystemKey.Valid && a.SystemKey.String == "mobilework" {
			if _, err = h.ensureWorkRoomAgent(ctx, tx, m.WorkspaceID, room, m.ID); err != nil {
				return err
			}
			_, err = tx.Exec(ctx, `INSERT INTO collaboration_work(message_id) VALUES($1) ON CONFLICT DO NOTHING`, message)
		} else {
			_, err = tx.Exec(ctx, `INSERT INTO room_agent_turn(message_id,agent_id) VALUES($1,$2) ON CONFLICT DO NOTHING`, message, id)
		}
		if err != nil {
			return err
		}
	}
	return nil
}
