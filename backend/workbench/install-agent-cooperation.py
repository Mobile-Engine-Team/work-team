from pathlib import Path
import sys
server=Path(sys.argv[1])
p=server/'cmd/server/router.go'
s=p.read_text();needle='r.Put("/api/workbench/preferences", h.MemberPreferences)'
assert s.count(needle)==1
s=s.replace(needle,needle+'\n            r.Get("/api/workbench/work-patrol", h.WorkPatrolPolicy)\n            r.Put("/api/workbench/work-patrol", h.WorkPatrolPolicy)\n            r.Get("/api/workbench/work-patrol/{kind}/{id}", h.WorkPatrolMute)\n            r.Put("/api/workbench/work-patrol/{kind}/{id}", h.WorkPatrolMute)')
s=s.replace(needle,needle+'\n            r.Get("/api/workbench/work-patrol/{kind}/{id}/findings", h.WorkHelpFindings)\n            r.Delete("/api/workbench/work-patrol/{kind}/{id}/findings/{source}", h.WorkHelpFindings)')
s=s.replace(needle,needle+'\n            r.Get("/api/workbench/work-patrol/room/{id}/sync", h.WorkPatrolSyncFindings)\n            r.Post("/api/workbench/work-patrol/room/{id}/sync/{suggestion}", h.WorkPatrolSyncFindings)\n            r.Delete("/api/workbench/work-patrol/room/{id}/sync/{suggestion}", h.WorkPatrolSyncFindings)')
s=s.replace(needle,needle+'\n            r.Get("/api/workbench/inbox-actions", h.ActionInbox)\n            r.Put("/api/workbench/inbox-actions", h.ActionInbox)')
needle='r.Put("/api/workbench/inbox-actions", h.ActionInbox)'
assert s.count(needle)==1
s=s.replace(needle,needle+'\n            r.Get("/api/workbench/team-mcp/{id}/access", h.TeamMcpAccess)\n            r.Put("/api/workbench/team-mcp/{id}/access", h.TeamMcpAccess)')
needle='r.Get("/api/me", h.GetMe)'
assert s.count(needle)==1
s=s.replace(needle,needle+'\n        r.Get("/api/workbench/run-team-mcp", h.RunTeamMcpBindings)')
s=s.replace(needle,needle+'\n        r.Get("/api/workbench/run-team-mcp/{id}/tools", h.RunTeamMcpTools)\n        r.Post("/api/workbench/run-team-mcp/{id}/tools", h.RunTeamMcpTools)')
s=s.replace(needle,needle+'\n            r.Post("/api/workbench/room-messages/{id}/task-background", h.DraftRoomTaskBackground)')
s=s.replace(needle,needle+'\n            r.Get("/api/workbench/side-work", h.SideWorkHistory)\n            r.Delete("/api/workbench/side-work", h.SideWorkHistory)')
s=s.replace(needle,needle+'\n            r.Get("/api/workbench/issue-delivery/{id}", h.IssueDeliveryReview)\n            r.Post("/api/workbench/issue-delivery/{id}", h.IssueDeliveryReview)')
s=s.replace(needle,needle+'\n            r.Get("/api/workbench/issue-cancellation/{id}", h.IssueCancellation)\n            r.Post("/api/workbench/issue-cancellation/{id}", h.IssueCancellation)\n            r.Get("/api/workbench/project-cancellations/{id}", h.ProjectCancellations)')
needle='r.Route("/api/skills", func(r chi.Router) {'
assert s.count(needle)==1
s=s.replace(needle,needle+'\n                r.Use(h.TeamSkillWrites)')
p.write_text(s)
p=server/'cmd/server/main.go';s=p.read_text();needle='go h.RunAgentPatrol(sweepCtx)';assert s.count(needle)==1;s=s.replace(needle,needle+'\n\tgo h.RunWorkHelpPatrol(sweepCtx)\n\tgo h.RunWorkPatrolDigests(sweepCtx)\n\tgo h.RunWorkPatrolSync(sweepCtx)\n\tgo h.RunDeterministicReminders(sweepCtx)');p.write_text(s)
# Configured task comments use the event judge; explicit @ and replies were routed above.
p=server/'internal/handler/comment.go';s=p.read_text()
needle='\tif trigger, ok := h.routeAssigneeFallback(ctx, issue, actorType, actorID, opts); ok {'
assert s.count(needle)==1
s=s.replace(needle,'\tif actorType == "member" { return nil,nil }\n'+needle)
p.write_text(s)

