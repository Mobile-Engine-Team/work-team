package middleware

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type workHostDB struct {
	fakeTaskTokenDB
	allowed bool
	revoked bool
}

func (f *workHostDB) QueryRow(ctx context.Context, sql string, args ...interface{}) pgx.Row {
	if strings.Contains(sql, "FROM agent_task_queue t JOIN agent a") {
		return fakeRow{scan: func(dest ...any) { *dest[0].(*bool) = f.allowed || f.revoked; *dest[1].(*bool) = f.allowed }}
	}
	return f.fakeTaskTokenDB.QueryRow(ctx, sql, args...)
}
func TestManagedWorkHostDelegationBoundary(t *testing.T) {
	for _, tc := range []struct {
		path, method  string
		allowed, host bool
	}{
		{"/api/workbench/search?q=x", "GET", true, true},
		{"/api/projects/11111111-0000-4000-8000-000000000001/blueprint/draft", "PUT", true, true},
		{"/api/workbench/sessions", "GET", false, false},
		{"/api/issues", "POST", false, false},
		{"/api/agents/11111111-0000-4000-8000-000000000001/env", "PUT", true, false},
		{"/api/workbench/rooms/11111111-0000-4000-8000-000000000001", "POST", true, false},
		{"/api/workspaces/11111111-0000-4000-8000-000000000001/members", "POST", true, false},
	} {
		t.Run(tc.method+tc.path, func(t *testing.T) {
			queries := db.New(&workHostDB{fakeTaskTokenDB: fakeTaskTokenDB{t: t}, allowed: tc.allowed})
			handler := Auth(queries, nil, nil, nil)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				isHost := r.Header.Get("X-Actor-Source") == "work_host"
				if isHost != tc.host {
					t.Fatalf("host=%v want=%v", isHost, tc.host)
				}
				if isHost && (r.Header.Get("X-Agent-ID") != "" || r.Header.Get("X-User-ID") != ttUserID) {
					t.Fatal("identity not bound to host")
				}
				w.WriteHeader(204)
			}))
			req := httptest.NewRequest(tc.method, tc.path, nil)
			req.Header.Set("Authorization", "Bearer "+ttTestToken)
			w := httptest.NewRecorder()
			handler.ServeHTTP(w, req)
			if w.Code != 204 {
				t.Fatalf("status=%d body=%s", w.Code, w.Body)
			}
		})
	}
}

func TestManagedWorkHostRejectsRevokedDelegation(t *testing.T) {
	queries := db.New(&workHostDB{fakeTaskTokenDB: fakeTaskTokenDB{t: t}, revoked: true})
	handler := Auth(queries, nil, nil, nil)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { t.Fatal("revoked Work reached handler") }))
	req := httptest.NewRequest("POST", "/api/issues", nil)
	req.Header.Set("Authorization", "Bearer "+ttTestToken)
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, req)
	if w.Code != 403 {
		t.Fatalf("got %d", w.Code)
	}
}
