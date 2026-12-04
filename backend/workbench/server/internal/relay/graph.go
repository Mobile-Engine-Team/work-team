package relay

import (
	"encoding/json"
	"fmt"
	"strings"
)

// Graph is the canvas JSON stored on relay_automation.graph_json.
type Graph struct {
	Nodes []Node `json:"nodes"`
	Edges []Edge `json:"edges"`
}

type Node struct {
	ID     string         `json:"id"`
	Type   string         `json:"type"` // trigger | notify | run | wait(legacy)
	Config map[string]any `json:"config"`
}

type Edge struct {
	From string         `json:"from"`
	To   string         `json:"to"`
	When map[string]any `json:"when,omitempty"` // optional: {"status":"in_progress"}
}

// Fact is a business event fed into the matcher (side-channel only).
type Fact struct {
	Type        string         `json:"type"`
	WorkspaceID string         `json:"workspace_id"`
	ActorType   string         `json:"actor_type,omitempty"`
	ActorID     string         `json:"actor_id,omitempty"`
	RoomID      string         `json:"room_id,omitempty"`
	IssueID     string         `json:"issue_id,omitempty"`
	Payload     map[string]any `json:"payload,omitempty"`
}

const (
	FactRoomMessage      = "room.message_created"
	FactRoomMemberJoined = "room.member_joined"
	FactCommentCreated   = "comment.created"
	FactIssueCreated     = "issue.created"
	FactIssueStatus      = "issue.status_changed"
	FactIssueAssignee    = "issue.assignee_changed"
	FactTaskCompleted    = "task.completed"
	FactTaskFailed       = "task.failed"
	// Schedule facts are emitted by the relay worker (see schedule.go).
)

func ParseGraph(raw json.RawMessage) (Graph, error) {
	var g Graph
	if len(raw) == 0 {
		return g, nil
	}
	if err := json.Unmarshal(raw, &g); err != nil {
		return g, err
	}
	return g, nil
}

func ValidateGraph(g Graph) error {
	if len(g.Nodes) == 0 {
		return fmt.Errorf("画布至少需要一个触发节点")
	}
	var triggers, actions int
	for _, n := range g.Nodes {
		switch n.Type {
		case "trigger":
			triggers++
			event := strings.TrimSpace(str(n.Config["event"]))
			if event == "" {
				return fmt.Errorf("触发节点缺少 event")
			}
			if IsScheduleEvent(event) {
				if err := validateScheduleConfig(n.Config); err != nil {
					return err
				}
			}
		case "notify":
			actions++
			if strings.TrimSpace(str(n.Config["member_id"])) == "" && str(n.Config["subject"]) != "subscribers" {
				return fmt.Errorf("通知节点需要 member_id")
			}
		case "run":
			actions++
			if strings.TrimSpace(str(n.Config["prompt"])) == "" {
				return fmt.Errorf("执行节点必须填写提示词")
			}
			subj := str(n.Config["subject_type"])
			if subj == "member" {
				return fmt.Errorf("不能对人配置请求执行")
			}
			if strings.TrimSpace(str(n.Config["agent_id"])) == "" && subj != "squad_leader" {
				return fmt.Errorf("执行节点需要 agent_id 或 squad_leader")
			}
		case "wait":
			actions++
			if strings.TrimSpace(str(n.Config["event"])) == "" {
				return fmt.Errorf("等待节点缺少 event")
			}
			if IsScheduleEvent(str(n.Config["event"])) {
				return fmt.Errorf("等待节点不能使用定时事件")
			}
		default:
			return fmt.Errorf("不支持的节点类型: %s", n.Type)
		}
	}
	if triggers < 1 {
		return fmt.Errorf("至少需要一个触发源")
	}
	if actions < 1 {
		return fmt.Errorf("至少需要一个动作节点（通知或执行）")
	}
	return nil
}