p=server/'internal/handler/agent.go'
s=p.read_text()
start=s.index('func (h *Handler) ListAgents(')
pos=s.index('\n\tvar agents []db.Agent',start)
s=s[:pos]+'''
	if r.URL.Query().Get("view") == "issue-identities" {
		actorType, actorID := h.resolveActor(r, userID, workspaceID)
		if actorType != "member" || !roleAllowed(member.Role,"owner","admin","member") {
			writeError(w,http.StatusForbidden,"无权查看任务中的智能体身份")
			return
		}
		h.listPrivateIssueAgentIdentities(w,r,parseUUID(workspaceID),parseUUID(actorID))
		return
	}
'''+s[pos:]
needle='''		if actorType == "member" {
			if !memberAllowedToViewAgent(a, targets, actorID, member.Role) {
				continue
			}
		}
		resp := h.agentToResponse(a)'''
assert s.count(needle)==1
s=s.replace(needle,'''		if actorType == "member" {
			if a.PermissionMode == "private" && a.OwnerID.Valid && uuidToString(a.OwnerID) != actorID {
				if ws.Kind=="personal" && !a.ArchivedAt.Valid {
					visible=append(visible,privateAgentDirectoryEntry(a))
				}
				continue
			}
			if !memberAllowedToViewAgent(a, targets, actorID, member.Role) {
				continue
			}
		}
		resp := h.agentToResponse(a)''')
start=s.index('func (h *Handler) GetAgent(')
stop=s.index('\nfunc ',start+1)
detail=s[start:stop]
gate='''	actorType, actorID := h.resolveActor(r, userID, workspaceID)
	if !h.canAccessPrivateAgent(r.Context(), agent, actorType, actorID, workspaceID) {
		writeError(w, http.StatusForbidden, "you do not have access to this agent")
		return
	}'''
assert detail.count(gate)==1
detail=detail.replace(gate,'''	actorType, canView := h.requireAgentConfigurationView(w, r, agent)
	if !canView {
		return
	}''')
s=s[:start]+detail+s[stop:]
needle='''	if !canUseRuntimeForAgent(member, runtime) {
		writeError(w, http.StatusForbidden, "this runtime is private; ask its owner to grant you access before creating agents")'''
assert needle in s
s=s.replace(needle,'''	if perm.mode=="public_to" && !roleAllowed(member.Role,"owner","admin") {
		writeError(w,http.StatusForbidden,"只有团队所有者或管理员可创建共享智能体")
		return
	}
'''+needle,1)
needle='''	if !isAdmin && !isAgentOwner {
		writeError(w, http.StatusForbidden, "only the agent owner can manage this agent")'''
assert s.count(needle)==1
s=s.replace(needle,'''	if (agent.PermissionMode=="private" && !isAgentOwner) || (agent.PermissionMode=="public_to" && !isAdmin) {
		writeError(w,http.StatusForbidden,"你没有维护此智能体的权限")
		return false
	}
'''+needle)
start=s.index('func (h *Handler) UpdateAgent(')
pos=s.index('\n\tparams := db.UpdateAgentParams{',start)
s=s[:pos]+'''
	if existing.SystemKey.String=="mobilework" && !existing.OwnerID.Valid &&
		req.Name != nil && *req.Name != existing.Name {
		writeError(w,http.StatusForbidden,"团队默认 Work 的名称由平台维护")
		return
	}
'''+s[pos:]
needle='''			resolvedPerm = perm
			replacePermissionTargets = true'''
assert s.count(needle)==1
s=s.replace(needle,'''			if perm.mode=="public_to" {
				member,ok:=h.workspaceMember(w,r,uuidToString(existing.WorkspaceID))
				if !ok { return }
				if !roleAllowed(member.Role,"owner","admin") {
					writeError(w,http.StatusForbidden,"只有团队所有者或管理员可共享智能体")
					return
				}
			}
'''+needle)
p.write_text(s)

# Bind resource reads to the same configuration visibility as the detail page.
for filename, function, marker in (
    ("skill.go", "ListAgentSkills", "skills, err := h.Queries.ListAgentSkillSummaries"),
    ("workspace_mcp_api.go", "ListAgentMcpServers", "rows, err := h.Queries.ListAgentMcpServers"),
):
    p=server/'internal/handler'/filename
    s=p.read_text()
    start=s.index(f'func (h *Handler) {function}(')
    pos=s.index('\t'+marker,start)
    s=s[:pos]+'''	if _, canView := h.requireAgentConfigurationView(w, r, agent); !canView {
		return
	}
'''+s[pos:]
    p.write_text(s)

