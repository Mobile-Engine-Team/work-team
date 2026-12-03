package mobilework

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
)

type projectWorkdirFile struct {
	Paths map[string]map[string]string `json:"paths"`
}

// LookupProjectWorkDir reads the machine-local project cwd ledger written by
// the desktop Host. Paths are bound to this account on this machine only.
func LookupProjectWorkDir(userID, projectID string) string {
	userID = strings.TrimSpace(userID)
	projectID = strings.TrimSpace(projectID)
	if userID == "" || projectID == "" {
		return ""
	}
	file := strings.TrimSpace(os.Getenv("WORKBENCH_PROJECT_WORKDIRS"))
	if file == "" {
		return ""
	}
	raw, err := os.ReadFile(file)
	if err != nil || len(raw) == 0 {
		return ""
	}
	var saved projectWorkdirFile
	if json.Unmarshal(raw, &saved) != nil || saved.Paths == nil {
		return ""
	}
	path := strings.TrimSpace(saved.Paths[userID][projectID])
	if path == "" {
		return ""
	}
	clean := filepath.Clean(path)
	info, err := os.Stat(clean)
	if err != nil || !info.IsDir() {
		return ""
	}
	return clean
}
