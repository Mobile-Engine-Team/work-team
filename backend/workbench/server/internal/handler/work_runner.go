package handler

import (
	"context"
	"errors"
	"strings"
	"sync/atomic"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/mobilework"
	"github.com/multica-ai/multica/server/internal/util"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

// workAgentConcurrency reads the agent max_concurrent_tasks setting (1–50).
// Empty agentID falls back to the workspace builtin Work agent.
func (h *Handler) workAgentConcurrency(ctx context.Context, agentID string) int {
	var n int
	var err error
	if agentID != "" {
		err = h.DB.QueryRow(ctx, `SELECT coalesce(nullif(max_concurrent_tasks,0),6) FROM agent WHERE id=$1 AND archived_at IS NULL`, agentID).Scan(&n)
	} else {
		err = h.DB.QueryRow(ctx, `SELECT coalesce(nullif(max_concurrent_tasks,0),6) FROM agent WHERE system_key='mobilework' AND archived_at IS NULL ORDER BY created_at LIMIT 1`).Scan(&n)
	}
	if err != nil || n < 1 {
		return 6
	}
	if n > 50 {
		return 50
	}
	return n
}

// Built-in Work consumes only its own managed queue, never custom agents' jobs.
func (h *Handler) RunBuiltinTasks(ctx context.Context) {
	// Heartbeat must not wait on model calls; otherwise daemons mark Work offline mid-run.
	if onlineWork(){return}
 go h.keepWorkRuntimesOnline(ctx)
	ticker := time.NewTicker(200 * time.Millisecond)
	defer ticker.Stop()
	var inflight atomic.Int32
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
		_, _ = h.DB.Exec(ctx, `UPDATE agent_task_queue q SET status='failed',error='运行超时或服务重启，请在任务页重试',completed_at=now()
            FROM workspace_work w WHERE q.agent_id=w.id AND q.runtime_id=w.id AND q.status='running' AND q.started_at<now()-make_interval(secs => $1)`, int(mobilework.TurnTimeout().Seconds()))
		limit := h.workAgentConcurrency(ctx, "")
		if int(inflight.Load()) >= limit {
			continue
		}
		var task, ws, uid, kind, source, prompt, issueContext, agentID string
		err := h.DB.QueryRow(ctx, `WITH next AS(SELECT q.id,w.workspace_id,coalesce(q.originator_user_id,q.initiator_user_id,i.creator_id,c.creator_id) AS actor,
        CASE WHEN q.chat_session_id IS NULL THEN 'issue' ELSE 'chat' END AS kind,coalesce(q.chat_session_id,q.issue_id) AS source,
        CASE WHEN q.chat_session_id IS NOT NULL THEN (SELECT cm.content FROM chat_message cm WHERE cm.task_id=q.id AND cm.role='user' LIMIT 1)
             WHEN q.trigger_comment_id IS NOT NULL THEN request_comment.content
             ELSE concat_ws(E'\n',i.title,i.description,q.handoff_note) END AS prompt,
        CASE WHEN request_comment.id IS NOT NULL THEN concat_ws(E'\n',i.title,i.description) ELSE '' END AS issue_context
        FROM agent_task_queue q JOIN workspace_work w ON w.id=q.agent_id AND w.id=q.runtime_id
        JOIN agent a ON a.id=q.agent_id
        LEFT JOIN issue i ON i.id=q.issue_id AND i.workspace_id=w.workspace_id
        LEFT JOIN chat_session c ON c.id=q.chat_session_id AND c.workspace_id=w.workspace_id
        LEFT JOIN comment request_comment ON request_comment.id=q.trigger_comment_id AND request_comment.issue_id=i.id AND request_comment.workspace_id=w.workspace_id AND request_comment.deleted_at IS NULL
        WHERE q.status='queued' AND (q.fire_at IS NULL OR q.fire_at<=now()) AND (i.id IS NOT NULL OR c.id IS NOT NULL)
          AND (SELECT count(*) FROM agent_task_queue r WHERE r.agent_id=q.agent_id AND r.status='running')
              < coalesce(nullif(a.max_concurrent_tasks,0),6)
        ORDER BY q.created_at FOR UPDATE OF q SKIP LOCKED LIMIT 1)
        UPDATE agent_task_queue q SET status='running',started_at=now() FROM next WHERE q.id=next.id
        RETURNING q.id,next.workspace_id,coalesce(next.actor::text,''),next.kind,next.source,coalesce(next.prompt,''),next.issue_context,q.agent_id`).Scan(&task, &ws, &uid, &kind, &source, &prompt, &issueContext, &agentID)
		if err != nil {
			continue
		}
		inflight.Add(1)
		go func(task, ws, uid, kind, source, prompt, issueContext, agentID string) {
			defer inflight.Add(-1)
			h.runOneBuiltinTask(ctx, task, ws, uid, kind, source, prompt, issueContext, agentID)
		}(task, ws, uid, kind, source, prompt, issueContext, agentID)
	}
}