p=server/'internal/handler/workspace_mcp_api.go'
s=p.read_text()
start=s.index('func (h *Handler) requireAgentMcpWriter(')
stop=s.index('\n}',start)
writer=s[start:stop]
pos=writer.index('\tmember, ok := h.workspaceMember(')
writer=writer[:pos]+'''	if !h.canManageAgent(w, r, agent) {
		return db.Agent{}, false
	}
	return agent, true'''
p.write_text(s[:start]+writer+s[stop:])

p=server/'internal/handler/agent_env.go'
s=p.read_text()
needle='\tif !canManageAgentEnv(agent, member) {'
assert s.count(needle)==1
s=s.replace(needle,'''	if _, canView := h.requireAgentConfigurationView(w, r, agent); !canView {
		return db.Agent{}, db.Member{}, false
	}
'''+needle)
p.write_text(s)

p=server/'internal/handler/squad.go'
s=p.read_text()
start=s.index('func canManageSquad(')
stop=s.index('\n}',start)+2
s=s[:start]+'''func canManageSquad(member db.Member, _ db.Squad) bool {
	return roleAllowed(member.Role, "owner", "admin")
}'''+s[stop:]
start=s.index('func (h *Handler) CreateSquad(')
pos=s.index('\n\tvar req struct',start)
s=s[:pos]+'''
	if !roleAllowed(member.Role,"owner","admin") {
		writeError(w,http.StatusForbidden,"只有团队所有者或管理员可创建共享小队")
		return
	}
'''+s[pos:]
p.write_text(s)


p=server/'internal/handler/issue.go'
s=p.read_text()
for operation in ("create", "update"):
    needle=f'\t\tslog.Warn("{operation} issue failed",'
    assert s.count(needle)==1
    s=s.replace(needle,'\t\tif writeIssueReviewGuardError(w, err) { return }\n'+needle)
p.write_text(s)

p=server/'internal/handler/file.go'
s=p.read_text()
needle='		slog.Error("failed to delete attachment",'
assert s.count(needle)==1
s=s.replace(needle, '\t\tif errors.Is(err, errIssueSupplementConflict) { writeError(w,http.StatusConflict,"已完成的交付不可直接删除"); return }\n'+needle)
needle='		var deleteErr error'
assert s.count(needle)==1
s=s.replace(needle, '''		if att.IssueID.Valid && !att.CommentID.Valid {
			task, issueErr := qtx.GetIssueInWorkspace(r.Context(), db.GetIssueInWorkspaceParams{ID:att.IssueID, WorkspaceID:att.WorkspaceID})
			if issueErr != nil { return issueErr }
			if task.Status == "done" { return errIssueSupplementConflict }
		}
'''+needle)
needle='			slog.Error("failed to create attachment record",'
assert s.count(needle)==1
s=s.replace(needle, '''			if writeIssueReviewGuardError(w, err) {
				h.deleteS3Objects(r.Context(), []string{link})
				return
			}
'''+needle)
needle='} else if !att.IssueID.Valid && !att.CommentID.Valid && !att.TaskID.Valid && uuidToString(att.UploaderID) != uid {'
assert s.count(needle)==1
s=s.replace(needle,needle+'''
		var canReview bool
		if err := h.DB.QueryRow(r.Context(), `SELECT EXISTS (
			SELECT 1 FROM issue_delivery_supplement s JOIN issue i ON i.id=s.issue_id
			JOIN member m ON m.workspace_id=i.workspace_id AND m.user_id=i.owner_member_id
			WHERE i.workspace_id=$1 AND i.owner_member_id=$2 AND i.status='done' AND s.submitted_by=$3
			AND $4=ANY(s.attachment_ids) AND s.confirmed_at IS NULL AND s.withdrawn_at IS NULL)`,
			att.WorkspaceID, uid, att.UploaderID, att.ID).Scan(&canReview); err == nil && canReview {
			return att,true
		}
''')
p.write_text(s)


