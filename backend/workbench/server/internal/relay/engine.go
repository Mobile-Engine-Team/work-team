package relay

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"strings"
	"time"

)

// Engine matches outbox facts to automations and runs adapters.
type Engine struct {
	Store *Store
	DB    DB
}

func (e *Engine) Emit(ctx context.Context, fact Fact) error {
	if fact.WorkspaceID == "" || fact.Type == "" {
		return fmt.Errorf("invalid fact")
	}
	return e.Store.InsertOutbox(ctx, fact.WorkspaceID, fact.Type, fact)
}

func (e *Engine) ProcessDue(ctx context.Context) int {
	rows, err := e.Store.ClaimOutbox(ctx, 20)
	if err != nil || len(rows) == 0 {
		return 0
	}
	n := 0
	for _, row := range rows {
		var fact Fact
		if err := json.Unmarshal(row.Payload, &fact); err != nil {
			continue
		}
		if fact.Type == "" {
			fact.Type = row.FactType
		}
		if fact.WorkspaceID == "" {
			fact.WorkspaceID = row.WorkspaceID
		}
		e.dispatch(ctx, fact)
		n++
	}
	return n
}

func (e *Engine) RunLoop(ctx context.Context) {
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			e.ProcessDue(ctx)
		}
	}
}

func (e *Engine) dispatch(ctx context.Context, fact Fact) {
	autos, err := e.Store.ListEnabled(ctx, fact.WorkspaceID)
	if err != nil {
		slog.Warn("relay list enabled", "error", err)
		return
	}
	for _, a := range autos {
		g, err := ParseGraph(a.GraphJSON)
		if err != nil {
			continue
		}
		matched := false
		for _, t := range TriggerNodes(g) {
			if MatchTrigger(t, fact) {
				matched = true
				break
			}
		}
		if !matched {
			continue
		}
		if SelfLoop(g, fact) {
			_, _ = e.Store.CreateRun(ctx, a.ID, a.WorkspaceID, fact, "skipped", "防自激：执行方自身触发")
			continue
		}
		run, err := e.Store.CreateRun(ctx, a.ID, a.WorkspaceID, fact, "running", "")
		if err != nil {
			continue
		}
		reason := e.execute(ctx, a, g, fact)
		status := "completed"
		if reason != "" {
			status = "failed"
			if strings.HasPrefix(reason, "skip:") {
				status = "skipped"
				reason = strings.TrimPrefix(reason, "skip:")
			}
		}
		_ = e.Store.FinishRun(ctx, run.ID, status, reason)
	}
}

func (e *Engine) execute(ctx context.Context, a Automation, g Graph, fact Fact) string {
	for _, n := range ActionNodesInOrder(g) {
		switch n.Type {
		case "notify":
			if err := e.doNotify(ctx, a, n, fact); err != nil {
				return err.Error()
			}
		case "run":
			if err := e.doRun(ctx, a, n, fact); err != nil {
				return err.Error()
			}
		}
	}
	return ""
}

func (e *Engine) doNotify(ctx context.Context, a Automation, n Node, fact Fact) error {
	memberID := str(n.Config["member_id"])
	body := str(n.Config["message"])
	if body == "" {
		body = "自动任务「" + a.Title + "」已触发"
	}
	if memberID == "" {
		return fmt.Errorf("skip:通知缺少成员")
	}
	_, err := e.DB.Exec(ctx, `INSERT INTO inbox_item(workspace_id,recipient_type,recipient_id,type,severity,issue_id,title,body,actor_type,actor_id,details)
		SELECT $1,'member',$2::uuid,'issue_assigned','info',NULLIF($3,'')::uuid,$4,$5,'member',$2::uuid,$6::jsonb
		WHERE EXISTS(SELECT 1 FROM member m WHERE m.workspace_id=$1 AND m.user_id=$2::uuid)`,
		a.WorkspaceID, memberID, nullif(fact.IssueID), "自动任务 · "+a.Title, body,
		mustJSON(map[string]any{"relay_automation_id": a.ID, "fact_type": fact.Type, "room_id": fact.RoomID}))
	return err
}

