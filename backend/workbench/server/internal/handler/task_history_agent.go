package handler

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func (h *Handler) scheduleHistoryMentions(ctx context.Context, tx pgx.Tx, member db.Member, comment pgtype.UUID, content string) error {
	q := h.Queries.WithTx(tx)
	uid, ws := uuidToString(member.UserID), uuidToString(member.WorkspaceID)
	for _, mention := range util.ParseMentions(content) {
		if mention.Type != "agent" {
			continue
		}
		id, err := util.ParseUUID(mention.ID)
		if err != nil {
			continue
		}
		a, err := q.GetAgentInWorkspace(ctx, db.GetAgentInWorkspaceParams{ID: id, WorkspaceID: member.WorkspaceID})
		if errors.Is(err, pgx.ErrNoRows) {
			continue
		}
		if err != nil {
			return err
		}
		if a.ArchivedAt.Valid || !h.canInvokeAgent(ctx, a, "member", uid, uid, ws) {
			continue
		}
		if _, err := tx.Exec(ctx, `INSERT INTO archived_comment_agent_run(comment_id,agent_id,agent_name) VALUES($1,$2,$3) ON CONFLICT DO NOTHING`, comment, id, a.Name); err != nil {
			return err
		}
	}
	return nil
}

// An archived discussion may receive text replies, but never re-enters the live
// task queue or authorizes tool use. Leases fence work lost to a restart.
func (h *Handler) RunHistoryCommentAgents(ctx context.Context) {
	timer := time.NewTimer(time.Second)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		}
		var runID, agent, ws, uid, issue, root, prompt, title, description string
		var attempt int
		err := h.DB.QueryRow(ctx, `WITH next AS (
			SELECT id FROM archived_comment_agent_run WHERE status='queued' OR (status='running' AND updated_at < now()-interval '2 minutes')
			ORDER BY updated_at,id FOR UPDATE SKIP LOCKED LIMIT 1)
		UPDATE archived_comment_agent_run run SET status='running',attempts=run.attempts+1,updated_at=now()
		FROM next,archived_issue_comment c,archived_issue i WHERE run.id=next.id AND c.id=run.comment_id AND i.id=c.issue_id
		RETURNING run.id,run.agent_id,i.workspace_id,coalesce(c.author_id::text,''),i.id,c.id,c.content,i.title,i.description,run.attempts`).
			Scan(&runID, &agent, &ws, &uid, &issue, &root, &prompt, &title, &description, &attempt)
		if err != nil {
			timer.Reset(time.Second)
			continue
		}
		run, cancel := context.WithTimeout(ctx, 95*time.Second)
		answer, failed := h.historyAgentAnswer(run, agent, ws, uid, issue, title, description, prompt)
		cancel()
		h.finishHistoryAgent(ctx, runID, attempt, agent, ws, uid, issue, root, answer, failed)
		timer.Reset(time.Millisecond)
	}
}

func (h *Handler) historyAgentAnswer(ctx context.Context, agent, ws, uid, issue, title, description, prompt string) (string, string) {
	member, err := h.getWorkspaceMember(ctx, uid, ws)
	if err != nil || member.Role == "guest" {
		return "", "评论作者已无权调用智能体。"
	}
	instructions, err := h.textAgentInstructions(ctx, agent, ws, uid)
	if err != nil {
		return "", "此智能体在归档任务中没有可用的文本执行端，或调用权限已变更。"
	}
	seed := thinIssueSeed(issue, prompt) + "\n归档任务：" + title + "\n" + description
	answer, err := h.workTextForMember(ctx, member, instructions+"\n这是归档任务评论，只回答当前问题，不修改任务。", seed, prompt)
	if err != nil {
		return "", "模型暂时未能回复，请重试。"
	}
	return answer, ""
}

func (h *Handler) finishHistoryAgent(ctx context.Context, id string, attempt int, agent, ws, uid, issue, root, answer, failure string) {
	if failure == "" {
		member, err := h.getWorkspaceMember(ctx, uid, ws)
		if err != nil || member.Role == "guest" {
			failure = "评论作者已无权调用智能体。"
		} else if _, err = h.textAgentInstructions(ctx, agent, ws, uid); err != nil {
			failure = "智能体调用权限或执行端已变更。"
		}
	}
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		return
	}
	defer tx.Rollback(ctx)
	status := "completed"
	if failure != "" {
		status = "failed"
	}
	var name string
	err = tx.QueryRow(ctx, `UPDATE archived_comment_agent_run SET status=$3,failure=$4,updated_at=now()
		WHERE id=$1 AND attempts=$2 AND status='running' RETURNING agent_name`, id, attempt, status, failure).Scan(&name)
	if err != nil {
		return
	}
	if failure == "" {
		_, err = tx.Exec(ctx, `INSERT INTO archived_issue_comment(issue_id,agent_id,agent_name,parent_id,content,request_id,request_digest)
			SELECT i.id,$3,$4,$2,$5,$6,'\x'::bytea FROM archived_issue i WHERE i.id=$1 AND i.workspace_id=$7`, issue, root, agent, name, answer, id, ws)
		if err != nil {
			return
		}
	}
	_ = tx.Commit(ctx)
}
