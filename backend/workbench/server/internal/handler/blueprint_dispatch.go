package handler

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

func (h *Handler) RunBlueprintDispatch(ctx context.Context) {
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			run, cancel := context.WithTimeout(ctx, 15*time.Second)
			for range 12 {
				err := h.dispatchNextBlueprint(run)
				if err == nil {
					continue
				}
				if !errors.Is(err, pgx.ErrNoRows) && ctx.Err() == nil {
					slog.Warn("automatic blueprint dispatch interrupted", "error", err)
				}
				break
			}
			cancel()
		}
	}
}

func (h *Handler) dispatchNextBlueprint(ctx context.Context) error {
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	var project, workspace, publisher pgtype.UUID
	err = tx.QueryRow(ctx, `SELECT p.id,p.workspace_id FROM blueprint_dispatch_schedule schedule
		JOIN project p ON p.id=schedule.project_id
		WHERE schedule.next_check_at<=now()
		ORDER BY schedule.next_check_at,p.id LIMIT 1 FOR UPDATE OF p SKIP LOCKED`).Scan(&project, &workspace)
	if err != nil {
		return err
	}
	q := h.Queries.WithTx(tx)
	p, err := q.GetProjectInWorkspace(ctx, db.GetProjectInWorkspaceParams{ID: project, WorkspaceID: workspace})
	if err != nil {
		return err
	}
	if _, err = tx.Exec(ctx, `UPDATE blueprint_dispatch_schedule SET next_check_at=now()+interval '10 seconds' WHERE project_id=$1`, project); err != nil {
		return err
	}
	if p.Status != "planned" && p.Status != "in_progress" {
		return tx.Commit(ctx)
	}
	if err = tx.QueryRow(ctx, `SELECT published_by FROM project_blueprint_version
		WHERE project_id=$1 AND workspace_id=$2 ORDER BY number DESC LIMIT 1`, project, workspace).Scan(&publisher); err != nil {
		return err
	}
	if _, err = tx.Exec(ctx, `SELECT id FROM issue WHERE workspace_id=$1 AND project_id=$2 ORDER BY id FOR UPDATE`, workspace, project); err != nil {
		return err
	}
	version, states, err := h.projectStartState(ctx, tx, p)
	if err != nil {
		return err
	}
	if len(states) == 0 {
		if _, err = tx.Exec(ctx, `UPDATE blueprint_dispatch_schedule SET next_check_at=now()+interval '1 minute' WHERE project_id=$1`, project); err != nil {
			return err
		}
		return tx.Commit(ctx)
	}
	var dispatched []db.AgentTaskQueue
	changed := false
	for _, result := range states {
		if result.Reason != "" {
			continue
		}
		id, err := parsePlanUUID(result.IssueID)
		if err != nil {
			return err
		}
		issue, err := q.GetIssueInWorkspace(ctx, db.GetIssueInWorkspaceParams{ID: id, WorkspaceID: workspace})
		if err != nil {
			return err
		}
		actor := publisher
		if issue.AssigneeType.String == "member" {
			// This branch produces a system inbox item and never invokes a model.
			if err = tx.QueryRow(ctx, `SELECT owner_member_id FROM issue WHERE id=$1`, id).Scan(&actor); err != nil {
				return err
			}
		}
		recipient := result.AssigneeType + ":" + result.AssigneeID
		key := fmt.Sprintf("auto:%d:%s", version, recipient)
		var exists bool
		if err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM project_start_request WHERE project_id=$1
			AND issue_id=$2 AND request_id=$3)`, project, id, key).Scan(&exists); err != nil {
			return err
		}
		if exists {
			continue
		}
		ws, user := uuidToString(workspace), uuidToString(actor)
		status, message := h.validateAssigneeForActor(ctx, ws, "member", user, user, issue.AssigneeType, issue.AssigneeID)
		var memberID pgtype.UUID
		err = tx.QueryRow(ctx, `SELECT id FROM member WHERE workspace_id=$1 AND user_id=$2 AND role<>'guest' FOR SHARE`, workspace, actor).Scan(&memberID)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		if !memberID.Valid {
			status = 403
			message = "该蓝图的授权成员已不可用，请重新确认派发"
		}
		task, err := h.dispatchProjectItem(ctx, tx, p, issue, actor, version, key, status, message, &result)
		if err != nil {
			return err
		}
		changed = true
		if task.ID.Valid {
			dispatched = append(dispatched, task)
		}
	}
	if err = tx.Commit(ctx); err != nil {
		return err
	}
	for _, task := range dispatched {
		h.TaskService.ProjectTaskCommitted(ctx, task)
	}
	if changed {
		h.publish(protocol.EventProjectUpdated, uuidToString(workspace), "member", uuidToString(publisher),
			map[string]any{"project_id": uuidToString(project)})
	}
	return nil
}

// Both manual and automatic dispatch write the same receipt in the project
// transaction. The savepoint keeps a failed recipient from rolling back others.
func (h *Handler) dispatchProjectItem(ctx context.Context, tx pgx.Tx, p db.Project, issue db.Issue, actor pgtype.UUID,
	version int, requestID string, denied int, reason string, result *projectStartItem) (db.AgentTaskQueue, error) {
	var task db.AgentTaskQueue
	fire, err := tx.Begin(ctx)
	if err != nil {
		return task, err
	}
	if denied != 0 {
		err = errors.New(reason)
	} else if issue.AssigneeType.String == "member" {
		// Directly validate the current recipient inside the write transaction.
		// Guest and removed identities never get a successful receipt.
		var recipient pgtype.UUID
		err = fire.QueryRow(ctx, `SELECT user_id FROM member WHERE workspace_id=$1 AND user_id=$2 AND role<>'guest' FOR SHARE`,
			p.WorkspaceID, issue.AssigneeID).Scan(&recipient)
		if errors.Is(err, pgx.ErrNoRows) {
			reason = "人类执行者已不在团队或没有执行权限"
		}
		if err == nil {
			_, err = h.Queries.WithTx(fire).CreateInboxItem(ctx, db.CreateInboxItemParams{
				WorkspaceID: p.WorkspaceID, RecipientType: "member", RecipientID: recipient,
				Type: "blueprint_ready", Severity: "action_required", IssueID: issue.ID,
				Title:     "蓝图任务已就绪",
				Body:      pgtype.Text{String: issue.Title, Valid: true},
				ActorType: pgtype.Text{String: "member", Valid: true}, ActorID: actor, Details: []byte(`{}`),
			})
		}
		if err == nil {
			result.Status = "notified"
		}
	} else {
		task, err = h.TaskService.EnqueueProjectTaskInTransaction(ctx, fire, issue, actor)
		if err == nil {
			result.TaskID = uuidToString(task.ID)
			result.Status = "queued"
		}
	}
	if err != nil {
		if rollbackErr := fire.Rollback(ctx); rollbackErr != nil {
			return db.AgentTaskQueue{}, rollbackErr
		}
		result.Status, result.TaskID, result.Reason = "failed", "", reason
		if result.Reason == "" {
			result.Reason = "交接失败，请检查运行环境并重新请求"
		}
		task = db.AgentTaskQueue{}
	} else if err = fire.Commit(ctx); err != nil {
		return db.AgentTaskQueue{}, err
	}
	raw, err := json.Marshal(result)
	if err != nil {
		return db.AgentTaskQueue{}, err
	}
	_, err = tx.Exec(ctx, `INSERT INTO project_start_request(project_id,issue_id,request_id,result,version)
		VALUES($1,$2,$3,$4,$5)`, p.ID, issue.ID, requestID, raw, version)
	return task, err
}
