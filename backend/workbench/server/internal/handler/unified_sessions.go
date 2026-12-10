package handler

import (
	"encoding/json"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
)

// A read-only directory spanning human rooms, private agent chats and personal
// Work conversations. The same membership/owner scope is used for list and get.
func (h *Handler) UnifiedSessions(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	kind := r.URL.Query().Get("kind")
	if kind == "" {
		kind = "all"
	}
	if kind != "all" && kind != "room" && kind != "agent-chat" && kind != "workbench" {
		writeError(w, 422, "无效的会话类型")
		return
	}
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if len([]rune(q)) > 200 {
		writeError(w, 422, "关键词过长")
		return
	}
	var raw json.RawMessage
	err := h.DB.QueryRow(r.Context(), `SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY s.updated_at DESC,s.id),'[]') FROM (
 SELECT r.id,r.title,'room' AS kind,r.created_at AS updated_at, r.owner_id, NULL::uuid AS agent_id`+visibleRoom+`
 UNION ALL SELECT c.id,c.title,'agent-chat',c.updated_at,c.creator_id,c.agent_id FROM chat_session c WHERE c.workspace_id=$1 AND c.creator_id=$2 AND c.status<>'archived' AND (c.explicitly_created_at IS NOT NULL OR EXISTS(SELECT 1 FROM chat_message cm WHERE cm.chat_session_id=c.id AND cm.message_kind<>'channel_command'))
 UNION ALL SELECT c.id,c.title,'workbench',c.created_at,c.owner_id,NULL::uuid FROM workbench_conversation c WHERE c.workspace_id=$1 AND c.owner_id=$2 AND c.archived_at IS NULL
 ) s WHERE ($3='all' OR s.kind=$3) AND ($4='' OR strpos(lower(s.title),lower($4))>0)`, m.WorkspaceID, m.UserID, kind, q).Scan(&raw)
	if err != nil {
		roomError(w, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	var sessions []map[string]any
	if err = json.Unmarshal(raw, &sessions); err != nil {
		roomError(w, err)
		return
	}
	visible := []map[string]any{}
	for _, s := range sessions {
		if s["kind"] == "agent-chat" {
			a, e := h.Queries.GetAgent(r.Context(), parseUUID(s["agent_id"].(string)))
			if e != nil || !h.canAccessPrivateAgent(r.Context(), a, "member", uuidToString(m.UserID), uuidToString(m.WorkspaceID)) {
				continue
			}
		}
		visible = append(visible, s)
	}
	writeJSON(w, 200, visible)
}
func (h *Handler) UnifiedSession(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	kind := r.URL.Query().Get("kind")
	if kind != "agent-chat" && kind != "workbench" {
		writeError(w, 422, "请用 room 接口查询群聊，或指定 agent-chat / workbench")
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "session")
	if !ok {
		return
	}
	if kind == "agent-chat" {
		if _, allowed := h.gatePublicChatSessionForUser(w, r, uuidToString(m.UserID), uuidToString(m.WorkspaceID), uuidToString(id)); !allowed {
			return
		}
	}
	input, err := h.scopedWorkInput(r.Context(), m, kind, id)
	if err != nil {
		roomError(w, err)
		return
	}
	var metadata json.RawMessage
	table := "workbench_conversation"
	ownerColumn := "owner_id"
	agentExpr := "NULL::uuid"
	if kind == "agent-chat" {
		table = "chat_session"
		ownerColumn = "creator_id"
		agentExpr = "c.agent_id"
	}
	err = h.DB.QueryRow(r.Context(), `SELECT jsonb_build_object('title',c.title,'created_at',c.created_at,'owner_id',u.id,
 'members',jsonb_build_array(jsonb_build_object('id',u.id,'name',u.name)),
 'agent',(SELECT jsonb_build_object('id',a.id,'name',a.name) FROM agent a WHERE a.id=`+agentExpr+`))
 FROM `+table+` c JOIN "user" u ON u.id=c.`+ownerColumn+` WHERE c.id=$1 AND c.workspace_id=$2 AND u.id=$3`, id, m.WorkspaceID, m.UserID).Scan(&metadata)
	if err != nil {
		roomError(w, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, 200, map[string]any{"id": uuidToString(id), "session_id": uuidToString(id), "kind": kind, "context": input, "owner_id": uuidToString(m.UserID), "metadata": metadata, "read_only": true})
}
