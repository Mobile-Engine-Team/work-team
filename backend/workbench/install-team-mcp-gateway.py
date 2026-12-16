from pathlib import Path
import sys


def replace_once(source, before, after):
    assert source.count(before) == 1, before
    return source.replace(before, after)


server = Path(sys.argv[1])
path = server / "cmd/server/router.go"
needle = 'r.Get("/api/workbench/team-mcp/{id}/access", h.TeamMcpAccess)'
source = replace_once(path.read_text(), needle, needle + '''
            r.Get("/api/workbench/team-mcp-confirmations/{id}", h.TeamMcpConfirmation)
            r.Post("/api/workbench/team-mcp-confirmations/{id}", h.TeamMcpConfirmation)''')
needle = 'r.Get("/api/workbench/run-team-mcp", h.RunTeamMcpBindings)'
source = replace_once(source, needle, needle + '''
        r.Post("/api/workbench/run-team-mcp/approved", h.RunTeamMcpApproved)''')
path.write_text(source)

path = server / "internal/handler/daemon.go"
source = replace_once(path.read_text(), "type TaskCancelAckRequest struct {", '''type TaskCancelAckRequest struct {
	McpClaimTime string `json:"mcp_claim_time,omitempty"`''')
needle = "_ = json.NewDecoder(r.Body).Decode(&req)"
start = source.index("func (h *Handler) AckTaskCancelled(")
pos = source.index(needle, start) + len(needle)
source = source[:pos] + '''
	if task.Status == "waiting_mcp_confirmation" {
		claim, err := time.Parse(time.RFC3339Nano, req.McpClaimTime)
		if err != nil || req.ProcessCleanupConfirmed == nil || !*req.ProcessCleanupConfirmed {
			writeError(w,http.StatusConflict,"运行进程尚未确认结束")
			return
		}
		if _, err := h.DB.Exec(r.Context(), "SELECT team_mcp_release_claim($1,$2)", task.ID, claim); err != nil {
			roomError(w,err)
			return
		}
		writeJSON(w,http.StatusOK,map[string]bool{"ok":true})
		return
	}
''' + source[pos:]
path.write_text(source)

path = server / "pkg/remotemcp/client.go"
source = path.read_text()
start = source.index("func Discover(")
end = source.index("func containsString(", start)
discovery = source[start:end]
signature, body = discovery.split(" {\n", 1)
body = body.replace('return nil, "",', 'return nil, nil,')
body = replace_once(body, 'client := NewSecureHTTPClient(endpoint)', '''client := NewSecureHTTPClient(endpoint)
	opened := false
	defer func() {
		if !opened {
			client.CloseIdleConnections()
		}
	}()''')
body = body[:body.index("\tdigest, err := ToolSetDigest")]
body += '''	opened = true
	return tools, &ToolSession{client: client, endpoint: endpoint, headers: headers, sessionID: sessionID}, nil
}

'''
# Keep plugin discovery's contract while allowing the team gateway to validate
# the current tool schema and invoke it within that same upstream session.
source = source[:start] + signature + ''' {
	tools, session, err := OpenToolSession(ctx, rawEndpoint, allowedHosts, protocolVersions, headers)
	if err != nil {
		return nil, "", err
	}
	defer session.Close()
	digest, err := ToolSetDigest(tools)
	return tools, digest, err
}

func OpenToolSession(ctx context.Context, rawEndpoint string, allowedHosts, protocolVersions []string, headers http.Header) ([]Tool, *ToolSession, error) {
''' + body + source[end:]
path.write_text(source)

