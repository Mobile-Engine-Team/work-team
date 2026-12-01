package handler

import (
	"context"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/workbench"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type workHistoryTurn struct {
	request pgtype.UUID
	prompt  string
	raw     []byte
	status  string
	at      pgtype.Timestamptz
}

// copyWorkHistoryToRoom replays personal Work turns into the collaboration room
// so @ invites continue the same thread instead of opening a blank session.
func (h *Handler) copyWorkHistoryToRoom(ctx context.Context, tx pgx.Tx, m db.Member, conversation, room pgtype.UUID) error {
	rows, err := tx.Query(ctx, `SELECT id,prompt,coalesce(result,'null'::jsonb),status,created_at
		FROM workbench_message
		WHERE conversation_id=$1 AND workspace_id=$2 AND owner_id=$3
		ORDER BY created_at,id`, conversation, m.WorkspaceID, m.UserID)
	if err != nil {
		return err
	}
	turns, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (workHistoryTurn, error) {
		var turn workHistoryTurn
		err := row.Scan(&turn.request, &turn.prompt, &turn.raw, &turn.status, &turn.at)
		return turn, err
	})
	if err != nil {
		return err
	}
	for _, turn := range turns {
		prompt := strings.TrimSpace(turn.prompt)
		if prompt == "" {
			prompt = "（历史消息）"
		}
		var msg pgtype.UUID
		err = tx.QueryRow(ctx, `INSERT INTO collaboration_message(room_id,sender_id,request_id,content,created_at)
			VALUES($1,$2,$3,$4,$5)
			ON CONFLICT (room_id,sender_id,request_id) DO UPDATE SET content=EXCLUDED.content
			RETURNING id`, room, m.UserID, turn.request, prompt, turn.at).Scan(&msg)
		if err != nil {
			return err
		}
		if turn.status != "completed" {
			continue
		}
		answer := strings.TrimSpace(workbench.ContextAnswer(benchDecodeResult(turn.raw)))
		if answer == "" {
			continue
		}
		_, err = tx.Exec(ctx, `INSERT INTO collaboration_work(message_id,status,attempt,answer,failure,updated_at)
			VALUES($1,'completed',1,$2,'',$3)
			ON CONFLICT (message_id) DO UPDATE
			SET status='completed', answer=EXCLUDED.answer, failure='', updated_at=EXCLUDED.updated_at`, msg, answer, turn.at)
		if err != nil {
			return err
		}
	}
	return nil
}

func (h *Handler) ensureWorkRoomAgent(ctx context.Context, tx pgx.Tx, workspace, room, hostMember pgtype.UUID) (bool, error) {
	_, err := tx.Exec(ctx, `INSERT INTO collaboration_room_agent(room_id,agent_id)
		SELECT $1,id FROM agent WHERE workspace_id=$2 AND system_key='mobilework' AND archived_at IS NULL
		ON CONFLICT DO NOTHING`, room, workspace)
	if err != nil {
		return false, err
	}
	if !hostMember.Valid {
		return false, nil
	}
	tag, err := tx.Exec(ctx, `INSERT INTO collaboration_room_work_host(room_id,member_id) VALUES($1,$2) ON CONFLICT DO NOTHING`, room, hostMember)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() == 1, nil
}