func (h *Handler) runOneBuiltinTask(ctx context.Context, task, ws, uid, kind, source, prompt, issueContext, agentID string) {
	m, err := h.getWorkspaceMember(ctx, uid, ws)
	var answer string
	if err == nil && m.Role != "guest" && prompt != "" {
		run, cancel := context.WithTimeout(ctx, mobilework.TurnTimeout())
		var instructions string
		instructions, err = h.textAgentInstructions(run, agentID, ws, uid)
		var projectID string
		if err == nil && kind == "chat" {
			_ = h.DB.QueryRow(run, `SELECT coalesce(project_id::text,'') FROM chat_session WHERE id=$1 AND workspace_id=$2`, source, ws).Scan(&projectID)
			var input string
			err = h.DB.QueryRow(run, `SELECT coalesce(string_agg(turn, E'\n' ORDER BY created_at,id),'') FROM (
				SELECT cm.id,cm.created_at,cm.role||'：'||left(cm.content,3000) AS turn FROM chat_message cm
				JOIN chat_session c ON c.id=cm.chat_session_id AND c.workspace_id=$2 AND c.creator_id=$3 AND c.agent_id=$4
				WHERE cm.chat_session_id=$1 AND cm.task_id IS DISTINCT FROM $5 AND cm.role IN ('user','assistant')
				AND cm.created_at<(SELECT min(created_at) FROM chat_message WHERE task_id=$5 AND role='user')
				ORDER BY cm.created_at DESC,cm.id DESC LIMIT 16) recent`, source, ws, uid, agentID, task).Scan(&input)
			if err == nil {
				session := h.withWorkCLICreds(run, m, source+":"+task)
				if projectID != "" {
					session = mobilework.WithProject(session, projectID)
				}
				answer, err = h.workText(session, ws, instructions, thickPersonalSeed("", input), prompt)
			}
		} else if err == nil {
			_ = h.DB.QueryRow(run, `SELECT coalesce(project_id::text,'') FROM issue WHERE id=$1 AND workspace_id=$2`, source, ws).Scan(&projectID)
			seed := "当前任务触发：\n" + strings.TrimSpace(prompt)
			if issueContext != "" {
				seed += "\n任务摘要：\n" + issueContext
			}
			if corpus := h.issueWorkCorpus(run, ws, source); corpus != "" {
				seed += "\n任务详情与最近评论：\n" + corpus
			}
			// Issue replies already carry DB context; avoid tool/CLI loops.
			replyInstructions := "你是工作区智能体「Work」。只根据已提供的任务材料写一条可执行的中文评论回复，包含方案要点、验收标准与负责人建议。" +
				"不要调用工具、CLI，不要输出 tool_call/JSON/XML，不要复述这些限制。"
			session := h.withWorkCLICreds(run, m, source+":"+task)
			if projectID != "" {
				session = mobilework.WithProject(session, projectID)
			}
			answer, err = h.workAnswer(session, ws, replyInstructions, seed, prompt)
		}
		cancel()
	} else {
		err = errors.New("成员权限已变更或输入为空")
	}
	h.finishBuiltinTask(ctx, task, ws, uid, kind, source, answer, err)
}