p=server/'internal/projectplan/graph.go'
s=p.read_text()
needle='Handoff string `json:"handoff"`'
assert s.count(needle)==1
s=s.replace(needle,needle+'\n\tRequiresDelivery bool `json:"requires_delivery,omitempty"`')
s=s.replace('type dependency struct{ From, To, Handoff string }','type dependency struct{ From, To, Handoff string; RequiresDelivery bool }')
s=s.replace('dependency{e.From, e.To, e.Handoff}', 'dependency{e.From, e.To, e.Handoff, e.RequiresDelivery}')
p.write_text(s)

p=server/'internal/handler/project_start.go'
s=p.read_text()
needle='''						if previous.Status != "done" {
							reason = "等待前置交付：" + previous.Title
						}'''
assert s.count(needle)==1
s=s.replace(needle,'''						if previous.Status != "done" {
							reason = "等待前置交付：" + previous.Title
						} else if edge.RequiresDelivery {
							var covered bool
							if e = tx.QueryRow(r.Context(), `SELECT issue_has_covered_delivery($1)`,upID).Scan(&covered); e != nil {
								return 0,nil,e
							}
							prerequisites = append(prerequisites, covered)
							if !covered {
								reason = "等待前置（缺件）：" + previous.Title
							}
						}''')
# The persisted review is part of readiness, even when a dispatch already happened.
needle='		if active {'
assert s.count(needle)==1
s=s.replace(needle, '''		var gateReason string
		var needsReview bool
		if err = tx.QueryRow(r.Context(), `SELECT blueprint_prerequisite_reason($1,$2,$3),
			EXISTS(SELECT 1 FROM blueprint_prerequisite_review WHERE issue_id=$1 AND project_id=$3)`,
			uid,p.WorkspaceID,p.ID).Scan(&gateReason,&needsReview); err != nil {
			return 0,nil,err
		}
		if needsReview {
			reason = "前置已变更待复核"
		} else if gateReason != "" {
			reason = gateReason
		}
'''+needle)
s=s.replace('		if active {','		if active && reason == "" {')
p.write_text(s)

p=server/'internal/handler/workbench.go'
s=p.read_text()
start=s.index('func (h *Handler) WorkbenchSend(')
needle='	if req.Permission == "" {'
pos=s.index(needle,start)
s=s[:pos]+'''	if req.ModelID != "" {
		writeError(w, http.StatusUnprocessableEntity, "团队 Work 使用工作区配置的模型")
		return
	}
'''+s[pos:]
p.write_text(s)

# Use the immutable runtime snapshot wherever the agent consumes its contract.
p=server/'cmd/server/router.go'
s=p.read_text()
needle='r.Get("/api/workbench/issue-cancellation/{id}", h.IssueCancellation)'
assert s.count(needle)==1
s=s.replace(needle,needle+'\n            r.Get("/api/workbench/blueprint-run-input/{id}", h.BlueprintRunInput)')
p.write_text(s)

p=server/'internal/handler/daemon.go'
s=p.read_text()
needle='\t\tprojectCtx.applyTo(&resp)\n\t\tresp.ProjectWorkflow = projectWorkflow'
assert s.count(needle)==1
s=s.replace(needle,'''		frozenInput, freezeErr := h.frozenBlueprintRun(r.Context(), task.ID, issue.WorkspaceID)
		if freezeErr != nil {
			return resp, deliveredCommentIDs, issueSnapshot, agentSkillCount, builtinSkillCount,
				h.rejectClaimSourceLoad(r.Context(), task, freezeErr, "project input", uuidToString(task.ID))
		}
		if len(frozenInput)>0 {
			var contract blueprintRunContract
			if err := json.Unmarshal(frozenInput,&contract); err != nil {
				return resp, deliveredCommentIDs, issueSnapshot, agentSkillCount, builtinSkillCount,
					h.rejectClaimSourceLoad(r.Context(), task, err, "project input", uuidToString(task.ID))
			}
			resp.ProjectPlan = frozenInput
			resp.ThreadName = contract.Title
			if projectCtx.ProjectID == contract.ProjectID {
				projectCtx.Title = contract.ProjectName
				projectCtx.Description = contract.ProjectGoal
			}
		}
		projectCtx.applyTo(&resp)
		resp.ProjectWorkflow = projectWorkflow''')
p.write_text(s)

