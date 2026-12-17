package handler

import (
	"encoding/json"
	"errors"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/service"
	"net/http"
	"slices"
	"sort"
	"strings"
	"time"
)

func (h *Handler) TaskFromMessage(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	msg, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "message")
	if !ok {
		return
	}
	var body struct {
		Title, Description, Status, Priority string
		RequestID                            string          `json:"request_id"`
		ProjectID                            json.RawMessage `json:"project_id"`
		AssigneeType                         string          `json:"assignee_type"`
		AssigneeID                           string          `json:"assignee_id"`
		OwnerMemberID                        string          `json:"owner_member_id"`
		StartDate                            string          `json:"start_date"`
		DueDate                              string          `json:"due_date"`
		LabelNames                           []string        `json:"label_names"`
		Attachments                          []string        `json:"attachment_ids"`
		BackgroundSummary                    string          `json:"background_summary"`
		BlockReason                          *string         `json:"block_reason"`
	}
	if !decodePlan(w, r, &body) {
		return
	}
	key, ok := parseUUIDOrBadRequest(w, body.RequestID, "request_id")
	if !ok {
		return
	}
	body.Title = strings.TrimSpace(body.Title)
	body.BackgroundSummary = strings.TrimSpace(body.BackgroundSummary)
	if body.Title == "" || len([]rune(body.Title)) > 200 || len(body.Description) > 64000 || len([]rune(body.BackgroundSummary)) > 2000 {
		writeError(w, 422, "请填写有效的任务标题与描述")
		return
	}
	if body.Status == "" {
		body.Status = "backlog" // Preserve the legacy request when no status was supplied.
	}
	if body.Priority == "" {
		body.Priority = "none"
	}
	if !slices.Contains(validIssuePriorities, body.Priority) || len(body.LabelNames) > 50 || len(body.Attachments) > 12 {
		writeError(w, 400, "请核对任务属性、标签或附件数量")
		return
	}
	for i, raw := range body.LabelNames {
		name, err := validateLabelName(raw)
		if err != nil {
			writeError(w, 400, err.Error())
			return
		}
		body.LabelNames[i] = name
	}
	sort.SliceStable(body.LabelNames, func(i, j int) bool { return strings.ToLower(body.LabelNames[i]) < strings.ToLower(body.LabelNames[j]) })
	parseDay := func(raw string) (pgtype.Date, error) {
		if raw == "" {
			return pgtype.Date{}, nil
		}
		day, err := time.Parse(time.DateOnly, raw)
		return pgtype.Date{Time: day, Valid: err == nil}, err
	}
	start, startErr := parseDay(body.StartDate)
	due, dueErr := parseDay(body.DueDate)
	if startErr != nil || dueErr != nil || (start.Valid && due.Valid && due.Time.Before(start.Time)) {
		writeError(w, 400, "请核对开始和截止日期")
		return
	}
	var assignee pgtype.UUID
	if body.AssigneeID != "" {
		assignee, ok = parseUUIDOrBadRequest(w, body.AssigneeID, "assignee_id")
		if !ok {
			return
		}
	}
	assigneeType := pgtype.Text{String: body.AssigneeType, Valid: body.AssigneeType != ""}
	attachments := make([]pgtype.UUID, 0, len(body.Attachments))
	for _, raw := range body.Attachments {
		id, ok := parseUUIDOrBadRequest(w, raw, "attachment_id")
		if !ok {
			return
		}
		if !slices.Contains(attachments, id) {
			attachments = append(attachments, id)
		}
	}
	ctx := r.Context()
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		roomError(w, err)
		return
	}
	defer tx.Rollback(ctx)
	var project pgtype.UUID
	var content string
	err = tx.QueryRow(ctx, "SELECT r.project_id, (SELECT content FROM collaboration_message WHERE id=$3)"+visibleRoom+` AND r.id=(SELECT room_id FROM collaboration_message WHERE id=$3) FOR UPDATE OF r FOR SHARE OF m,p`, m.WorkspaceID, m.UserID, msg).Scan(&project, &content)
	if err != nil {
		roomError(w, err)
		return
	}
	var issue string
	err = tx.QueryRow(ctx, `SELECT issue_id FROM issue_message_source WHERE message_id=$1 AND ((creator_id=$2 AND request_id=$3) OR normalized_title=lower(trim($4)) OR $5) ORDER BY issue_id LIMIT 1`, msg, m.UserID, key, body.Title, isConversationTaskPrompt(content)).Scan(&issue)
	if err == nil {
		writeJSON(w, 200, map[string]string{"id": issue})
		return
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		roomError(w, err)
		return
	}
	if body.ProjectID != nil {
		var requested *string
		if err := json.Unmarshal(body.ProjectID, &requested); err != nil {
			writeError(w, 400, "项目不可用")
			return
		}
		project = pgtype.UUID{}
		if requested != nil {
			project, ok = parseUUIDOrBadRequest(w, *requested, "project_id")
			if !ok {
				return
			}
		}
	}
	if status, message := h.validateAssigneePair(ctx, r, uuidToString(m.WorkspaceID), assigneeType, assignee); status != 0 {
		writeError(w, status, message)
		return
	}
	reason, valid := readIssueBlockReason(w, body.Status, body.BlockReason, body.Status == "blocked")
	if !valid {
		return
	}
	result, err := h.IssueService.CreateInTransaction(ctx, tx, service.IssueCreateParams{
		WorkspaceID: m.WorkspaceID, ProjectID: project, CreatorType: "member", CreatorID: m.UserID,
		Title: body.Title, Description: pgtype.Text{String: body.Description, Valid: true},
		Status: body.Status, Priority: body.Priority, AssigneeType: assigneeType, AssigneeID: assignee,
		BlockReason: reason,
		StartDate:   start, DueDate: due, LabelNames: body.LabelNames, AllowDuplicate: true,
	})
	if errors.Is(err, service.ErrProjectNotFound) || errors.Is(err, service.ErrIssueStatusUnavailable) {
		writeError(w, 400, "项目或任务状态不可用")
		return
	}
	if err != nil {
		roomError(w, err)
		return
	}
	owner := m.UserID
	if body.OwnerMemberID != "" {
		parsed, ok := parseUUIDOrBadRequest(w, body.OwnerMemberID, "owner_member_id")
		if !ok {
			return
		}
		if err := h.ensureUserInWorkspace(ctx, m.WorkspaceID, parsed); err != nil {
			writeError(w, 422, "负责人必须是当前空间的成员")
			return
		}
		owner = parsed
	}
	if _, err = tx.Exec(ctx, `UPDATE issue SET owner_member_id=$2 WHERE id=$1`, result.Issue.ID, owner); err != nil {
		roomError(w, err)
		return
	}
	if len(attachments) > 0 {
		// Bind only this member's own unattached uploads in the same transaction.
		tag, err := tx.Exec(ctx, `UPDATE attachment SET issue_id=$1
			WHERE workspace_id=$2 AND uploader_type='member' AND uploader_id=$3 AND id=ANY($4::uuid[])
			AND issue_id IS NULL AND comment_id IS NULL AND chat_session_id IS NULL AND chat_message_id IS NULL
			AND task_id IS NULL AND source_context_id IS NULL`, result.Issue.ID, m.WorkspaceID, m.UserID, attachments)
		if err != nil {
			roomError(w, err)
			return
		}
		if tag.RowsAffected() != int64(len(attachments)) {
			writeError(w, 400, "部分附件已使用或不可用")
			return
		}
	}
	_, err = tx.Exec(ctx, `INSERT INTO issue_message_source(issue_id,message_id,creator_id,request_id,normalized_title,background_summary)
		VALUES($1,$2,$3,$4,lower(trim($5)),$6)`, result.Issue.ID, msg, m.UserID, key, body.Title, body.BackgroundSummary)
	if err == nil {
		err = tx.Commit(ctx)
	}
	if err != nil {
		roomError(w, err)
		return
	}
	writeJSON(w, 201, map[string]string{"id": uuidToString(result.Issue.ID)})
}

