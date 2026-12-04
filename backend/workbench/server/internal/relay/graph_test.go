package relay

import (
	"context"
	"encoding/json"
	"testing"
)

func TestValidateGraphRequiresPromptOnRun(t *testing.T) {
	raw := []byte(`{"nodes":[{"id":"t1","type":"trigger","config":{"event":"room.message_created"}},{"id":"a1","type":"run","config":{"agent_id":"x","prompt":""}}],"edges":[{"from":"t1","to":"a1"}]}`)
	g, err := ParseGraph(raw)
	if err != nil {
		t.Fatal(err)
	}
	if err := ValidateGraph(g); err == nil {
		t.Fatal("expected prompt validation error")
	}
}

func TestValidateGraphRejectsMemberRun(t *testing.T) {
	g := Graph{
		Nodes: []Node{
			{ID: "t1", Type: "trigger", Config: map[string]any{"event": FactRoomMessage}},
			{ID: "a1", Type: "run", Config: map[string]any{"subject_type": "member", "agent_id": "u1", "prompt": "hi"}},
		},
		Edges: []Edge{{From: "t1", To: "a1"}},
	}
	if err := ValidateGraph(g); err == nil {
		t.Fatal("expected member+run rejection")
	}
}

func TestMatchKeyword(t *testing.T) {
	n := Node{Type: "trigger", Config: map[string]any{"event": FactRoomMessage, "keyword": "询价"}}
	ok := MatchTrigger(n, Fact{Type: FactRoomMessage, Payload: map[string]any{"content": "客户询价一下"}})
	if !ok {
		t.Fatal("expected keyword match")
	}
	if MatchTrigger(n, Fact{Type: FactRoomMessage, Payload: map[string]any{"content": "你好"}}) {
		t.Fatal("expected keyword miss")
	}
}

func TestFlatCreateRoundTrip(t *testing.T) {
	g := Graph{
		Nodes: []Node{
			{ID: "t1", Type: "trigger", Config: map[string]any{"event": FactRoomMessage, "keyword": "询价"}},
			{ID: "a1", Type: "run", Config: map[string]any{"subject_type": "squad_leader", "prompt": "按报价模板回复"}},
		},
		Edges: []Edge{{From: "t1", To: "a1"}},
	}
	if err := ValidateGraph(g); err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(g)
	if err != nil {
		t.Fatal(err)
	}
	parsed, err := ParseGraph(raw)
	if err != nil {
		t.Fatal(err)
	}
	if len(ActionNodesInOrder(parsed)) != 1 {
		t.Fatalf("actions=%d", len(ActionNodesInOrder(parsed)))
	}
}

func TestSuccessorsFanOut(t *testing.T) {
	g := Graph{
		Nodes: []Node{
			{ID: "t1", Type: "trigger", Config: map[string]any{"event": FactCommentCreated}},
			{ID: "r1", Type: "run", Config: map[string]any{"agent_id": "a", "prompt": "建 FIX", "continue_when": "event", "wait_event": FactIssueStatus, "status": "in_review"}},
			{ID: "r2", Type: "run", Config: map[string]any{"agent_id": "a", "prompt": "初审"}},
			{ID: "n1", Type: "notify", Config: map[string]any{"member_id": "u1", "message": "hi"}},
		},
		Edges: []Edge{{From: "t1", To: "r1"}, {From: "r1", To: "r2"}, {From: "r1", To: "n1"}},
	}
	if err := ValidateGraph(g); err != nil {
		t.Fatal(err)
	}
	entry := EntryActions(g)
	if len(entry) != 1 || entry[0].ID != "r1" {
		t.Fatalf("entry=%#v", entry)
	}
	next := Successors(g, "r1", nil)
	if len(next) != 2 {
		t.Fatalf("fan-out want 2 got %#v", next)
	}
}

func TestMatchedEntryActionsByStatus(t *testing.T) {
	g := Graph{
		Nodes: []Node{
			{ID: "tc", Type: "trigger", Config: map[string]any{"event": FactCommentCreated, "actor_type": "member"}},
			{ID: "ti", Type: "trigger", Config: map[string]any{"event": FactIssueStatus, "status": "in_progress"}},
			{ID: "tr", Type: "trigger", Config: map[string]any{"event": FactIssueStatus, "status": "in_review"}},
			{ID: "create", Type: "run", Config: map[string]any{"agent_id": "a", "prompt": "建"}},
			{ID: "fix", Type: "run", Config: map[string]any{"agent_id": "a", "prompt": "修"}},
			{ID: "review", Type: "run", Config: map[string]any{"agent_id": "b", "prompt": "审"}},
		},
		Edges: []Edge{
			{From: "tc", To: "create"},
			{From: "ti", To: "fix"},
			{From: "tr", To: "review"},
		},
	}
	got := MatchedEntryActions(g, Fact{Type: FactIssueStatus, Payload: map[string]any{"status": "in_progress"}})
	if len(got) != 1 || got[0].ID != "fix" {
		t.Fatalf("in_progress entry=%#v", got)
	}
	got = MatchedEntryActions(g, Fact{Type: FactCommentCreated, ActorType: "agent"})
	if len(got) != 0 {
		t.Fatalf("agent comment should miss member-only trigger, got %#v", got)
	}
	got = MatchedEntryActions(g, Fact{Type: FactCommentCreated, ActorType: "member"})
	if len(got) != 1 || got[0].ID != "create" {
		t.Fatalf("member comment entry=%#v", got)
	}
}

