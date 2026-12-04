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
			e.ProcessSchedules(ctx)
			e.ProcessDue(ctx)
		}
	}
}

// ProcessSchedules claims due schedule rows and fires scoped facts.
func (e *Engine) ProcessSchedules(ctx context.Context) int {
	due, err := e.Store.ClaimDueSchedules(ctx, 20)
	if err != nil || len(due) == 0 {
		return 0
	}
	n := 0
	now := time.Now().UTC()
	for _, d := range due {
		a, err := e.Store.GetByID(ctx, d.AutomationID)
		if err != nil || !a.Enabled {
			continue
		}
		g, err := ParseGraph(a.GraphJSON)
		if err != nil {
			continue
		}
		var node Node
		for _, t := range TriggerNodes(g) {
			if t.ID == d.NodeID {
				node = t
				break
			}
		}
		if node.ID == "" || !IsScheduleEvent(str(node.Config["event"])) {
			continue
		}
		fact := Fact{
			Type:        str(node.Config["event"]),
			WorkspaceID: a.WorkspaceID,
			RoomID:      str(node.Config["room_id"]),
			IssueID:     str(node.Config["issue_id"]),
			ActorType:   "system",
			Payload: map[string]any{
				"automation_id": a.ID,
				"node_id":       node.ID,
				"fired_at":      now.Format(time.RFC3339),
			},
		}
		e.dispatchOne(ctx, a, g, fact)
		var nextPtr *time.Time
		if str(node.Config["event"]) == FactScheduleAt {
			// one-shot consumed
		} else {
			next, err := NextFire(node.Config, now)
			if err == nil && !next.IsZero() {
				nextPtr = &next
			}
		}
		_ = e.Store.SetScheduleNext(ctx, a.ID, node.ID, nextPtr, now)
		n++
	}
	return n
}

func (e *Engine) dispatch(ctx context.Context, fact Fact) {
	e.resumeWaits(ctx, fact)
	autos, err := e.Store.ListEnabled(ctx, fact.WorkspaceID)
	if err != nil {
		slog.Warn("relay list enabled", "error", err)
		return
	}
	var onlyID string
	if fact.Payload != nil {
		onlyID = str(fact.Payload["automation_id"])
	}
	for _, a := range autos {
		if onlyID != "" && a.ID != onlyID {
			continue
		}
		g, err := ParseGraph(a.GraphJSON)
		if err != nil {
			continue
		}
		e.dispatchOne(ctx, a, g, fact)
	}
}

func (e *Engine) resumeWaits(ctx context.Context, fact Fact) {
	waits, err := e.Store.ListOpenWaits(ctx, fact.WorkspaceID)
	if err != nil || len(waits) == 0 {
		return
	}
	for _, w := range waits {
		if !MatchWait(w.Match, fact, w.Bag, e.DB, ctx) {
			continue
		}
		ok, err := e.Store.TryConsumeWait(ctx, w.ID)
		if err != nil || !ok {
			continue
		}
		a, err := e.Store.GetByID(ctx, w.AutomationID)
		if err != nil || !a.Enabled {
			continue
		}
		g, err := ParseGraph(a.GraphJSON)
		if err != nil {
			continue
		}
		if err := e.Store.ResumeRun(ctx, w.RunID); err != nil {
			continue
		}
		bag := &ContextBag{
			Vars:     map[string]string{},
			PrevRuns: append([]string(nil), w.PrevRuns...),
			History:  w.History,
		}
		for k, v := range w.Bag {
			bag.Vars[k] = v
		}
		if bag.Vars["parent_issue_id"] == "" && bag.Vars["issue_id"] != "" {
			bag.Vars["parent_issue_id"] = bag.Vars["issue_id"]
		}
		mergeFactIntoBag(bag, fact)
		bag.enrichLabels(ctx, e.DB, a.WorkspaceID)
		if fact.Type == FactTaskFailed {
			errMsg := ""
			if fact.Payload != nil {
				errMsg = str(fact.Payload["error"])
			}
			if errMsg == "" {
				errMsg = "上游执行失败"
			}
			_ = e.Store.FinishRun(ctx, w.RunID, "failed", errMsg)
			continue
		}
		reason := e.executeFrom(ctx, a, g, fact, w.RunID, w.NodeID, bag)
		e.finishAfterExecute(ctx, w.RunID, reason)
	}
}

