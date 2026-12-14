package handler

import (
	"context"

	"github.com/jackc/pgx/v5/pgtype"
)

const teamDaemonDispatchUnavailable = "成员电脑尚未接入经过验证的系统级读取隔离，不能领取团队任务。请改用团队云端执行节点。"

// Daemon registration and runtime metadata prove connectivity, not that the
// executor isolates the machine owner's files. Until a trusted sandbox
// integration can authorize a team claim, only personal work may leave via
// daemon claim APIs. The server-owned team worker has a separate queue path.
func (h *Handler) daemonDispatchAllowed(ctx context.Context, workspace pgtype.UUID) bool {
	return !h.teamWorkWorkspace(ctx, workspace)
}
