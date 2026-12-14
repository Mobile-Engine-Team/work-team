package daemon

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestTeamMCPBrokerUsesRunTokenAndHonorsRevocation(t *testing.T) {
	var revoked atomic.Bool
	cloud := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer mat_broker_fixture" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		const root = "/api/workbench/run-team-mcp"
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.URL.Path == root && r.Method == http.MethodGet:
			_, _ = w.Write([]byte(`[{"id":"instance","name":"directory"}]`))
		case r.URL.Path == root+"/instance/tools" && r.Method == http.MethodGet:
			_, _ = w.Write([]byte(`[{"name":"lookup","input_schema":{"type":"object"},"schema_digest":"fixture-digest"}]`))
		case r.URL.Path == root+"/instance/tools" && r.Method == http.MethodPost:
			if revoked.Load() {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			var call struct {
				Name         string         `json:"name"`
				SchemaDigest string         `json:"schema_digest"`
				Arguments    map[string]any `json:"arguments"`
			}
			if err := json.NewDecoder(r.Body).Decode(&call); err != nil ||
				call.Name != "lookup" || call.SchemaDigest != "fixture-digest" || call.Arguments["query"] != "item" {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			_, _ = w.Write([]byte(`{"content":[{"type":"text","text":"item"}]}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer cloud.Close()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	raw, brokers := NewClient(cloud.URL).startTeamMCP(ctx, ctx, Task{ID: "task", AuthToken: "mat_broker_fixture"}, nil)
	for _, broker := range brokers {
		defer broker.Close()
	}
	var config struct {
		Servers map[string]struct{ URL string } `json:"mcpServers"`
	}
	if err := json.Unmarshal(raw, &config); err != nil || len(config.Servers) != 1 {
		t.Fatalf("missing broker config: %s (%v)", raw, err)
	}
	local := config.Servers["team-directory"].URL
	if !strings.HasPrefix(local, "http://127.0.0.1:") || strings.Contains(string(raw), "mat_broker_fixture") {
		t.Fatalf("unsafe broker configuration: %s", raw)
	}
	call := func() map[string]any {
		t.Helper()
		response, err := http.Post(local, "application/json", strings.NewReader(
			`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"lookup","arguments":{"query":"item"}}}`))
		if err != nil {
			t.Fatal(err)
		}
		defer response.Body.Close()
		var reply struct {
			Result map[string]any `json:"result"`
		}
		if err := json.NewDecoder(response.Body).Decode(&reply); err != nil || reply.Result == nil {
			t.Fatalf("missing tool result: %v", err)
		}
		return reply.Result
	}
	if result := call(); result["isError"] == true || len(result["content"].([]any)) != 1 ||
		result["content"].([]any)[0].(map[string]any)["text"] != "item" {
		t.Fatalf("unexpected call result: %v", result)
	}
	revoked.Store(true)
	if result := call(); result["isError"] != true {
		t.Fatalf("cached tool call survived revocation: %v", result)
	}
}
