package handler

import "net/http"

// TeamSkillWrites protects the workspace catalog. The existing handlers
// still own the per-skill validation, conflict handling and persistence.
func (h *Handler) TeamSkillWrites(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet || r.Method == http.MethodHead {
			next.ServeHTTP(w, r)
			return
		}

		workspaceID := h.resolveWorkspaceID(r)
		member, ok := h.requireWorkspaceMember(w, r, workspaceID, "workspace not found")
		if !ok {
			return
		}
		workspace, err := h.Queries.GetWorkspace(r.Context(), member.WorkspaceID)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to load skill workspace")
			return
		}
		if workspace.Kind != "personal" {
			actorType, _ := h.resolveActor(r, uuidToString(member.UserID), workspaceID)
			if actorType != "member" || !roleAllowed(member.Role, "owner", "admin") {
				writeError(w, http.StatusForbidden, "仅团队所有者或管理员可以维护团队技能")
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}
