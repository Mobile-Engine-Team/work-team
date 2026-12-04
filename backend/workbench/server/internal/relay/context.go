package relay

import (
	"context"
	"fmt"
	"strings"
)

// ContextBag is shared across action nodes in one automation run.
type ContextBag struct {
	Vars     map[string]string
	History  string // recent room messages, if loaded
	PrevRuns []string
}

func buildContextBag(fact Fact) *ContextBag {
	vars := map[string]string{
		"fact_type":  fact.Type,
		"room_id":    fact.RoomID,
		"issue_id":   fact.IssueID,
		"actor_type": fact.ActorType,
		"actor_id":   fact.ActorID,
	}
	if fact.Payload != nil {
		for _, key := range []string{
			"content", "body", "message_id", "comment_id", "task_id", "status",
			"previous_status", "title", "member_id", "user_id", "room_title",
			"assignee_type", "assignee_id", "project_id", "priority", "error",
		} {
			if v := str(fact.Payload[key]); v != "" {
				vars[key] = v
			}
		}
	}
	return &ContextBag{Vars: vars}
}

func (c *ContextBag) ensureHistory(ctx context.Context, db DB, roomID string, limit int) {
	if c == nil || c.History != "" || roomID == "" || db == nil {
		return
	}
	if limit <= 0 {
		limit = 40
	}
	rows, err := db.Query(ctx, `
		SELECT coalesce(content,''), created_at::text
		FROM collaboration_message
		WHERE room_id=$1::uuid
		ORDER BY created_at DESC, id DESC
		LIMIT $2`, roomID, limit)
	if err != nil {
		return
	}
	defer rows.Close()
	var lines []string
	for rows.Next() {
		var content, at string
		if err := rows.Scan(&content, &at); err != nil {
			continue
		}
		if strings.HasPrefix(content, "【自动任务】") {
			continue
		}
		content = strings.TrimSpace(content)
		if content == "" {
			continue
		}
		if len(content) > 500 {
			content = content[:500] + "…"
		}
		lines = append(lines, fmt.Sprintf("- [%s] %s", at, content))
	}
	// chronological order
	for i, j := 0, len(lines)-1; i < j; i, j = i+1, j-1 {
		lines[i], lines[j] = lines[j], lines[i]
	}
	if len(lines) == 0 {
		c.History = "（暂无历史消息）"
		c.Vars["recent_messages"] = c.History
		return
	}
	c.History = strings.Join(lines, "\n")
	c.Vars["recent_messages"] = c.History
}

func renderTemplate(s string, vars map[string]string) string {
	if s == "" || len(vars) == 0 {
		return s
	}
	out := s
	for k, v := range vars {
		out = strings.ReplaceAll(out, "{{"+k+"}}", v)
	}
	return out
}

func (c *ContextBag) renderPrompt(prompt string, includeHistory bool) string {
	body := renderTemplate(prompt, c.Vars)
	var b strings.Builder
	b.WriteString(body)
	b.WriteString("\n\n---\n【触发上下文】\n")
	keys := []string{"fact_type", "room_id", "issue_id", "actor_type", "actor_id", "user_id", "member_id", "message_id", "title", "status", "room_title"}
	for _, k := range keys {
		if v := c.Vars[k]; v != "" {
			b.WriteString(k)
			b.WriteString("=")
			b.WriteString(v)
			b.WriteString("\n")
		}
	}
	if content := c.Vars["content"]; content != "" {
		b.WriteString("\n触发内容：\n")
		b.WriteString(content)
		b.WriteString("\n")
	}
	if includeHistory && c.History != "" {
		b.WriteString("\n群内近期消息（供总结/回复）：\n")
		b.WriteString(c.History)
		b.WriteString("\n")
	}
	if len(c.PrevRuns) > 0 {
		b.WriteString("\n前述请求执行说明（同一次自动任务内）：\n")
		for i, p := range c.PrevRuns {
			b.WriteString(fmt.Sprintf("%d) %s\n", i+1, p))
		}
	}
	return b.String()
}
