package handler

import (
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

const taskHistoryRead = `SELECT id,workspace_id,title,description,status,priority,assignee_type,assignee_id,
	creator_type,creator_id,position,start_date,due_date,created_at,updated_at,last_activity_at,number,project_id,metadata,properties,revision
	FROM workbench_task_collection WHERE id=$1 AND workspace_id=$2 AND metadata ? 'workbench_archived_at'`

func (h *Handler) WorkbenchTaskHistory(w http.ResponseWriter, r *http.Request) {
	member, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "id")
	if !ok {
		return
	}
	ctx := r.Context()
	ws := member.WorkspaceID
	if r.Method == http.MethodGet {
		var i db.Issue
		err := h.DB.QueryRow(ctx, taskHistoryRead, id, ws).Scan(&i.ID, &i.WorkspaceID, &i.Title, &i.Description, &i.Status, &i.Priority, &i.AssigneeType, &i.AssigneeID,
			&i.CreatorType, &i.CreatorID, &i.Position, &i.StartDate, &i.DueDate, &i.CreatedAt, &i.UpdatedAt, &i.LastActivityAt, &i.Number, &i.ProjectID, &i.Metadata, &i.Properties, &i.Revision)
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, 404, "归档任务不存在")
			return
		}
		if err != nil {
			roomError(w, err)
			return
		}
		result := issueToResponse(i, h.getIssuePrefix(ctx, ws))
		h.newStatusCategoryFiller(ctx, ws)(&result)
		writeJSON(w, 200, result)
		return
	}
	if r.Method == http.MethodDelete {
		var body struct {
			Revision int64 `json:"expected_revision"`
		}
		if !decodePlan(w, r, &body) {
			return
		}
		if body.Revision < 1 {
			writeError(w, 400, "缺少归档任务版本")
			return
		}
		changed, err := h.DB.Exec(ctx, "DELETE FROM archived_issue WHERE id=$1 AND workspace_id=$2 AND revision=$3", id, ws, body.Revision)
		if err != nil {
			roomError(w, err)
			return
		}
		if changed.RowsAffected() == 0 {
			writeError(w, 409, "任务已改变或不可用，请刷新")
			return
		}
		w.WriteHeader(http.StatusNoContent)
		return
	}
	var body struct {
		Revision     int64           `json:"expected_revision"`
		Title        *string         `json:"title"`
		Description  *string         `json:"description"`
		Status       *string         `json:"status"`
		Priority     *string         `json:"priority"`
		Project      json.RawMessage `json:"project_id"`
		AssigneeType json.RawMessage `json:"assignee_type"`
		AssigneeID   json.RawMessage `json:"assignee_id"`
		Start        json.RawMessage `json:"start_date"`
		Due          json.RawMessage `json:"due_date"`
		LabelNames   *[]string       `json:"label_names"`
	}
	if !decodePlan(w, r, &body) {
		return
	}
	if body.Revision < 1 {
		writeError(w, 400, "缺少归档任务版本")
		return
	}
	if body.Title != nil {
		*body.Title = strings.TrimSpace(*body.Title)
		if *body.Title == "" || len([]rune(*body.Title)) > 500 {
			writeError(w, 400, "请输入有效的任务标题")
			return
		}
	}
	if body.Priority != nil && !slices.Contains(validIssuePriorities, *body.Priority) {
		writeError(w, 400, "无效的优先级")
		return
	}
	var labels []string
	if body.LabelNames != nil {
		if len(*body.LabelNames) > 50 {
			writeError(w, 400, "每个任务最多使用 50 个标签")
			return
		}
		labels = make([]string, 0, len(*body.LabelNames))
		seen := make(map[string]bool, len(*body.LabelNames))
		for _, raw := range *body.LabelNames {
			name, err := validateLabelName(raw)
			if err != nil {
				writeError(w, 400, err.Error())
				return
			}
			key := strings.ToLower(name)
			if !seen[key] {
				labels = append(labels, name)
				seen[key] = true
			}
		}
	}
	invalid := errors.New("invalid task history field")
	uuidField := func(raw json.RawMessage) (pgtype.UUID, error) {
		if raw == nil || string(raw) == "null" {
			return pgtype.UUID{}, nil
		}
		var v string
		if err := json.Unmarshal(raw, &v); err != nil {
			return pgtype.UUID{}, invalid
		}
		return util.ParseUUID(v)
	}
	dateField := func(raw json.RawMessage) (pgtype.Date, error) {
		if raw == nil || string(raw) == "null" {
			return pgtype.Date{}, nil
		}
		var v string
		if err := json.Unmarshal(raw, &v); err != nil {
			return pgtype.Date{}, invalid
		}
		t, err := time.Parse(time.DateOnly, v)
		return pgtype.Date{Time: t, Valid: err == nil}, err
	}
	project, projectErr := uuidField(body.Project)
	assignee, assigneeErr := uuidField(body.AssigneeID)
	start, startErr := dateField(body.Start)
	due, dueErr := dateField(body.Due)
	if projectErr != nil || assigneeErr != nil || startErr != nil || dueErr != nil {
		writeError(w, 400, "请核对任务属性")
		return
	}
	var kind *string
	if (body.AssigneeType == nil) != (body.AssigneeID == nil) || (body.AssigneeType != nil && json.Unmarshal(body.AssigneeType, &kind) != nil) || (kind != nil) != assignee.Valid {
		writeError(w, 400, "请核对负责人")
		return
	}
	if kind != nil {
		status, message := h.validateAssigneePair(ctx, r, uuidToString(ws), pgtype.Text{String: *kind, Valid: true}, assignee)
		if status != 0 {
			writeError(w, status, message)
			return
		}
	}
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		roomError(w, err)
		return
	}
	defer tx.Rollback(ctx)
	var revision int64
	var previousStart, previousDue pgtype.Date
	err = tx.QueryRow(ctx, "SELECT revision,start_date,due_date FROM archived_issue WHERE id=$1 AND workspace_id=$2 FOR UPDATE", id, ws).Scan(&revision, &previousStart, &previousDue)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, 404, "归档任务不存在")
		return
	}
	if err != nil {
		roomError(w, err)
		return
	}
	if revision != body.Revision {
		writeError(w, 409, "任务已更新，请刷新后再试")
		return
	}
	if body.Start == nil {
		start = previousStart
	}
	if body.Due == nil {
		due = previousDue
	}
	if start.Valid && due.Valid && due.Time.Before(start.Time) {
		writeError(w, 400, "截止日期不能早于开始日期")
		return
	}
	if project.Valid {
		var check pgtype.UUID
		err = tx.QueryRow(ctx, "SELECT id FROM project WHERE workspace_id=$1 AND id=$2 FOR SHARE", ws, project).Scan(&check)
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, 400, "项目不可用")
			return
		}
		if err != nil {
			roomError(w, err)
			return
		}
	}
	if body.Status != nil {
		var check string
		err = tx.QueryRow(ctx, "SELECT key FROM issue_status WHERE workspace_id=$1 AND key=$2 AND archived_at IS NULL FOR SHARE", ws, *body.Status).Scan(&check)
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, 400, "任务状态不可用")
			return
		}
		if err != nil {
			roomError(w, err)
			return
		}
	}
	_, err = tx.Exec(ctx, `UPDATE archived_issue SET title=COALESCE($3,title),description=COALESCE($4,description),status=COALESCE($5,status),priority=COALESCE($6,priority),
		project_id=CASE WHEN $7::boolean THEN $8::uuid ELSE project_id END,
		assignee_type=CASE WHEN $9::boolean THEN $10::text ELSE assignee_type END,
		assignee_id=CASE WHEN $9::boolean THEN $11::uuid ELSE assignee_id END,
		start_date=$12,due_date=$13,label_names=COALESCE($14::text[],label_names),updated_at=now(),revision=revision+1 WHERE id=$1 AND workspace_id=$2`,
		id, ws, body.Title, body.Description, body.Status, body.Priority, body.Project != nil, project, body.AssigneeID != nil, kind, assignee, start, due, labels)
	if err != nil {
		roomError(w, err)
		return
	}
	if err = tx.Commit(ctx); err != nil {
		roomError(w, err)
		return
	}
	writeJSON(w, 200, map[string]string{"id": uuidToString(id)})
}