p=server/'internal/handler/issue.go'
s=p.read_text()
start=s.index('func (h *Handler) GetIssue(')
needle='\tprefix := h.getIssuePrefix(r.Context(), issue.WorkspaceID)'
i=s.index(needle,start)
s=s[:i]+'''	contract, err := h.blueprintContractForRequest(r, issue.WorkspaceID)
	if err != nil {
		roomError(w, err)
		return
	}
	applyBlueprintIssueContract(&issue,contract)
'''+s[i:]
needle='\tif err == nil && len(attachments) > 0 {'
i=s.index(needle,s.index('// Fetch issue-level attachments.',start))
s=s[:i]+'''	if err == nil {
		attachments = filterBlueprintUpstreamAttachments(issue,contract,attachments)
	}
'''+s[i:]
p.write_text(s)

p=server/'internal/handler/project.go'
s=p.read_text()
start=s.index('func (h *Handler) GetProject(')
needle='\tresp := projectToResponse(project)'
i=s.index(needle,start)
s=s[:i]+'''	contract, err := h.blueprintContractForRequest(r,wsUUID)
	if err != nil {
		roomError(w,err)
		return
	}
	if contract.ProjectID==uuidToString(project.ID) {
		project.Title=contract.ProjectName
		project.Description=pgtype.Text{String:contract.ProjectGoal,Valid:true}
	}
'''+s[i:]
p.write_text(s)

p=server/'internal/handler/file.go'
s=p.read_text()
start=s.index('func (h *Handler) ListAttachments(')
i=s.index('\tmode := attachmentURLModeFromRequest(r)',start)
s=s[:i]+'''	contract, err := h.blueprintContractForRequest(r,issue.WorkspaceID)
	if err != nil {
		roomError(w,err)
		return
	}
	attachments = filterBlueprintUpstreamAttachments(issue,contract,attachments)
'''+s[i:]
start=s.index('func (h *Handler) authorizeAttachmentContext(')
i=s.index('\tsession := att.ChatSessionID',start)
s=s[:i]+'''	if att.IssueID.Valid {
		contract, err := h.blueprintContractForRequest(r,att.WorkspaceID)
		if err != nil {
			roomError(w,err)
			return db.Attachment{},false
		}
		if !blueprintAttachmentVisible(contract,att) {
			writeError(w,http.StatusNotFound,"attachment not found")
			return db.Attachment{},false
		}
	}
'''+s[i:]
start=s.index('func (h *Handler) DeleteAttachment(')
i=s.index('\t\tslog.Error("failed to delete attachment"',start)
s=s[:i]+'''		if writeIssueReviewGuardError(w,err) { return }
'''+s[i:]
p.write_text(s)

p=server/'cmd/server/main.go'
s=p.read_text()
needle='go h.RunDeterministicReminders(sweepCtx)'
assert s.count(needle)==1
s=s.replace(needle,needle+'\n\tgo h.RunBlueprintDispatch(sweepCtx)')
p.write_text(s)

p=server/'internal/handler/issue.go'
s=p.read_text()
start=s.index('func (h *Handler) validateAssigneePair(')
end=s.index('// shouldEnqueueAgentTask',start)
chunk=s[start:end]
needle='''		actorType, actorID := h.resolveActor(r, requestUserID(r), workspaceID)
		effectiveInvoker := h.invokeOriginatorFromRequest(r, actorType, actorID)
'''
assert chunk.count(needle)==2
chunk=chunk.replace(needle,'')
i=chunk.index('\n')
chunk=chunk[:i]+'''
	actorType,actorID:=h.resolveActor(r,requestUserID(r),workspaceID)
	effectiveInvoker:=h.invokeOriginatorFromRequest(r,actorType,actorID)
	return h.validateAssigneeForActor(ctx,workspaceID,actorType,actorID,effectiveInvoker,assigneeType,assigneeID)
}

func (h *Handler) validateAssigneeForActor(ctx context.Context, workspaceID,actorType,actorID,effectiveInvoker string, assigneeType pgtype.Text, assigneeID pgtype.UUID) (int,string) {'''+chunk[i:]
s=s[:start]+chunk+s[end:]
p.write_text(s)

