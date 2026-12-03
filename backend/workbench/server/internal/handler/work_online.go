package handler

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/mobilework"
	"github.com/multica-ai/multica/server/internal/workbench"
	"github.com/multica-ai/multica/server/internal/workdispatch"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/dbid"
	"os"
	"time"
)

type workMemberKey struct{}

func onlineWork() bool { return os.Getenv("WORKBENCH_ONLINE") == "1" }

const onlineBinding = ` FROM workspace_work w JOIN agent a ON a.id=w.id AND a.workspace_id=w.workspace_id JOIN agent_runtime r ON r.id=a.runtime_id AND r.workspace_id=w.workspace_id WHERE w.workspace_id=$1 AND r.runtime_mode='local' AND r.provider='mc' AND r.daemon_id IS NOT NULL AND r.status='online' AND a.archived_at IS NULL`

func (h *Handler) onlineReady(ctx context.Context, ws string) bool {
	var ok bool
	return h.DB.QueryRow(ctx, "SELECT EXISTS(SELECT 1"+onlineBinding+")", ws).Scan(&ok) == nil && ok
}

// ensureOnlineWork binds Work to an online local Mobile Coder as soon as one is
// available for this member. Model may stay empty: the desktop daemon resolves
// Mobile Coder's own default. Opening the workbench should not require a
// settings visit when the user's MC is already online.
func (h *Handler) ensureOnlineWork(ctx context.Context, ws, userID string) bool {
	if h.onlineReady(ctx, ws) {
		return true
	}
	user := parseUUID(userID)
	if !user.Valid {
		return false
	}
	var runtimeID pgtype.UUID
	err := h.DB.QueryRow(ctx, `
		SELECT r.id FROM agent_runtime r
		WHERE r.workspace_id=$1::uuid AND r.provider='mc' AND r.runtime_mode='local'
		  AND r.daemon_id IS NOT NULL AND r.status='online'
		  AND (r.owner_id=$2 OR r.visibility='public' OR $2 = ANY(r.shared_with))
		ORDER BY (r.owner_id=$2) DESC, r.last_seen_at DESC NULLS LAST
		LIMIT 1`, ws, user).Scan(&runtimeID)
	if err != nil || !runtimeID.Valid {
		return false
	}
	_, _ = h.DB.Exec(ctx, `
		UPDATE agent_runtime SET visibility='public', shared_with='{}', updated_at=now()
		WHERE id=$1 AND owner_id=$2 AND visibility<>'public'`, runtimeID, user)
	_, err = h.DB.Exec(ctx, `
		UPDATE agent AS a SET runtime_id=$2, runtime_mode='local', updated_at=now()
		FROM workspace_work w
		WHERE w.workspace_id=$1::uuid AND a.id=w.id AND a.workspace_id=w.workspace_id
		  AND a.archived_at IS NULL AND a.runtime_id IS DISTINCT FROM $2`, ws, runtimeID)
	if err != nil {
		return false
	}
	return h.onlineReady(ctx, ws)
}

