package handler

import (
	"fmt"
	"net/http"
	"testing"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/testutil"
)

func TestRoomTaskReadScope(t *testing.T) {
	ws := dbfx.Workspace(t, "Room CLI security", "room-cli-"+uuid.NewString())
	f := testutil.New(testPool, ws, testUserID)
	member := f.Member(t, ws, testUserID, "owner")
	runtime := f.Runtime(t, "Room reader")
	// Real online Work agents are kind=system (GetAgentInWorkspace only returns kind=user).
	work := f.Agent(t, "Work reader", runtime, testutil.Cols{"system_key": "mobilework", "kind": "system"})
	ordinary := f.Agent(t, "Ordinary reader", runtime)
	room := func(title string) (string, string, string) {
		id := f.Insert(t, "collaboration_room", testutil.Cols{"workspace_id": ws, "owner_id": testUserID, "kind": "group", "title": title})
		f.InsertNoID(t, "collaboration_participant", testutil.Cols{"room_id": id, "member_id": member}, "room_id=$1 AND member_id=$2", id, member)
		msg := f.Insert(t, "collaboration_message", testutil.Cols{"room_id": id, "sender_id": testUserID, "request_id": uuid.NewString(), "content": title, "filename": "scope.txt", "file_bytes": []byte(title)})
		return id, msg, msg
	}
	allowed, msg, file := room("Allowed source")
	other, _, otherFile := room("Other private room")
	managed := f.Task(t, work, testutil.Cols{"status": "running", "runtime_id": runtime, "context": `{"type":"workbench_turn"}`})
	f.InsertNoID(t, "work_daemon_input", testutil.Cols{"task_id": managed, "body": fmt.Sprintf(`{"Session":%q,"Room":%q}`, allowed+":"+uuid.NewString(), allowed)}, "task_id=$1", managed)
	request := func(method, id, task, agent string) *http.Request {
		r := withURLParam(newRequest(method, "/", nil), "id", id)
		r.Header.Set("X-Workspace-ID", ws)
		if task != "" {
			r.Header.Set("X-Actor-Source", "task_token")
			r.Header.Set("X-Task-ID", task)
			r.Header.Set("X-Agent-ID", agent)
		}
		return r
	}
	var list []map[string]any
	testutil.Call(t, testHandler.RoomList, request("GET", "", managed, work)).Want(200).JSON(&list)
	if len(list) != 1 || list[0]["id"] != allowed {
		t.Fatalf("task room scope leaked: %+v", list)
	}
	testutil.Call(t, testHandler.RoomDetail, request("GET", allowed, managed, work)).Want(200)
	testutil.Call(t, testHandler.RoomDetail, request("GET", other, managed, work)).Want(404)
	// Room field alone is enough for Work CLI scope (Session may be a dir key).
	f.Exec(t, "DELETE FROM work_daemon_input WHERE task_id=$1", managed)
	f.InsertNoID(t, "work_daemon_input", testutil.Cols{"task_id": managed, "body": fmt.Sprintf(`{"Room":%q}`, allowed)}, "task_id=$1", managed)
	testutil.Call(t, testHandler.RoomDetail, request("GET", allowed, managed, work)).Want(200)
	testutil.Call(t, testHandler.RoomDetail, request("GET", other, managed, work)).Want(404)
	testutil.Call(t, testHandler.RoomFile, request("GET", file, managed, work)).Want(200)
	testutil.Call(t, testHandler.RoomFile, request("GET", otherFile, managed, work)).Want(404)
	testutil.Call(t, testHandler.RoomPost, request("POST", allowed, managed, work)).Want(403)
	testutil.Call(t, testHandler.RoomUpdate, request("PATCH", allowed, managed, work)).Want(403)
	testutil.Call(t, testHandler.WorkbenchState, request("GET", "", managed, work)).Want(403)
	// Even the invoking human loses access immediately after removal.
	f.Exec(t, "DELETE FROM collaboration_participant WHERE room_id=$1 AND member_id=$2", allowed, member)
	testutil.Call(t, testHandler.RoomDetail, request("GET", allowed, managed, work)).Want(404)
	f.Exec(t, "INSERT INTO collaboration_participant(room_id,member_id) VALUES($1,$2)", allowed, member)
	f.Exec(t, "UPDATE agent_task_queue SET status='completed' WHERE id=$1", managed)
	testutil.Call(t, testHandler.RoomDetail, request("GET", allowed, managed, work)).Want(404)
	// Ordinary room agents also self-fetch, but only while still participating.
	task := f.Task(t, ordinary, testutil.Cols{"status": "running", "runtime_id": runtime})
	f.InsertNoID(t, "collaboration_room_agent", testutil.Cols{"room_id": allowed, "agent_id": ordinary}, "room_id=$1 AND agent_id=$2", allowed, ordinary)
	f.InsertNoID(t, "room_agent_turn", testutil.Cols{"message_id": msg, "agent_id": ordinary, "task_id": task, "status": "submitted"}, "message_id=$1", msg)
	testutil.Call(t, testHandler.RoomDetail, request("GET", allowed, task, ordinary)).Want(200)
	testutil.Call(t, testHandler.RoomDetail, request("GET", other, task, ordinary)).Want(404)
	f.Exec(t, "DELETE FROM collaboration_room_agent WHERE room_id=$1 AND agent_id=$2", allowed, ordinary)
	testutil.Call(t, testHandler.RoomDetail, request("GET", allowed, task, ordinary)).Want(404)
	// Human participation remains unchanged by the task-only read extension.
	testutil.Call(t, testHandler.RoomDetail, request("GET", other, "", "")).Want(200)
}
