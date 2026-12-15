package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/workbench"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func TestUnifiedRoomFiveAndTriggerFence(t *testing.T) {
	ctx := context.Background()
	f := testutil.New(testPool, testWorkspaceID, testUserID)
	member, err := testHandler.getWorkspaceMember(ctx, testUserID, testWorkspaceID)
	if err != nil {
		t.Fatal(err)
	}
	room := f.Insert(t, "collaboration_room", testutil.Cols{"workspace_id": testWorkspaceID, "owner_id": testUserID, "title": "five", "kind": "group"})
	f.Exec(t, "INSERT INTO collaboration_participant(room_id,member_id) VALUES($1,$2)", room, member.ID)
	ids := []string{}
	for i := 0; i < 8; i++ {
		ids = append(ids, f.Insert(t, "collaboration_message", testutil.Cols{"room_id": room, "sender_id": testUserID, "request_id": uuid.NewString(), "content": fmt.Sprintf("visible-turn-%d", i), "created_at": time.Now().Add(time.Duration(i) * time.Second)}))
	}
	f.Exec(t, `INSERT INTO collaboration_work(message_id,status,answer) VALUES($1,'completed','work-answer-five')`, ids[5])
	got, err := testHandler.roomRecentContext(ctx, member, parseUUID(room), ids[6])
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"visible-turn-2", "visible-turn-6", "work-answer-five"} {
		if !strings.Contains(got, want) {
			t.Fatalf("missing %s: %s", want, got)
		}
	}
	for _, hidden := range []string{"visible-turn-0", "visible-turn-1", "visible-turn-7"} {
		if strings.Contains(got, hidden) {
			t.Fatalf("leaked %s: %s", hidden, got)
		}
	}
}
func TestUnifiedSessionsAndSearchOwnerIsolation(t *testing.T) {
	f := testutil.New(testPool, testWorkspaceID, testUserID)
	marker := "unified-" + uuid.NewString()
	own := f.Insert(t, "workbench_conversation", testutil.Cols{"workspace_id": testWorkspaceID, "owner_id": testUserID, "title": marker})
	other := f.Insert(t, "user", testutil.Cols{"name": "Other", "email": uuid.NewString() + "@example.test"})
	f.Insert(t, "member", testutil.Cols{"workspace_id": testWorkspaceID, "user_id": other, "role": "member"})
	secret := f.Insert(t, "workbench_conversation", testutil.Cols{"workspace_id": testWorkspaceID, "owner_id": other, "title": marker + "-secret"})
	for _, handler := range []struct {
		name string
		run  func(*httptest.ResponseRecorder)
	}{
		{"sessions", func(w *httptest.ResponseRecorder) {
			testHandler.UnifiedSessions(w, newRequest("GET", "/?kind=all&q="+marker, nil))
		}},
		{"search", func(w *httptest.ResponseRecorder) {
			testHandler.SearchWorkspace(w, newRequest("GET", "/?q="+marker, nil))
		}},
	} {
		w := httptest.NewRecorder()
		handler.run(w)
		if w.Code != 200 {
			t.Fatalf("%s: %d %s", handler.name, w.Code, w.Body)
		}
		if !strings.Contains(w.Body.String(), own) || strings.Contains(w.Body.String(), secret) {
			t.Fatalf("owner isolation: %s", w.Body)
		}
	}
	w := httptest.NewRecorder()
	testHandler.UnifiedSession(w, withURLParam(newRequest("GET", "/?kind=workbench", nil), "id", secret))
	if w.Code != 404 {
		t.Fatalf("other detail: %d %s", w.Code, w.Body)
	}
	w = httptest.NewRecorder()
	testHandler.UnifiedSession(w, withURLParam(newRequest("GET", "/?kind=workbench", nil), "id", own))
	if w.Code != 200 {
		t.Fatalf("own detail: %d %s", w.Code, w.Body)
	}
}
func TestUnifiedSidechatBlueprintAndTaskIDs(t *testing.T) {
	t.Setenv("MOBILEWORK_WORK_ADAPTER", "mock")
	f := testutil.New(testPool, testWorkspaceID, testUserID)
	project := f.Insert(t, "project", testutil.Cols{"workspace_id": testWorkspaceID, "title": "side blueprint"})
	w := httptest.NewRecorder()
	testHandler.SideWork(w, newRequest("POST", "/", map[string]any{"kind": "blueprint", "id": project, "prompt": "读取蓝图草稿"}))
	if w.Code != 200 || !strings.Contains(w.Body.String(), "project_id="+project) {
		t.Fatalf("blueprint side: %d %s", w.Code, w.Body)
	}
	var response map[string]json.RawMessage
	if err := json.Unmarshal(w.Body.Bytes(), &response); err != nil || len(response["result"]) == 0 {
		t.Fatal("structured result missing")
	}
	if !strings.Contains(sidechatSeed("issue", "task-1", "trigger"), "task_id=task-1") {
		t.Fatal("task id missing")
	}
}

