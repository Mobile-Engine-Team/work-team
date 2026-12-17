"""Apply small integration hooks to the version-locked upstream Go sources."""
from pathlib import Path
import sys
root = Path(sys.argv[1])
def edit(file, old, new):
    p = root / file
    s = p.read_text()
    assert s.count(old) == 1, (file, old, s.count(old))
    p.write_text(s.replace(old, new))
def edit_if(file, old, new):
    p = root / file
    s = p.read_text()
    if s.count(old) == 1:
        p.write_text(s.replace(old, new))
        return True
    return False
for path, struct in [('internal/handler/agent.go','AgentTaskResponse'), ('internal/daemon/types.go','Task')]:
    edit(path,'import (','import (\n "github.com/multica-ai/multica/server/internal/workdispatch"')
    edit(path,'type '+struct+' struct {','type '+struct+' struct {\n WorkRequest *workdispatch.Request `json:"work_request,omitempty"`')
p='internal/handler/daemon.go'
edit(p,'import (','import (\n "github.com/multica-ai/multica/server/internal/workdispatch"')
edit(p,'// Catch-all workspace isolation check.', '''if onlineWork() && !task.IssueID.Valid && !task.ChatSessionID.Valid && !task.AutopilotRunID.Valid && !hasQuickCreate {
        var raw []byte
        err := h.DB.QueryRow(r.Context(), `SELECT i.body FROM work_daemon_input i JOIN agent a ON a.id=$2 AND a.system_key='mobilework' JOIN agent_runtime rt ON rt.id=a.runtime_id AND rt.workspace_id=a.workspace_id WHERE i.task_id=$1 AND i.expires_at>now() AND a.runtime_id=$3 AND rt.provider='mc' AND rt.runtime_mode='local'`, task.ID,task.AgentID,task.RuntimeID).Scan(&raw)
        if err == nil { var request workdispatch.Request; if json.Unmarshal(raw,&request)==nil && request.Workspace==runtimeWorkspaceID {resp.WorkRequest=&request;resp.WorkspaceID=request.Workspace} }
    }
    // Catch-all workspace isolation check.''')
p='internal/daemon/daemon.go'
edit(p,'taskCtx = execenv.ApplyPreparedSkillNames(taskCtx, env.PreparedSkillNames)', '''if task.WorkRequest!=nil { return d.runManagedWork(ctx,task,provider) }
    taskCtx = execenv.ApplyPreparedSkillNames(taskCtx, env.PreparedSkillNames)''')
p='internal/handler/workbench.go'
edit(p,'ctx, cancel := context.WithTimeout(context.Background(), 180*time.Second)','ctx, cancel := context.WithTimeout(context.Background(), mobilework.TurnTimeout())')
edit(p,'runtimeStatus := h.workRuntimeStatus()', '''runtimeStatus := "offline"
    assistantReady := h.workspaceWorkReady(r.Context(), m.WorkspaceID)
    modelReady := assistantReady
    if assistantReady { runtimeStatus = "ready" }''')
edit(p,'"modelReady": h.workModelAccepting(), "assistantReady": workAssistantAccepting()', '"modelReady": modelReady, "assistantReady": assistantReady')
edit(p, """if req.SourceViewID != "" || req.SourcePinID != "" {
				model, err = h.WorkbenchPi.Select("")
				if err == nil {
					err = h.WorkbenchPi.RequireReady()
				}
			} else {
				model, err = mobilework.ResolveModel(h.workspaceWorkModel(r.Context(), uuidToString(m.WorkspaceID)))
			}""", "model, err = mobilework.HostedModel()")
edit('cmd/server/main.go','go h.WorkbenchPi.Warmup(sweepCtx)','if os.Getenv("WORKBENCH_ONLINE")!="1" { go h.WorkbenchPi.Warmup(sweepCtx) }')

