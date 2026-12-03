package mobilework

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestLookupProjectWorkDir(t *testing.T) {
	root := t.TempDir()
	project := filepath.Join(root, "code")
	if err := os.MkdirAll(project, 0700); err != nil {
		t.Fatal(err)
	}
	ledger := filepath.Join(root, "project-workdirs.json")
	raw, err := json.Marshal(map[string]any{
		"version": 1,
		"paths": map[string]map[string]string{
			"user-1": {"project-1": project},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(ledger, raw, 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("WORKBENCH_PROJECT_WORKDIRS", ledger)
	if got := LookupProjectWorkDir("user-1", "project-1"); got != filepath.Clean(project) {
		t.Fatalf("got %q want %q", got, project)
	}
	if got := LookupProjectWorkDir("user-1", "missing"); got != "" {
		t.Fatalf("unexpected path %q", got)
	}
	if got := LookupProjectWorkDir("user-2", "project-1"); got != "" {
		t.Fatalf("unexpected path %q", got)
	}
}