func (h *Handler) keepWorkRuntimesOnline(ctx context.Context) {
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			_, _ = h.DB.Exec(ctx, `UPDATE agent_runtime SET status='online', last_seen_at=now(), updated_at=now()
                WHERE provider='mobilework'`)
		}
	}
}
func (h *Handler) finishBuiltinTask(ctx context.Context, task, ws, uid, kind, source, answer string, runErr error) {
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		return
	}
	defer tx.Rollback(ctx)
	var agent string
	var trigger pgtype.UUID
	err = tx.QueryRow(ctx, `SELECT q.agent_id,q.trigger_comment_id FROM agent_task_queue q JOIN workspace_work w ON w.id=q.agent_id AND w.id=q.runtime_id WHERE q.id=$1 AND q.status='running' AND w.workspace_id=$2 FOR UPDATE OF q`, task, ws).Scan(&agent, &trigger)
	if err != nil {
		return
	}
	var actor string
	if err = tx.QueryRow(ctx, `SELECT user_id FROM member WHERE workspace_id=$1 AND user_id::text=$2 AND role<>'guest' FOR SHARE`, ws, uid).Scan(&actor); err != nil {
		if !errors.Is(err, pgx.ErrNoRows) {
			return
		}
		runErr = errors.New("成员权限已失效")
	}
	if runErr == nil {
		_, runErr = h.textAgentInstructions(ctx, agent, ws, uid)
	}
	if runErr == nil && kind == "issue" && trigger.Valid {
		// A deleted request must not receive a delayed model reply.
		var liveID pgtype.UUID
		err = tx.QueryRow(ctx, `SELECT id FROM comment WHERE id=$1 AND issue_id=$2 AND workspace_id=$3 AND deleted_at IS NULL FOR SHARE`, trigger, source, ws).Scan(&liveID)
		if errors.Is(err, pgx.ErrNoRows) {
			runErr = errors.New("触发评论已删除")
		} else if err != nil {
			return
		}
	}
	var commentID string
	if runErr == nil {
		if kind == "issue" {
			err = tx.QueryRow(ctx, `INSERT INTO comment(issue_id,workspace_id,author_type,author_id,content,parent_id,source_task_id)
                SELECT i.id,i.workspace_id,'agent',$3,$4,coalesce(c.parent_id,c.id),$6 FROM issue i
                LEFT JOIN comment c ON c.id=$5 AND c.issue_id=i.id AND c.workspace_id=i.workspace_id
                WHERE i.id=$1 AND i.workspace_id=$2 RETURNING id`, source, ws, agent, answer, trigger, task).Scan(&commentID)
		} else {
			_, err = tx.Exec(ctx, `INSERT INTO chat_message(chat_session_id,role,content,task_id) SELECT id,'assistant',$3,$4 FROM chat_session WHERE id=$1 AND workspace_id=$2 AND creator_id=$5`, source, ws, answer, task, uid)
		}
		if err != nil {
			return
		}
		_, err = tx.Exec(ctx, `UPDATE agent_task_queue SET status='completed',completed_at=now(),result=jsonb_build_object('summary',$2::text,'mock',$3::boolean) WHERE id=$1`, task, answer, mockWork())
	} else {
		_, err = tx.Exec(ctx, `UPDATE agent_task_queue SET status='failed',completed_at=now(),error=$2 WHERE id=$1`, task, runErr.Error())
	}
	if err != nil || tx.Commit(ctx) != nil {
		return
	}
	if kind == "issue" {
		if commentID != "" {
			h.publish(protocol.EventCommentCreated, ws, "agent", agent, map[string]any{"issue_id": source, "comment_id": commentID})
		}
		event := protocol.EventTaskCompleted
		if runErr != nil {
			event = protocol.EventTaskFailed
		}
		h.publishTask(event, ws, "agent", agent, task, map[string]any{"issue_id": source})
	}
}

func (h *Handler) issueWorkCorpus(ctx context.Context, workspaceID, issueID string) string {
	var title, description string
	if err := h.DB.QueryRow(ctx, `SELECT title, coalesce(description,'') FROM issue WHERE id=$1 AND workspace_id=$2`, issueID, workspaceID).Scan(&title, &description); err != nil {
		return ""
	}
	var b strings.Builder
	b.WriteString("标题：")
	b.WriteString(title)
	if strings.TrimSpace(description) != "" {
		b.WriteString("\n描述：")
		b.WriteString(description)
	}
	rows, err := h.DB.Query(ctx, `SELECT CASE WHEN author_type='agent' THEN '智能体' ELSE '成员' END || '：' || left(content,2000)
		FROM comment WHERE issue_id=$1 AND workspace_id=$2 AND deleted_at IS NULL
		ORDER BY created_at DESC, id DESC LIMIT 8`, issueID, workspaceID)
	if err != nil {
		return b.String()
	}
	defer rows.Close()
	var comments []string
	for rows.Next() {
		var line string
		if rows.Scan(&line) != nil {
			continue
		}
		comments = append(comments, line)
	}
	if len(comments) == 0 {
		return b.String()
	}
	b.WriteString("\n最近评论（新→旧）：\n")
	for i := len(comments) - 1; i >= 0; i-- {
		b.WriteString(comments[i])
		b.WriteByte('\n')
	}
	return strings.TrimSpace(b.String())
}

// Recheck both membership and invocation, including after a long model request.
func (h *Handler) textAgentInstructions(ctx context.Context, agentID, ws, uid string) (string, error) {
	id, err := util.ParseUUID(agentID)
	if err != nil {
		return "", err
	}
	agent, err := h.Queries.GetAgent(ctx, id)
	if err != nil {
		return "", err
	}
	if uuidToString(agent.WorkspaceID) != ws || agent.ArchivedAt.Valid || agent.RuntimeID != id || !h.canInvokeAgent(ctx, agent, "member", uid, uid, ws) {
		return "", errors.New("智能体不可用或调用权限已变更")
	}
	var registered bool
	if err = h.DB.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM workspace_work candidates WHERE id=$1 AND workspace_id=$2)`, id, ws).Scan(&registered); err != nil {
		return "", err
	}
	if !registered {
		return "", errors.New("智能体未绑定内置 Work 执行端")
	}
	return "你是工作区智能体「" + agent.Name + "」。基于提供的材料与 workteam CLI 自查结果回答；聊天消息只读。不要声称已经执行未执行的操作。\n" + agent.Instructions + "\n" + workteamCLIHint, nil
}
