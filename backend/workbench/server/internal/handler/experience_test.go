package handler

import (
	"context"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/workbench"
	"strings"
	"testing"
	"time"
)

func TestExperienceUsernameInvitation(t *testing.T) {
	f := testutil.New(testPool, testWorkspaceID, testUserID)
	username := "qa" + strings.ReplaceAll(uuid.NewString(), "-", "")[:12]
	email := username + "@demo.mobilework.invalid"
	user := f.Insert(t, "user", testutil.Cols{"name": username, "email": email})
	if _, err := testPool.Exec(context.Background(), `INSERT INTO demo_password_account(username,user_id,password_hash) VALUES($1,$2,'test')`, username, user); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = testPool.Exec(context.Background(), `DELETE FROM demo_password_account WHERE username=$1`, username)
	})
	req := withURLParam(newRequest("POST", "/", map[string]string{"username": strings.ToUpper(username), "role": "member"}), "id", testWorkspaceID)
	testutil.Call(t, testHandler.CreateInvitation, req).Want(201)
	var count int
	if err := testPool.QueryRow(context.Background(), `SELECT count(*) FROM workspace_invitation WHERE workspace_id=$1 AND invitee_email=$2 AND status='pending'`, testWorkspaceID, email).Scan(&count); err != nil || count != 1 {
		t.Fatalf("invitation not resolved: %d %v", count, err)
	}
	req = withURLParam(newRequest("POST", "/", map[string]string{"username": username, "role": "member"}), "id", testWorkspaceID)
	testutil.Call(t, testHandler.CreateInvitation, req).Want(409)
	req = withURLParam(newRequest("POST", "/", map[string]string{"username": "unknown" + username}), "id", testWorkspaceID)
	testutil.Call(t, testHandler.CreateInvitation, req).Want(422)
	req = withURLParam(newRequest("POST", "/", map[string]string{"username": username, "email": email}), "id", testWorkspaceID)
	testutil.Call(t, testHandler.CreateInvitation, req).Want(422)
}
func TestExperienceConversationContextScopeAndTemporalBoundary(t *testing.T) {
	ctx := context.Background()
	f := testutil.New(testPool, testWorkspaceID, testUserID)
	conv := f.Insert(t, "workbench_conversation", testutil.Cols{"workspace_id": testWorkspaceID, "owner_id": testUserID, "title": "context"})
	member, err := testHandler.getWorkspaceMember(ctx, testUserID, testWorkspaceID)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	insert := func(prompt string, result workbench.Result, at time.Time) string {
		return f.Insert(t, "workbench_message", testutil.Cols{"id": uuid.NewString(), "conversation_id": conv, "workspace_id": testWorkspaceID, "owner_id": testUserID, "prompt": prompt, "status": "completed", "created_at": at, "result": benchJSON(result)})
	}
	first := insert("原始目标：只关注弱网上传", workbench.Result{Markdown: "收到，沿用移动端范围"}, now.Add(-time.Minute))
	f.Insert(t, "workbench_input_file", testutil.Cols{"message_id": first, "position": 0, "filename": "scope.txt", "content": []byte("验收条件：不得重复上传")})
	insert("刚才那些任务", workbench.Result{View: workbench.View{Title: "待办清单"}, Evidence: []workbench.Evidence{{ID: "issue:visible", Title: "弱网上传"}}}, now.Add(-time.Second))
	insert("不可见来源", workbench.Result{Evidence: []workbench.Evidence{{ID: "issue:deleted"}}}, now.Add(-time.Second))
	current := insert("当前请求", workbench.Result{Markdown: "尚未完成"}, now)
	insert("未来问题", workbench.Result{Markdown: "不应读取"}, now.Add(time.Second))
	corpus := workbench.Corpus{Records: []workbench.Evidence{{ID: "issue:visible"}}}
	full, routing, base, err := testHandler.workConversationContext(ctx, member, conv, "", current, corpus, nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, expected := range []string{"原始目标", "沿用移动端范围", "不得重复上传", "刚才那些任务", "待办清单"} {
		if !strings.Contains(full, expected) {
			t.Fatalf("missing %s: %s", expected, full)
		}
	}
	for _, excluded := range []string{"当前请求", "未来问题", "不可见来源"} {
		if strings.Contains(full, excluded) {
			t.Fatalf("leaked %s", excluded)
		}
	}
	if base == nil || base.View.Title != "待办清单" || !strings.Contains(routing, "历史看板快照") {
		t.Fatal("board continuity lost")
	}
	other := f.Insert(t, "user", testutil.Cols{"name": "other", "email": "context-" + uuid.NewString() + "@example.test"})
	f.Insert(t, "member", testutil.Cols{"workspace_id": testWorkspaceID, "user_id": other, "role": "member"})
	otherMember, err := testHandler.getWorkspaceMember(ctx, other, testWorkspaceID)
	if err != nil {
		t.Fatal(err)
	}
	isolated, _, _, err := testHandler.workConversationContext(ctx, otherMember, conv, "", current, corpus, nil)
	if err != nil || strings.Contains(isolated, "原始目标") {
		t.Fatalf("owner isolation failed: %s %v", isolated, err)
	}
}

func TestExperienceScopedWorkIncludesRepliesAndTaskComments(t *testing.T) {
	ctx := context.Background()
	f := testutil.New(testPool, testWorkspaceID, testUserID)
	member, err := testHandler.getWorkspaceMember(ctx, testUserID, testWorkspaceID)
	if err != nil {
		t.Fatal(err)
	}
	room := f.Insert(t, "collaboration_room", testutil.Cols{"workspace_id": testWorkspaceID, "owner_id": testUserID, "title": "验收群聊", "kind": "group"})
	if _, err = testPool.Exec(ctx, `INSERT INTO collaboration_participant(room_id,member_id) VALUES($1,$2)`, room, member.ID); err != nil {
		t.Fatal(err)
	}
	msg := f.Insert(t, "collaboration_message", testutil.Cols{"room_id": room, "sender_id": testUserID, "request_id": uuid.NewString(), "content": "核对重试问题"})
	if _, err = testPool.Exec(ctx, `INSERT INTO collaboration_work(message_id,status,answer) VALUES($1,'completed','先核对请求标识')`, msg); err != nil {
		t.Fatal(err)
	}
	var id pgtype.UUID
	_ = id.Scan(room)
	input, err := testHandler.scopedWorkInput(ctx, member, "room", id)
	if err != nil || !strings.Contains(input, "核对重试问题") || !strings.Contains(input, "Work：先核对请求标识") {
		t.Fatalf("room: %s %v", input, err)
	}
	issue := f.Insert(t, "issue", testutil.Cols{"workspace_id": testWorkspaceID, "title": "任务范围", "creator_type": "member", "creator_id": testUserID, "status": "blocked", "number": 98253})
	f.Insert(t, "comment", testutil.Cols{"issue_id": issue, "workspace_id": testWorkspaceID, "author_type": "member", "author_id": testUserID, "content": "最新纠正：仅检查离线重试"})
	f.Insert(t, "comment", testutil.Cols{"issue_id": issue, "workspace_id": testWorkspaceID, "author_type": "member", "author_id": testUserID, "content": "已删除不应读取", "deleted_at": time.Now()})
	_ = id.Scan(issue)
	input, err = testHandler.scopedWorkInput(ctx, member, "issue", id)
	if err != nil || !strings.Contains(input, "最新纠正") || !strings.Contains(input, "blocked") || strings.Contains(input, "已删除不应读取") {
		t.Fatalf("issue: %s %v", input, err)
	}
}
