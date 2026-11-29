package handler

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"path"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/util"
)

const historyFileLimit = 3 << 20

type historyCommentDraft struct {
	RequestID  string `json:"request_id"`
	RetryRunID string `json:"retry_run_id"`
	ParentID   string `json:"parent_id"`
	Content    string `json:"content"`
}

type historyCommentFile struct {
	name string
	data []byte
}

func readHistoryComment(w http.ResponseWriter, r *http.Request) (draft historyCommentDraft, files []historyCommentFile, ok bool) {
	if !strings.HasPrefix(r.Header.Get("Content-Type"), "multipart/form-data;") {
		ok = decodePlan(w, r, &draft)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 4*historyFileLimit+(1<<20))
	reader, err := r.MultipartReader()
	if err != nil {
		return draft, nil, false
	}
	seen := false
	for {
		part, err := reader.NextPart()
		if errors.Is(err, io.EOF) {
			return draft, files, seen
		}
		if err != nil {
			return draft, nil, false
		}
		switch part.FormName() {
		case "comment":
			if seen {
				return draft, nil, false
			}
			payload, err := io.ReadAll(io.LimitReader(part, 65537))
			if err != nil || len(payload) > 65536 || json.Unmarshal(payload, &draft) != nil {
				return draft, nil, false
			}
			seen = true
		case "files":
			if len(files) == 4 {
				return draft, nil, false
			}
			name := strings.TrimSpace(path.Base(strings.ReplaceAll(part.FileName(), `\`, `/`)))
			if name == "" || name == "." || name == ".." || len(name) > 255 || strings.ContainsAny(name, "\r\n\x00") {
				return draft, nil, false
			}
			data, err := io.ReadAll(io.LimitReader(part, historyFileLimit+1))
			if err != nil || len(data) == 0 || len(data) > historyFileLimit {
				return draft, nil, false
			}
			files = append(files, historyCommentFile{name, data})
		default:
			return draft, nil, false
		}
	}
}

func (h *Handler) WorkbenchTaskHistoryComments(w http.ResponseWriter, r *http.Request) {
	member, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "id")
	if !ok {
		return
	}
	ctx := r.Context()
	if r.Method == http.MethodGet {
		rows, err := h.DB.Query(ctx, `SELECT c.id,COALESCE(c.agent_id,c.author_id),c.parent_id,c.content,c.created_at,c.agent_name,
			COALESCE((SELECT jsonb_agg(jsonb_build_object('id',run.id,'name',run.agent_name,'status',run.status,'failure',run.failure,'can_retry',c.author_id=$3) ORDER BY run.id)
			FROM archived_comment_agent_run run WHERE run.comment_id=c.id AND run.status<>'completed'),'[]'::jsonb),
			COALESCE((SELECT jsonb_agg(jsonb_build_object('id',f.id,'filename',f.filename,'size_bytes',octet_length(f.content)) ORDER BY f.ordinal)
			FROM archived_issue_file f WHERE f.comment_id=c.id),'[]'::jsonb)
			FROM archived_issue_comment c JOIN archived_issue i ON i.id=c.issue_id
			WHERE i.id=$1 AND i.workspace_id=$2 ORDER BY c.created_at,c.id`, id, member.WorkspaceID, member.UserID)
		if err != nil {
			roomError(w, err)
			return
		}
		defer rows.Close()
		entries := make([]map[string]any, 0)
		for rows.Next() {
			var key, author, parent pgtype.UUID
			var content string
			var at time.Time
			var files, reactions json.RawMessage
			var agent pgtype.Text
			if err = rows.Scan(&key, &author, &parent, &content, &at, &agent, &reactions, &files); err != nil {
				roomError(w, err)
				return
			}
			entry := map[string]any{"type": "comment", "id": uuidToString(key), "actor_type": "member", "actor_id": uuidToString(author), "content": content, "created_at": at, "attachments": files, "details": map[string]any{"archive_agent_runs": reactions}}
			if agent.Valid {
				entry["actor_type"] = "agent"
				entry["actor_name"] = agent.String
			}
			if parent.Valid {
				entry["parent_id"] = uuidToString(parent)
			}
			entries = append(entries, entry)
		}
		if err = rows.Err(); err != nil {
			roomError(w, err)
			return
		}
		writeJSON(w, 200, entries)
		return
	}
	draft, files, ok := readHistoryComment(w, r)
	if !ok {
		if strings.HasPrefix(r.Header.Get("Content-Type"), "multipart/form-data;") {
			writeError(w, 400, "评论最多支持四个 3 MB 以内的附件")
		}
		return
	}
	if draft.RetryRunID != "" {
		run, ok := parseUUIDOrBadRequest(w, draft.RetryRunID, "retry_run_id")
		if !ok {
			return
		}
		result, err := h.DB.Exec(ctx, `UPDATE archived_comment_agent_run run SET status='queued',failure='',updated_at=now()
			FROM archived_issue_comment c,archived_issue i WHERE run.id=$1 AND run.status='failed' AND run.comment_id=c.id
			AND c.issue_id=i.id AND i.id=$2 AND i.workspace_id=$3 AND c.author_id=$4`, run, id, member.WorkspaceID, member.UserID)
		if err != nil {
			roomError(w, err)
			return
		}
		if result.RowsAffected() == 0 {
			writeError(w, 404, "没有可重试的请求")
			return
		}
		writeJSON(w, 202, map[string]string{"id": uuidToString(run)})
		return
	}
	draft.Content = strings.TrimSpace(draft.Content)
	if (draft.Content == "" && len(files) == 0) || len(draft.Content) > 60000 {
		writeError(w, 400, "请填写评论或添加附件")
		return
	}
	request, ok := parseUUIDOrBadRequest(w, draft.RequestID, "request_id")
	if !ok {
		return
	}
	var parent pgtype.UUID
	if draft.ParentID != "" {
		parent, ok = parseUUIDOrBadRequest(w, draft.ParentID, "parent_id")
		if !ok {
			return
		}
	}
	hash := sha256.New()
	enc := json.NewEncoder(hash)
	_ = enc.Encode(draft)
	for _, f := range files {
		_ = enc.Encode(f.name)
		_ = enc.Encode(sha256.Sum256(f.data))
	}
	digest := hash.Sum(nil)
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		roomError(w, err)
		return
	}
	defer tx.Rollback(ctx)
	var lock pgtype.UUID
	err = tx.QueryRow(ctx, `SELECT id FROM archived_issue WHERE id=$1 AND workspace_id=$2 FOR UPDATE`, id, member.WorkspaceID).Scan(&lock)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, 404, "归档任务不存在")
		return
	}
	if err != nil {
		roomError(w, err)
		return
	}
	var key pgtype.UUID
	var oldDigest []byte
	err = tx.QueryRow(ctx, `SELECT id,request_digest FROM archived_issue_comment WHERE issue_id=$1 AND author_id=$2 AND request_id=$3`, id, member.UserID, request).Scan(&key, &oldDigest)
	if err == nil {
		if !bytes.Equal(oldDigest, digest) {
			writeError(w, 409, "此评论请求已用于其他内容")
			return
		}
		writeJSON(w, 200, map[string]string{"id": uuidToString(key)})
		return
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		roomError(w, err)
		return
	}
	if parent.Valid {
		var exists bool
		if err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM archived_issue_comment WHERE issue_id=$1 AND id=$2)`, id, parent).Scan(&exists); err != nil {
			roomError(w, err)
			return
		}
		if !exists {
			writeError(w, 400, "回复的评论不属于此任务")
			return
		}
	}
	err = tx.QueryRow(ctx, `INSERT INTO archived_issue_comment(issue_id,author_id,parent_id,content,request_id,request_digest)
		VALUES($1,$2,$3,$4,$5,$6) RETURNING id`, id, member.UserID, parent, draft.Content, request, digest).Scan(&key)
	if err != nil {
		roomError(w, err)
		return
	}
	for ordinal, f := range files {
		if _, err = tx.Exec(ctx, `INSERT INTO archived_issue_file(comment_id,filename,ordinal,content) VALUES($1,$2,$3,$4)`, key, f.name, ordinal, f.data); err != nil {
			roomError(w, err)
			return
		}
	}
	if err = h.scheduleHistoryMentions(ctx, tx, member, key, draft.Content); err != nil {
		roomError(w, err)
		return
	}
	if err = tx.Commit(ctx); err != nil {
		roomError(w, err)
		return
	}
	writeJSON(w, 200, map[string]string{"id": uuidToString(key)})
}

func (h *Handler) WorkbenchTaskHistoryFile(w http.ResponseWriter, r *http.Request) {
	member, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	issue, e1 := util.ParseUUID(chi.URLParam(r, "id"))
	file, e2 := util.ParseUUID(chi.URLParam(r, "file"))
	if e1 != nil || e2 != nil {
		writeError(w, 400, "附件标识无效")
		return
	}
	var name string
	var data []byte
	err := h.DB.QueryRow(r.Context(), `SELECT f.filename,f.content FROM archived_issue_file f JOIN archived_issue_comment c ON c.id=f.comment_id
		JOIN archived_issue i ON i.id=c.issue_id WHERE i.id=$1 AND i.workspace_id=$2 AND f.id=$3`, issue, member.WorkspaceID, file).Scan(&name, &data)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, 404, "附件不存在")
		return
	}
	if err != nil {
		roomError(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": name}))
	_, _ = w.Write(data)
}
