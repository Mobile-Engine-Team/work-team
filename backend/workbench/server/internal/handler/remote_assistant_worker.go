package handler

import (
	"bytes"
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/remoteassistant"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/dbid"
)

type remoteWorkerKey struct{}

type remoteWorkerIdentity struct {
	workspace pgtype.UUID
	runtime   pgtype.UUID
}

func remoteWorkerFrom(ctx context.Context) (remoteWorkerIdentity, bool) {
	worker, ok := ctx.Value(remoteWorkerKey{}).(remoteWorkerIdentity)
	return worker, ok
}

func (h *Handler) RemoteAssistantWorker(w http.ResponseWriter, r *http.Request) {
	ws, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "workspace"), "workspace")
	if !ok {
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "node"), "node")
	if !ok {
		return
	}
	token := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
	instance := r.Header.Get("X-Remote-Assistant-Instance")
	if !strings.HasPrefix(token, remoteassistant.TokenPrefix) || len(token) != len(remoteassistant.TokenPrefix)+64 || !parseUUID(instance).Valid {
		writeError(w, http.StatusUnauthorized, "无效的远程助手凭证")
		return
	}
	ctx := r.Context()
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		writeError(w, 503, "远程助手暂不可用")
		return
	}
	defer tx.Rollback(ctx)
	var hash, current string
	var limit int
	var enabled, fresh bool
	err = tx.QueryRow(ctx, `SELECT token_hash,coalesce(active_instance,''),max_concurrent_tasks,enabled,
	    coalesce(last_heartbeat_at>now()-make_interval(secs => $3),false)
	    FROM remote_assistant_node WHERE workspace_id=$1 AND id=$2 FOR UPDATE`, ws, id, remoteassistant.LeaseSeconds).
		Scan(&hash, &current, &limit, &enabled, &fresh)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && subtle.ConstantTimeCompare([]byte(hash), []byte(auth.HashToken(token))) != 1) {
		writeError(w, 401, "无效的远程助手凭证")
		return
	}
	if err != nil {
		writeError(w, 503, "远程助手暂不可用")
		return
	}
	if !enabled {
		writeError(w, 403, "远程助手已停用")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, remoteassistant.MaxPayload)
	if chi.URLParam(r, "action") == "heartbeat" {
		var cap remoteassistant.Capabilities
		if err := json.NewDecoder(r.Body).Decode(&cap); err != nil ||
			(cap.Harness != "chat-completions" && cap.Harness != "unified" && cap.Harness != "mobilework") ||
			len([]rune(cap.Model)) > 120 {
			writeError(w, 422, "无效的远程助手能力")
			return
		}
		// Only block when another live instance already holds the lease.
		// Fresh claim stamps last_heartbeat_at without active_instance; empty
		// current must still allow the first runner heartbeat.
		if fresh && current != "" && current != instance {
			writeError(w, 409, "此远程助手已有运行实例")
			return
		}
		if current != "" && current != instance {
			if err = remoteAssistantOffline(ctx, tx, id); err != nil {
				writeError(w, 503, "无法回收旧实例任务")
				return
			}
		}
		raw, _ := json.Marshal(cap)
		_, err = tx.Exec(ctx, `UPDATE remote_assistant_node SET active_instance=$2,last_heartbeat_at=now(),capabilities=$3::jsonb WHERE id=$1`, id, instance, raw)
		if err == nil {
			_, err = tx.Exec(ctx, `UPDATE agent_runtime SET status='online',last_seen_at=now(),updated_at=now() WHERE id=$1`, id)
		}
		if err == nil {
			err = tx.Commit(ctx)
		}
		if err != nil {
			writeError(w, 503, "无法记录远程助手心跳")
			return
		}
		writeJSON(w, 200, map[string]int{"max_concurrency": limit})
		return
	}
	if !fresh || current != instance {
		writeError(w, 409, "请先注册并上报心跳")
		return
	}
	// Only the authenticated holder may give up a live lease. A crashed
	// process still follows the ordinary heartbeat expiry path.
	if chi.URLParam(r, "action") == "disconnect" {
		_, err = tx.Exec(ctx, `UPDATE remote_assistant_node SET active_instance=NULL,last_heartbeat_at=now()-make_interval(secs => $2) WHERE id=$1`, id, remoteassistant.LeaseSeconds)
		if err == nil {
			err = remoteAssistantOffline(ctx, tx, id)
		}
		if err == nil {
			err = tx.Commit(ctx)
		}
		if err != nil {
			writeError(w, 503, "无法释放运行实例")
			return
		}
		w.WriteHeader(http.StatusNoContent)
		return
	}
	identity := remoteWorkerIdentity{workspace: ws, runtime: id}
	ctx = context.WithValue(middleware.WithDaemonContext(ctx, uuidToString(ws), uuidToString(id)), remoteWorkerKey{}, identity)
	r = r.WithContext(ctx)
	if chi.URLParam(r, "action") == "claim" {
		h.claimRemoteAssistantTask(w, r, tx, identity, limit)
		return
	}
	h.remoteAssistantTaskCallback(w, r, identity)
}