func TestUnifiedManagedWorkHostRevocation(t *testing.T) {
	ctx := context.Background()
	ws := dbfx.Workspace(t, "Host delegation", "host-"+uuid.NewString())
	f := testutil.New(testPool, ws, testUserID)
	f.Member(t, ws, testUserID, "owner")
	runtime := f.Runtime(t, "host")
	agent := f.Agent(t, "host", runtime, testutil.Cols{"system_key": "mobilework"})
	task := f.Task(t, agent, testutil.Cols{"status": "running", "context": `{"type":"workbench_turn"}`, "runtime_id": runtime, "originator_user_id": testUserID, "accountable_user_id": testUserID, "initiator_user_id": testUserID, "originator_source": "direct_human"})
	f.InsertNoID(t, "work_daemon_input", testutil.Cols{"task_id": task, "body": fmt.Sprintf(`{"Owner":%q,"Workspace":%q,"Kind":"text"}`, testUserID, ws)}, "task_id=$1", task)
	token := db.TaskToken{TaskID: parseUUID(task), AgentID: parseUUID(agent), WorkspaceID: parseUUID(ws), UserID: parseUUID(testUserID)}
	if !testHandler.Queries.IsManagedWorkHost(ctx, token) {
		t.Fatal("live managed Work lost host permissions")
	}
	f.Exec(t, "UPDATE agent_task_queue SET status='completed' WHERE id=$1", task)
	if testHandler.Queries.IsManagedWorkHost(ctx, token) {
		t.Fatal("completed Work still has host permissions")
	}
	f.Exec(t, "UPDATE agent_task_queue SET status='running' WHERE id=$1", task)
	f.Exec(t, "DELETE FROM member WHERE workspace_id=$1 AND user_id=$2", ws, testUserID)
	if testHandler.Queries.IsManagedWorkHost(ctx, token) {
		t.Fatal("revoked member retained host permissions")
	}
}

func TestUnifiedCaptionedBoardRemainsUpdateBase(t *testing.T) {
	ctx := context.Background()
	f := testutil.New(testPool, testWorkspaceID, testUserID)
	member, err := testHandler.getWorkspaceMember(ctx, testUserID, testWorkspaceID)
	if err != nil {
		t.Fatal(err)
	}
	conv := f.Insert(t, "workbench_conversation", testutil.Cols{"workspace_id": testWorkspaceID, "owner_id": testUserID, "title": "board"})
	board := workbench.ResultFromAgentOutput(`说明：<a2ui-json>[{"version":"1.0","createSurface":{"surfaceId":"board-1"}},{"version":"1.0","updateComponents":{"surfaceId":"board-1","components":[{"id":"root","component":"Chart","type":"bar","data":{"@path":"/collections/data"}}]}},{"version":"1.0","updateDataModel":{"surfaceId":"board-1","path":"/","value":{"collections":{"data":[{"name":"test","value":1}]}}}}]</a2ui-json>`, "new", workbench.Corpus{}, "m")
	if !board.CanPinBoard() {
		t.Fatalf("bad test board: %+v", board.ValidationErrors)
	}
	f.Insert(t, "workbench_message", testutil.Cols{"id": uuid.NewString(), "conversation_id": conv, "workspace_id": testWorkspaceID, "owner_id": testUserID, "prompt": "create", "status": "completed", "created_at": time.Now().Add(-time.Minute), "result": benchJSON(board)})
	current := f.Insert(t, "workbench_message", testutil.Cols{"id": uuid.NewString(), "conversation_id": conv, "workspace_id": testWorkspaceID, "owner_id": testUserID, "prompt": "update", "status": "completed", "result": benchJSON(workbench.Result{Markdown: "pending"})})
	_, _, base, err := testHandler.workConversationContext(ctx, member, conv, "", current, workbench.Corpus{}, nil)
	if err != nil || base == nil || base.Dynamic == nil {
		t.Fatalf("captioned board lost: %v", err)
	}
}
