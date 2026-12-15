package handler

import (
	"context"

	"github.com/multica-ai/multica/server/internal/remoteassistant"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

const teamDaemonDispatchUnavailable = "成员电脑尚未接入经过验证的系统级读取隔离，不能领取团队任务。请改用团队云端执行节点。"

func (h *Handler) daemonDispatchAllowed(ctx context.Context, runtime db.AgentRuntime) bool {
	// Platform Work has its own queue consumer. A member's daemon registration
	// proves connectivity only. A managed node must authenticate as itself.
	node, ok := remoteWorkerFrom(ctx)
	return ok && runtime.Provider == remoteassistant.Provider && !runtime.OwnerID.Valid &&
		node.workspace == runtime.WorkspaceID && node.runtime == runtime.ID
}
