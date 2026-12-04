package relay

import (
	"context"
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
	// actor_type: "member" | "agent" — human-only comment gates use member.
	if want := str(n.Config["actor_type"]); want != "" && want != fact.ActorType {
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

// MatchWait reports whether an open wait should resume on this fact.
// bag is the paused run's template vars (must retain original issue_id for link_parent).
func MatchWait(cfg map[string]any, fact Fact, bag map[string]string, db DB, ctx context.Context) bool {
	if cfg == nil {
		return false
	}
	event := str(cfg["event"])
	if event == "" {
		return false
	}
	// task_done waits accept completed or failed so a dead agent turn cannot
	// leave the automation paused forever.
	if tid := strings.TrimSpace(str(cfg["task_id"])); tid != "" {
		if fact.Type != FactTaskCompleted && fact.Type != FactTaskFailed {
			return false
		}
		if event != FactTaskCompleted && event != FactTaskFailed && event != "task.finished" {
			return false
		}
		got := ""
		if fact.Payload != nil {
			got = str(fact.Payload["task_id"])
		}
		if got != tid {
			return false
		}
	} else if event != fact.Type {
		return false
	}
	if room := str(cfg["room_id"]); room != "" && room != fact.RoomID {
		return false
	}
	if status := str(cfg["status"]); status != "" {
		got := ""
		if fact.Payload != nil {
			got = str(fact.Payload["status"])
		}
		if got != status {
			return false
		}
	}
	if truthy(cfg["same_issue"]) {
		parent := ""
		if bag != nil {
			parent = bag["issue_id"]
			if parent == "" {
				parent = bag["parent_issue_id"]
			}
		}
		if parent == "" || fact.IssueID == "" || fact.IssueID != parent {
			return false
		}
	}
	titlePrefix := strings.TrimSpace(str(cfg["title_prefix"]))
	linkParent := truthy(cfg["link_parent"])
	if titlePrefix != "" || linkParent {
		title, desc := issueText(ctx, db, fact)
		if titlePrefix != "" && !strings.Contains(title, titlePrefix) {
			return false
		}
		if linkParent {
			parent := ""
			if bag != nil {
				parent = bag["issue_id"]
				if p := bag["parent_issue_id"]; p != "" {
					parent = p
				}
			}
			if parent == "" {
				return false
			}
			hay := title + "\n" + desc
			if !strings.Contains(hay, parent) {
				return false
			}
		}
	}
	if kw := strings.TrimSpace(str(cfg["keyword"])); kw != "" {
		body := ""
		if fact.Payload != nil {
			body = str(fact.Payload["content"])
			if body == "" {
				body = str(fact.Payload["body"])
			}
			if body == "" {
				body = str(fact.Payload["title"])
			}
		}
		if !strings.Contains(strings.ToLower(body), strings.ToLower(kw)) {
			return false
		}
	}
	return true
}

func truthy(v any) bool {
	s := strings.ToLower(strings.TrimSpace(str(v)))
	return s == "true" || s == "1" || s == "yes"
}

func issueText(ctx context.Context, db DB, fact Fact) (title, desc string) {
	if fact.Payload != nil {
		title = str(fact.Payload["title"])
	}
	if fact.IssueID == "" || db == nil {
		return title, desc
	}
	var t, d string
	err := db.QueryRow(ctx, `SELECT coalesce(title,''), coalesce(description,'') FROM issue WHERE id=$1::uuid`, fact.IssueID).Scan(&t, &d)
	if err != nil {
		return title, desc
	}
	if t != "" {
		title = t
	}
	return title, d
}

// SelfLoop blocks speech-like facts from the run agent (anti self-trigger).
// Status / assignee / task lifecycle facts are handoff signals and must pass —
// otherwise status-machine automations can never advance after an agent acts.
func SelfLoop(g Graph, fact Fact) bool {
	if fact.ActorType != "agent" || fact.ActorID == "" {
		return false
	}
	switch fact.Type {
	case FactIssueStatus, FactIssueAssignee, FactIssueCreated, FactTaskCompleted, FactTaskFailed:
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