func mergeFactIntoBag(bag *ContextBag, fact Fact) {
	if bag == nil {
		return
	}
	if bag.Vars == nil {
		bag.Vars = map[string]string{}
	}
	bag.Vars["fact_type"] = fact.Type
	if fact.RoomID != "" {
		bag.Vars["room_id"] = fact.RoomID
	}
	if fact.IssueID != "" {
		bag.Vars["issue_id"] = fact.IssueID
	}
	if fact.ActorType != "" {
		bag.Vars["actor_type"] = fact.ActorType
	}
	if fact.ActorID != "" {
		bag.Vars["actor_id"] = fact.ActorID
	}
	if fact.Payload == nil {
		return
	}
	for _, key := range []string{
		"content", "body", "message_id", "comment_id", "task_id", "status",
		"previous_status", "title", "member_id", "user_id", "room_title",
		"assignee_type", "assignee_id", "project_id", "priority", "error",
		"user_name", "actor_name",
	} {
		if v := str(fact.Payload[key]); v != "" {
			bag.Vars[key] = v
		}
	}
}

func (e *Engine) dispatchOne(ctx context.Context, a Automation, g Graph, fact Fact) {
	entries := MatchedEntryActions(g, fact)
	if len(entries) == 0 {
		return
	}
	if SelfLoop(g, fact) {
		_, _ = e.Store.CreateRun(ctx, a.ID, a.WorkspaceID, fact, "skipped", "防自激：执行方自身触发")
		return
	}
	run, err := e.Store.CreateRun(ctx, a.ID, a.WorkspaceID, fact, "running", "")
	if err != nil {
		return
	}
	reason := e.executeFrom(ctx, a, g, fact, run.ID, "", nil)
	e.finishAfterExecute(ctx, run.ID, reason)
}

func (e *Engine) finishAfterExecute(ctx context.Context, runID, reason string) {
	if strings.HasPrefix(reason, "waiting:") {
		_ = e.Store.PauseRun(ctx, runID)
		return
	}
	if open, err := e.Store.CountOpenWaits(ctx, runID); err == nil && open > 0 {
		_ = e.Store.PauseRun(ctx, runID)
		return
	}
	status := "completed"
	if reason != "" {
		status = "failed"
		if strings.HasPrefix(reason, "skip:") {
			status = "skipped"
			reason = strings.TrimPrefix(reason, "skip:")
		}
	}
	_ = e.Store.FinishRun(ctx, runID, status, reason)
}

func (e *Engine) execute(ctx context.Context, a Automation, g Graph, fact Fact) string {
	return e.executeFrom(ctx, a, g, fact, "", "", nil)
}

// executeFrom runs the workflow frontier: afterNodeID=="" starts from matched
// trigger successors; otherwise continues from that node's outgoing edges
// (fan-out = parallel; edge when.status filters branches).
func (e *Engine) executeFrom(ctx context.Context, a Automation, g Graph, fact Fact, runID, afterNodeID string, seed *ContextBag) string {
	bag := seed
	if bag == nil {
		bag = buildContextBag(fact)
		bag.enrichLabels(ctx, e.DB, a.WorkspaceID)
	}
	var frontier []Node
	if afterNodeID == "" {
		frontier = MatchedEntryActions(g, fact)
	} else {
		f := fact
		frontier = Successors(g, afterNodeID, &f)
	}
	return e.executeFrontier(ctx, a, g, fact, runID, frontier, bag)
}

