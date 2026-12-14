package handler

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/mobilework"
	"github.com/multica-ai/multica/server/internal/workbench"
	"github.com/multica-ai/multica/server/internal/workdispatch"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/dbid"
)

type workMemberKey struct{}

func onlineWork() bool { return os.Getenv("WORKBENCH_ONLINE") == "1" }

func (h *Handler) teamWorkWorkspace(ctx context.Context, workspace pgtype.UUID) bool {
	var kind string
	// Fail closed: a read error must never enable device dispatch.
	return h.DB.QueryRow(ctx, "SELECT kind FROM workspace WHERE id=$1", workspace).Scan(&kind) != nil || kind != "personal"
}

// Per-member Work: each user brings their own agent bound to their own MC.
// Task insert uses $1=workspace, $2=body, $3=user — binding placeholders match that.
const memberOnlineBinding = ` FROM agent a JOIN agent_runtime r ON r.id=a.runtime_id AND r.workspace_id=a.workspace_id WHERE a.workspace_id=$1::uuid AND a.owner_id=$3 AND a.system_key='mobilework' AND a.archived_at IS NULL AND r.runtime_mode='local' AND r.provider='mc' AND r.daemon_id IS NOT NULL AND r.status='online' AND r.owner_id=$3`

func (h *Handler) memberOnlineReady(ctx context.Context, ws, userID string) bool {
	user := parseUUID(userID)
	if !user.Valid {
		return false
	}
	var ok bool
	return h.DB.QueryRow(ctx, `
		SELECT EXISTS(
			SELECT 1 FROM agent a
			JOIN agent_runtime r ON r.id=a.runtime_id AND r.workspace_id=a.workspace_id
			WHERE a.workspace_id=$1::uuid AND a.owner_id=$2 AND a.system_key='mobilework'
			  AND a.archived_at IS NULL AND r.runtime_mode='local' AND r.provider='mc'
			  AND r.daemon_id IS NOT NULL AND r.status='online' AND r.owner_id=$2
		)`, ws, user).Scan(&ok) == nil && ok
}

