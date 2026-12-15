package handler

import (
	"context"
	"errors"
	"fmt"
	"net/http"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"

	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type agentArchiveConflict string

func (e agentArchiveConflict) Error() string { return string(e) }

func writeAgentArchiveConflict(w http.ResponseWriter, err error) bool {
	var conflict agentArchiveConflict
	var pgErr *pgconn.PgError
	switch {
	case errors.As(err, &conflict):
		writeError(w, http.StatusConflict, conflict.Error())
	case errors.As(err, &pgErr) && pgErr.Code == "55P03":
		writeError(w, http.StatusConflict, "关联任务或施工蓝图正在更新，请重试归档")
	default:
		return writeIssueReviewGuardError(w, err)
	}
	return true
}

// The caller holds the agent row lock, which prevents new active assignments.
// Use NOWAIT for issue and project locks because other writes can lock those rows first.
func (h *Handler) cancelAgentArchiveIssues(ctx context.Context, tx pgx.Tx, agent db.Agent, actor pgtype.UUID) ([]cancelledBlueprintIssue, []db.AgentTaskQueue, error) {
	member := db.Member{WorkspaceID: agent.WorkspaceID, UserID: actor}
	err := tx.QueryRow(ctx, `SELECT id FROM member WHERE workspace_id=$1 AND user_id=$2 AND role<>'guest' FOR SHARE NOWAIT`,
		agent.WorkspaceID, actor).Scan(&member.ID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil, agentArchiveConflict("当前成员已无权归档此智能体")
	}
	if err != nil {
		return nil, nil, err
	}
	rows, err := tx.Query(ctx, `SELECT id,project_id,owner_member_id FROM issue WHERE workspace_id=$1
		AND assignee_type='agent' AND assignee_id=$2 AND status NOT IN ('done','cancelled')
		ORDER BY id FOR UPDATE NOWAIT`, agent.WorkspaceID, agent.ID)
	if err != nil {
		return nil, nil, err
	}
	type assignment struct {
		id, projectID, ownerID pgtype.UUID
	}
	assigned, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (assignment, error) {
		var item assignment
		err := row.Scan(&item.id, &item.projectID, &item.ownerID)
		return item, err
	})
	if err != nil {
		return nil, nil, err
	}
	ids := make([]pgtype.UUID, 0, len(assigned))
	for _, issue := range assigned {
		var lead pgtype.UUID
		if issue.projectID.Valid {
			err = tx.QueryRow(ctx, `SELECT CASE WHEN lead_type='member' THEN lead_id END
				FROM project WHERE id=$1 AND workspace_id=$2 FOR SHARE NOWAIT`, issue.projectID, agent.WorkspaceID).Scan(&lead)
			if err != nil {
				return nil, nil, err
			}
			var downstream bool
			err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM blueprint_issue_edges($1,$2) WHERE upstream=$3)`,
				agent.WorkspaceID, issue.projectID, issue.id).Scan(&downstream)
			if err != nil {
				return nil, nil, err
			}
			if downstream {
				return nil, nil, agentArchiveConflict("该智能体有带下游依赖的任务，请先改派执行者或按蓝图取消流程处理")
			}
		}
		if issue.ownerID != actor && lead != actor {
			return nil, nil, agentArchiveConflict("请先由任务负责人或项目负责人改派执行者或取消任务")
		}
		ids = append(ids, issue.id)
	}
	if len(ids) == 0 {
		return nil, nil, nil
	}
	updates, wakeups, err := h.cancelBlueprintIssues(ctx, tx, member, ids)
	if err != nil {
		return nil, nil, err
	}
	for _, update := range updates {
		issue := update.issue
		if err := finishCancellation(ctx, tx, issue, actor, pgtype.UUID{}, []pgtype.UUID{issue.ID}, "direct", 0); err != nil {
			return nil, nil, err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO activity_log(workspace_id,issue_id,actor_type,actor_id,action,details)
			VALUES($1,$2,'member',$3,'status_changed',jsonb_build_object('from',$4::text,'to','cancelled','source','agent_archived','agent_id',$5::uuid))`,
			agent.WorkspaceID, issue.ID, actor, update.previous, agent.ID); err != nil {
			return nil, nil, fmt.Errorf("record archived agent issue cancellation: %w", err)
		}
	}
	return updates, wakeups, nil
}
