package handler

import (
	"context"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/mobilework"
)

// Each semantic path reserves its worst case before sending a request. An
// interrupted request can have been billed, so missing usage keeps the full
// reservation. A worker crash also keeps its card slot until the next day.
func (h *Handler) patrolAnswer(ctx context.Context, workspace pgtype.UUID, patrol, kind string, scope, linkedIssue pgtype.UUID, instructions, input, prompt string, publish func(string) (bool, error)) error {
	var completion mobilework.PatrolCompletion
	mock := mockWork()
	if !mock {
		var err error
		completion, err = mobilework.PreparePatrolCompletion(ctx, instructions, input, prompt)
		if err != nil {
			return err
		}
	}

	var charge pgtype.UUID
	err := h.DB.QueryRow(ctx, `SELECT reserve_work_patrol_charge($1,$2,$3,$4,$5,$6)`,
		workspace, patrol, kind, scope, linkedIssue, completion.Tokens).Scan(&charge)
	if err != nil || !charge.Valid {
		return err
	}

	used, card := completion.Tokens, false
	defer func() {
		settle, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		if _, err := h.DB.Exec(settle, `UPDATE work_patrol_charge SET tokens=$2,card=$3 WHERE id=$1`, charge, used, card); err != nil {
			slog.Warn("could not settle Work patrol charge", "kind", patrol, "error", err)
		}
	}()

	var answer string
	if mock {
		answer, err = h.cloudWorkAnswer(ctx, uuidToString(workspace), instructions, input, prompt)
	} else {
		var billed int
		answer, billed, err = completion.Run()
		if billed > 0 {
			used = billed
		}
	}
	if err != nil || answer == "" {
		return err
	}
	card, err = publish(answer)
	return err
}