func (e *Engine) executeFrontier(ctx context.Context, a Automation, g Graph, fact Fact, runID string, frontier []Node, bag *ContextBag) string {
	if len(frontier) == 0 {
		return ""
	}
	needHistory := fact.RoomID != "" && (bag == nil || bag.History == "")
	for _, n := range frontier {
		if n.Type == "run" && str(n.Config["include_history"]) != "false" {
			needHistory = true
		}
	}
	if needHistory && fact.RoomID != "" {
		bag.ensureHistory(ctx, e.DB, fact.RoomID, 40)
	}

	waiting := false
	var waitIDs []string
	for _, n := range frontier {
		switch n.Type {
		case "notify":
			if err := e.doNotify(ctx, a, n, fact, bag); err != nil {
				return err.Error()
			}
			// Notify is sync — immediately walk its successors (still same bag).
			f := fact
			if reason := e.executeFrontier(ctx, a, g, fact, runID, Successors(g, n.ID, &f), bag); reason != "" {
				if strings.HasPrefix(reason, "waiting:") {
					waiting = true
					waitIDs = append(waitIDs, strings.TrimPrefix(reason, "waiting:"))
					continue
				}
				return reason
			}
		case "run":
			taskID, err := e.doRun(ctx, a, n, fact, bag)
			if err != nil {
				return err.Error()
			}
			f := fact
			next := Successors(g, n.ID, &f)
			match := continueMatch(n, taskID)
			// Conditional-only outgoing edges: still pause when continue_when asks
			// for an event, even if current fact doesn't satisfy edge when yet.
			hasOut := false
			for _, e := range g.Edges {
				if e.From == n.ID {
					hasOut = true
					break
				}
			}
			if !hasOut {
				match = nil // leaf — no edge to gate
			}
			if match == nil {
				if reason := e.executeFrontier(ctx, a, g, fact, runID, next, bag); reason != "" {
					if strings.HasPrefix(reason, "waiting:") {
						waiting = true
						waitIDs = append(waitIDs, strings.TrimPrefix(reason, "waiting:"))
						continue
					}
					return reason
				}
				continue
			}
			if runID == "" {
				return "run continue requires run id"
			}
			if err := e.Store.CreateWait(ctx, a.ID, a.WorkspaceID, runID, n.ID, match, bag); err != nil {
				return err.Error()
			}
			waiting = true
			waitIDs = append(waitIDs, n.ID)
		case "wait": // legacy graphs only — prefer continue_when on run
			if runID == "" {
				return "wait node requires run id"
			}
			match := n.Config
			if match == nil {
				match = map[string]any{}
			}
			if err := e.Store.CreateWait(ctx, a.ID, a.WorkspaceID, runID, n.ID, match, bag); err != nil {
				return err.Error()
			}
			waiting = true
			waitIDs = append(waitIDs, n.ID)
		}
	}
	if waiting {
		if len(waitIDs) == 1 {
			return "waiting:" + waitIDs[0]
		}
		return "waiting:" + strings.Join(waitIDs, ",")
	}
	return ""
}

// continueMatch decides how a run node gates its outgoing edges.
// Default: wait for this agent_task to complete. Optional wait_event waits on a
// domain fact instead (e.g. child issue → in_review). immediate skips waiting.
func continueMatch(n Node, taskID string) map[string]any {
	mode := strings.TrimSpace(str(n.Config["continue_when"]))
	waitEvent := strings.TrimSpace(str(n.Config["wait_event"]))
	if mode == "immediate" {
		return nil
	}
	if mode == "event" || waitEvent != "" {
		event := waitEvent
		if event == "" {
			event = FactIssueStatus
		}
		m := map[string]any{"event": event}
		for _, k := range []string{"status", "title_prefix", "link_parent", "same_issue", "keyword", "room_id"} {
			if v := str(n.Config[k]); v != "" {
				m[k] = v
			}
		}
		return m
	}
	// default / task_done
	if taskID == "" {
		return nil // room runs have no task row — continue immediately
	}
	return map[string]any{"event": FactTaskCompleted, "task_id": taskID}
}