edit('internal/handler/daemon.go','h.TaskService.ReportProgress(r.Context(), taskID, workspaceID, req.Summary, req.Step, req.Total)','''if onlineWork() && strings.HasPrefix(req.Summary,"work-partial:") { tag,err:=h.DB.Exec(r.Context(),`UPDATE work_daemon_input SET partial=$2,seq=$3 WHERE task_id=$1 AND body->>'Kind'='view' AND seq<$3`, taskID,strings.TrimPrefix(req.Summary,"work-partial:"),req.Step);if err!=nil || tag.RowsAffected()!=1{writeError(w,409,"stale progress");return};writeJSON(w,200,map[string]string{"status":"ok"});return }
 h.TaskService.ReportProgress(r.Context(), taskID, workspaceID, req.Summary, req.Step, req.Total)''')
edit(p,'model, ready := h.readyWorkModel(w)','''model, ready := "explicit-mock", true
    if !mockWork() {
        var modelErr error
        model, modelErr = mobilework.HostedModel()
        ready = modelErr == nil
        if !ready { writeError(w,503,modelErr.Error()) }
    }''')

edit('internal/service/task.go','// Quick-create tasks have no issue / chat / autopilot link — workspace','''if !task.IssueID.Valid && !task.ChatSessionID.Valid && !task.AutopilotRunID.Valid && len(task.Context)>0 {var marker struct{Type string `json:"type"`};if json.Unmarshal(task.Context,&marker)==nil && marker.Type=="workbench_turn"{a,e:=s.Queries.GetAgent(ctx,task.AgentID);if e!=nil{return TaskScope{},e};if a.SystemKey.String=="mobilework" {return TaskScope{WorkspaceID:util.UUIDToString(a.WorkspaceID)},nil}}}
    // Quick-create tasks have no issue / chat / autopilot link — workspace''')

edit("pkg/agent/mc.go", '\t\tcase "error":\n\t\t\tresult.Error = "Mobile Coder reported a session error"', '\t\tcase "error":\n\t\t\t// MC 1.3.6 can emit an abort during shutdown after a productive\n\t\t\t// terminal stop. A real process cancellation is checked after Wait.\n\t\t\tif finished && stepProducedText && event.SessionID == result.SessionID && event.Error != nil && event.Error.Name == "MessageAbortedError" { continue }\n\t\t\tresult.Error = "Mobile Coder reported a session error"')

edit_if('internal/handler/workbench.go','fallbackErr := mockWorkbench(corpus, prompt, base)','fallbackErr := h.viewFallback(ctx,m,corpus,prompt,base)')
edit('internal/handler/agent.go','targetRuntimeID := existing.RuntimeID\n\ttargetProvider := ""\n\tif req.RuntimeID != nil {','''targetRuntimeID := existing.RuntimeID
    targetProvider := ""
    if req.RuntimeID != nil && existing.SystemKey.String == "mobilework" {
        writeError(w,403,"内置团队助手固定在团队云端执行节点。")
        return
    }
    if req.RuntimeID != nil {''')
# Built-in Work has no personal owner. Binding the caller's own private
# endpoint shares it for workspace Work by default.
edit('internal/handler/agent.go',
     '''\tif runtime.Visibility == "private" && !service.RuntimeAllowsUser(runtime, existing.OwnerID) {\n\t\t\twriteError(w, http.StatusForbidden, "this runtime is private; its owner must grant the agent owner access")\n\t\t\treturn\n\t\t}''',
     '''\tif runtime.Visibility == "private" && !service.RuntimeAllowsUser(runtime, existing.OwnerID) {\n\t\t\tif existing.SystemKey.Valid && existing.SystemKey.String == "mobilework" && uuidToString(runtime.OwnerID) == requestUserID(r) {\n\t\t\t\tshared, shareErr := h.Queries.UpdateAgentRuntimeVisibility(r.Context(), db.UpdateAgentRuntimeVisibilityParams{ID: runtime.ID, Visibility: "public", SharedWith: []pgtype.UUID{}})\n\t\t\t\tif shareErr != nil { writeError(w, http.StatusInternalServerError, "failed to share runtime for Work"); return }\n\t\t\t\truntime = shared\n\t\t\t} else {\n\t\t\t\twriteError(w, http.StatusForbidden, "this runtime is private; its owner must grant the agent owner access")\n\t\t\t\treturn\n\t\t\t}\n\t\t}''')