p=server/'internal/handler/project_start.go'
s=p.read_text()
start=s.index('func (h *Handler) projectStartState(')
end=s.index('func parsePlanUUID',start)
s=s[:start]+s[start:end].replace('r *http.Request','ctx context.Context',1).replace('r.Context()','ctx')+s[end:]
s=s.replace('import (','import (\n\t"context"',1)
s=s.replace('h.projectStartState(r, tx, p)','h.projectStartState(r.Context(), tx, p)')
i=s.index('\t\t\tvar task db.AgentTaskQueue')
j=s.index('\t\t\tif e = tx.Commit', i)
s=s[:i]+'''			status, msg := h.validateAssigneePair(r.Context(), r, uuidToString(p.WorkspaceID), i.AssigneeType, i.AssigneeID)
			task,e := h.dispatchProjectItem(r.Context(),tx,p,i,m.UserID,v,req.RequestID,status,msg,&result)
			if e != nil {return e}
'''+s[j:]
needle='''		writeJSON(w, 200, map[string]any{"version": v, "items": items})'''
assert s.count(needle)==1
s=s.replace(needle,'''		var automatic bool
		err=tx.QueryRow(r.Context(),`SELECT EXISTS(SELECT 1 FROM blueprint_dispatch_schedule WHERE project_id=$1)`,p.ID).Scan(&automatic)
		if err != nil {planWriteError(w,err);return}
		writeJSON(w, 200, map[string]any{"version": v, "items": items, "automatic":automatic})''')
needle='''		if active && reason == "" {'''
assert s.count(needle)==1
s=s.replace(needle,'''		if i.TriageState.Valid {
			reason = "任务仍在分诊"
		}
		if p.Status != "planned" && p.Status != "in_progress" {
			reason = "项目当前不可推进"
		}
'''+needle)
p.write_text(s)

# Filter claims before the row lock so a task waiting on an upstream delivery
# does not block the runtime from claiming other jobs.
for path in ('pkg/db/queries/agent.sql','pkg/db/generated/agent.sql.go'):
    p=server/path
    s=p.read_text()
    needle="      AND atq.status = 'queued'\n      AND (atq.context->>'wakeup_id'"
    assert s.count(needle)==1
    s=s.replace(needle,"""      AND atq.status = 'queued'
      AND (atq.issue_id IS NULL OR atq.trigger_comment_id IS NOT NULL OR blueprint_run_can_start(atq.issue_id))
      AND (atq.context->>'wakeup_id'""")
    p.write_text(s)

p=server/'internal/handler/daemon.go'
s=p.read_text()
start=s.index('\t// Fold in the workspace MCP servers')
end=s.index('\t// Layer the per-task overlay',start)
personal_merge=s[start:end]
s=s[:start]+'''	// Team library credentials stay behind the run-scoped gateway.
	space, spaceErr := h.Queries.GetWorkspace(r.Context(), agent.WorkspaceID)
	personalSpace := spaceErr == nil && space.Kind == "personal"
	if personalSpace {
'''+personal_merge+'''	}
'''+s[end:]
needle='if composioMCPEnabled && len(task.RuntimeMcpOverlay) > 0 {'
assert s.count(needle)==1
s=s.replace(needle,'if personalSpace && composioMCPEnabled && len(task.RuntimeMcpOverlay) > 0 {')
start=s.index('func (h *Handler) StartTask(')
i=s.index('\t\tif errors.Is(err, pgx.ErrNoRows) {',s.index('slog.Warn("start task failed"',start))
s=s[:i]+'''		if writeIssueReviewGuardError(w,err) {return}
'''+s[i:]
p.write_text(s)

p=server/'internal/service/project_blueprint.go'
s=p.read_text()
needle='type BlueprintPreview struct {'
assert s.count(needle)==1
s=s.replace(needle,needle+'\n\tAutomaticAgentCount int `json:"automatic_agent_count"`')
needle='\treturn d, preview, nil\n}'
assert s.count(needle)==1
s=s.replace(needle,'''	nodes := make(map[string]projectplan.Node,len(d.Graph.Nodes))
	for _, node := range d.Graph.Nodes { nodes[node.ID]=node }
	for _, node := range d.Graph.Nodes {
		if (node.AssigneeType!="agent" && node.AssigneeType!="squad") || node.AssigneeID=="" ||
			(p.Status!="planned" && p.Status!="in_progress") {
			continue
		}
		issue := actual[node.IssueID]
		if node.IssueID!="" && (issue.Status!="todo" && issue.Status!="backlog" || issue.TriageState.Valid || active[node.IssueID]) {
			continue
		}
		if node.IssueID!="" {
			var review bool
			if err=tx.QueryRow(ctx,`SELECT EXISTS(SELECT 1 FROM blueprint_prerequisite_review WHERE issue_id=$1)`,issue.ID).Scan(&review);err!=nil {
				return d,preview,err
			}
			if review {continue}
		}
		ready:=true
		for _, edge := range d.Graph.Edges {
			if edge.To!=node.ID {continue}
			up:=actual[nodes[edge.From].IssueID]
			if up.Status!="done" {ready=false;break}
			var allowed bool
			if err=tx.QueryRow(ctx,`SELECT NOT EXISTS(SELECT 1 FROM blueprint_prerequisite_review WHERE issue_id=$1)
				AND (NOT $2::boolean OR issue_has_covered_delivery($1))`,up.ID,edge.RequiresDelivery).Scan(&allowed);err!=nil {
				return d,preview,err
			}
			if !allowed {ready=false;break}
		}
		if ready {preview.AutomaticAgentCount++}
	}
	return d, preview, nil
}''')
p.write_text(s)