func (e *Engine) doRun(ctx context.Context, a Automation, n Node, fact Fact) error {
	prompt := strings.TrimSpace(str(n.Config["prompt"]))
	if prompt == "" {
		return fmt.Errorf("skip:执行缺少提示词")
	}
	agentID := str(n.Config["agent_id"])
	if str(n.Config["subject_type"]) == "squad_leader" || agentID == "" {
		err := e.DB.QueryRow(ctx, `SELECT leader_id::text FROM squad WHERE id=$1 AND workspace_id=$2 AND archived_at IS NULL`, a.SquadID, a.WorkspaceID).Scan(&agentID)
		if err != nil || agentID == "" {
			return fmt.Errorf("skip:无法解析小队队长")
		}
	}
	content := prompt
	if fact.Payload != nil {
		if c := str(fact.Payload["content"]); c != "" {
			content = prompt + "\n\n---\n触发内容：\n" + c
		}
	}
	if fact.Type == FactRoomMessage && fact.RoomID != "" {
		return e.enqueueRoomRun(ctx, a, fact, agentID, content)
	}
	if fact.IssueID != "" {
		return e.enqueueIssueRun(ctx, a, fact, agentID, content)
	}
	if fact.RoomID != "" {
		return e.enqueueRoomRun(ctx, a, fact, agentID, content)
	}
	return fmt.Errorf("skip:缺少可写回的群或任务")
}

func (e *Engine) enqueueRoomRun(ctx context.Context, a Automation, fact Fact, agentID, content string) error {
	// Always insert a new message carrying the prompt (prefixed so the outbox
	// trigger skips it — avoids self-trigger loops). Attaching a turn to the
	// user message would hide the configured prompt from the agent.
	var sender string
	_ = e.DB.QueryRow(ctx, `SELECT owner_id::text FROM collaboration_room WHERE id=$1`, fact.RoomID).Scan(&sender)
	if sender == "" {
		sender = a.CreatedBy
	}
	body := "【自动任务】" + a.Title + "\n\n" + content
	var newMsg string
	err := e.DB.QueryRow(ctx, `INSERT INTO collaboration_message(room_id,sender_id,request_id,content)
		VALUES($1::uuid,$2::uuid,gen_random_uuid(),$3) RETURNING id::text`, fact.RoomID, sender, body).Scan(&newMsg)
	if err != nil {
		return err
	}
	_, err = e.DB.Exec(ctx, `INSERT INTO room_agent_turn(message_id,agent_id) VALUES($1::uuid,$2::uuid) ON CONFLICT DO NOTHING`, newMsg, agentID)
	return err
}

func (e *Engine) enqueueIssueRun(ctx context.Context, a Automation, fact Fact, agentID, content string) error {
	// Post an agent-bound comment request via issue_run path: create a member
	// comment that mentions the agent is heavy; instead enqueue a task with
	// wakeup-like context when TaskService is unavailable from this package.
	var runtime string
	err := e.DB.QueryRow(ctx, `SELECT runtime_id::text FROM agent WHERE id=$1::uuid AND workspace_id=$2::uuid AND archived_at IS NULL AND runtime_id IS NOT NULL`, agentID, a.WorkspaceID).Scan(&runtime)
	if err != nil || runtime == "" {
		return fmt.Errorf("skip:智能体未绑定运行时")
	}
	origin := a.CreatedBy
	ctxJSON, _ := json.Marshal(map[string]any{
		"type":                "relay_automation",
		"relay_automation_id": a.ID,
		"issue_id":            fact.IssueID,
		"instruction":         content,
	})
	_, err = e.DB.Exec(ctx, `INSERT INTO agent_task_queue(agent_id,runtime_id,issue_id,initiator_user_id,originator_user_id,accountable_user_id,originator_source,context,status)
		VALUES($1::uuid,$2::uuid,$3::uuid,$4::uuid,$4::uuid,$4::uuid,'rule_owner',$5::jsonb,'queued')`,
		agentID, runtime, fact.IssueID, origin, ctxJSON)
	return err
}

func nullif(s string) any {
	if s == "" {
		return nil
	}
	return s
}

func mustJSON(v any) []byte {
	b, _ := json.Marshal(v)
	return b
}

// ManualTrigger runs matching as if a fact arrived (for try-run UI/CLI).
func (e *Engine) ManualTrigger(ctx context.Context, a Automation, fact Fact) (Run, error) {
	g, err := ParseGraph(a.GraphJSON)
	if err != nil {
		return Run{}, err
	}
	run, err := e.Store.CreateRun(ctx, a.ID, a.WorkspaceID, fact, "running", "")
	if err != nil {
		return Run{}, err
	}
	reason := e.execute(ctx, a, g, fact)
	status := "completed"
	if reason != "" {
		status = "failed"
		if strings.HasPrefix(reason, "skip:") {
			status = "skipped"
			reason = strings.TrimPrefix(reason, "skip:")
		}
	}
	_ = e.Store.FinishRun(ctx, run.ID, status, reason)
	run.Status = status
	run.SkipReason = reason
	return run, nil
}