edit('internal/handler/agent.go',
     '''\tif runtime.Visibility == "private" && !service.RuntimeAllowsUser(runtime, existing.OwnerID) {\n\t\t\twriteError(w, http.StatusForbidden, "the agent owner does not have access to this runtime")\n\t\t\treturn\n\t\t}''',
     '''\tif runtime.Visibility == "private" && !service.RuntimeAllowsUser(runtime, existing.OwnerID) {\n\t\t\tif existing.SystemKey.Valid && existing.SystemKey.String == "mobilework" && uuidToString(runtime.OwnerID) == requestUserID(r) {\n\t\t\t\tshared, shareErr := updateQueries.UpdateAgentRuntimeVisibility(r.Context(), db.UpdateAgentRuntimeVisibilityParams{ID: runtime.ID, Visibility: "public", SharedWith: []pgtype.UUID{}})\n\t\t\t\tif shareErr != nil { writeError(w, http.StatusInternalServerError, "failed to share runtime for Work"); return }\n\t\t\t\truntime = shared\n\t\t\t} else {\n\t\t\t\twriteError(w, http.StatusForbidden, "the agent owner does not have access to this runtime")\n\t\t\t\treturn\n\t\t\t}\n\t\t}''')

p='internal/workbench/dynamic_generate.go'
# Local override may already ship DynamicRunner + RuntimeName(); only patch
# the upstream-shaped file when those strings are still present.
src = (root / p).read_text()
if 'pi *Pi, c Corpus' in src:
    edit(p, 'pi *Pi, c Corpus', 'pi DynamicRunner, c Corpus')
if 'Runtime: "pi@0.84.2"' in src:
    edit(p, 'Runtime: "pi@0.84.2"', 'Runtime: pi.RuntimeName()')

edit('internal/daemon/project_planning.go', 'import (', 'import (\n "github.com/multica-ai/multica/server/internal/mobilework"')

edit('internal/daemon/project_planning.go', 'if request.Purpose == "task_draft" || request.Purpose == "model_probe" {', 'if provider == "mc" && os.Getenv("WORKBENCH_WORK_MC_PATH") != "" && (request.Purpose == "task_draft" || request.Purpose == "model_probe") {\n                output, err = mobilework.Answer(runCtx, "Follow the supplied read-only request. Return only the requested response.", "", request.Prompt, model)\n            } else if request.Purpose == "task_draft" || request.Purpose == "model_probe" {')

# --- Unify personal Work onto one agent loop (no chat/view/work router) ---
wb = root / 'internal/handler/workbench.go'
text = wb.read_text()
if 'runPersonalWorkLoop(ctx, m, conversation, projectID, prompt, chatHistory' in text and 'turn := mobilework.Turn{Kind: "view"}' not in text:
    print('unify-loop already applied')
