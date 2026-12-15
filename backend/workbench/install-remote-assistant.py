from pathlib import Path
import sys

server = Path(sys.argv[1])

def replace(path, old, new, count=1):
    path = server / path
    text = path.read_text()
    assert text.count(old) == count, (path, old, text.count(old))
    path.write_text(text.replace(old, new))

router = "cmd/server/router.go"
replace(router, 'r.Get("/members", h.ListMembersWithUser)', '''r.Get("/members", h.ListMembersWithUser)
                    r.Get("/remote-assistants", h.ListRemoteAssistants)
                    r.Post("/remote-assistants", h.CreateRemoteAssistant)
                    r.Patch("/remote-assistants/{node}", h.UpdateRemoteAssistant)
                    r.Post("/remote-assistants/{node}/rotate-token", h.UpdateRemoteAssistant)
                    r.Delete("/remote-assistants/{node}", h.UpdateRemoteAssistant)''')
replace(router, '// Daemon API routes (require daemon token or valid user token)', '''// Dedicated node credentials have no authority on user or general daemon APIs.
    r.Post("/api/remote-assistant-nodes/{workspace}/{node}/{action:heartbeat|claim}", h.RemoteAssistantWorker)
    r.Post("/api/remote-assistant-nodes/{workspace}/{node}/tasks/{taskId}/{action:start|result|status}", h.RemoteAssistantWorker)

    // Daemon API routes (require daemon token or valid user token)''')
replace("internal/handler/daemon.go",
    'ctx := r.Context()\n\tif middleware.DaemonWorkspaceIDFromContext(ctx) != "" {',
    '''ctx := r.Context()
    if node,ok:=remoteWorkerFrom(ctx); ok {
        return !ownerID.Valid && daemonID.Valid && daemonID.String==uuidToString(node.runtime)
    }
    if middleware.DaemonWorkspaceIDFromContext(ctx) != "" {''')
replace("internal/service/task.go",
    '''		if _, err := qtx.CreateTaskToken(ctx, token); err != nil {
			return fmt.Errorf("create task token: %w", err)
		}
		if len(daemonTokens) == 1 {''',
    '''		if token.ID.Valid {
			if _, err := qtx.CreateTaskToken(ctx, token); err != nil {
				return fmt.Errorf("create task token: %w", err)
			}
        } else if len(daemonTokens) > 0 {
            return errors.New("remote tool credentials require a task token")
        }
		if len(daemonTokens) == 1 {''')
replace("internal/handler/agent_access.go",
    '	// The agent owner may always invoke their own agent.',
    '''    if !h.remoteRuntimeAllows(ctx,agent.RuntimeID,agent.WorkspaceID,parseUUID(effectiveUser)) {
        return false
    }

	// The agent owner may always invoke their own agent after execution-node authorization.''')
replace("internal/handler/agent_access.go",
    '''	if actorType == "agent" {
		return true
	}
	if uuidToString(agent.OwnerID) == actorID''',
    '''    if actorType == "member" && !h.remoteRuntimeAllows(ctx,agent.RuntimeID,agent.WorkspaceID,parseUUID(actorID)) {
        return false
    }
	if actorType == "agent" {
		return true
	}
	if uuidToString(agent.OwnerID) == actorID''')
agent = "internal/handler/agent.go"
replace(agent,'		if actorType == "member" {\n\t\t\tif a.PermissionMode', '''		if actorType == "member" {
            if !h.remoteRuntimeAllows(r.Context(),a.RuntimeID,a.WorkspaceID,parseUUID(actorID)) {
                continue
            }
			if a.PermissionMode''')
replace(agent, '!canUseRuntimeForAgent(member, runtime)', '!canUseRuntimeForAgent(member, runtime) && !h.remoteRuntimeAllowsBinding(r.Context(),runtime,member)', 4)
replace(agent, 'if runtime.Visibility == "private" && !service.RuntimeAllowsUser(runtime, existing.OwnerID) {',
    'if runtime.Provider != "team_remote" && runtime.Visibility == "private" && !service.RuntimeAllowsUser(runtime, existing.OwnerID) {', 2)
replace("internal/handler/runtime.go",
    '''	resp := make([]AgentRuntimeResponse, len(runtimes))
	for i, rt := range runtimes {
		resp[i] = runtimeToResponse(rt)
	}''',
    '''	resp := make([]AgentRuntimeResponse, 0, len(runtimes))
	for _, rt := range runtimes {
        if rt.Provider!="team_remote" {
		    resp=append(resp,runtimeToResponse(rt))
        }
	}''')
replace("internal/handler/qoder_disconnect.go",
    'managed, err := h.qoderManagesRuntime(ctx, rt)',
    '''if rt.Provider=="team_remote" {
        writeError(w,http.StatusConflict,"请在远程 24 小时助手配置中管理此节点")
        return true
    }
    managed, err := h.qoderManagesRuntime(ctx, rt)''')
replace("internal/handler/workspace_delete_manifest_test.go",
    'var workspaceDeletionManifest = map[string]workspaceDeleteAction{',
    '''var workspaceDeletionManifest = map[string]workspaceDeleteAction{
    "remote_assistant_node": workspaceDelete,
    "remote_assistant_member": workspaceDelete,''')
