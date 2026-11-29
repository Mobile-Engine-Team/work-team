package handler

import (
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
)

func (h *Handler) WorkbenchTaskHistoryLinks(w http.ResponseWriter, r *http.Request) {
	member, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "id")
	if !ok {
		return
	}
	ctx, ws := r.Context(), member.WorkspaceID
	if r.Method == http.MethodGet {
		var links json.RawMessage
		err := h.DB.QueryRow(ctx, `SELECT coalesce((SELECT jsonb_agg(jsonb_build_object('id',l.id,'url',l.url,'title',l.title) ORDER BY l.url)
			FROM archived_issue_link l WHERE l.issue_id=i.id),'[]'::jsonb) FROM archived_issue i WHERE i.id=$1 AND i.workspace_id=$2`, id, ws).Scan(&links)
		if err != nil {
			roomError(w, err)
			return
		}
		writeJSON(w, 200, map[string]any{"links": links, "reminders": []any{}})
		return
	}
	var req struct{ Action, ID, URL, Title string }
	if !decodePlan(w, r, &req) {
		return
	}
	var changed string
	var err error
	switch req.Action {
	case "link":
		u, e := url.Parse(strings.TrimSpace(req.URL))
		if e != nil || u.Hostname() == "" || (u.Scheme != "https" && u.Scheme != "http") || u.User != nil || len(u.String()) > 4000 {
			writeError(w, 422, "请输入有效的 HTTP 或 HTTPS 链接")
			return
		}
		title := strings.TrimSpace(req.Title)
		if utf8.RuneCountInString(title) > 240 {
			writeError(w, 422, "链接名称不能超过 240 个字符")
			return
		}
		err = h.DB.QueryRow(ctx, `INSERT INTO archived_issue_link(issue_id,url,title)
			SELECT i.id,$3,$4 FROM archived_issue i WHERE i.id=$1 AND i.workspace_id=$2
			ON CONFLICT(issue_id,url) DO UPDATE SET title=excluded.title RETURNING id`, id, ws, u.String(), title).Scan(&changed)
	case "unlink":
		linkID, valid := parseUUIDOrBadRequest(w, req.ID, "id")
		if !valid {
			return
		}
		err = h.DB.QueryRow(ctx, `DELETE FROM archived_issue_link l USING archived_issue i WHERE l.id=$3 AND l.issue_id=i.id AND i.id=$1 AND i.workspace_id=$2 RETURNING l.id`, id, ws, linkID).Scan(&changed)
	default:
		writeError(w, 422, "无效操作")
		return
	}
	if err != nil {
		roomError(w, err)
		return
	}
	writeJSON(w, 200, map[string]string{"id": changed})
}