path = server / "internal/daemon/plugin_hook_mcp.go"
source = path.read_text()
source = replace_once(source, "type pluginHookMCPServer struct {", "type pluginHookMCPServer struct {\n\tname string\n\trawResult bool")
start = source.index("\n\tif len(tools)", source.index("func startTaskPluginHookMCP("))
source = source[:start] + '''
	return startTaskToolMCP(lifetimeCtx, taskID, "multica-plugins", tools, invoke, false, logger)
}

func startTaskToolMCP(lifetimeCtx context.Context, taskID, name string, tools []PluginHookTool, invoke pluginHookInvoker, rawResult bool, logger *slog.Logger) (json.RawMessage, *pluginHookMCPSet, error) {''' + source[start:]
source = replace_once(source, "taskID: taskID, tools:", "name: name, rawResult: rawResult, taskID: taskID, tools:")
source = replace_once(source, '"multica-plugins": map[string]any{', 'name: map[string]any{')
source = replace_once(source, '"name": "multica-plugins", "version":', '"name": s.name, "version":')
source = replace_once(source, "\ttext := string(output)", """	if s.rawResult {
		writePluginHookMCPResult(w, request.ID, output)
		return
	}
	text := string(output)""")
path.write_text(source)

path = server / "internal/daemon/daemon.go"
source = replace_once(path.read_text(), "return isAgentTaskTerminal(status)\n}", 'return status == "waiting_mcp_confirmation" || isAgentTaskTerminal(status)\n}')
source = replace_once(source, "ack := taskCancelAcknowledgement(result, err, provider)", '''ack := taskCancelAcknowledgement(result, err, provider)
		ack.McpClaimTime = task.DispatchedAt
		if ack.ProcessCleanupConfirmed == nil {
			confirmed := result.FailureReason != taskfailure.ReasonProcessCleanupUnconfirmed.String()
			ack.ProcessCleanupConfirmed = &confirmed
		}''')
source = replace_once(source, "if ackErr := d.client.AckTaskCancelled(finalCtx, task.ID, taskCancelAcknowledgement(result, nil, provider));", '''ack := taskCancelAcknowledgement(result, nil, provider)
		ack.McpClaimTime = task.DispatchedAt
		if status == "waiting_mcp_confirmation" && ack.ProcessCleanupConfirmed == nil {
			confirmed := result.FailureReason != taskfailure.ReasonProcessCleanupUnconfirmed.String()
			ack.ProcessCleanupConfirmed = &confirmed
		}
		if ackErr := d.client.AckTaskCancelled(finalCtx, task.ID, ack);''')
source = replace_once(source, '\tif err != nil {\n\t\ttaskLog.Error("task failed", "error", err)', '''	if err != nil {
		if status, statusErr := d.client.GetTaskStatus(finalCtx, task.ID); statusErr == nil && status == "waiting_mcp_confirmation" {
			confirmed := result.FailureReason != taskfailure.ReasonProcessCleanupUnconfirmed.String()
			ack := TaskCancelAck{McpClaimTime: task.DispatchedAt, ProcessCleanupConfirmed: &confirmed}
			if ackErr := d.client.AckTaskCancelled(finalCtx, task.ID, ack); ackErr != nil {
				taskLog.Warn("team MCP suspension acknowledgement failed", "error", ackErr)
			}
			return
		}
		taskLog.Error("task failed", "error", err)''')
source = replace_once(source, "\tif task.Agent != nil {\n\t\tagentMcpConfig = task.Agent.McpConfig", '''	if providerSupportsRemoteMCPBroker(provider) {
		teamConfig, teamBrokers := d.client.startTeamMCP(prepareCtx, ctx, task, taskLog)
		for _, broker := range teamBrokers {
			defer broker.Close()
		}
		if len(teamConfig) > 0 {
			merged, err := mergeTaskRemoteMCPConfig(remoteMCPConfig, teamConfig)
			if err != nil {
				taskLog.Warn("could not merge team MCP config", "error", err)
			} else {
				remoteMCPConfig = merged
			}
		}
	}
	if task.Agent != nil {
		agentMcpConfig = task.Agent.McpConfig''')
needle = 'if task.WorkRequest!=nil { return d.runManagedWork(ctx,task,provider) }'
source = replace_once(source, needle, '''if providerSupportsRemoteMCPBroker(provider) {
		delivery, sendErr := d.client.resumeApprovedTeamMCP(ctx, task)
		if sendErr != nil {
			return TaskResult{}, sendErr
		}
		switch delivery {
		case "sent":
			taskCtx.AgentInstructions += "\\n\\n本次运行已按人工审批完成此前挂起的外发，请继续剩余工作，勿重复外发。"
		case "manual":
			taskCtx.AgentInstructions += "\\n\\n任务负责人已本人发送并提交外发凭证，请继续剩余工作，勿重复外发。"
		}
	}
	''' + needle)
