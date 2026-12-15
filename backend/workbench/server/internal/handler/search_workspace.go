package handler

import (
	"encoding/json"
	"github.com/go-chi/chi/v5"
	"net/http"
	"sort"
	"strings"
)

func (h *Handler) SearchWorkspace(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if q == "" || len([]rune(q)) > 200 {
		writeError(w, 422, "请输入有效搜索内容")
		return
	}
	var rows json.RawMessage
	err := h.DB.QueryRow(r.Context(), `SELECT coalesce(jsonb_agg(to_jsonb(results) ORDER BY title,id),'[]') FROM (
 SELECT * FROM (
 SELECT i.id,i.title,'issue' AS kind,i.id AS source_id FROM issue i JOIN workspace ws ON ws.id=i.workspace_id WHERE i.workspace_id=$1 AND strpos(lower(i.title||' '||ws.issue_prefix||'-'||i.number::text||' '||coalesce(i.description,'')),lower($3))>0
 UNION ALL SELECT p.id,p.title,'project',p.id FROM project p WHERE workspace_id=$1 AND strpos(lower(p.title||' '||coalesce(p.description,'')),lower($3))>0
 UNION ALL SELECT r.id,r.title,'room',r.id`+visibleRoom+` AND strpos(lower(r.title),lower($3))>0
 UNION ALL SELECT msg.id,left(msg.content,100),'room-message',msg.room_id FROM collaboration_message msg WHERE msg.room_id IN(SELECT r.id`+visibleRoom+`) AND strpos(lower(msg.content),lower($3))>0
 UNION ALL SELECT c.id,c.title,'work',c.id FROM workbench_conversation c WHERE c.workspace_id=$1 AND owner_id=$2 AND c.archived_at IS NULL AND strpos(lower(c.title),lower($3))>0
 UNION ALL SELECT msg.id,left(msg.prompt,100),'work',msg.conversation_id FROM workbench_message msg WHERE msg.workspace_id=$1 AND owner_id=$2 AND strpos(lower(msg.prompt),lower($3))>0
 UNION ALL SELECT u.id,coalesce(nullif(u.name,''),u.email),'member',u.id FROM member mem JOIN "user" u ON u.id=mem.user_id WHERE mem.workspace_id=$1 AND strpos(lower(u.name||' '||u.email),lower($3))>0
 UNION ALL SELECT s.id,s.name,'squad',s.id FROM squad s WHERE s.workspace_id=$1 AND s.archived_at IS NULL AND strpos(lower(s.name||' '||coalesce(s.description,'')),lower($3))>0
 UNION ALL SELECT c.id,c.title,'agent-chat',c.id FROM chat_session c WHERE c.workspace_id=$1 AND c.creator_id=$2 AND (c.explicitly_created_at IS NOT NULL OR EXISTS(SELECT 1 FROM chat_message public_message WHERE public_message.chat_session_id=c.id AND public_message.message_kind<>'channel_command')) AND strpos(lower(c.title),lower($3))>0
 UNION ALL SELECT cm.id,left(cm.content,100),'agent-chat-message',c.id FROM chat_session c JOIN chat_message cm ON cm.chat_session_id=c.id WHERE c.workspace_id=$1 AND c.creator_id=$2 AND cm.message_kind<>'channel_command' AND (NOT cm.channel_ingested OR cm.channel_media_pending_until IS NULL OR cm.channel_media_pending_until<now()) AND strpos(lower(cm.content),lower($3))>0
 ) visible ORDER BY title,id LIMIT 100) results`, m.WorkspaceID, m.UserID, q).Scan(&rows)
	if err != nil {
		roomError(w, err)
		return
	}
	var results []map[string]any
	if err = json.Unmarshal(rows, &results); err != nil {
		roomError(w, err)
		return
	}
	// Reuse agent visibility rules, including revoked private-agent access.
	visible := []map[string]any{}
	for _, item := range results {
		if strings.HasPrefix(item["kind"].(string), "agent-chat") {
			session, e := h.Queries.GetChatSession(r.Context(), parseUUID(item["source_id"].(string)))
			if e != nil {
				continue
			}
			a, e := h.Queries.GetAgent(r.Context(), session.AgentID)
			if e != nil || !h.canAccessPrivateAgent(r.Context(), a, "member", uuidToString(m.UserID), uuidToString(m.WorkspaceID)) {
				continue
			}
		}
		visible = append(visible, item)
	}
	agents, err := h.Queries.ListAgents(r.Context(), m.WorkspaceID)
	if err != nil {
		roomError(w, err)
		return
	}
	targets, ok := h.loadInvocationTargetsByAgent(r.Context(), agents)
	if !ok {
		writeError(w, 500, "无法查询智能体")
		return
	}
	for _, a := range agents {
		id := uuidToString(a.ID)
		if memberAllowedToViewAgent(a, targets[id], uuidToString(m.UserID), m.Role) && strings.Contains(strings.ToLower(a.Name+" "+a.Description), strings.ToLower(q)) {
			visible = append(visible, map[string]any{"id": id, "source_id": id, "kind": "agent", "title": a.Name})
		}
	}
	sort.Slice(visible, func(i, j int) bool { return visible[i]["title"].(string) < visible[j]["title"].(string) })
	if len(visible) > 100 {
		visible = visible[:100]
	}
	writeJSON(w, 200, visible)
}

// Return only messages in the selected room and its explicitly linked or project tasks.
func (h *Handler) SearchRoom(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "room")
	if !ok {
		return
	}
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if q == "" || len([]rune(q)) > 200 {
		writeError(w, 422, "请输入有效搜索内容")
		return
	}
	var results json.RawMessage
	err := h.DB.QueryRow(r.Context(), `WITH permitted AS (SELECT r.id,r.project_id,r.workspace_id`+visibleRoom+` AND r.id=$3),
    matches AS (
      SELECT msg.id,'message' AS kind,coalesce(nullif(msg.content,''),msg.filename) AS title,msg.created_at FROM permitted r
        JOIN collaboration_message msg ON msg.room_id=r.id
        WHERE strpos(lower(concat_ws(' ',msg.content,msg.filename)),lower($4))>0
      UNION ALL
      SELECT i.id,'issue',i.title,i.created_at FROM permitted r JOIN issue i ON i.workspace_id=r.workspace_id
        WHERE (i.project_id=r.project_id OR EXISTS (SELECT 1 FROM room_issue_link l WHERE l.room_id=r.id AND l.issue_id=i.id) OR EXISTS (
          SELECT 1 FROM collaboration_message msg WHERE msg.room_id=r.id AND (EXISTS(SELECT 1 FROM issue_message_source src WHERE src.message_id=msg.id AND src.issue_id=i.id)
          OR EXISTS(SELECT 1 FROM room_task_receipt receipt WHERE receipt.message_id=msg.id AND receipt.issue_id=i.id))))
          AND strpos(lower(i.title),lower($4))>0
    ) SELECT (SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.created_at DESC,t.id),'[]') FROM
      (SELECT * FROM matches ORDER BY created_at DESC,id LIMIT 100)t) FROM permitted`, m.WorkspaceID, m.UserID, id, q).Scan(&results)
	if err != nil {
		roomError(w, err)
		return
	}
	writeJSON(w, 200, results)
}