func (h *Handler) ensureMemberWorkAgent(ctx context.Context, ws, userID string) (pgtype.UUID, bool) {
	user := parseUUID(userID)
	if !user.Valid {
		return pgtype.UUID{}, false
	}
	var id pgtype.UUID
	err := h.DB.QueryRow(ctx, `
		SELECT id FROM agent
		WHERE workspace_id=$1::uuid AND owner_id=$2 AND system_key='mobilework' AND archived_at IS NULL
		ORDER BY created_at LIMIT 1`, ws, user).Scan(&id)
	if err == nil && id.Valid {
		return id, true
	}
	var uname string
	_ = h.DB.QueryRow(ctx, `SELECT coalesce(nullif(btrim(name),''), split_part(email,'@',1), '成员') FROM "user" WHERE id=$1`, user).Scan(&uname)
	base := "Work · " + uname
	display := base
	for i := 0; i < 20; i++ {
		var taken bool
		_ = h.DB.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM agent WHERE workspace_id=$1::uuid AND archived_at IS NULL AND name=$2)`, ws, display).Scan(&taken)
		if !taken {
			break
		}
		display = fmt.Sprintf("%s（%d）", base, i+1)
	}
	// kind must be 'user' so ListAgents / GetAgent (kind=user only) expose each
	// member's Work in the directory and settings. Agent-builder carriers stay
	// kind=system and remain hidden.
	err = h.DB.QueryRow(ctx, `
		INSERT INTO agent(
			workspace_id, owner_id, name, description, instructions,
			runtime_mode, runtime_id, system_key, visibility, permission_mode, kind
		) VALUES (
			$1::uuid, $2, $3, '内置智能体', '根据可见材料完成工作并提供有依据的交付。',
			'local', NULL, 'mobilework', 'workspace', 'public_to', 'user'
		) RETURNING id`, ws, user, display).Scan(&id)
	if err != nil || !id.Valid {
		// Concurrent create: re-read.
		err = h.DB.QueryRow(ctx, `
			SELECT id FROM agent
			WHERE workspace_id=$1::uuid AND owner_id=$2 AND system_key='mobilework' AND archived_at IS NULL
			ORDER BY created_at LIMIT 1`, ws, user).Scan(&id)
		return id, err == nil && id.Valid
	}
	_, _ = h.DB.Exec(ctx, `
		INSERT INTO agent_invocation_target(agent_id, target_type, target_id)
		VALUES ($1, 'workspace', $2::uuid), ($1, 'member', $3)
		ON CONFLICT DO NOTHING`, id, ws, user)
	return id, true
}

// ensureOnlineWork provisions this member's own Work agent and binds it to that
// member's online Mobile Coder only. It never shares another person's machine
// as the workspace Work.
//
// Always re-select the best current MC: a member can have several online
// runtimes (extra desktops / leftover daemons). Keeping the first binding
// pins Work to a machine that may only heartbeat while failing every turn.
func (h *Handler) ensureOnlineWork(ctx context.Context, ws, userID string) bool {
	if h.teamWorkWorkspace(ctx, parseUUID(ws)) {
		return false
	}
	if _, ok := h.ensureMemberWorkAgent(ctx, ws, userID); !ok {
		return false
	}
	user := parseUUID(userID)
	if !user.Valid {
		return false
	}
	var runtimeID pgtype.UUID
	// Prefer a shared/public MC (the one Work previously published) over a
	// private second desktop that only heartbeats. Near-simultaneous
	// heartbeats are bucketed so updated_at can break ties.
	err := h.DB.QueryRow(ctx, `
		SELECT r.id FROM agent_runtime r
		WHERE r.workspace_id=$1::uuid AND r.provider='mc' AND r.runtime_mode='local'
		  AND r.daemon_id IS NOT NULL AND r.status='online' AND r.owner_id=$2
		ORDER BY CASE r.visibility WHEN 'public' THEN 0 ELSE 1 END,
		         (EXTRACT(EPOCH FROM r.last_seen_at)::bigint / 30) DESC NULLS LAST,
		         r.updated_at DESC NULLS LAST,
		         r.created_at DESC
		LIMIT 1`, ws, user).Scan(&runtimeID)
	if err != nil || !runtimeID.Valid {
		return false
	}
	_, err = h.DB.Exec(ctx, `
		UPDATE agent SET runtime_id=$3, runtime_mode='local', updated_at=now()
		WHERE workspace_id=$1::uuid AND owner_id=$2 AND system_key='mobilework'
		  AND archived_at IS NULL AND runtime_id IS DISTINCT FROM $3`, ws, user, runtimeID)
	if err != nil {
		return false
	}
	return h.memberOnlineReady(ctx, ws, userID)
}

func (h *Handler) dispatchWork(ctx context.Context, ws, kind, instructions, input, prompt string) (string, error) {
	return h.awaitWork(ctx, ws, kind, instructions, input, prompt, nil, nil)
}
func (h *Handler) awaitWork(ctx context.Context, ws, kind, instructions, input, prompt string, check func() error, partial func(string) error) (string, error) {
	// Coding turns can run for hours; keep the online wait aligned with TurnTimeout.
	ctx, cancel := context.WithTimeout(ctx, mobilework.TurnTimeout())
	defer cancel()
	member, ok := ctx.Value(workMemberKey{}).(db.Member)
	if !ok || uuidToString(member.WorkspaceID) != ws {
		return "", errors.New("Work 调用身份缺失")
	}
	user := uuidToString(member.UserID)
	if !h.ensureOnlineWork(ctx, ws, user) {
		return "", errors.New("Work 未绑定在线的 mc 执行端")
	}
	var agentID pgtype.UUID
	if err := h.DB.QueryRow(ctx, `
		SELECT a.id FROM agent a
		JOIN agent_runtime r ON r.id=a.runtime_id AND r.workspace_id=a.workspace_id
		WHERE a.workspace_id=$1::uuid AND a.owner_id=$2 AND a.system_key='mobilework'
		  AND a.archived_at IS NULL AND r.runtime_mode='local' AND r.provider='mc'
		  AND r.daemon_id IS NOT NULL AND r.status='online' AND r.owner_id=$2
		LIMIT 1`, ws, member.UserID).Scan(&agentID); err != nil {
		return "", errors.New("Work 未绑定在线的 mc 执行端")
	}
	agent, err := h.Queries.GetAgent(ctx, agentID)
	if err != nil || !h.canInvokeAgent(ctx, agent, "member", user, user, ws) {
		return "", errors.New("无权调用 Work")
	}
	req := workdispatch.Request{
		Workspace: ws, Kind: kind, Session: mobilework.SessionKeyFrom(ctx),
		Room: mobilework.RoomFrom(ctx), Project: mobilework.ProjectFrom(ctx), Owner: user,
		Instructions: instructions, Input: input, Prompt: prompt,
		Model: h.workspaceWorkModel(ctx, ws), Key: make([]byte, 32),
	}
	if _, e := rand.Read(req.Key); e != nil {
		return "", e
	}
	raw, e := json.Marshal(req)
	if e != nil {
		return "", e
	}
	var task db.AgentTaskQueue
	e = h.DB.QueryRow(ctx, `WITH t AS(INSERT INTO agent_task_queue(agent_id,runtime_id,initiator_user_id,originator_user_id,accountable_user_id,originator_source,context) SELECT a.id,r.id,$3,$3,$3,'direct_human','{"type":"workbench_turn"}'::jsonb`+memberOnlineBinding+` RETURNING id,runtime_id,agent_id), packet AS(INSERT INTO work_daemon_input(task_id,body,expires_at) SELECT id,$2::jsonb,now()+make_interval(secs => $4) FROM t) SELECT id,runtime_id,agent_id FROM t`, ws, raw, member.UserID, int(mobilework.PacketTTL().Seconds())).Scan(&task.ID, &task.RuntimeID, &task.AgentID)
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
				var detail string
				_ = h.DB.QueryRow(ctx, `SELECT coalesce(nullif(btrim(error),''),'') FROM agent_task_queue WHERE id=$1`, task.ID).Scan(&detail)
				if detail == "" {
					detail = "执行端未完成 Work 任务"
				}
				return "", errors.New(detail)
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
	if h.teamWorkWorkspace(ctx, parseUUID(ws)) {
		model, err := mobilework.HostedModel()
		if err != nil {
			return workbench.Result{}, err
		}
		runner := workbench.MCBoardRunner{Answer: func(ctx context.Context, system, input, prompt, _ string) (string, error) {
			return mobilework.BoardAnswer(mobilework.WithHostedRun(ctx), system, input, prompt, "")
		}}
		return workbench.GenerateDynamic(ctx, runner, c, id, model, user, prompt, history, progress, check, publish, base)
	}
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
	if h.teamWorkWorkspace(ctx, member.WorkspaceID) && !mockWork() {
		return workbench.Result{}, errors.New("云端 Work 未生成可用视图")
	}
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