# Restrict writes on an existing blueprint to its project lead or team admins.
p=server/'internal/handler/project_blueprint.go'
s=p.read_text()
s=s.replace('h.projectAccess(w, r, create, false)', 'h.projectAccess(w, r, create, create)', 1)
start=s.index('func (h *Handler) SaveBlueprintDraft(')
s=s[:start]+s[start:].replace('h.projectAccess(w, r, true, false)', 'h.projectAccess(w, r, true, true)', 1)
p.write_text(s)

# Sidecar planning results stay private until the author adopts them into the draft.
p=server/'internal/handler/project_planning.go'
s=p.read_text()
s=s.replace('type planningInput struct {','type planningInput struct {\n\tPrivate bool `json:"private,omitempty"`',1)
s=s.replace('type planningResponse struct {','type planningResponse struct {\n\tPrivate bool `json:"private,omitempty"`',1)
s=s.replace("COALESCE(input->>'topic_id','') FROM project_planning_request","COALESCE(input->>'topic_id',''), COALESCE(input->>'private'='true',false) FROM project_planning_request",1)
s=s.replace('&item.ConclusionDraft, &item.TopicID)', '&item.ConclusionDraft, &item.TopicID, &item.Private)',1)
start=s.index('func (h *Handler) ProjectPlanning(')
i=s.index('\t\trows, err := h.DB.Query(',start)
s=s[:i]+'''		actor, _ := h.resolveActor(r, requestUserID(r), uuidToString(p.WorkspaceID))
		var privateViewer pgtype.UUID
		if actor == "member" && m.Role != "guest" { privateViewer = m.UserID }
'''+s[i:]
needle="AND COALESCE(input->>'purpose','blueprint')<>'task_draft' ORDER BY created_at DESC LIMIT 30`, p.ID, p.WorkspaceID)"
assert s.count(needle)==1
s=s.replace(needle,"AND COALESCE(input->>'purpose','blueprint')<>'task_draft' AND (input->>'private' IS DISTINCT FROM 'true' OR created_by=$3) ORDER BY created_at DESC LIMIT 30`, p.ID, p.WorkspaceID, privateViewer)")
i=s.index('\t\tInputHash',start)
s=s[:i]+'\t\tPrivate bool `json:"private"`\n'+s[i:]
needle='\tif req.Purpose == "blueprint" && req.Scope !='
i=s.index(needle,start)
s=s[:i]+'''	if req.Purpose == "blueprint" && !roleAllowed(m.Role, "owner", "admin") &&
		!(p.LeadType.String == "member" && p.LeadID == m.UserID) {
		writeError(w, http.StatusForbidden, "仅项目负责人或团队管理员可以调整蓝图草案")
		return
	}
	if req.Private && (req.AgentID != "work" || req.Purpose != "blueprint") {
		writeError(w, http.StatusUnprocessableEntity, "私密蓝图建议仅由团队 Work 生成")
		return
	}
'''+s[i:]
s=s.replace('input := planningInput{Purpose: req.Purpose,', 'input := planningInput{Private: req.Private, Purpose: req.Purpose,',1)
i=s.index('func (h *Handler) ApplyProjectSuggestion(')
a,b=s[:i],s[i:]
b=b.replace('h.projectAccess(w, r, true, false)','h.projectAccess(w, r, true, true)',1)
needle='SELECT input,result,status,applied FROM project_planning_request WHERE id=$1 AND project_id=$2 AND workspace_id=$3 FOR UPDATE`, id, p.ID, p.WorkspaceID)'
assert b.count(needle)==1
b=b.replace(needle,"SELECT input,result,status,applied FROM project_planning_request WHERE id=$1 AND project_id=$2 AND workspace_id=$3 AND (input->>'private' IS DISTINCT FROM 'true' OR created_by=$4) FOR UPDATE`, id, p.ID, p.WorkspaceID, m.UserID)")
p.write_text(a+b)