func (e *Engine) doNotify(ctx context.Context, a Automation, n Node, fact Fact, bag *ContextBag) error {
	memberID := str(n.Config["member_id"])
	body := str(n.Config["message"])
	if body == "" {
		body = "自动任务「" + a.Title + "」已触发"
	}
	if bag != nil {
		body = renderTemplate(body, bag.Vars)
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

func (e *Engine) doRun(ctx context.Context, a Automation, n Node, fact Fact, bag *ContextBag) (string, error) {
	prompt := strings.TrimSpace(str(n.Config["prompt"]))
	if prompt == "" {
		return "", fmt.Errorf("skip:执行缺少提示词")
	}
	agentID := str(n.Config["agent_id"])
	if str(n.Config["subject_type"]) == "squad_leader" {
		if a.SquadID == "" {
			return "", fmt.Errorf("skip:全局自动任务请指定智能体，不能用小队队长")
		}
		err := e.DB.QueryRow(ctx, `SELECT leader_id::text FROM squad WHERE id=$1 AND workspace_id=$2 AND archived_at IS NULL`, a.SquadID, a.WorkspaceID).Scan(&agentID)
		if err != nil || agentID == "" {
			return "", fmt.Errorf("skip:无法解析小队队长")
		}
	} else if agentID == "" {
		return "", fmt.Errorf("skip:执行缺少智能体")
	}
	includeHistory := str(n.Config["include_history"]) != "false"
	if bag == nil {
		bag = buildContextBag(fact)
	}
	if includeHistory && fact.RoomID != "" {
		bag.ensureHistory(ctx, e.DB, fact.RoomID, 40)
	}
	content := bag.renderPrompt(prompt, includeHistory)
	// Remember the expanded instruction for later run nodes — not the raw {{vars}} template.
	bag.PrevRuns = append(bag.PrevRuns, renderTemplate(prompt, bag.Vars))
	if fact.Type == FactRoomMessage && fact.RoomID != "" {
		return "", e.enqueueRoomRun(ctx, a, fact, agentID, content)
	}
	if fact.IssueID != "" {
		return e.enqueueIssueRun(ctx, a, fact, agentID, content)
	}
	if fact.RoomID != "" {
		return "", e.enqueueRoomRun(ctx, a, fact, agentID, content)
	}
	return "", fmt.Errorf("skip:缺少可写回的群或任务")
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

func (e *Engine) enqueueIssueRun(ctx context.Context, a Automation, fact Fact, agentID, content string) (string, error) {
	var runtime string
	err := e.DB.QueryRow(ctx, `SELECT runtime_id::text FROM agent WHERE id=$1::uuid AND workspace_id=$2::uuid AND archived_at IS NULL AND runtime_id IS NOT NULL`, agentID, a.WorkspaceID).Scan(&runtime)
	if err != nil || runtime == "" {
		return "", fmt.Errorf("skip:智能体未绑定运行时")
	}
	origin := a.CreatedBy
	ctxJSON, _ := json.Marshal(map[string]any{
		"type":                "relay_automation",
		"relay_automation_id": a.ID,
		"issue_id":            fact.IssueID,
		"instruction":         content,
	})
	var taskID string
	err = e.DB.QueryRow(ctx, `INSERT INTO agent_task_queue(agent_id,runtime_id,issue_id,initiator_user_id,originator_user_id,accountable_user_id,originator_source,context,status)
		VALUES($1::uuid,$2::uuid,$3::uuid,$4::uuid,$4::uuid,$4::uuid,'rule_owner',$5::jsonb,'queued')
		RETURNING id::text`,
		agentID, runtime, fact.IssueID, origin, ctxJSON).Scan(&taskID)
	return taskID, err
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
	reason := e.executeFrom(ctx, a, g, fact, run.ID, "", nil)
	e.finishAfterExecute(ctx, run.ID, reason)
	status := "completed"
	if strings.HasPrefix(reason, "waiting:") {
		status = "waiting"
		reason = ""
	} else if reason != "" {
		status = "failed"
		if strings.HasPrefix(reason, "skip:") {
			status = "skipped"
			reason = strings.TrimPrefix(reason, "skip:")
		}
	}
	run.Status = status
	run.SkipReason = reason
	return run, nil
}
