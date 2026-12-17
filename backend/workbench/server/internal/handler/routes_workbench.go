package handler

import "github.com/go-chi/chi/v5"

// RegisterWorkbenchRoutes mounts all workbench-scoped routes grouped by the
// four server architecture domains: Gateway, Security, Orchestrator, and Collab.
func (h *Handler) RegisterWorkbenchRoutes(r chi.Router) {
	h.registerWorkbenchGatewayRoutes(r)
	h.registerWorkbenchSecurityRoutes(r)
	h.registerWorkbenchOrchestratorRoutes(r)
	h.registerWorkbenchCollabRoutes(r)
}

// 1. 统一接入与界面适配（Gateway & UI Aggregation）
func (h *Handler) registerWorkbenchGatewayRoutes(r chi.Router) {
	r.Get("/api/workbench/inbox-actions", h.ActionInbox)
	r.Put("/api/workbench/inbox-actions", h.ActionInbox)
}

// 2. 权限管控与安全中心（Security, Capability Probe & MCP Governance）
func (h *Handler) registerWorkbenchSecurityRoutes(r chi.Router) {
	r.Get("/api/workbench/proposals", h.WorkProposals)
	r.Post("/api/workbench/proposals", h.WorkProposals)
	r.Get("/api/workbench/activation", h.WorkActivation)
	r.Post("/api/workbench/activation", h.WorkActivation)
	r.Post("/api/workbench/models/{id}/check", h.CheckCatalogModel)
	r.Get("/api/workbench/team-mcp/{id}/access", h.TeamMcpAccess)
	r.Put("/api/workbench/team-mcp/{id}/access", h.TeamMcpAccess)
	r.Get("/api/workbench/team-mcp-confirmations/{id}", h.TeamMcpConfirmation)
	r.Post("/api/workbench/team-mcp-confirmations/{id}", h.TeamMcpConfirmation)
}

// 3. 智能体编排中枢（Orchestrator, Patrol & Context）
func (h *Handler) registerWorkbenchOrchestratorRoutes(r chi.Router) {
	r.Get("/api/workbench/work-patrol", h.WorkPatrolPolicy)
	r.Put("/api/workbench/work-patrol", h.WorkPatrolPolicy)
	r.Get("/api/workbench/work-patrol/{kind}/{id}", h.WorkPatrolMute)
	r.Put("/api/workbench/work-patrol/{kind}/{id}", h.WorkPatrolMute)
	r.Get("/api/workbench/work-patrol/{kind}/{id}/findings", h.WorkHelpFindings)
	r.Delete("/api/workbench/work-patrol/{kind}/{id}/findings/{source}", h.WorkHelpFindings)
	r.Get("/api/workbench/work-patrol/room/{id}/sync", h.WorkPatrolSyncFindings)
	r.Post("/api/workbench/work-patrol/room/{id}/sync/{suggestion}", h.WorkPatrolSyncFindings)
	r.Delete("/api/workbench/work-patrol/room/{id}/sync/{suggestion}", h.WorkPatrolSyncFindings)
}

// 4. 协作核心服务（Collab & Knowledge Base）
func (h *Handler) registerWorkbenchCollabRoutes(r chi.Router) {
	r.Get("/api/workbench/resource-knowledge", h.ResourceKnowledge)
	r.Put("/api/workbench/resource-knowledge", h.ResourceKnowledge)
}

// RegisterWorkbenchAuthRoutes mounts authenticated routes outside the workspace
// header middleware (including task_token runner callbacks and side-work/delivery).
func (h *Handler) RegisterWorkbenchAuthRoutes(r chi.Router) {
	// Security: task_token execution callbacks (MCP & cloud-proxied team models)
	r.Get("/api/workbench/run-team-mcp", h.RunTeamMcpBindings)
	r.Post("/api/workbench/run-team-mcp/approved", h.RunTeamMcpApproved)
	r.Get("/api/workbench/run-team-mcp/{id}/tools", h.RunTeamMcpTools)
	r.Post("/api/workbench/run-team-mcp/{id}/tools", h.RunTeamMcpTools)
	r.Post("/api/workbench/run-team-model/chat", h.RunTeamModelChat)

	// Orchestrator: background drafting, blueprint input & side-work history
	r.Post("/api/workbench/room-messages/{id}/task-background", h.DraftRoomTaskBackground)
	r.Get("/api/workbench/blueprint-run-input/{id}", h.BlueprintRunInput)
	r.Get("/api/workbench/side-work", h.SideWorkHistory)
	r.Delete("/api/workbench/side-work", h.SideWorkHistory)

	// Collab: delivery review & cancellation
	r.Get("/api/workbench/issue-delivery/{id}", h.IssueDeliveryReview)
	r.Post("/api/workbench/issue-delivery/{id}", h.IssueDeliveryReview)
	r.Get("/api/workbench/issue-cancellation/{id}", h.IssueCancellation)
	r.Post("/api/workbench/issue-cancellation/{id}", h.IssueCancellation)
	r.Get("/api/workbench/project-cancellations/{id}", h.ProjectCancellations)
}

// RegisterWorkbenchWorkspaceRoutes mounts routes under /api/workspaces/{id}.
func (h *Handler) RegisterWorkbenchWorkspaceRoutes(r chi.Router) {
	r.Get("/remote-assistants", h.ListRemoteAssistants)
	r.Post("/remote-assistants", h.CreateRemoteAssistant)
	r.Patch("/remote-assistants/{node}", h.UpdateRemoteAssistant)
	r.Post("/remote-assistants/{node}/rotate-token", h.UpdateRemoteAssistant)
	r.Delete("/remote-assistants/{node}", h.UpdateRemoteAssistant)
	r.Post("/runners/claim", h.ClaimRunnerPairing)
}

// RegisterWorkbenchPublicRoutes mounts node-authenticated execution routes
// (outside user session auth).
func (h *Handler) RegisterWorkbenchPublicRoutes(r chi.Router) {
	// Unified workteam-runner zero-config pairing endpoints
	r.Post("/api/runner-pairing/init", h.RunnerPairingInit)
	r.Post("/api/runner-pairing/{pairId}/poll", h.RunnerPairingPoll)

	// Dedicated node credentials have no authority on user or general daemon APIs.
	r.Post("/api/remote-assistant-nodes/{workspace}/{node}/{action:heartbeat|claim|disconnect}", h.RemoteAssistantWorker)
	r.Post("/api/remote-assistant-nodes/{workspace}/{node}/tasks/{taskId}/{action:start|result|status}", h.RemoteAssistantWorker)
}