else:
    start = text.find('\t\t\tturn := mobilework.Turn{Kind: "view"}')
    if start < 0:
        raise SystemExit('unify-loop: turn router marker not found')
    end_marker = '\tif err == nil {\n\t\terr = check()'
    end = text.find(end_marker, start)
    if end < 0:
        raise SystemExit('unify-loop: end marker not found')
    # Close the nests that previously wrapped the turn router (preferences / mock-else).
    replacement = '''\t\t\tif err == nil {
\t\t\t\tresult, err = h.runPersonalWorkLoop(ctx, m, conversation, projectID, prompt, chatHistory+"\\n"+input, corpus, model, progress, base)
\t\t\t\tif err != nil || (strings.TrimSpace(result.Markdown) == "" && (result.Dynamic == nil || !result.CanPinBoard())) {
\t\t\t\t\tif fallback, fallbackErr := h.viewFallback(ctx, m, corpus, prompt, base); fallbackErr == nil {
\t\t\t\t\t\tif err != nil || strings.TrimSpace(result.Markdown) == "" {
\t\t\t\t\t\t\tresult, err = fallback, nil
\t\t\t\t\t\t}
\t\t\t\t\t}
\t\t\t\t}
\t\t\t}
\t\t}
\t}
'''
    wb.write_text(text[:start] + replacement + text[end:])
    print('unified personal Work onto runPersonalWorkLoop')

# Keep private room material in read-only, owner-bound Work turns.
p = 'internal/handler/workbench.go'
edit(p, 'var result workbench.Result\n\taction, _ := workAction(prompt)', '''var result workbench.Result
    privateAnswer := false
    action, _ := workAction(prompt)''')
edit(p, 'if err == nil && action != "" && pinID == "" {\n\t\tresult = workActionResult', '''if err == nil && action == "" && pinID == "" && projectID == "" && conversation != "" && (len(bases) == 0 || bases[0] == nil) {
        result, privateAnswer, err = h.privateWorkbenchAnswer(ctx, m, id, conversation, prompt, input, chatHistory, model, corpus)
    }
    if privateAnswer {
        if err == nil { err = h.validateWorkbenchPrivateSources(ctx, id) }
    } else if err == nil && action != "" && pinID == "" {
        result = workActionResult''')
edit(p, 'msg.Result = benchDecodeResult(raw)\n\treturn msg, err', '''if err == nil && raw != nil {
        var e = h.validateWorkbenchPrivateSources(ctx, id)
        if e != nil {
            msg.Status, msg.Error = "unavailable", "私密群聊来源已不可访问"
            raw = nil
        }
    }
    msg.Result = benchDecodeResult(raw)
    return msg, err''')
edit(p, "FROM workbench_message WHERE conversation_id=$1 AND workspace_id=$2 AND owner_id=$3 AND status='completed' AND scope_project_id",
     "FROM workbench_message WHERE conversation_id=$1 AND workspace_id=$2 AND owner_id=$3 AND status='completed' AND cardinality(source_room_ids)=0 AND scope_project_id")
edit(p, 'if status == "completed" && result.Action == "" {', 'if status == "completed" && result.Action == "" && !privateAnswer {')
edit(p, "result=COALESCE($3,result),error=$4,progress='',updated_at=now() WHERE id=$1 AND status='running'",
     """result=CASE WHEN work_history_sources_visible(workspace_id,owner_id,source_room_ids) THEN COALESCE($3,result) ELSE NULL END,
        error=$4,progress='',updated_at=now() WHERE id=$1 AND status='running'""")

# ListAgents / ListAllAgents / GetAgent hide kind=system. Per-member Work used
# to be created as kind=system, so the directory never showed Work. Include
# system_key=mobilework even if a row is still kind=system (agent-builder
# carriers stay excluded — they are not mobilework).
for rel, old, new in [
    (
        'pkg/db/queries/agent.sql',
        "WHERE workspace_id = $1 AND archived_at IS NULL AND kind = 'user'",
        "WHERE workspace_id = $1 AND archived_at IS NULL AND (kind = 'user' OR system_key = 'mobilework')",
    ),
    (
        'pkg/db/queries/agent.sql',
        "WHERE workspace_id = $1 AND kind = 'user'",
        "WHERE workspace_id = $1 AND (kind = 'user' OR system_key = 'mobilework')",
    ),
    (
        'pkg/db/generated/agent.sql.go',
        "WHERE workspace_id = $1 AND archived_at IS NULL AND kind = 'user'",
        "WHERE workspace_id = $1 AND archived_at IS NULL AND (kind = 'user' OR system_key = 'mobilework')",
    ),
    (
        'pkg/db/generated/agent.sql.go',
        "WHERE workspace_id = $1 AND kind = 'user'\\nORDER BY created_at ASC",
        "WHERE workspace_id = $1 AND (kind = 'user' OR system_key = 'mobilework')\\nORDER BY created_at ASC",
    ),
]:
    edit_if(rel, old, new)

