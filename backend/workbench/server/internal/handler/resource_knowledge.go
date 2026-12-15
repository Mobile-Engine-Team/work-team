package handler

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
)

type knowledgeDocument struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Content   string `json:"content"`
	UpdatedAt string `json:"updatedAt"`
}

type knowledgeCollection struct {
	ID          string              `json:"id"`
	Name        string              `json:"name"`
	Description string              `json:"description"`
	UpdatedAt   string              `json:"updatedAt"`
	Documents   []knowledgeDocument `json:"documents"`
}

type knowledgeState struct {
	Collections []knowledgeCollection `json:"collections"`
	Version     int                   `json:"version"`
}

func validKnowledge(s knowledgeState) bool {
	if s.Version < 0 || s.Collections == nil || len(s.Collections) > 50 {
		return false
	}
	ids := map[string]bool{}
	for _, c := range s.Collections {
		if c.ID == "" || len(c.ID) > 100 || ids[c.ID] || strings.TrimSpace(c.Name) == "" || utf8.RuneCountInString(c.Name) > 64 || utf8.RuneCountInString(c.Description) > 500 || len(c.UpdatedAt) > 40 || c.Documents == nil || len(c.Documents) > 100 {
			return false
		}
		ids[c.ID] = true
		docs := map[string]bool{}
		for _, d := range c.Documents {
			if d.ID == "" || len(d.ID) > 100 || docs[d.ID] || strings.TrimSpace(d.Name) == "" || utf8.RuneCountInString(d.Name) > 255 || len(d.Content) > 1<<20 || len(d.UpdatedAt) > 40 {
				return false
			}
			docs[d.ID] = true
		}
	}
	return true
}

// Knowledge is private to the current member and workspace. Writes use a version
// comparison so concurrent windows cannot silently overwrite each other's files.
func (h *Handler) ResourceKnowledge(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	var raw json.RawMessage
	var err error
	if r.Method == http.MethodGet {
		err = h.DB.QueryRow(r.Context(), `SELECT coalesce((SELECT jsonb_build_object('collections',collections,'version',version) FROM resource_knowledge WHERE workspace_id=$1 AND owner_id=$2),'{"collections":[],"version":0}'::jsonb)`, m.WorkspaceID, m.UserID).Scan(&raw)
	} else {
		var body knowledgeState
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 6<<20)).Decode(&body) != nil {
			writeError(w, 400, "知识库内容无效或总大小超过 6 MB")
			return
		}
		if !validKnowledge(body) {
			writeError(w, 422, "知识库名称或文档内容无效（最多 50 个知识库，每库 100 篇，单篇 1 MB）")
			return
		}
		data, marshalErr := json.Marshal(body.Collections)
		if marshalErr != nil {
			roomError(w, marshalErr)
			return
		}
		err = h.DB.QueryRow(r.Context(), `WITH saved AS (
   INSERT INTO resource_knowledge AS k(workspace_id,owner_id,collections)
   SELECT $1,$2,$3::jsonb WHERE $4::integer=0 OR EXISTS(SELECT 1 FROM resource_knowledge WHERE workspace_id=$1 AND owner_id=$2 AND version=$4)
   ON CONFLICT(workspace_id,owner_id) DO UPDATE SET collections=EXCLUDED.collections,version=k.version+1 WHERE k.version=$4
   RETURNING collections,version)
   SELECT jsonb_build_object('collections',collections,'version',version) FROM saved`, m.WorkspaceID, m.UserID, data, body.Version).Scan(&raw)
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, 409, "知识库已在其他窗口更新，请重新读取后再保存")
			return
		}
	}
	if err != nil {
		roomError(w, err)
		return
	}
	writeJSON(w, 200, raw)
}