func (h *Handler) IssueSource(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "issue")
	if !ok {
		return
	}
	if _, ok := h.loadIssueForUser(w, r, uuidToString(id)); !ok {
		return
	}
	var data json.RawMessage
	err := h.DB.QueryRow(r.Context(), `SELECT coalesce((SELECT jsonb_build_object('id',r.id,'title',r.title,'message_id',s.message_id) FROM issue_message_source s
        JOIN collaboration_message msg ON msg.id=s.message_id JOIN collaboration_room r ON r.id=msg.room_id
        JOIN collaboration_participant p ON p.room_id=r.id AND p.member_id=$3
        WHERE r.workspace_id=i.workspace_id AND s.issue_id=i.id),(SELECT jsonb_build_object('id',c.id,'title',c.title,'kind','work','message_id',msg.id)
 FROM work_message_task s JOIN workbench_message msg ON msg.id=s.message_id JOIN workbench_conversation c ON c.id=msg.conversation_id
 WHERE s.issue_id=i.id AND msg.workspace_id=i.workspace_id AND msg.owner_id=$4),
        (SELECT jsonb_build_object('id',c.id,'title',c.title,'kind','agent-chat','message_id','')
         FROM agent_chat_task t JOIN chat_session c ON c.id=t.session_id
         WHERE t.issue_id=i.id AND c.workspace_id=i.workspace_id AND c.creator_id=$4),'null'::jsonb)
        FROM issue i WHERE i.workspace_id=$1 AND i.id=$2`, m.WorkspaceID, id, m.ID, m.UserID).Scan(&data)
	if err != nil {
		roomError(w, err)
		return
	}
	var source issueConversation
	if json.Unmarshal(data, &source) == nil && source.Kind == "agent-chat" {
		var id pgtype.UUID
		if err := id.Scan(source.ID); err != nil || !h.canReadAgentChatSource(r, m, id) {
			data = json.RawMessage("null")
			source = issueConversation{}
		}
	}
	if r.URL.Query().Get("include") == "conversations" {
		h.issueConversations(w, r, m, id, source)
		return
	}
	writeJSON(w, 200, map[string]json.RawMessage{"source": data})
}