func remoteTaskOriginator(t db.AgentTaskQueue) pgtype.UUID {
	if t.OriginatorUserID.Valid {
		return t.OriginatorUserID
	}
	return t.InitiatorUserID
}

func (h *Handler) remoteAssistantTaskAgent(ctx context.Context, t db.AgentTaskQueue, i remoteWorkerIdentity) (db.Agent, bool, error) {
	a, err := h.Queries.GetAgent(ctx, t.AgentID)
	if err != nil {
		return a, false, err
	}
	if remoteAssistantRunAllowed(a, t, i.workspace, i.runtime) != nil {
		return a, false, nil
	}
	actor := uuidToString(remoteTaskOriginator(t))
	return a, actor != "" && h.canInvokeAgent(ctx, a, "member", actor, actor, uuidToString(i.workspace)), nil
}

func (h *Handler) claimRemoteAssistantTask(w http.ResponseWriter, r *http.Request, tx pgx.Tx, i remoteWorkerIdentity, limit int) {
	ctx := r.Context()
	empty := func() { writeJSON(w, 200, map[string]any{"task": nil}) }
	var active int
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM agent_task_queue WHERE runtime_id=$1
	    AND (status='running' OR (status='dispatched' AND dispatched_at>now()-interval '90 seconds'))`, i.runtime).Scan(&active); err != nil {
		writeError(w, 503, "无法读取远程助手队列")
		return
	}
	if active >= limit {
		empty()
		return
	}
	runtime, err := h.Queries.GetAgentRuntime(ctx, i.runtime)
	if err != nil {
		writeError(w, 503, "无法读取远程助手运行时")
		return
	}
	if !h.daemonDispatchAllowed(ctx, runtime) {
		writeError(w, 403, "远程助手接入权限失效")
		return
	}
	task, err := h.TaskService.ClaimTaskForRuntime(ctx, i.runtime)
	if err != nil {
		writeError(w, 503, "无法认领远程助手任务")
		return
	}
	if task == nil {
		empty()
		return
	}
	release := func() {
		_, _ = h.TaskService.RequeueTaskAfterClaimFailure(context.WithoutCancel(ctx), *task)
		writeError(w, 503, "无法准备远程助手任务")
	}
	_, allowed, err := h.remoteAssistantTaskAgent(ctx, *task, i)
	if err != nil {
		release()
		return
	}
	if !allowed {
		if _, err = h.TaskService.CancelTask(ctx, task.ID); err != nil {
			release()
			return
		}
		empty()
		return
	}
	ws, id := uuidToString(i.workspace), uuidToString(i.runtime)
	if len(task.CoalescedCommentIds) > 0 {
		handled, failure := h.repairStaleCommentPlanIfNeeded(ctx, task, ws)
		if handled {
			if failure != nil {
				writeError(w, failure.status, failure.message)
				return
			}
			empty()
			return
		}
	}
	resp, comments, snapshot, _, _, failure := h.buildClaimedTaskResponse(r, task, runtime, id, ws)
	if failure != nil {
		if failure.settled {
			empty()
			return
		}
		writeError(w, failure.status, failure.message)
		return
	}
	input, err := h.remoteAssistantInput(ctx, *task, resp, ws)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			if _, err = h.TaskService.CancelTask(ctx, task.ID); err == nil {
				empty()
				return
			}
		}
		release()
		return
	}
	if resp.Agent == nil || resp.DispatchedAt == nil {
		release()
		return
	}
	rawTaskToken, tokErr := remoteAssistantToken()
	if tokErr != nil {
		release()
		return
	}
	originator := remoteTaskOriginator(*task)
	tokenParams := db.CreateTaskTokenParams{
		ID:          dbid.NewV7(),
		TokenHash:   auth.HashToken(rawTaskToken),
		TaskID:      task.ID,
		AgentID:     task.AgentID,
		WorkspaceID: i.workspace,
		UserID:      originator,
		ExpiresAt:   pgtype.Timestamptz{Time: time.Now().Add(2 * time.Hour), Valid: true},
	}
	_, err = h.TaskService.FinalizeTaskClaim(ctx, *task, tokenParams, comments,
		task.TriggerCommentID.Valid || len(task.CoalescedCommentIds) > 0,
		func(q *db.Queries, _ *db.CreateTaskTokenParams) error {
			a, err := q.GetAgentForUpdate(ctx, task.AgentID)
			if err != nil {
				return err
			}
			return remoteAssistantRunAllowed(a, *task, i.workspace, i.runtime)
		}, snapshot)
	if err != nil {
		release()
		return
	}
	// Load enabled workspace skills bound to this agent so the runner has
	// real, up-to-date team skills out of the box without hardcoding them.
	var taskSkills []remoteassistant.SkillFile
	if sRows, sErr := h.DB.Query(ctx, `SELECT s.name, s.content FROM agent_skill ags
		JOIN skill s ON s.id=ags.skill_id
		WHERE ags.agent_id=$1 AND ags.enabled AND s.workspace_id=$2
		ORDER BY s.name`, task.AgentID, i.workspace); sErr == nil {
		for sRows.Next() {
			var sf remoteassistant.SkillFile
			if sRows.Scan(&sf.Name, &sf.Content) == nil && sf.Name != "" {
				taskSkills = append(taskSkills, sf)
			}
		}
		sRows.Close()
	}
	instructions := strings.TrimSpace(resp.Agent.Instructions)
	out := remoteassistant.Task{
		ID:           resp.ID,
		WorkspaceID:  ws,
		AgentID:      uuidToString(task.AgentID),
		Model:        resp.Agent.Model,
		DispatchedAt: *resp.DispatchedAt,
		Instructions: instructions,
		Input:        input,
		APIToken:     rawTaskToken,
		Skills:       taskSkills,
	}
	writeJSON(w, 200, map[string]any{"task": out})
}

func (h *Handler) remoteAssistantInput(ctx context.Context, t db.AgentTaskQueue, resp AgentTaskResponse, ws string) (string, error) {
	data := []string{resp.WorkspaceContext, resp.ProjectTitle, resp.ProjectDescription}
	if t.IssueID.Valid {
		issue, err := h.Queries.GetIssueInWorkspace(ctx, db.GetIssueInWorkspaceParams{ID: t.IssueID, WorkspaceID: parseUUID(ws)})
		if err != nil {
			return "", err
		}
		data = append(data, issue.Title, issue.Description.String, resp.HandoffNote)
	}
	if t.ChatSessionID.Valid {
		origin := remoteTaskOriginator(t)
		// Room snapshots are bounded at their own trigger and checked against the
		// initiating member's current room access.
		var room, msg pgtype.UUID
		err := h.DB.QueryRow(ctx, `SELECT cm.room_id,cm.id FROM room_agent_turn turn
		    JOIN collaboration_message cm ON cm.id=turn.message_id WHERE turn.task_id=$1`, t.ID).Scan(&room, &msg)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return "", err
		}
		m := db.Member{WorkspaceID: parseUUID(ws), UserID: origin}
		if room.Valid {
			recent, err := h.roomRecentContext(ctx, m, room, uuidToString(msg))
			if err != nil {
				return "", err
			}
			data = append(data, recent)
		} else {
			recent, err := h.privateChatContext(ctx, m, t.ChatSessionID, uuidToString(t.ID))
			if err != nil {
				return "", err
			}
			data = append(data, recent, resp.ChatMessage)
		}
	}
	for _, comment := range resp.CoalescedComments {
		data = append(data, comment.Content)
	}
	data = append(data, resp.TriggerCommentContent, resp.QuickCreatePrompt, resp.AutopilotTitle, resp.AutopilotDescription)
	text := strings.Join(data, "\n\n")
	if chars := []rune(text); len(chars) > 100000 {
		text = string(chars[:100000])
	}
	return text, nil
}

func (h *Handler) remoteAssistantTaskCallback(w http.ResponseWriter, r *http.Request, i remoteWorkerIdentity) {
	ctx := r.Context()
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "taskId"), "task")
	if !ok {
		return
	}
	t, err := h.Queries.GetAgentTask(ctx, id)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && t.RuntimeID != i.runtime) {
		writeError(w, 404, "远程任务不存在")
		return
	}
	if err != nil {
		writeError(w, 503, "无法读取远程任务")
		return
	}
	_, allowed, err := h.remoteAssistantTaskAgent(ctx, t, i)
	if err != nil {
		writeError(w, 503, "无法读取远程任务授权")
		return
	}
	if !allowed {
		if t.Status == "running" || t.Status == "dispatched" {
			_, _ = h.TaskService.CancelTask(ctx, t.ID)
		}
		writeError(w, 403, "远程任务授权已失效")
		return
	}
	switch chi.URLParam(r, "action") {
	case "start":
		// The daemon start handler owns comment/blueprint/CAS transitions.
		h.StartTask(w, r)
	case "result":
		var result remoteassistant.Result
		if err := json.NewDecoder(r.Body).Decode(&result); err != nil {
			writeError(w, 400, "无效的任务结果")
			return
		}
		at, err := time.Parse(time.RFC3339Nano, result.DispatchedAt)
		if err != nil || !t.DispatchedAt.Valid || !t.DispatchedAt.Time.Equal(at) {
			writeError(w, 409, "任务认领已变更")
			return
		}
		if t.Status == "completed" || t.Status == "failed" {
			writeJSON(w, 200, map[string]string{"status": t.Status})
			return
		}
		if t.Status != "running" {
			writeError(w, 409, "任务已停止")
			return
		}
		var payload []byte
		if strings.TrimSpace(result.Output) == "" || result.Error != "" {
			message := strings.TrimSpace(result.Error)
			if message == "" {
				message = "远程助手未返回内容"
			}
			if chars := []rune(message); len(chars) > 500 {
				message = string(chars[:500])
			}
			payload, _ = json.Marshal(TaskFailRequest{Error: message})
		} else {
			payload, _ = json.Marshal(TaskCompleteRequest{Output: result.Output})
		}
		r.Body = io.NopCloser(bytes.NewReader(payload))
		r.ContentLength = int64(len(payload))
		if result.Error != "" || strings.TrimSpace(result.Output) == "" {
			h.FailTask(w, r)
			return
		}
		h.CompleteTask(w, r)
	case "status":
		h.GetTaskStatus(w, r)
	default:
		writeError(w, http.StatusNotFound, "远程助手操作不存在")
	}
}