func TestEdgeWhenStatus(t *testing.T) {
	g := Graph{
		Nodes: []Node{
			{ID: "a", Type: "run", Config: map[string]any{"agent_id": "x", "prompt": "x"}},
			{ID: "fix", Type: "run", Config: map[string]any{"agent_id": "x", "prompt": "fix"}},
			{ID: "done", Type: "notify", Config: map[string]any{"member_id": "u", "message": "ok"}},
		},
		Edges: []Edge{
			{From: "a", To: "fix", When: map[string]any{"status": "in_progress"}},
			{From: "a", To: "done", When: map[string]any{"status": "done"}},
		},
	}
	f := Fact{Type: FactIssueStatus, Payload: map[string]any{"status": "in_progress"}}
	got := Successors(g, "a", &f)
	if len(got) != 1 || got[0].ID != "fix" {
		t.Fatalf("when in_progress=%#v", got)
	}
}

func TestSelfLoopAllowsStatusHandoff(t *testing.T) {
	g := Graph{
		Nodes: []Node{
			{ID: "t", Type: "trigger", Config: map[string]any{"event": FactIssueStatus, "status": "in_review"}},
			{ID: "r", Type: "run", Config: map[string]any{"agent_id": "agent-1", "prompt": "审"}},
		},
	}
	if SelfLoop(g, Fact{Type: FactIssueStatus, ActorType: "agent", ActorID: "agent-1", Payload: map[string]any{"status": "in_review"}}) {
		t.Fatal("status handoff must not self-loop")
	}
	if !SelfLoop(g, Fact{Type: FactCommentCreated, ActorType: "agent", ActorID: "agent-1"}) {
		t.Fatal("agent comment should self-loop")
	}
}

func TestContinueMatch(t *testing.T) {
	taskDone := continueMatch(Node{Type: "run", Config: map[string]any{}}, "task-1")
	if str(taskDone["event"]) != FactTaskCompleted || str(taskDone["task_id"]) != "task-1" {
		t.Fatalf("task_done=%#v", taskDone)
	}
	if continueMatch(Node{Type: "run", Config: map[string]any{"continue_when": "immediate"}}, "task-1") != nil {
		t.Fatal("immediate should skip wait")
	}
	ev := continueMatch(Node{Type: "run", Config: map[string]any{
		"continue_when": "event",
		"wait_event":    FactIssueStatus,
		"status":        "in_review",
		"title_prefix":  "[FIX]",
		"link_parent":   "true",
	}}, "task-1")
	if str(ev["event"]) != FactIssueStatus || str(ev["status"]) != "in_review" {
		t.Fatalf("event=%#v", ev)
	}
}

func TestMatchWaitFilters(t *testing.T) {
	cfg := map[string]any{"event": FactIssueStatus, "status": "in_review"}
	bag := map[string]string{"issue_id": "parent-1"}
	ok := MatchWait(cfg, Fact{
		Type:    FactIssueStatus,
		IssueID: "child-1",
		Payload: map[string]any{"status": "in_review", "title": "[FIX] patch"},
	}, bag, nil, context.Background())
	if !ok {
		t.Fatal("expected status match")
	}
	if MatchWait(cfg, Fact{
		Type:    FactIssueStatus,
		IssueID: "child-1",
		Payload: map[string]any{"status": "todo"},
	}, bag, nil, context.Background()) {
		t.Fatal("expected status miss")
	}
	cfg2 := map[string]any{"event": FactIssueStatus, "title_prefix": "[FIX]"}
	if !MatchWait(cfg2, Fact{
		Type:    FactIssueStatus,
		IssueID: "child-1",
		Payload: map[string]any{"status": "done", "title": "[FIX] patch"},
	}, bag, nil, context.Background()) {
		t.Fatal("expected title_prefix match without db")
	}
	taskWait := map[string]any{"event": FactTaskCompleted, "task_id": "t1"}
	if !MatchWait(taskWait, Fact{
		Type:    FactTaskFailed,
		Payload: map[string]any{"task_id": "t1", "error": "boom"},
	}, bag, nil, context.Background()) {
		t.Fatal("expected task.failed to unblock task_done wait")
	}
}
