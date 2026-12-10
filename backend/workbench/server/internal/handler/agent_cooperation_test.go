package handler

import (
	"context"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/testutil"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestAgentCooperationDecision(t *testing.T) {
	for _, raw := range []string{`{}`, `{"respond":"true"}`, `{"reason":"missing"}`, `plain text`} {
		if ok, _, err := parseResponseDecision(raw); ok || err == nil {
			t.Fatalf("accepted malformed decision %s", raw)
		}
	}
	if ok, _, err := parseResponseDecision("```json\n{\"respond\":false,\"reason\":\"unrelated\"}\n```"); err != nil || ok {
		t.Fatal(ok, err)
	}
}
func TestPromptPatrolResults(t *testing.T) {
	allowed := map[string]bool{"task-a": true}
	if _, err := parsePatrolFindings(`{"findings":[{"kind":"issue","title":"风险","summary":"应核对","evidence_ids":["foreign"]}]}`, allowed); err == nil {
		t.Fatal("accepted foreign evidence")
	}
	if fs, err := parsePatrolFindings(`{"findings":[]}`, allowed); err != nil || len(fs) != 0 {
		t.Fatal(fs, err)
	}
	if _, err := parsePatrolFindings(`{"findings":[{"kind":"suggestion","title":"风险","summary":"应核对","evidence_ids":["task-a"]}]}`, allowed); err != nil {
		t.Fatal(err)
	}
	if _, err := parsePatrolReview(`{"suggest":false}`); err != nil {
		t.Fatal(err)
	}
	if _, err := parsePatrolReview(`{"suggest":true}`); err == nil {
		t.Fatal("accepted empty global advice")
	}
}
func TestAgentCooperationRoomLifecycle(t *testing.T) {
	ctx := context.Background()
	ws := dbfx.Workspace(t, "Responses", "response-"+uuid.NewString())
	f := testutil.New(testPool, ws, testUserID)
	member := f.Member(t, ws, testUserID, "owner")
	rt := f.Runtime(t, "Response runtime")
	a := f.Agent(t, "质量工程师", rt)
	b := f.Agent(t, "产品经理", rt)
	_ = f.Agent(t, "不在群聊", rt)
	room := f.Insert(t, "collaboration_room", testutil.Cols{"workspace_id": ws, "owner_id": testUserID, "kind": "group", "title": "验收群"})
	f.InsertNoID(t, "collaboration_participant", testutil.Cols{"room_id": room, "member_id": member}, "room_id=$1 AND member_id=$2", room, member)
	for _, agent := range []string{a, b} {
		f.InsertNoID(t, "collaboration_room_agent", testutil.Cols{"room_id": room, "agent_id": agent}, "room_id=$1 AND agent_id=$2", room, agent)
	}
	mode := func(active bool) {
		r := cooperationRequest("PUT", "room", room, map[string]bool{"active": active})
		r.Header.Set("X-Workspace-ID", ws)
		testutil.Call(t, testHandler.AgentResponseMode, r).Want(200)
	}
	message := func(body string) string {
		return f.Insert(t, "collaboration_message", testutil.Cols{"room_id": room, "sender_id": testUserID, "request_id": uuid.NewString(), "content": body})
	}
	before := message("被动时不自动调用")
	var count int
	_ = testPool.QueryRow(ctx, `SELECT count(*) FROM agent_response_event WHERE source_id=$1`, before).Scan(&count)
	if count != 0 {
		t.Fatal("passive mode emitted event")
	}
	mode(true)
	source := message("请质量工程师评估验收风险")
	for testHandler.expandResponseEvent(ctx) {
	}
	_ = testPool.QueryRow(ctx, `SELECT count(*) FROM agent_response_delivery d JOIN agent_response_event e ON e.id=d.event_id WHERE e.source_id=$1`, source).Scan(&count)
	if count != 2 {
		t.Fatalf("expected both joined agents to judge, got %d", count)
	}
	m, e := testHandler.getWorkspaceMember(ctx, testUserID, ws)
	if e != nil {
		t.Fatal(e)
	}
	if _, e = testHandler.responseEventContext(ctx, m, responseEvent{Kind: "room", Scope: uuidToPG(uuid.MustParse(room)), Source: uuidToPG(uuid.MustParse(source)), Workspace: uuidToPG(uuid.MustParse(ws))}); e != nil {
		t.Fatal("room input", e)
	}
	judgeCalls := 0
	judge := func(_ context.Context, _ db.Member, system, input, prompt string) (string, error) {
		judgeCalls++
		if system != responseJudgePrompt || !strings.Contains(input, "验收风险") {
			t.Fatal("missing scoped routing context")
		}
		return `{"respond":true,"reason":"有明确帮助"}`, nil
	}
	testHandler.runResponseDeliveryWithJudge(ctx, judge)
	var turns int
	_ = testPool.QueryRow(ctx, `SELECT count(*) FROM room_agent_turn t JOIN collaboration_message m ON m.id=t.message_id WHERE m.room_id=$1 AND left(m.content,6)='【自动任务】'`, room).Scan(&turns)
	if turns != 1 || judgeCalls != 1 {
		var details string
		_ = testPool.QueryRow(ctx, `SELECT coalesce(string_agg(d.status||':'||d.reason,','),'none') FROM agent_response_delivery d JOIN agent_response_event e ON e.id=d.event_id WHERE e.scope_id=$1`, room).Scan(&details)
		t.Fatalf("dispatch failed: turns=%d judgments=%d details=%s", turns, judgeCalls, details)
	}
	// A restart/reclaim does not duplicate the same automatic response.
	f.Exec(t, `UPDATE agent_response_delivery SET status='queued' WHERE event_id IN(SELECT id FROM agent_response_event WHERE source_id=$1) AND status='dispatched'`, source)
	testHandler.runResponseDeliveryWithJudge(ctx, judge)
	_ = testPool.QueryRow(ctx, `SELECT count(*) FROM collaboration_message WHERE room_id=$1 AND left(content,6)='【自动任务】'`, room).Scan(&count)
	if count > 2 {
		t.Fatal("duplicate dispatch")
	}
	mode(false)
	testHandler.runResponseDeliveryWithJudge(ctx, judge)
	_ = testPool.QueryRow(ctx, `SELECT count(*) FROM room_agent_turn t JOIN collaboration_message m ON m.id=t.message_id WHERE m.room_id=$1 AND t.status='pending'`, room).Scan(&count)
	if count != 0 {
		t.Fatal("disable left automatic turns pending")
	}
	_ = message("关闭后不再判断")
	var active bool
	r := cooperationRequest("GET", "room", room, nil)
	r.Header.Set("X-Workspace-ID", ws)
	var result map[string]bool
	testutil.Call(t, testHandler.AgentResponseMode, r).Want(200).JSON(&result)
	active = result["active"]
	if active {
		t.Fatal("mode was not persisted")
	}
}
func TestAgentCooperationTaskCandidateScope(t *testing.T) {
	ctx := context.Background()
	ws := dbfx.Workspace(t, "Task responses", "task-response-"+uuid.NewString())
	f := testutil.New(testPool, ws, testUserID)
	f.Member(t, ws, testUserID, "owner")
	rt := f.Runtime(t, "Task response runtime")
	current := f.Agent(t, "执行者", rt)
	mentioned := f.Agent(t, "顾问", rt)
	unused := f.Agent(t, "无关智能体", rt)
	issue := f.Issue(t, "任务", testutil.Cols{"assignee_type": "agent", "assignee_id": current})
	f.Insert(t, "comment", testutil.Cols{"workspace_id": ws, "issue_id": issue, "author_type": "member", "author_id": testUserID, "content": "[@顾问](mention://agent/" + mentioned + ") 请评审"})
	r := cooperationRequest("PUT", "issue", issue, map[string]bool{"active": true})
	r.Header.Set("X-Workspace-ID", ws)
	testutil.Call(t, testHandler.AgentResponseMode, r).Want(200)
	source := f.Insert(t, "comment", testutil.Cols{"workspace_id": ws, "issue_id": issue, "author_type": "member", "author_id": testUserID, "content": "需求变更，请继续评估"})
	f.Insert(t, "comment", testutil.Cols{"workspace_id": ws, "issue_id": issue, "author_type": "member", "author_id": testUserID, "content": "[@未来顾问](mention://agent/" + unused + ") 后续另一个话题"})
	for testHandler.expandResponseEvent(ctx) {
	}
	rows, err := testPool.Query(ctx, `SELECT d.agent_id::text FROM agent_response_delivery d JOIN agent_response_event e ON e.id=d.event_id WHERE e.source_id=$1`, source)
	if err != nil {
		t.Fatal(err)
	}
	ids := map[string]bool{}
	for rows.Next() {
		var id string
		_ = rows.Scan(&id)
		ids[id] = true
	}
	rows.Close()
	if !ids[current] || !ids[mentioned] || ids[unused] || len(ids) != 2 {
		t.Fatalf("unexpected task candidates %+v", ids)
	}
	f.Exec(t, `UPDATE issue SET status='blocked' WHERE id=$1`, issue)
	var count int
	_ = testPool.QueryRow(ctx, `SELECT count(*) FROM agent_response_event WHERE scope_id=$1 AND event_kind='issue.status'`, issue).Scan(&count)
	if count != 1 {
		t.Fatal("status event missing")
	}
	// The running/queued executor receives the same comment through the existing
	// coalescing path rather than a duplicate task.
	f.Task(t, current, testutil.Cols{"issue_id": issue, "runtime_id": rt, "status": "queued", "initiator_user_id": testUserID, "originator_user_id": testUserID, "accountable_user_id": testUserID, "originator_source": "direct_human"})
	f.Exec(t, `UPDATE agent_response_delivery d SET status='skipped' FROM agent_response_event e WHERE e.id=d.event_id AND e.scope_id=$1 AND (e.source_id<>$2 OR d.agent_id<>$3)`, issue, source, current)
	testHandler.runResponseDeliveryWithJudge(ctx, func(context.Context, db.Member, string, string, string) (string, error) {
		return `{"respond":true,"reason":"继续当前任务"}`, nil
	})
	_ = testPool.QueryRow(ctx, `SELECT count(*) FROM agent_task_queue WHERE issue_id=$1 AND agent_id=$2`, issue, current).Scan(&count)
	if count != 1 {
		t.Fatalf("current executor was duplicated: %d", count)
	}
	var deliveryStatus string
	_ = testPool.QueryRow(ctx, `SELECT d.status FROM agent_response_delivery d JOIN agent_response_event e ON e.id=d.event_id WHERE e.source_id=$1 AND d.agent_id=$2`, source, current).Scan(&deliveryStatus)
	if deliveryStatus != "dispatched" {
		t.Fatalf("current executor event not delivered: %s", deliveryStatus)
	}
	var planned bool
	_ = testPool.QueryRow(ctx, `SELECT $3::uuid=ANY(coalesced_comment_ids) FROM agent_task_queue WHERE issue_id=$1 AND agent_id=$2`, issue, current, source).Scan(&planned)
	if !planned {
		t.Fatal("current task did not retain new input")
	}
	off := cooperationRequest("PUT", "issue", issue, map[string]bool{"active": false})
	off.Header.Set("X-Workspace-ID", ws)
	testutil.Call(t, testHandler.AgentResponseMode, off).Want(200)
	var taskStatus string
	_ = testPool.QueryRow(ctx, `SELECT status FROM agent_task_queue WHERE issue_id=$1 AND agent_id=$2`, issue, current).Scan(&taskStatus)
	if taskStatus != "queued" {
		t.Fatalf("disable cancelled original human work: %s", taskStatus)
	}
	// No model call is allowed after membership is removed, even with a stale queued event.
	f.Exec(t, `DELETE FROM member WHERE workspace_id=$1 AND user_id=$2`, ws, testUserID)
	testHandler.runResponseDeliveryWithJudge(ctx, func(context.Context, db.Member, string, string, string) (string, error) {
		t.Fatal("judged after permission revoked")
		return "", nil
	})
}

