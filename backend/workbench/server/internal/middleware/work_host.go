package middleware

import (
	"net/http"
	"regexp"
	"strings"
)

// Only the product capabilities explicitly delegated to managed Work. This
// never covers credential/configuration APIs or chat message mutations.
var workHostBusinessPath = regexp.MustCompile(`^/api/(issues(/[a-zA-Z0-9-]+)?|issues/[a-zA-Z0-9-]+/comments|comments/[a-zA-Z0-9-]+|projects(/[a-zA-Z0-9-]+)?|projects/[a-zA-Z0-9-]+/blueprint/draft)$`)
var workHostReadPath = regexp.MustCompile(`^/api/(workbench/(search|sessions(/[a-zA-Z0-9-]+)?|rooms(/[a-zA-Z0-9-]+)?|members)|workspaces/[a-zA-Z0-9-]+/members|agents|squads)$`)

func managedWorkHostPath(r *http.Request) bool {
	path := strings.TrimSuffix(r.URL.Path, "/")
	if r.Method == http.MethodGet && workHostReadPath.MatchString(path) {
		return true
	}
	if !workHostBusinessPath.MatchString(path) {
		return false
	}
	switch r.Method {
	case http.MethodGet, http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete:
		return true
	}
	return false
}
