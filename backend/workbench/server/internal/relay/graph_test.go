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

func TestValidateGraphWait(t *testing.T) {
	g := Graph{
		Nodes: []Node{
			{ID: "t1", Type: "trigger", Config: map[string]any{"event": FactCommentCreated}},
			{ID: "r1", Type: "run", Config: map[string]any{"agent_id": "a", "prompt": "建 FIX"}},
			{ID: "w1", Type: "wait", Config: map[string]any{"event": FactIssueStatus, "status": "in_review", "title_prefix": "[FIX]", "link_parent": "true"}},
			{ID: "r2", Type: "run", Config: map[string]any{"agent_id": "a", "prompt": "初审"}},
		},
		Edges: []Edge{{From: "t1", To: "r1"}, {From: "r1", To: "w1"}, {From: "w1", To: "r2"}},
	}
	if err := ValidateGraph(g); err != nil {
		t.Fatal(err)
	}
	after := ActionNodesAfter(g, "w1")
	if len(after) != 1 || after[0].ID != "r2" {
		t.Fatalf("after wait = %#v", after)
	}
	if err := ValidateGraph(Graph{
		Nodes: []Node{
			{ID: "t1", Type: "trigger", Config: map[string]any{"event": FactCommentCreated}},
			{ID: "w1", Type: "wait", Config: map[string]any{}},
		},
		Edges: []Edge{{From: "t1", To: "w1"}},
	}); err == nil {
		t.Fatal("expected wait event required")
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
}
