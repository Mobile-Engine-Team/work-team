package handler

import (
	"crypto/sha256"
	"encoding/hex"

	"github.com/multica-ai/multica/server/internal/workbench"
)

// Project selection narrows model context, not workspace membership. It never
// grants a tool, host access or access to another workspace's records.
func scopeWorkbench(c workbench.Corpus, projectID string) (workbench.Corpus, bool) {
	if projectID == "" {
		return c, true
	}
	scoped := workbench.Corpus{At: c.At, Records: []workbench.Evidence{}}
	found := false
	issues := map[string]bool{}
	for _, e := range c.Records {
		if e.ProjectID == projectID {
			if e.Kind == "project" && e.ObjectID == projectID {
				found = true
			}
			if e.Kind == "issue" {
				issues[e.ObjectID] = true
			}
		}
	}
	for _, e := range c.Records {
		if e.ProjectID != projectID {
			continue
		}
		// Dependency descriptions carry both tasks' titles and statuses.
		if e.Kind == "dependency" && (len(e.RelatedIDs) != 2 || !issues[e.RelatedIDs[0]] || !issues[e.RelatedIDs[1]]) {
			continue
		}
		scoped.Records = append(scoped.Records, e)
	}
	sum := sha256.Sum256(benchJSON(scoped.Records))
	scoped.Fingerprint = hex.EncodeToString(sum[:])
	return scoped, found
}

func benchScopeVisible(result *workbench.Result, c workbench.Corpus, projectID string) bool {
	scoped, found := scopeWorkbench(c, projectID)
	return found && benchVisible(result, scoped)
}