path.write_text(source)

path = server / "internal/daemon/client.go"
source = replace_once(path.read_text(), "type TaskCancelAck struct {", "type TaskCancelAck struct {\n\tMcpClaimTime string")
source = replace_once(source, "if ack.ProcessCleanupConfirmed != nil {", '''if ack.McpClaimTime != "" {
		body["mcp_claim_time"] = ack.McpClaimTime
	}
	if ack.ProcessCleanupConfirmed != nil {''')
path.write_text(source)

# Reuse the existing model tool transcript implementation for hosted MCP.
tools_file = server / "pkg/llm/tools.go"
tool_session = tools_file.read_text()
needle = "\tp := openai.ChatCompletionNewParams{Messages: s.messages, MaxCompletionTokens: openai.Int(6000)}"
start = tool_session.index(needle)
end = tool_session.index("\n\tresponse, err := s.client.Chat(ctx, p)", start)
tool_session = tool_session[:start] + """	return s.NextWithTools(ctx, []openai.ChatCompletionToolUnionParam{{OfFunction: &openai.ChatCompletionFunctionToolParam{Function: shared.FunctionDefinitionParam{Name: "query_business", Description: openai.String("Query current workspace business records by type, exact filters, keyword or relationship. Follow nextOffset to cover all candidates; revise keywords and read related types to investigate."), Parameters: shared.FunctionParameters(parameters)}}}})
}

func (s *ToolSession) NextWithTools(ctx context.Context, tools []openai.ChatCompletionToolUnionParam) (ToolReply, error) {
	out := ToolReply{}
	p := openai.ChatCompletionNewParams{Messages: s.messages, MaxCompletionTokens: openai.Int(6000), Tools: tools}""" + tool_session[end:]
tool_session = tool_session.replace("""parameters map[string]any) (ToolReply, error) {
	out := ToolReply{}
""","""parameters map[string]any) (ToolReply, error) {
""")
tools_file.write_text(tool_session)

path = server / "internal/handler/workspace_mcp_api.go"
source = path.read_text()
field = '\tAgentCount *int64 `json:"agent_count,omitempty"`'
source = replace_once(source, field, field + '\n\tTeamAvailability *teamMcpLibraryAvailability `json:"team_availability,omitempty"`')
start = source.index("func (h *Handler) ListWorkspaceMcpServers(")
end = source.index("\nfunc ", start + 1)
listing = source[start:end]
listing = replace_once(listing, 'if _, ok := h.workspaceMember(w, r, workspaceID); !ok {',
    'member, ok := h.workspaceMember(w, r, workspaceID)\n\tif !ok {')
listing = replace_once(listing, '\tresp := make([]WorkspaceMcpServerResponse, 0, len(servers))', """	availability, err := h.teamMcpLibraryAccess(r, member)
	if err != nil {
		roomError(w, err)
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	resp := make([]WorkspaceMcpServerResponse, 0, len(servers))""")
listing = replace_once(listing, '\t\titem.AgentCount = &count', """		item.AgentCount = &count
		if status, ok := availability[server.ID]; ok {
			if status.TeamEnabled && !teamMcpHasGatewayRules(server.Config) {
				status.State = "unconfigured"
			}
			item.TeamAvailability = &status
		}""")
path.write_text(source[:start] + listing + source[end:])

source = path.read_text()
start = source.index("func (h *Handler) AddAgentMcpServer(")
end = source.index("func (h *Handler) RemoveAgentMcpServer(", start)
bindings = source[start:end]
marker = "\ttx, err := h.TxStarter.Begin(r.Context())"
bindings = replace_once(bindings, marker, "\tif !h.allowToolEnable(w,r,agent,serverUUID) { return }\n" + marker)
marker = "\trows, err := h.Queries.SetAgentMcpServerEnabled("
bindings = replace_once(bindings, marker, "\tif *req.Enabled && !h.allowToolEnable(w,r,agent,serverUUID) { return }\n" + marker)
path.write_text(source[:start] + bindings + source[end:])