func cooperationRequest(method, kind, id string, body any) *http.Request {
	r := newRequest(method, "/", body)
	route := chi.NewRouteContext()
	route.URLParams.Add("kind", kind)
	route.URLParams.Add("id", id)
	return r.WithContext(context.WithValue(r.Context(), chi.RouteCtxKey, route))
}

func TestPromptPatrolIndependentRulesAndReview(t *testing.T) {
	ctx := context.Background()
	ws := dbfx.Workspace(t, "Patrol", "patrol-"+uuid.NewString())
	f := testutil.New(testPool, ws, testUserID)
	member := f.Member(t, ws, testUserID, "owner")
	rt := f.Runtime(t, "Patrol runtime")
	quality := f.Agent(t, "质量巡视", rt, testutil.Cols{"instructions": "关注质量风险"})
	delivery := f.Agent(t, "交付巡视", rt, testutil.Cols{"instructions": "关注交付时间"})
	issue := f.Issue(t, "待验收交付", testutil.Cols{"status": "blocked"})
	jobs := []patrolJob{}
	for n, agent := range []string{quality, delivery} {
		rules := []string{"核对测试证据", "核对交付风险"}[n]
		token := uuid.NewString()
		f.InsertNoID(t, "agent_patrol", testutil.Cols{"agent_id": agent, "workspace_id": ws, "enabled": true, "rules_prompt": rules, "focus_prompt": rules, "updated_by": testUserID, "run_token": token, "lease_until": time.Now().Add(time.Minute)}, "agent_id=$1", agent)
		var revision time.Time
		_ = testPool.QueryRow(ctx, `SELECT updated_at FROM agent_patrol WHERE agent_id=$1`, agent).Scan(&revision)
		jobs = append(jobs, patrolJob{Agent: uuidToPG(uuid.MustParse(agent)), Workspace: uuidToPG(uuid.MustParse(ws)), Owner: uuidToPG(uuid.MustParse(testUserID)), Token: uuidToPG(uuid.MustParse(token)), Rules: rules, Focus: rules, Revision: revision})
	}
	for _, job := range jobs {
		err := testHandler.inspectAgentPatrolWithModel(ctx, job, func(_ context.Context, _ db.Member, system, input, prompt string) (string, error) {
			if system != patrolInspectionPrompt || !strings.Contains(input, job.Rules) {
				t.Fatal("lost per-agent rules")
			}
			return `{"findings":[{"kind":"issue","title":"需要核对","summary":"` + job.Rules + `","evidence_ids":["` + issue + `"]}]}`, nil
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	var count int
	_ = testPool.QueryRow(ctx, `SELECT count(*) FROM agent_patrol_finding WHERE workspace_id=$1 AND consumed_at IS NULL`, ws).Scan(&count)
	if count != 2 {
		t.Fatalf("expected independent findings, got %d", count)
	}
	_ = testPool.QueryRow(ctx, `SELECT count(*) FROM inbox_item WHERE workspace_id=$1 AND title LIKE '%巡视%'`, ws).Scan(&count)
	if count != 0 {
		t.Fatal("internal findings leaked into inbox")
	}
	err := testHandler.reviewAgentPatrolsWithModel(ctx, uuidToPG(uuid.MustParse(ws)), uuidToPG(uuid.MustParse(testUserID)), func(_ context.Context, _ db.Member, system, input, prompt string) (string, error) {
		if system != patrolReviewPrompt || !strings.Contains(input, "核对测试证据") || !strings.Contains(input, "核对交付风险") {
			t.Fatal("global review did not receive both agents")
		}
		return `{"suggest":true,"title":"交付前值得再核对","summary":"先确认阻塞原因及验收证据","evidence":["同一事项被质量和交付规则关注"],"query":"一起看看如何解除阻塞"}`, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	tx, err := testPool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	m, err := testHandler.getWorkspaceMember(ctx, testUserID, ws)
	if err != nil {
		t.Fatal(err)
	}
	insights, err := loadPatrolInsights(ctx, tx, m)
	if err != nil || len(insights) != 1 {
		t.Fatal(insights, err)
	}
	if insights[0].Title != "交付前值得再核对" {
		t.Fatal("raw finding shown instead of reviewed advice")
	}
	_ = testPool.QueryRow(ctx, `SELECT count(*) FROM agent_patrol_finding WHERE workspace_id=$1 AND consumed_at IS NOT NULL`, ws).Scan(&count)
	if count != 2 {
		t.Fatal("reviewed findings not acknowledged")
	}
	_ = member
}
