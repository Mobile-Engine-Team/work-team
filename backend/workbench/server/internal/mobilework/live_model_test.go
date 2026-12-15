package mobilework

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// Explicit opt-in: one synthetic conversation through the signed-in local MC.
// No repository content, customer data, or tool access is offered to the model.
func TestSignedInNativeWorkConversation(t *testing.T) {
	model := os.Getenv("WORKBENCH_TEST_LIVE_MODEL")
	if model == "" {
		t.Skip("set WORKBENCH_TEST_LIVE_MODEL to allow a real provider request")
	}
	t.Setenv("WORKBENCH_WORK_USE_PRIVATE_MODEL", "")
	nonce := make([]byte, 8)
	if _, err := rand.Read(nonce); err != nil {
		t.Fatal(err)
	}
	receipt := fmt.Sprintf("WT-%x", nonce)
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	v, err := Conversation(ctx, "", "Reply with exactly this text: "+receipt, model)
	if err != nil {
		t.Fatal(err)
	}
	if v.Kind != "chat" || !strings.Contains(v.Markdown, receipt) {
		t.Fatal("live managed MC did not return the receipt")
	}
}

// This loopback recorder tests the local tool chain (not the real API or DB).
func TestSignedInNativeWorkCLI(t *testing.T) {
	model := os.Getenv("WORKBENCH_TEST_LIVE_MODEL")
	bin := os.Getenv("WORKBENCH_WORKTEAM_PATH")
	if model == "" || bin == "" {
		t.Skip("requires explicit live model and native workteam CLI")
	}
	t.Setenv("WORKBENCH_WORK_USE_PRIVATE_MODEL", "")
	nonce := make([]byte, 8)
	if _, err := rand.Read(nonce); err != nil {
		t.Fatal(err)
	}
	title := fmt.Sprintf("cli-proof-%x", nonce)
	const ws = "3b0841db-8eda-4074-a8f0-77ac372a571c"
	const tok = "mat_native_test_only"
	var project, issue atomic.Bool
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.Header.Get("Authorization") != "Bearer "+tok || r.Header.Get("X-Workspace-ID") != ws {
			http.Error(w, "invalid test request", 403)
			return
		}
		var req struct{ Title string }
		if json.NewDecoder(r.Body).Decode(&req) != nil || req.Title != title {
			http.Error(w, "invalid title", 400)
			return
		}
		switch strings.TrimSuffix(r.URL.Path, "/") {
		case "/api/projects":
			project.Store(true)
		case "/api/issues":
			issue.Store(true)
		default:
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{"id":"41072103-296a-485f-a5e9-80d421b665f1","status":"todo"}`)
	}))
	defer api.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	defer cancel()
	ctx = WithCreds(ctx, Creds{ServerURL: api.URL, Token: tok, WorkspaceID: ws})
	_, err := Run(ctx, "Use workteam-cli for the requested actions. Do not inspect credentials or use any other service.", "", "In the disposable test workspace run both commands using your shell: workteam project create --title "+title+" and workteam issue create --title "+title+". Do not only describe them.", model)
	if err != nil || !project.Load() || !issue.Load() {
		t.Fatalf("err=%v, observed project=%t issue=%t", err, project.Load(), issue.Load())
	}
}

// Opt-in private provider proof for the new tool chain. It sends only synthetic
// data to the provider and writes only to a loopback recording API.
func TestPrivateUnifiedWorkCLI(t *testing.T) {
	if os.Getenv("WORKBENCH_TEST_PRIVATE_UNIFIED") != "1" {
		t.Skip("explicit live private-provider opt-in required")
	}
	const ws = "3b0841db-8eda-4074-a8f0-77ac372a571c"
	const project = "41072103-296a-485f-a5e9-80d421b665f1"
	const tok = "mat_synthetic_unified_test"
	var search, read, update atomic.Bool
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+tok || r.Header.Get("X-Workspace-ID") != ws {
			http.Error(w, "wrong identity", 403)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == "GET" && r.URL.Path == "/api/workbench/search":
			search.Store(true)
			fmt.Fprint(w, `[{"id":"`+project+`","kind":"project","source_id":"`+project+`","title":"Synthetic acceptance"}]`)
		case r.Method == "GET" && r.URL.Path == "/api/projects/"+project+"/blueprint/draft":
			read.Store(true)
			fmt.Fprint(w, `{"draft":{"revision":7,"graph":{"schema_version":1,"nodes":[],"edges":[]}}}`)
		case r.Method == "PUT" && r.URL.Path == "/api/projects/"+project+"/blueprint/draft":
			var body struct {
				Revision int `json:"expected_revision"`
				Graph    struct{ Nodes []struct{ Title string } }
			}
			if json.NewDecoder(r.Body).Decode(&body) != nil || body.Revision != 7 || len(body.Graph.Nodes) != 1 || body.Graph.Nodes[0].Title != "Synthetic acceptance" {
				http.Error(w, "wrong graph or revision", 409)
				return
			}
			update.Store(true)
			fmt.Fprint(w, `{"draft":{"revision":8}}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer api.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 180*time.Second)
	defer cancel()
	ctx = WithCreds(ctx, Creds{ServerURL: api.URL, Token: tok, WorkspaceID: ws})
	answer, err := Run(ctx, "Use workteam-cli. Execute the requested operations and report observed results. Do not inspect credentials or contact any other service.", "", "Use the shell to run workteam search acceptance, then workteam blueprint get "+project+". Read its revision and graph. Write ./graph.json with the same schema_version and edges, plus one new node with id acceptance-node, title Synthetic acceptance and position x=0,y=0. Use workteam blueprint update with that file and the observed revision. Execute these operations; do not merely describe them.", "")
	if err != nil || !search.Load() || !read.Load() || !update.Load() {
		t.Fatalf("err=%v search=%v read=%v update=%v answer=%s", err, search.Load(), read.Load(), update.Load(), answer)
	}
}
