package handler

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5/pgtype"
)

type taskBoardSignals struct {
	PrerequisiteReview bool `json:"prerequisite_review,omitempty"`
	LatestRunFailed    bool `json:"latest_run_failed,omitempty"`
}

// Restrict enrichment to live issues that the existing table query has already
// authorized. Only return status flags, since execution logs have their own ACL.
func (h *Handler) fillTaskBoardSignals(ctx context.Context, workspaceID pgtype.UUID, page []issueTableRowResponse) error {
	if len(page) == 0 {
		return nil
	}
	ids := make([]string, 0, len(page))
	positions := make(map[string]int, len(page))
	for index, row := range page {
		ids = append(ids, row.Issue.ID)
		positions[row.Issue.ID] = index
	}
	rows, err := h.DB.Query(ctx, `
		SELECT i.id::text, pending.issue_id IS NOT NULL, coalesce(run.status = 'failed', false)
		FROM unnest($2::text[]) AS requested(id)
		JOIN issue i ON i.id = requested.id::uuid AND i.workspace_id = $1
		LEFT JOIN blueprint_prerequisite_review pending ON pending.issue_id = i.id AND pending.project_id = i.project_id
		LEFT JOIN LATERAL (
			SELECT q.status FROM agent_task_queue q WHERE q.issue_id = i.id AND q.trigger_comment_id IS NULL
			AND ((i.assignee_type = 'agent' AND i.assignee_id = q.agent_id AND q.squad_id IS NULL)
			      OR (i.assignee_type = 'squad' AND i.assignee_id = q.squad_id AND q.is_leader_task))
			ORDER BY q.created_at DESC, q.id DESC LIMIT 1
		) run ON true`, workspaceID, ids)
	if err != nil {
		return fmt.Errorf("query task board signals: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		var signals taskBoardSignals
		if err := rows.Scan(&id, &signals.PrerequisiteReview, &signals.LatestRunFailed); err != nil {
			return err
		}
		if signals.PrerequisiteReview || signals.LatestRunFailed {
			page[positions[id]].TaskSignals = &signals
		}
	}
	return rows.Err()
}
