package db

import (
	"context"

	"github.com/jackc/pgx/v5/pgtype"
)

// GetIssueOwnerMemberID returns the human owner (负责人) for an issue.
func (q *Queries) GetIssueOwnerMemberID(ctx context.Context, issueID pgtype.UUID) (pgtype.UUID, error) {
	var owner pgtype.UUID
	err := q.db.QueryRow(ctx, `SELECT owner_member_id FROM issue WHERE id=$1`, issueID).Scan(&owner)
	return owner, err
}
