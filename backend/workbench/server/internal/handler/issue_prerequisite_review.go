package handler

import (
	"context"
	"net/http"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func settlePrerequisiteReview(w http.ResponseWriter, ctx context.Context, tx pgx.Tx, issue db.Issue, project, actor, current pgtype.UUID, requested, decision string) bool {
	if !current.Valid || requested != uuidToString(current) {
		writeError(w, http.StatusConflict, "请重新核对前置交付并确认本轮复核")
		return false
	}
	_, err := tx.Exec(ctx, `SELECT lock_blueprint_prerequisites($1,$2,$3)`, issue.ID, issue.WorkspaceID, project)
	if err != nil {
		if !writeIssueReviewGuardError(w, err) {
			roomError(w, err)
		}
		return false
	}
	var reason string
	err = tx.QueryRow(ctx, `SELECT blueprint_prerequisite_reason($1,$2,$3)`, issue.ID, issue.WorkspaceID, project).Scan(&reason)
	if err != nil {
		roomError(w, err)
		return false
	}
	if reason != "" {
		writeError(w, http.StatusConflict, reason)
		return false
	}
	_, err = tx.Exec(ctx, `WITH consumed AS (
		DELETE FROM blueprint_prerequisite_review WHERE issue_id=$1 AND generation=$2 RETURNING issue_id
	), archived AS (
		UPDATE inbox_item SET archived=true WHERE issue_id IN (SELECT issue_id FROM consumed)
			AND type='blueprint_prerequisite_review' AND NOT archived
	)
	INSERT INTO blueprint_prerequisite_decision(issue_id,generation,decided_by,decision)
	SELECT issue_id,$2,$3,$4 FROM consumed`, issue.ID, current, actor, decision)
	if err != nil {
		roomError(w, err)
		return false
	}
	return true
}
