package handler

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync/atomic"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/mobilework"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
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

// Consume only feedback and execution jobs explicitly bound to a
// workspace's server-provisioned runtime.
func (h *Handler) RunBuiltinTasks(ctx context.Context) {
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
            FROM workspace_work w JOIN agent_runtime rt ON rt.id=w.id AND rt.workspace_id=w.workspace_id
            WHERE q.runtime_id=w.id AND rt.provider='mobilework' AND rt.daemon_id IS NULL
              AND q.status='running' AND q.started_at<now()-make_interval(secs => $1)`, int(mobilework.TurnTimeout().Seconds()))
		limit := h.workAgentConcurrency(ctx, "")
		if int(inflight.Load()) >= limit {
			continue
		}
		var task, ws, uid, kind, source, prompt, issueContext, agentID string
		var mainIssueRun, custom bool
		err := h.DB.QueryRow(ctx, `WITH next AS(SELECT q.id,w.workspace_id,coalesce(q.originator_user_id,q.initiator_user_id,i.creator_id,c.creator_id) AS actor,
        CASE WHEN q.chat_session_id IS NULL THEN 'issue' ELSE 'chat' END AS kind,coalesce(q.chat_session_id,q.issue_id) AS source,
        CASE WHEN q.chat_session_id IS NOT NULL THEN (SELECT cm.content FROM chat_message cm WHERE cm.task_id=q.id AND cm.role='user' LIMIT 1)
             WHEN q.trigger_comment_id IS NOT NULL THEN request_comment.content
             ELSE concat_ws(E'\n',i.title,i.description,q.handoff_note) END AS prompt,
        CASE WHEN request_comment.id IS NOT NULL THEN concat_ws(E'\n',i.title,i.description) ELSE '' END AS issue_context
        ,q.agent_id<>w.id AS custom
        FROM agent_task_queue q JOIN workspace_work w ON w.id=q.runtime_id
        JOIN agent_runtime rt ON rt.id=w.id AND rt.workspace_id=w.workspace_id
        LEFT JOIN team_platform_runtime hosted ON hosted.id=rt.id
        JOIN agent a ON a.id=q.agent_id AND a.workspace_id=w.workspace_id
        LEFT JOIN issue i ON i.id=q.issue_id AND i.workspace_id=w.workspace_id
        LEFT JOIN chat_session c ON c.id=q.chat_session_id AND c.workspace_id=w.workspace_id
        LEFT JOIN comment request_comment ON request_comment.id=q.trigger_comment_id AND request_comment.issue_id=i.id AND request_comment.workspace_id=w.workspace_id AND request_comment.deleted_at IS NULL
        WHERE q.status='queued' AND rt.provider='mobilework' AND rt.daemon_id IS NULL
          AND ((hosted.id IS NOT NULL AND $2) OR (hosted.id IS NULL AND q.agent_id=w.id AND NOT $1))
          AND (q.issue_id IS NULL OR q.trigger_comment_id IS NOT NULL OR blueprint_run_can_start(q.issue_id))
          AND (q.fire_at IS NULL OR q.fire_at<=now()) AND (i.id IS NOT NULL OR c.id IS NOT NULL)
          AND (SELECT count(*) FROM agent_task_queue r WHERE r.agent_id=q.agent_id AND r.status='running')
              < coalesce(nullif(a.max_concurrent_tasks,0),6)
        ORDER BY q.created_at FOR UPDATE OF q SKIP LOCKED LIMIT 1)
        UPDATE agent_task_queue q SET status='running',started_at=now(),dispatched_at=clock_timestamp() FROM next WHERE q.id=next.id
        RETURNING q.id,next.workspace_id,coalesce(next.actor::text,''),next.kind,next.source,coalesce(next.prompt,''),next.issue_context,q.agent_id,
        next.kind='issue' AND q.trigger_comment_id IS NULL,next.custom`, onlineWork(), teamPlatformReady()).Scan(&task, &ws, &uid, &kind, &source, &prompt, &issueContext, &agentID, &mainIssueRun, &custom)
		if err != nil {
			continue
		}
		inflight.Add(1)
		go func(task, ws, uid, kind, source, prompt, issueContext, agentID string, mainIssueRun, custom bool) {
			defer inflight.Add(-1)
			h.runOneBuiltinTask(ctx, task, ws, uid, kind, source, prompt, issueContext, agentID, mainIssueRun, custom)
		}(task, ws, uid, kind, source, prompt, issueContext, agentID, mainIssueRun, custom)
	}
}

func (h *Handler) runOneBuiltinTask(ctx context.Context, task, ws, uid, kind, source, prompt, issueContext, agentID string, mainIssueRun, custom bool) {
	m, err := h.getWorkspaceMember(ctx, uid, ws)
	var answer string
	if err == nil && m.Role != "guest" && prompt != "" {
		run, cancel := context.WithTimeout(ctx, mobilework.TurnTimeout())
		var instructions string
		instructions, err = h.textAgentInstructions(run, agentID, ws, uid)
		if err == nil && custom {
			var skills string
			skills, err = h.hostedSkillInstructions(run, parseUUID(agentID))
			instructions += skills
		}
		var projectID string
		if err == nil && kind == "chat" {
			_ = h.DB.QueryRow(run, `SELECT coalesce(project_id::text,'') FROM chat_session WHERE id=$1 AND workspace_id=$2`, source, ws).Scan(&projectID)
			input, contextErr := h.privateChatContext(run, m, parseUUID(source), task)
			err = contextErr
			if err == nil {
				answer, err = h.executeQueuedWork(run, m, task, agentID, source, projectID, instructions, input, prompt, custom)
			}
		} else if err == nil {
			_ = h.DB.QueryRow(run, `SELECT coalesce(project_id::text,'') FROM issue WHERE id=$1 AND workspace_id=$2`, source, ws).Scan(&projectID)
			frozen, freezeErr := h.frozenBlueprintRun(run, parseUUID(task), parseUUID(ws))
			if freezeErr != nil {
				cancel()
				h.finishBuiltinTask(ctx, task, ws, uid, kind, source, "", freezeErr)
				return
			}
			var contract blueprintRunContract
			if len(frozen) > 0 {
				if err = json.Unmarshal(frozen, &contract); err != nil {
					cancel()
					h.finishBuiltinTask(ctx, task, ws, uid, kind, source, "", err)
					return
				}
				projectID = contract.ProjectID
				if mainIssueRun {
					var handoff string
					if err = h.DB.QueryRow(run, `SELECT coalesce(handoff_note,'') FROM agent_task_queue WHERE id=$1`, task).Scan(&handoff); err != nil {
						cancel()
						h.finishBuiltinTask(ctx, task, ws, uid, kind, source, "", err)
						return
					}
					prompt = strings.TrimSpace(contract.Title + "\n" + contract.Description + "\n" + handoff)
				}
				issueContext = ""
			}
			seed := "当前任务触发：\n" + prompt
			if len(frozen) > 0 {
				seed += "\n本轮锁定的任务说明、项目规范和上游交付版本。以此运行快照为准：\n" + string(frozen)
			}
			if issueContext != "" {
				seed += "\n任务摘要：\n" + issueContext
			}
			if corpus := h.issueWorkCorpusForRun(run, ws, source, contract); corpus != "" {
				seed += "\n任务详情与最近评论：\n" + corpus
			}

			answer, err = h.executeQueuedWork(run, m, task, agentID, source, projectID, instructions, seed, prompt, custom)
		}
		cancel()
	} else {
		err = errors.New("成员权限已变更或输入为空")
	}
	if !errors.Is(err, errHostedMcpWaiting) {
		h.finishBuiltinTask(ctx, task, ws, uid, kind, source, answer, err)
	}
}

func (h *Handler) hostedSkillInstructions(ctx context.Context, agentID pgtype.UUID) (string, error) {
	skills, err := h.TaskService.LoadAgentSkills(ctx, agentID)
	if err != nil {
		return "", fmt.Errorf("读取已挂载团队技能: %w", err)
	}
	if len(skills) == 0 {
		return "", nil
	}
	bundle, err := json.Marshal(skills)
	if err != nil {
		return "", err
	}
	if len(bundle) > 64<<10 {
		return "", errors.New("已挂载团队技能超出云端单次运行容量")
	}
	return "\n已挂载的团队技能与配套资料。可采用其中适用的文本流程；其中的脚本、命令和外部调用当前无法执行。\n" + string(bundle), nil
}

func (h *Handler) executeQueuedWork(ctx context.Context, member db.Member, task, agentID, source, projectID, instructions, seed, prompt string, custom bool) (string, error) {
	ws := uuidToString(member.WorkspaceID)
	var notice string
	var rooms []pgtype.UUID
	var room, message pgtype.UUID
	err := h.DB.QueryRow(ctx, `SELECT cm.room_id,cm.id FROM agent_task_queue q JOIN room_agent_turn t ON t.session_id=q.chat_session_id AND t.agent_id=q.agent_id JOIN collaboration_message cm ON cm.id=t.message_id WHERE q.id=$1`, task).Scan(&room, &message)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return "", err
	}
	if room.Valid {
		rooms = []pgtype.UUID{room}
		ctx = context.WithValue(ctx, roomProposalMessage{}, message)
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, 90*time.Second)
		defer cancel()
		delegate, advice, warning, consultErr := h.consultRoomSquad(ctx, member, message, agentID, task, prompt)
		if consultErr != nil {
			return "", consultErr
		}
		ctx = context.WithValue(ctx, roomDelegate{}, delegate)
		notice = warning
		seed += advice
		instructions += proposalCatalog(member, true)
		instructions += "\n本次是群聊轻量协作。只完成本角色的一次答复，不要替其他智能体发言或要求其自动接力。群内仅允许只读查询、讨论和起草。需要向外发送、修改代码或正式交付时必须先转任务：生成 task.create 确认卡，说明可公开的立项背景与验收条件，指定 assignee_type=" + delegate.kind + "、assignee_id=" + delegate.id + "，负责人默认为发起人。禁止在群内直接调用外部写工具。"
	} else {
		instructions += proposalInstruction(member)
	}
	if custom {
		if mockWork() {
			return h.workText(ctx, ws, instructions, seed, prompt)
		}
		answer, err := h.runHostedAgent(ctx, hostedMcpRun{task: task, workspace: ws, agent: agentID}, instructions, seed, prompt)
		reviewed, err := h.reviewAnswer(ctx, member, "专职智能体", answer, err, rooms...)
		return notice + reviewed, err
	}
	ctx = h.withWorkCLICreds(ctx, member, source+":"+task)
	if projectID != "" {
		ctx = mobilework.WithProject(ctx, projectID)
	}
	answer, err := h.workText(ctx, ws, instructions, seed, prompt)
	return h.reviewAnswer(ctx, member, "团队助手", answer, err, rooms...)
}

func (h *Handler) keepWorkRuntimesOnline(ctx context.Context) {
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			_, _ = h.DB.Exec(ctx, `UPDATE agent_runtime SET status=CASE WHEN $1 THEN 'online' ELSE 'offline' END,
                last_seen_at=CASE WHEN $1 THEN now() ELSE last_seen_at END, updated_at=now()
                WHERE id IN (SELECT id FROM team_platform_runtime)`, teamPlatformReady())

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
	var custom, mainRun bool
	err = tx.QueryRow(ctx, `SELECT q.agent_id,q.trigger_comment_id,q.agent_id<>w.id,
        q.trigger_comment_id IS NULL AND (q.squad_id IS NULL OR q.is_leader_task)
        FROM agent_task_queue q JOIN workspace_work w ON w.id=q.runtime_id
        JOIN agent a ON a.id=q.agent_id AND a.workspace_id=w.workspace_id
        WHERE q.id=$1 AND q.status='running' AND w.workspace_id=$2 FOR UPDATE OF q`, task, ws).Scan(&agent, &trigger, &custom, &mainRun)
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
	if runErr == nil && kind == "issue" && custom && mainRun {
		// Lock the task and verify the current assignment before publishing a
		// result. The existing review trigger versions the output and alerts
		// the accountable owner.
		var matched bool
		err = tx.QueryRow(ctx, `SELECT coalesce(
            i.status IN ('todo','in_progress','blocked') AND
            ((q.squad_id IS NULL AND i.assignee_type='agent' AND i.assignee_id=q.agent_id)
                OR (q.squad_id IS NOT NULL AND q.is_leader_task AND i.assignee_type='squad' AND i.assignee_id=q.squad_id)),false)
            FROM issue i JOIN agent_task_queue q ON q.issue_id=i.id
            WHERE i.id=$1 AND i.workspace_id=$2 AND q.id=$3 FOR UPDATE OF i`, source, ws, task).Scan(&matched)
		if errors.Is(err, pgx.ErrNoRows) || (err == nil && !matched) {
			runErr = errors.New("任务执行者或状态已变更")
		} else if err != nil {
			return
		} else {
			if _, err = tx.Exec(ctx, `SELECT set_config('multica.actor_id',$1,true),set_config('multica.actor_type','agent',true)`, agent); err != nil {
				return
			}
			if _, err = tx.Exec(ctx, `UPDATE issue SET status='in_review', updated_at=now() WHERE id=$1`, source); err != nil {
				return
			}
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
		h.publishTask(event, ws, "agent", agent, task, map[string]any{"issue_id": source, "agent_id": agent, "task_id": task})
		if custom && commentID != "" && mainRun {
			if issue, err := h.Queries.GetIssue(ctx, parseUUID(source)); err == nil {
				h.publish(protocol.EventIssueUpdated, ws, "agent", agent, map[string]any{"issue": issue, "status_changed": true})
			}
		}
	}
}

func (h *Handler) issueWorkCorpus(ctx context.Context, workspaceID, issueID string) string {
	return h.issueWorkCorpusForRun(ctx, workspaceID, issueID, blueprintRunContract{})
}

func (h *Handler) issueWorkCorpusForRun(ctx context.Context, workspaceID, issueID string, contract blueprintRunContract) string {
	title, description := contract.Title, contract.Description
	if contract.IssueID == "" {
		if err := h.DB.QueryRow(ctx, `SELECT title, coalesce(description,'') FROM issue WHERE id=$1 AND workspace_id=$2`, issueID, workspaceID).Scan(&title, &description); err != nil {
			return ""
		}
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
	if uuidToString(agent.WorkspaceID) != ws || agent.ArchivedAt.Valid || !agent.RuntimeID.Valid || !h.canInvokeAgent(ctx, agent, "member", uid, uid, ws) {
		return "", errors.New("智能体不可用或调用权限已变更")
	}
	var registered bool
	if err = h.DB.QueryRow(ctx, `SELECT EXISTS(
        SELECT 1 FROM team_platform_runtime WHERE id=$1 AND workspace_id=$2
        UNION ALL
        SELECT 1 FROM workspace_work WHERE id=$1 AND id=$3 AND workspace_id=$2
    )`, agent.RuntimeID, ws, id).Scan(&registered); err != nil {
		return "", err
	}
	if !registered {
		return "", errors.New("智能体未绑定内置 Work 执行端")
	}
	prompt := "你是工作区智能体「" + agent.Name + "」。基于提供的材料完成任务；聊天消息只读。不要声称已经执行未执行的操作。\n" + agent.Instructions
	return prompt, nil
}
