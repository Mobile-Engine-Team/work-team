package handler

import (
	"context"

	"github.com/multica-ai/multica/server/internal/remoteassistant"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

const teamDaemonDispatchUnavailable = "执行器当前离线，请确认机器守护进程已启动。"

func (h *Handler) daemonDispatchAllowed(ctx context.Context, runtime db.AgentRuntime) bool {
	if node, ok := remoteWorkerFrom(ctx); ok {
		return runtime.Provider == remoteassistant.Provider && !runtime.OwnerID.Valid &&
			node.workspace == runtime.WorkspaceID && node.runtime == runtime.ID
	}
	// Online local/daemon runtimes automatically discovered by the runner are
	// allowed to claim tasks assigned to them within their workspace scope.
	return runtime.Status == "online"
}
