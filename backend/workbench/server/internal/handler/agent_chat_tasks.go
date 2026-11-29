package handler

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/service"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func (h *Handler) AgentChatTasks(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "chat")
	if !ok {
		return
	}
	if _, ok = h.gatePublicChatSessionForUser(w, r, uuidToString(m.UserID), uuidToString(m.WorkspaceID), uuidToString(id)); !ok {
		return
	}
	var out json.RawMessage
	err := h.DB.QueryRow(r.Context(), `SELECT coalesce((SELECT jsonb_agg(jsonb_build_object('id',i.id,'title',i.title) ORDER BY i.created_at DESC,i.id)
		FROM agent_chat_task t JOIN issue i ON i.id=t.issue_id AND i.workspace_id=s.workspace_id WHERE t.session_id=s.id),'[]'::jsonb)
		FROM chat_session s WHERE s.workspace_id=$1 AND s.creator_id=$2 AND s.id=$3`, m.WorkspaceID, m.UserID, id).Scan(&out)
	if err != nil {
		roomError(w, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, 200, out)
}

func (h *Handler) TaskFromAgentChat(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "chat")
	if !ok {
		return
	}
	if _, ok = h.gatePublicChatSessionForUser(w, r, uuidToString(m.UserID), uuidToString(m.WorkspaceID), uuidToString(id)); !ok {
		return
	}
	var body struct {
		Title, Description string
		RequestID          string `json:"request_id"`
	}
	if !decodePlan(w, r, &body) {
		return
	}
	key, ok := parseUUIDOrBadRequest(w, body.RequestID, "request_id")
	if !ok {
		return
	}
	body.Title = strings.TrimSpace(body.Title)
	if body.Title == "" || len([]rune(body.Title)) > 200 || len(body.Description) > 64000 {
		writeError(w, 422, "请填写有效的任务标题与描述")
		return
	}
	ctx := r.Context()
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		roomError(w, err)
		return
	}
	defer tx.Rollback(ctx)
	var project pgtype.UUID
	err = tx.QueryRow(ctx, `SELECT s.project_id FROM chat_session s JOIN member m ON m.workspace_id=s.workspace_id AND m.user_id=s.creator_id
		WHERE s.workspace_id=$1 AND s.creator_id=$2 AND s.id=$3 FOR UPDATE OF s FOR SHARE OF m`, m.WorkspaceID, m.UserID, id).Scan(&project)
	if err != nil {
		roomError(w, err)
		return
	}
	var issue string
	var same bool
	err = tx.QueryRow(ctx, `SELECT issue_id,title=$3 AND description=$4 FROM agent_chat_task WHERE session_id=$1 AND request_id=$2`, id, key, body.Title, body.Description).Scan(&issue, &same)
	if err == nil {
		if !same {
			writeError(w, 409, "同一请求不能更改任务内容")
			return
		}
		writeJSON(w, 200, map[string]string{"id": issue})
		return
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		roomError(w, err)
		return
	}
	// Only the explicitly submitted title and description become team data.
	result, err := h.IssueService.CreateInTransaction(ctx, tx, service.IssueCreateParams{WorkspaceID: m.WorkspaceID, ProjectID: project, CreatorType: "member", CreatorID: m.UserID, Title: body.Title, Description: pgtype.Text{String: body.Description, Valid: true}, Status: "backlog", Priority: "none", AllowDuplicate: true})
	if err != nil {
		roomError(w, err)
		return
	}
	_, err = tx.Exec(ctx, `INSERT INTO agent_chat_task(issue_id,session_id,request_id,title,description) VALUES($1,$2,$3,$4,$5)`, result.Issue.ID, id, key, body.Title, body.Description)
	if err == nil {
		err = tx.Commit(ctx)
	}
	if err != nil {
		roomError(w, err)
		return
	}
	writeJSON(w, 201, map[string]string{"id": uuidToString(result.Issue.ID)})
}

func (h *Handler) canReadAgentChatSource(r *http.Request, m db.Member, id pgtype.UUID) bool {
	ctx := r.Context()
	chat, err := h.Queries.GetPublicChatSessionInWorkspace(ctx, db.GetPublicChatSessionInWorkspaceParams{ID: id, WorkspaceID: m.WorkspaceID})
	if err != nil || chat.CreatorID != m.UserID {
		return false
	}
	agent, err := h.Queries.GetAgent(ctx, chat.AgentID)
	if err != nil {
		return false
	}
	ws := uuidToString(m.WorkspaceID)
	actorType, actorID := h.resolveActor(r, uuidToString(m.UserID), ws)
	return h.canAccessPrivateAgent(ctx, agent, actorType, actorID, ws)
}