# Read-only unified session directory for CLI and all chat entry points.
edit('cmd/server/router.go', 'r.Get("/api/workbench/search", h.SearchWorkspace)', 'r.Get("/api/workbench/search", h.SearchWorkspace)\n            r.Get("/api/workbench/sessions", h.UnifiedSessions)\n            r.Get("/api/workbench/sessions/{id}", h.UnifiedSession)')

# A running, owner-bound managed Work turn inherits its invoking member's
# business-object permissions on a closed route list. All other task tokens
# keep normal agent identity; workspace binding is checked before delegation.
edit('internal/middleware/auth.go',
     'r.Header.Set("X-Actor-Source", "task_token")\n\t\t\t\tnext.ServeHTTP(w, r)',
     '''r.Header.Set("X-Actor-Source", "task_token")
                if managedWorkHostPath(r) {
                    managed, allowed := queries.ManagedWorkHostAccess(r.Context(), tt)
                    if managed && !allowed { http.Error(w, `{"error":"Work host permission expired or revoked"}`, http.StatusForbidden); return }
                    if allowed {
                    r.Header.Del("X-Agent-ID")
                    r.Header.Del("X-Task-ID")
                    r.Header.Set("X-Actor-Source", "work_host")
                    }
                }
                next.ServeHTTP(w, r)''')

# Ordinary task-token selector fixtures now also answer the managed delegation
# lookup. They represent ordinary agents, so delegation must remain false.
edit('internal/middleware/task_token_workspace_test.go',
     'switch {\n\tcase strings.Contains(sql, "name: GetTaskTokenByHash"):',
     'switch {\n case strings.Contains(sql,"FROM agent_task_queue t JOIN agent a"):\n  return fakeRow{scan:func(dest ...any){*dest[0].(*bool)=false;*dest[1].(*bool)=false}}\n case strings.Contains(sql, "name: GetTaskTokenByHash"):')

# A hosted Work CLI is not a browser session. Pin its workspace and never
# delegate writes or expose the human decision endpoint to it.
edit('internal/middleware/auth.go','// Sliding session: a browser', '''if workspace, delegated := claims["work_read_workspace"].(string); delegated {
                if workspace == "" || r.Method != http.MethodGet || !managedWorkHostPath(r) || (r.Header.Get("X-Workspace-ID")!="" && r.Header.Get("X-Workspace-ID")!=workspace) {
                    http.Error(w, `{"error":"Work is read-only; submit a confirmation card"}`, http.StatusForbidden); return
                }
                r.Header.Set("X-Workspace-ID",workspace)
                r.Header.Set("X-Actor-Source","work_host")
                next.ServeHTTP(w,r);return
            }
            // Sliding session: a browser''')

# Check the real team binding even when a caller skips the client onboarding UI.
edit('internal/handler/workbench.go', 'var req struct {\n\t\tFiles          []workInput', '''if !mockWork() && !h.workspaceWorkReady(r.Context(), m.WorkspaceID) {
        writeError(w,409,"请先完成团队助手运行验证"); return
    }
    var req struct {
        Files          []workInput''')

# Team setup is outside the business surface so a new administrator can
# activate a workspace before its issue/chat/agent routes become available.
edit('cmd/server/router.go', '''\t\t\tr.Use(middleware.RequireWorkspaceMember(queries))

\t\t\t// Assignee frequency''', '''\t\t\tr.Use(middleware.RequireWorkspaceMember(queries))
            r.Use(h.RequireTeamActivation)

\t\t\t// Assignee frequency''')