func (h *Handler) dispatchWork(ctx context.Context, ws, kind, instructions, input, prompt string) (string, error) {
	return h.awaitWork(ctx, ws, kind, instructions, input, prompt, nil, nil)
}
func (h *Handler) awaitWork(ctx context.Context, ws, kind, instructions, input, prompt string, check func() error, partial func(string) error) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Minute)
	defer cancel()
	member, ok := ctx.Value(workMemberKey{}).(db.Member)
	if !ok || uuidToString(member.WorkspaceID) != ws {
		return "", errors.New("Work 调用身份缺失")
	}
	if !h.ensureOnlineWork(ctx, ws, uuidToString(member.UserID)) {
		return "", errors.New("Work 未绑定在线的 mc 执行端")
	}
	var agentID pgtype.UUID
	if err := h.DB.QueryRow(ctx, "SELECT w.id"+onlineBinding, ws).Scan(&agentID); err != nil {
		return "", errors.New("Work 未绑定在线的 mc 执行端")
	}
	agent, err := h.Queries.GetAgent(ctx, agentID)
	user := uuidToString(member.UserID)
	if err != nil || !h.canInvokeAgent(ctx, agent, "member", user, user, ws) {
		return "", errors.New("无权调用 Work")
	}
	req := workdispatch.Request{Workspace: ws, Kind: kind, Session: mobilework.SessionKeyFrom(ctx), Instructions: instructions, Input: input, Prompt: prompt, Model: h.workspaceWorkModel(ctx, ws), Key: make([]byte, 32)}
	if _, e := rand.Read(req.Key); e != nil {
		return "", e
	}
	raw, e := json.Marshal(req)
	if e != nil {
		return "", e
	}
	var task db.AgentTaskQueue
	e = h.DB.QueryRow(ctx, `WITH t AS(INSERT INTO agent_task_queue(agent_id,runtime_id,initiator_user_id,originator_user_id,accountable_user_id,originator_source,context) SELECT a.id,r.id,$3,$3,$3,'direct_human','{"type":"workbench_turn"}'::jsonb`+onlineBinding+` RETURNING id,runtime_id,agent_id), packet AS(INSERT INTO work_daemon_input(task_id,body) SELECT id,$2::jsonb FROM t) SELECT id,runtime_id,agent_id FROM t`, ws, raw, member.UserID).Scan(&task.ID, &task.RuntimeID, &task.AgentID)
	if e != nil {
		return "", errors.New("Work 未绑定在线的 mc 执行端，或无法提交任务")
	}
	h.TaskService.NotifyTaskEnqueued(ctx, task)
	defer func() {
		clean, stop := context.WithTimeout(context.Background(), 5*time.Second)
		defer stop()
		if ctx.Err() != nil {
			_, _ = h.TaskService.CancelTask(clean, task.ID)
		}
		_, _ = h.DB.Exec(clean, "DELETE FROM work_daemon_input WHERE task_id=$1", task.ID)
	}()
	last := 0
	tick := time.NewTicker(200 * time.Millisecond)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return "", ctx.Err()
		case <-tick.C:
			if check != nil {
				if err := check(); err != nil {
					cancel()
					return "", err
				}
			}
			var status, output, delta string
			var seq int
			if e = h.DB.QueryRow(ctx, `SELECT status,coalesce(result->>'output',''),i.seq,CASE WHEN i.seq>$2 THEN i.partial ELSE '' END FROM agent_task_queue q JOIN work_daemon_input i ON i.task_id=q.id WHERE q.id=$1`, task.ID, last).Scan(&status, &output, &seq, &delta); e != nil {
				return "", e
			}
			if partial != nil && seq > last {
				last = seq
				v, e := req.Open(uuidToString(task.ID), delta)
				if e != nil {
					return "", e
				}
				if e = partial(v); e != nil {
					cancel()
					return "", e
				}
			}
			switch status {
			case "completed":
				return req.Open(uuidToString(task.ID), output)
			case "failed", "cancelled":
				return "", errors.New("执行端未完成 Work 任务")
			}
		}
	}
}
func (h *Handler) workConversation(ctx context.Context, input, prompt, model string) (mobilework.Turn, error) {
	if !onlineWork() {
		return mobilework.Conversation(ctx, input, prompt, model)
	}
	c, ok := ctx.Value(workMemberKey{}).(db.Member)
	if !ok {
		return mobilework.Turn{}, errors.New("Work 调用身份缺失")
	}
	s, e := h.dispatchWork(ctx, uuidToString(c.WorkspaceID), "conversation", "", input, prompt)
	var turn mobilework.Turn
	if e == nil {
		e = json.Unmarshal([]byte(s), &turn)
	}
	return turn, e
}

func (h *Handler) generateView(ctx context.Context, ws string, c workbench.Corpus, id, model, user, prompt, history string, progress func(string), check func() error, publish func(workbench.Result) error, base *workbench.Result) (workbench.Result, error) {
	if !onlineWork() {
		return workbench.GenerateDynamic(ctx, h.WorkbenchPi, c, id, model, user, prompt, history, progress, check, publish, base)
	}
	payload, e := json.Marshal(workdispatch.View{Corpus: c, ID: id, User: user, History: history, Base: base})
	if e != nil {
		return workbench.Result{}, e
	}
	v, e := h.awaitWork(ctx, ws, "view", "", string(payload), prompt, check, func(raw string) error {
		var r workbench.Result
		if e := json.Unmarshal([]byte(raw), &r); e != nil {
			return e
		}
		progress("正在呈现回答")
		return publish(r)
	})
	var result workbench.Result
	if e == nil {
		e = json.Unmarshal([]byte(v), &result)
	}
	return result, e
}

func (h *Handler) viewFallback(ctx context.Context, member db.Member, corpus workbench.Corpus, prompt string, base *workbench.Result) (workbench.Result, error) {
	if !onlineWork() {
		return mockWorkbench(corpus, prompt, base)
	}
	raw, err := json.Marshal(workdispatch.View{Corpus: corpus, Base: base, ID: uuidToString(dbid.NewV7()), User: uuidToString(member.UserID)})
	if err != nil {
		return workbench.Result{}, err
	}
	output, err := h.dispatchWork(h.withWorkCLICreds(ctx, member), uuidToString(member.WorkspaceID), "view", "", string(raw), prompt)
	var result workbench.Result
	if err == nil {
		err = json.Unmarshal([]byte(output), &result)
	}
	return result, err
}
