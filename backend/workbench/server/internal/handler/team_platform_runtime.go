package handler

import (
	"context"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/mobilework"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func (h *Handler) teamPlatformRuntime(ctx context.Context, ws pgtype.UUID) (pgtype.UUID, error) {
	var id pgtype.UUID
	err := h.DB.QueryRow(ctx, `SELECT id FROM team_platform_runtime WHERE workspace_id=$1`, ws).Scan(&id)
	return id, err
}

func (h *Handler) isTeamPlatformRuntime(ctx context.Context, rt db.AgentRuntime) bool {
	if rt.Provider != "mobilework" || rt.RuntimeMode != "cloud" || rt.OwnerID.Valid || rt.DaemonID.Valid {
		return false
	}
	id, err := h.teamPlatformRuntime(ctx, rt.WorkspaceID)
	return err == nil && id == rt.ID
}

func teamPlatformReady() bool {
	if mockWork() {
		return true
	}
	_, err := mobilework.HostedModel()
	return err == nil
}

// The hosted turn path requires a hosted model and the team binding. A
// personal desktop heartbeat does not establish either condition.
func (h *Handler) workspaceWorkReady(ctx context.Context, ws pgtype.UUID) bool {
	if !teamPlatformReady() {
		return false
	}
	var ready bool
	err := h.DB.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM team_platform_runtime p JOIN agent a ON a.id=p.work_agent_id AND a.workspace_id=p.workspace_id AND a.runtime_id=p.id JOIN work_activation v ON v.workspace_id=p.workspace_id AND v.runtime_id=p.id WHERE p.workspace_id=$1 AND a.archived_at IS NULL)`, ws).Scan(&ready)
	return err == nil && ready
}