func str(v any) string {
	switch t := v.(type) {
	case string:
		return t
	case fmt.Stringer:
		return t.String()
	default:
		return ""
	}
}

func TriggerNodes(g Graph) []Node {
	var out []Node
	for _, n := range g.Nodes {
		if n.Type == "trigger" {
			out = append(out, n)
		}
	}
	return out
}

func ActionNodesInOrder(g Graph) []Node {
	byID := map[string]Node{}
	for _, n := range g.Nodes {
		byID[n.ID] = n
	}
	outgoing := map[string][]string{}
	incoming := map[string]int{}
	for _, n := range g.Nodes {
		if n.Type != "trigger" {
			incoming[n.ID] = 0
		}
	}
	for _, e := range g.Edges {
		outgoing[e.From] = append(outgoing[e.From], e.To)
		if _, ok := incoming[e.To]; ok {
			incoming[e.To]++
		}
	}
	var order []Node
	seen := map[string]bool{}
	var walk func(string)
	walk = func(id string) {
		n, ok := byID[id]
		if !ok || seen[id] {
			return
		}
		seen[id] = true
		if n.Type != "trigger" {
			order = append(order, n)
		}
		for _, next := range outgoing[id] {
			walk(next)
		}
	}
	for _, t := range TriggerNodes(g) {
		for _, next := range outgoing[t.ID] {
			walk(next)
		}
	}
	if len(order) == 0 {
		for _, n := range g.Nodes {
			if n.Type != "trigger" {
				order = append(order, n)
			}
		}
	}
	return order
}

// ActionNodesAfter returns action nodes strictly after nodeID in graph order.
// Prefer Successors for workflow stepping; this remains for tests / linear helpers.
func ActionNodesAfter(g Graph, nodeID string) []Node {
	all := ActionNodesInOrder(g)
	if nodeID == "" {
		return all
	}
	for i, n := range all {
		if n.ID == nodeID {
			if i+1 >= len(all) {
				return nil
			}
			return all[i+1:]
		}
	}
	return nil
}

// Successors are direct outgoing action nodes (fan-out = parallel next steps).
// When fact is non-nil, edges with when.status only fire if the fact matches.
func Successors(g Graph, fromID string, fact *Fact) []Node {
	byID := map[string]Node{}
	for _, n := range g.Nodes {
		byID[n.ID] = n
	}
	var out []Node
	seen := map[string]bool{}
	for _, e := range g.Edges {
		if e.From != fromID {
			continue
		}
		if !edgeAllows(e, fact) {
			continue
		}
		n, ok := byID[e.To]
		if !ok || n.Type == "trigger" || seen[n.ID] {
			continue
		}
		seen[n.ID] = true
		out = append(out, n)
	}
	return out
}

func edgeAllows(e Edge, fact *Fact) bool {
	if len(e.When) == 0 {
		return true
	}
	if fact == nil {
		return false
	}
	if want := str(e.When["status"]); want != "" {
		got := ""
		if fact.Payload != nil {
			got = str(fact.Payload["status"])
		}
		if got != want {
			return false
		}
	}
	return true
}

// EntryActions are action nodes directly connected from any trigger (unfiltered).
func EntryActions(g Graph) []Node {
	return MatchedEntryActions(g, Fact{})
}

// MatchedEntryActions returns successors of triggers that match fact only.
// This is the generic multi-trigger model: comment / in_progress / in_review / done
// each enter their own branch instead of firing every entry at once.
func MatchedEntryActions(g Graph, fact Fact) []Node {
	var out []Node
	seen := map[string]bool{}
	f := fact
	for _, t := range TriggerNodes(g) {
		if fact.Type != "" && !MatchTrigger(t, fact) {
			continue
		}
		if fact.Type == "" {
			// no fact → all entries (legacy/test helper)
		}
		for _, n := range Successors(g, t.ID, &f) {
			if seen[n.ID] {
				continue
			}
			seen[n.ID] = true
			out = append(out, n)
		}
	}
	return out
}
