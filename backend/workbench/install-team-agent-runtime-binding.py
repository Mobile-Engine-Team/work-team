from pathlib import Path
import sys


path = Path(sys.argv[1]) / "internal/handler/agent.go"
source = path.read_text()
handler = """
func writeTeamAgentRuntimeBindingError(w http.ResponseWriter, err error) bool {
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) || pgErr.Code != "23514" {
		return false
	}
	var message string
	switch pgErr.ConstraintName {
	case "team_agent_third_party_runtime":
		message = "团队智能体无法新绑定第三方云服务。请选择团队运行机器。"
	case "team_private_agent_runtime_owner":
		message = "私有智能体无法绑定其他成员的机器。请选择自己的机器或团队云端执行节点。"
	case "team_work_cloud_binding":
		message = "内置团队助手固定在团队云端执行节点。"
	default:
		return false
	}
	writeJSON(w, http.StatusForbidden, map[string]any{"code": pgErr.ConstraintName, "error": message})
	return true
}

"""
for entry in (
    "created, err := qtx.CreateAgent(r.Context(), db.CreateAgentParams{",
    "updated, err := updateQueries.UpdateAgent(r.Context(), params)",
):
    assert source.count(entry) == 1
    index = source.index("\n\tif err != nil {", source.index(entry)) + len("\n\tif err != nil {")
    source = source[:index] + """
		if writeTeamAgentRuntimeBindingError(w, err) {
			return
		}""" + source[index:]

entry = "func (h *Handler) CreateAgent("
assert source.count(entry) == 1
path.write_text(source.replace(entry, handler + entry))
source = path.read_text()
start = source.index("func (h *Handler) CreateAgent(")
end = source.index("created, err := qtx.CreateAgent", start)
create = source[start:end]
create = create.replace('''	if req.RuntimeID == "" {
		writeError(w, http.StatusBadRequest, "runtime_id is required")
		return
	}
''', "", 1)
original = '''	runtimeUUID, ok := parseUUIDOrBadRequest(w, req.RuntimeID, "runtime_id")
	if !ok {
		return
	}
	wsUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace id")
	if !ok {
		return
	}
'''
replacement = '''	wsUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace id")
	if !ok {
		return
	}
	member, ok := h.workspaceMember(w, r, workspaceID)
	if !ok {
		return
	}
	if member.Role == "guest" {
		writeError(w, http.StatusForbidden, "访客不能创建智能体")
		return
	}
	var runtimeUUID pgtype.UUID
	if req.RuntimeID == "" {
		runtimeUUID, err = h.teamPlatformRuntime(r.Context(), wsUUID)
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusBadRequest, "runtime_id is required")
			return
		}
		if err != nil {
			writeError(w, http.StatusServiceUnavailable, "暂时无法读取团队云端执行节点")
			return
		}
	} else {
		runtimeUUID, ok = parseUUIDOrBadRequest(w, req.RuntimeID, "runtime_id")
		if !ok {
			return
		}
	}
'''
assert create.count(original) == 1
create = create.replace(original, replacement)
old = '''	member, ok := h.workspaceMember(w, r, workspaceID)
	if !ok {
		return
	}
	if perm.mode'''
assert create.count(old) == 1
create = create.replace(old, "	if perm.mode")
gate = '''	if !canUseRuntimeForAgent(member, runtime) {
		writeError(w, http.StatusForbidden, "this runtime is private; ask its owner to grant you access before creating agents")
		return
	}'''
assert create.count(gate) == 2
create = create.replace(gate, gate.replace("!canUseRuntimeForAgent(member, runtime)", "!canUseRuntimeForAgent(member, runtime) && !h.isTeamPlatformRuntime(r.Context(), runtime)"))
marker = '	if !validAgentEnvChanges(nil, req.CustomEnv) {'
assert create.count(marker) == 1
create = create.replace(marker, '''	hostedRuntime := h.isTeamPlatformRuntime(r.Context(), runtime)
	if !h.validateTeamModel(w,r,wsUUID,hostedRuntime,req.Model) { return }
	if hostedRuntime {
		if !teamPlatformReady() {
			writeError(w, http.StatusServiceUnavailable, "团队云端执行节点尚未就绪")
			return
		}
		if len(req.CustomEnv) != 0 || len(req.CustomArgs) != 0 ||
			len(req.McpConfig) != 0 || req.RuntimeConfig != nil ||
			req.ThinkingLevel != "" || req.ServiceTier != "" {
			writeError(w, http.StatusUnprocessableEntity, "云端节点不支持自定义运行参数")
			return
		}
	}

''' + marker)
path.write_text(source[:start] + create + source[end:])

source = path.read_text()
field = '\tSkillIDs []string `json:"skill_ids"`'
assert source.count(field) == 1
source = source.replace(field, field + '\n\tMcpServerIDs []string `json:"mcp_server_ids"`')
marker = '\tskillUUIDs, ok := parseUUIDSliceOrBadRequest(w, req.SkillIDs, "skill_ids")'
assert source.count(marker) == 1
source = source.replace(marker, """	if len(req.McpServerIDs) > 16 || (len(req.McpServerIDs)>0 && runtime.Provider=="team_remote") {
		writeError(w, http.StatusUnprocessableEntity, "此节点不支持团队工具或超过 16 个实例")
		return
	}
	mcpUUIDs, ok := parseUUIDSliceOrBadRequest(w, req.McpServerIDs, "mcp_server_ids")
	if !ok {
		return
	}
	if len(mcpUUIDs) > 0 && !h.validateToolBindings(w,r,member,mcpUUIDs) { return }
""" + marker)
marker = '\tfor _, skillID := range skillUUIDs {\n\t\tif err := qtx.AddAgentSkill'
assert source.count(marker) == 1
source = source.replace(marker, """	for _, serverID := range mcpUUIDs {
		if _, err := qtx.LockWorkspaceMcpServerForShare(r.Context(), db.LockWorkspaceMcpServerForShareParams{
			ID: serverID, WorkspaceID: wsUUID,
		}); err != nil {
			writeError(w, http.StatusUnprocessableEntity, "所选 MCP 实例不属于当前团队")
			return
		}
		server, err := qtx.GetWorkspaceMcpServer(r.Context(), db.GetWorkspaceMcpServerParams{
			ID: serverID, WorkspaceID: wsUUID,
		})
		if err != nil || !teamMcpHasGatewayRules(server.Config) {
			writeError(w, http.StatusUnprocessableEntity, "所选团队工具已停用或未配置网关规则")
			return
		}
		if err := qtx.AddAgentMcpServer(r.Context(), db.AddAgentMcpServerParams{
			AgentID: created.ID, ServerID: serverID,
		}); err != nil {
			writeError(w, http.StatusInternalServerError, "无法挂载团队 MCP 实例")
			return
		}
	}
""" + marker)
path.write_text(source)

marker = "\t// Validate the settings the agent will have after this update"
assert source.count(marker)==1
source=source.replace(marker,'''	if req.Model != nil || req.RuntimeID != nil {
        ref := existing.Model.String
        if req.Model != nil {ref = *req.Model}
        platform, err := h.teamPlatformRuntime(r.Context(),existing.WorkspaceID)
        hosted := err==nil && platform==targetRuntimeID
        if hosted && existing.SystemKey.String=="mobilework" && ref!="" {writeError(w,422,"内置助手使用平台模型");return}
        if !h.validateTeamModel(w,r,existing.WorkspaceID,hosted,ref){return}
    }
'''+marker)
path.write_text(source)
