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
			"user_name", "actor_name",
		} {
			if v := str(fact.Payload[key]); v != "" {
				vars[key] = v
			}
		}
	}
	return &ContextBag{Vars: vars}
}

// enrichLabels replaces id-looking template vars with human names when possible.
func (c *ContextBag) enrichLabels(ctx context.Context, db DB, workspaceID string) {
	if c == nil || db == nil {
		return
	}
	resolveUser := func(id string) string {
		id = strings.TrimSpace(id)
		if id == "" || workspaceID == "" {
			return ""
		}
		var name string
		_ = db.QueryRow(ctx, `
			SELECT coalesce(nullif(nullif(me.real_name,''),u.name),u.email)
			FROM "user" u
			LEFT JOIN member me ON me.user_id=u.id AND me.workspace_id=$2::uuid
			WHERE u.id=$1::uuid`, id, workspaceID).Scan(&name)
		return strings.TrimSpace(name)
	}
	if name := resolveUser(c.Vars["user_id"]); name != "" {
		c.Vars["user_name"] = name
		c.Vars["user_id"] = name
	}
	if name := resolveUser(c.Vars["actor_id"]); name != "" {
		c.Vars["actor_name"] = name
		c.Vars["actor_id"] = name
	}
	if strings.TrimSpace(c.Vars["room_title"]) == "" && strings.TrimSpace(c.Vars["room_id"]) != "" {
		var title string
		_ = db.QueryRow(ctx, `SELECT coalesce(title,'') FROM collaboration_room WHERE id=$1::uuid`, c.Vars["room_id"]).Scan(&title)
		if title = strings.TrimSpace(title); title != "" {
			c.Vars["room_title"] = title
		}
	}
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

// renderPrompt expands templates into the instruction fed to the agent.
// It does NOT dump raw fact key=value / UUID debug blocks into the chat.
func (c *ContextBag) renderPrompt(prompt string, includeHistory bool) string {
	vars := map[string]string{}
	if c != nil {
		vars = c.Vars
	}
	body := strings.TrimSpace(renderTemplate(prompt, vars))
	var b strings.Builder
	b.WriteString(body)
	if includeHistory && c != nil && c.History != "" && !strings.Contains(prompt, "{{recent_messages}}") {
		b.WriteString("\n\n群内近期消息（供参考）：\n")
		b.WriteString(c.History)
	}
	if c != nil && len(c.PrevRuns) > 0 {
		b.WriteString("\n\n同一次自动任务中，前面已说明：\n")
		for i, p := range c.PrevRuns {
			b.WriteString(fmt.Sprintf("%d) %s\n", i+1, p))
		}
	}
	return b.String()
}
