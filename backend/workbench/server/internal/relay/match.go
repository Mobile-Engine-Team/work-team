package relay

import (
	"strings"
)

// MatchTrigger reports whether a trigger node accepts the fact.
func MatchTrigger(n Node, fact Fact) bool {
	if n.Type != "trigger" {
		return false
	}
	event := str(n.Config["event"])
	if event == "" || event != fact.Type {
		return false
	}
	// Schedule fires are scoped to one automation+node.
	if fact.Payload != nil {
		if aid := str(fact.Payload["automation_id"]); aid != "" {
			// Caller filters by automation; node_id must still match when set.
			if nid := str(fact.Payload["node_id"]); nid != "" && nid != n.ID {
				return false
			}
		}
	}
	if room := str(n.Config["room_id"]); room != "" && room != fact.RoomID {
		return false
	}
	if issue := str(n.Config["issue_id"]); issue != "" && issue != fact.IssueID {
		return false
	}
	if sender := str(n.Config["sender_id"]); sender != "" && sender != fact.ActorID {
		return false
	}
	if kw := strings.TrimSpace(str(n.Config["keyword"])); kw != "" {
		body := ""
		if fact.Payload != nil {
			body = str(fact.Payload["content"])
			if body == "" {
				body = str(fact.Payload["body"])
			}
		}
		if !strings.Contains(strings.ToLower(body), strings.ToLower(kw)) {
			return false
		}
	}
	if status := str(n.Config["status"]); status != "" {
		got := ""
		if fact.Payload != nil {
			got = str(fact.Payload["status"])
		}
		if got != status {
			return false
		}
	}
	if at := str(n.Config["assignee_type"]); at != "" {
		got := ""
		if fact.Payload != nil {
			got = str(fact.Payload["assignee_type"])
		}
		if got != at {
			return false
		}
	}
	return true
}

// SelfLoop blocks when the actor is the configured run agent (anti self-trigger).
func SelfLoop(g Graph, fact Fact) bool {
	if fact.ActorType != "agent" || fact.ActorID == "" {
		return false
	}
	for _, n := range ActionNodesInOrder(g) {
		if n.Type != "run" {
			continue
		}
		if str(n.Config["agent_id"]) == fact.ActorID {
			return true
		}
	}
	return false
}