# Both voluntary leave and administrator removal use the same revocation transaction.
p=server/'internal/handler/workspace_revoke.go'
s=p.read_text()
start=s.index('\n\tif len(runtimes) > 0 {')
end=s.index('\n\t\tresult.OfflineRuntimeIDs,',start)
s=s[:start]+'''
	agents, err := prepareDepartingMemberAgents(ctx, tx, workspaceID, userID, archivedBy)
	if err != nil {
		return empty, err
	}
	runtimeIDs := make([]pgtype.UUID, 0, len(runtimes))
	daemonIDs := make([]string, 0, len(runtimes))
	for _, runtime := range runtimes {
		runtimeIDs = append(runtimeIDs, runtime.ID)
		if runtime.DaemonID.Valid && runtime.DaemonID.String != "" {
			daemonIDs = append(daemonIDs, runtime.DaemonID.String)
		}
	}
	if err := recordMemberDepartureNotices(ctx, tx, workspaceID, userID, agents, runtimeIDs); err != nil {
		return empty, err
	}
	if len(agents) > 0 {
		result.ArchivedAgents, err = qtx.ArchiveAgentsByIDs(ctx, db.ArchiveAgentsByIDsParams{
			ArchivedBy: archivedBy, AgentIds: agents,
		})
		if err != nil {
			return empty, err
		}
	}
	if len(runtimeIDs) > 0 || len(agents) > 0 {
		result.CancelledTasks, err = qtx.CancelAgentTasksByRuntimeOrAgent(ctx, db.CancelAgentTasksByRuntimeOrAgentParams{
			RuntimeIds: runtimeIDs,
			AgentIds:   agents,
		})
		if err != nil {
			return empty, err
		}
		if err = service.SettleTerminalTaskState(ctx, qtx, result.CancelledTasks...); err != nil {
			return empty, err
		}
	}
	if len(runtimeIDs) > 0 {
		for _, id := range runtimeIDs {
			unbound, err := qtx.UnbindUserAgentsFromRuntime(ctx, id)
			if err != nil {
				return empty, err
			}
			for _, agent := range unbound {
				if !agent.ArchivedAt.Valid && agent.PermissionMode != "private" {
					result.SharedTeardown.UnboundAgents = append(result.SharedTeardown.UnboundAgents, agent)
				}
			}
		}
'''+s[end:]
needle='\tif err := qtx.DeleteMember(ctx, memberID); err != nil {'
assert s.count(needle)==1
s=s.replace(needle,'''	if _, err := tx.Exec(ctx, `DELETE FROM inbox_item WHERE workspace_id=$1 AND recipient_type='member' AND recipient_id=$2`,
		workspaceID, userID); err != nil {
		return empty, err
	}
'''+needle)
s=s.replace('return len(r.Runtimes) == 0 && r.SharedRuntimeCount == 0',
            'return len(r.Runtimes) == 0 && r.SharedRuntimeCount == 0 && len(r.ArchivedAgents) == 0')
needle='\tfor _, agent := range result.ArchivedAgents {\n\t\th.publish('
assert s.count(needle)==1
s=s.replace(needle,'''	for _, agent := range result.ArchivedAgents {
		if agent.PermissionMode == "private" {
			continue
		}
		h.publish(''')
s=s.replace('every\n// agent pinned to one of those runtimes is archived, every',
            'every\n// private agent owned by the leaver is archived, shared agents are detached, every')
p.write_text(s)

# A paused MCP confirmation belongs to a live run and must also be stopped
# when its runtime is revoked. The existing confirmation sweep withdraws it.
for filename in ('pkg/db/generated/runtime.sql.go', 'pkg/db/queries/runtime.sql'):
    p=server/filename
    s=p.read_text()
    start=s.index('-- name: CancelAgentTasksByRuntimeOrAgent :many')
    end=s.index('RETURNING',start)
    head=s[start:end]
    assert head.count("'deferred')")==1
    s=s[:start]+head.replace("'deferred')","'deferred','waiting_mcp_confirmation')")+s[end:]
    p.write_text(s)
