package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"slices"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgtype"

	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func (h *Handler) BlueprintRunInput(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	issue, ok := h.loadIssueForUser(w, r, chi.URLParam(r, "id"))
	if !ok {
		return
	}
	if issue.WorkspaceID != m.WorkspaceID {
		writeError(w, http.StatusNotFound, "任务不可用")
		return
	}
	var payload json.RawMessage
	err := h.DB.QueryRow(r.Context(), `SELECT jsonb_build_object(
		'runId',frozen.run_id,'capturedAt',frozen.captured_at,'changedAt',frozen.changed_at,
		'version',input.data->'version','projectSpecRevision',input.data->'project_spec_revision',
		'materials',coalesce(input.data->'materials','[]'::jsonb))
	FROM issue i
	LEFT JOIN LATERAL (
		SELECT s.run_id,s.snapshot,s.captured_at,s.changed_at FROM blueprint_run_input s
		JOIN agent_task_queue q ON q.id=s.run_id
		WHERE s.issue_id=i.id AND s.workspace_id=i.workspace_id
		AND (q.status IN ('dispatched','running','waiting_local_directory')
			OR (i.status IN ('in_review','done') AND q.status='completed'))
		ORDER BY s.captured_at DESC,s.run_id DESC LIMIT 1
	) frozen ON true
	CROSS JOIN LATERAL (SELECT coalesce(frozen.snapshot,blueprint_current_run_input(i.id,i.workspace_id))) input(data)
	WHERE i.id=$1 AND i.workspace_id=$2`, issue.ID, m.WorkspaceID).Scan(&payload)
	if err != nil {
		roomError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, payload)
}

func (h *Handler) frozenBlueprintRun(ctx context.Context, run, workspace pgtype.UUID) (json.RawMessage, error) {
	var raw json.RawMessage
	err := h.DB.QueryRow(ctx, `SELECT (SELECT snapshot FROM blueprint_run_input WHERE run_id=$1 AND workspace_id=$2)`,
		run, workspace).Scan(&raw)
	return raw, err
}

type blueprintRunMaterial struct {
	ID      string `json:"id"`
	IssueID string `json:"issueId"`
}

type blueprintRunContract struct {
	IssueID     string                 `json:"issue_id"`
	Title       string                 `json:"title"`
	Description string                 `json:"description"`
	ProjectID   string                 `json:"project_id"`
	ProjectName string                 `json:"project_title"`
	ProjectGoal string                 `json:"project_goal"`
	Materials   []blueprintRunMaterial `json:"materials"`
	UpstreamIDs []string               `json:"upstream_ids"`
}

// For task-scoped credentials use the same contract on initial claim and
// subsequent issue/project reads. Member reads continue to return current data.
func (h *Handler) blueprintContractForRequest(r *http.Request, workspace pgtype.UUID) (blueprintRunContract, error) {
	var contract blueprintRunContract
	if r.Header.Get("X-Actor-Source") != "task_token" {
		return contract, nil
	}
	run, err := parsePlanUUID(r.Header.Get("X-Task-ID"))
	if err != nil || !run.Valid {
		return contract, nil
	}
	raw, err := h.frozenBlueprintRun(r.Context(), run, workspace)
	if err == nil && len(raw) != 0 {
		err = json.Unmarshal(raw, &contract)
	}
	return contract, err
}

func applyBlueprintIssueContract(issue *db.Issue, contract blueprintRunContract) {
	if contract.IssueID == uuidToString(issue.ID) {
		issue.Title = contract.Title
		issue.Description = pgtype.Text{String: contract.Description, Valid: true}
	}
}

func filterBlueprintUpstreamAttachments(issue db.Issue, contract blueprintRunContract, items []db.Attachment) []db.Attachment {
	if !slices.Contains(contract.UpstreamIDs, uuidToString(issue.ID)) {
		return items
	}
	return slices.DeleteFunc(items, func(file db.Attachment) bool {
		return !blueprintAttachmentVisible(contract, file)
	})
}

func blueprintAttachmentVisible(contract blueprintRunContract, file db.Attachment) bool {
	if !slices.Contains(contract.UpstreamIDs, uuidToString(file.IssueID)) {
		return true
	}
	return slices.ContainsFunc(contract.Materials, func(material blueprintRunMaterial) bool { return material.ID == uuidToString(file.ID) })
}
