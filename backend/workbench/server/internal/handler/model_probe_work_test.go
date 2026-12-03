package handler

import (
	"context"
	"testing"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/testutil"
)

func TestManagedWorkProbeAdminScope(t *testing.T) {
	ws := dbfx.Workspace(t, "Managed Work diagnostics", "probe-"+uuid.NewString())
	f := testutil.New(testPool, ws, testUserID)
	member := f.Member(t, ws, testUserID, "owner")
	runtime := f.Runtime(t, "Work diagnostics", testutil.Cols{"provider": "mc", "status": "online", "last_seen_at": "now()", "metadata": `{"capabilities":["model-probe-v1"]}`})
	work := f.Agent(t, "Managed Work", runtime, testutil.Cols{"system_key": "mobilework", "owner_id": nil})
	ordinary := f.Agent(t, "Unowned ordinary agent", runtime, testutil.Cols{"owner_id": nil})
	t.Cleanup(func() {
		testPool.Exec(context.Background(), "DELETE FROM project_planning_request WHERE runtime_id=$1", runtime)
	})
	for _, role := range []string{"owner", "admin", "member"} {
		f.Exec(t, "UPDATE member SET role=$2 WHERE id=$1", member, role)
		id := uuid.NewString()
		req := newRequest("POST", "/api/model-probes", map[string]string{"request_id": id, "agent_id": work})
		req.Header.Set("X-Workspace-ID", ws)
		want := 403
		if role == "owner" || role == "admin" {
			want = 202
		}
		testutil.Call(t, testHandler.ModelProbe, req).Want(want)
		f.Exec(t, "DELETE FROM project_planning_request WHERE id=$1", id)
	}
	f.Exec(t, "UPDATE member SET role='owner' WHERE id=$1", member)
	req := newRequest("POST", "/api/model-probes", map[string]string{"request_id": uuid.NewString(), "agent_id": ordinary})
	req.Header.Set("X-Workspace-ID", ws)
	testutil.Call(t, testHandler.ModelProbe, req).Want(403)
	f.Exec(t, "UPDATE agent SET archived_at=now() WHERE id=$1", work)
	req = newRequest("POST", "/api/model-probes", map[string]string{"request_id": uuid.NewString(), "agent_id": work})
	req.Header.Set("X-Workspace-ID", ws)
	testutil.Call(t, testHandler.ModelProbe, req).Want(403)
}
