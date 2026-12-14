package handler

import (
	"net/http"

	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func (h *Handler) requireAgentConfigurationView(w http.ResponseWriter, r *http.Request, agent db.Agent) (actorType string, allowed bool) {
	workspaceID := uuidToString(agent.WorkspaceID)
	actorType, actorID := h.resolveActor(r, requestUserID(r), workspaceID)
	if (actorType == "member" && agent.PermissionMode == "private" && agent.OwnerID.Valid && uuidToString(agent.OwnerID) != actorID) ||
		!h.canAccessPrivateAgent(r.Context(), agent, actorType, actorID, workspaceID) {
		writeError(w, http.StatusForbidden, "you do not have access to this agent")
		return actorType, false
	}
	w.Header().Set("Cache-Control", "private, no-store")
	return actorType, true
}

// A team member can identify a private agent in a shared issue's history.
// This view only returns identities with a reference in the team's issue data.
func (h *Handler) listPrivateIssueAgentIdentities(w http.ResponseWriter, r *http.Request, workspaceID, userID pgtype.UUID) {
	rows, err := h.DB.Query(r.Context(), `
		SELECT a.id, a.name, a.avatar_url, a.owner_id
		FROM agent a
		WHERE a.workspace_id=$1 AND a.permission_mode='private' AND a.owner_id<>$2
		  AND coalesce(a.system_key,'')<>'mobilework'
		  AND (
			EXISTS (SELECT 1 FROM issue i WHERE i.workspace_id=$1 AND i.assignee_type='agent' AND i.assignee_id=a.id)
			OR EXISTS (
				SELECT 1 FROM agent_task_queue q JOIN issue i ON i.id=q.issue_id
				WHERE i.workspace_id=$1 AND q.agent_id=a.id
			)
			OR EXISTS (
				SELECT 1 FROM comment c JOIN issue i ON i.id=c.issue_id
				WHERE i.workspace_id=$1 AND c.author_type='agent' AND c.author_id=a.id
			)
		  )
		ORDER BY a.id`, workspaceID, userID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "无法读取任务中的智能体身份")
		return
	}
	defer rows.Close()
	type identity struct {
		ID        string  `json:"id"`
		Name      string  `json:"name"`
		AvatarURL *string `json:"avatar_url"`
		OwnerID   string  `json:"owner_id"`
	}
	result := []identity{}
	for rows.Next() {
		var id, owner pgtype.UUID
		var name string
		var avatar pgtype.Text
		if err = rows.Scan(&id, &name, &avatar, &owner); err != nil {
			break
		}
		result = append(result, identity{ID: uuidToString(id), Name: name, AvatarURL: textToPtr(avatar), OwnerID: uuidToString(owner)})
	}
	if err != nil || rows.Err() != nil {
		writeError(w, http.StatusInternalServerError, "无法读取任务中的智能体身份")
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func privateAgentDirectoryEntry(a db.Agent) AgentResponse {
	return AgentResponse{
		ID: uuidToString(a.ID), WorkspaceID: uuidToString(a.WorkspaceID),
		Name: a.Name, AvatarURL: textToPtr(a.AvatarUrl), OwnerID: uuidToPtr(a.OwnerID),
		Description: "私有智能体 · 仅创建者可调用",
		Visibility:  "private", PermissionMode: "private", Status: "offline",
		McpConfigRedacted: true, InvocationTargets: []AgentInvocationTargetDTO{},
		ConversationStarters: []AgentConversationStarter{}, CustomArgs: []string{},
		Skills: []AgentSkillSummary{}, DisabledRuntimeSkills: []DisabledRuntimeSkill{},
		CreatedAt: timestampToString(a.CreatedAt), UpdatedAt: timestampToString(a.UpdatedAt),
	}
}
