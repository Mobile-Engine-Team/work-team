package handler

import (
	"context"
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgtype"
)

// IssueOwnerRequest sets the human accountable owner (负责人).
type IssueOwnerRequest struct {
	OwnerMemberID string `json:"owner_member_id"`
}

// SetIssueOwner validates the member belongs to the workspace and persists owner_member_id.
func (h *Handler) SetIssueOwner(w http.ResponseWriter, r *http.Request) {
	m, ok := h.benchAccess(w, r)
	if !ok {
		return
	}
	issue, ok := h.loadIssueForUser(w, r, chi.URLParam(r, "id"))
	if !ok {
		return
	}
	var req IssueOwnerRequest
	if !decodePlan(w, r, &req) {
		return
	}
	owner, ok := parseUUIDOrBadRequest(w, req.OwnerMemberID, "owner_member_id")
	if !ok {
		return
	}
	if err := h.ensureUserInWorkspace(r.Context(), issue.WorkspaceID, owner); err != nil {
		writeError(w, http.StatusUnprocessableEntity, "负责人必须是当前空间的成员")
		return
	}
	if !h.canReassignIssueOwner(w, r, issue.WorkspaceID, issue.ID) {
		return
	}
	if err := h.setIssueOwnerMemberID(r.Context(), issue.WorkspaceID, issue.ID, uuidToString(owner), m.UserID); err != nil {
		roomError(w, err)
		return
	}
	writeJSON(w, 200, map[string]string{
		"id":              uuidToString(issue.ID),
		"owner_member_id": uuidToString(owner),
	})
}

func (h *Handler) ensureUserInWorkspace(ctx context.Context, workspaceID, userID pgtype.UUID) error {
	var id pgtype.UUID
	return h.DB.QueryRow(ctx,
		`SELECT user_id FROM member WHERE workspace_id=$1 AND user_id=$2`,
		workspaceID, userID).Scan(&id)
}

// resolveIssueOwnerMemberID returns the human owner when set.
func (h *Handler) resolveIssueOwnerMemberID(ctx context.Context, issueID pgtype.UUID) (string, bool) {
	var owner pgtype.UUID
	err := h.DB.QueryRow(ctx, `SELECT owner_member_id FROM issue WHERE id=$1`, issueID).Scan(&owner)
	if err != nil || !owner.Valid {
		return "", false
	}
	return uuidToString(owner), true
}

// fillIssueOwnerMemberID attaches owner_member_id onto a single issue response.
func (h *Handler) fillIssueOwnerMemberID(ctx context.Context, resp *IssueResponse) {
	if resp == nil || resp.ID == "" {
		return
	}
	id, err := parseUUIDStrict(resp.ID)
	if err != nil {
		return
	}
	if owner, ok := h.resolveIssueOwnerMemberID(ctx, id); ok {
		resp.OwnerMemberID = &owner
	}
}

// fillIssueOwnerMemberIDs batch-fills owner_member_id for issue responses.
func (h *Handler) fillIssueOwnerMemberIDs(ctx context.Context, resps []IssueResponse) {
	ids := make([]pgtype.UUID, 0, len(resps))
	index := map[string][]int{}
	for i, resp := range resps {
		id, err := parseUUIDStrict(resp.ID)
		if err != nil {
			continue
		}
		key := resp.ID
		if _, seen := index[key]; !seen {
			ids = append(ids, id)
		}
		index[key] = append(index[key], i)
	}
	if len(ids) == 0 {
		return
	}
	rows, err := h.DB.Query(ctx,
		`SELECT id::text, owner_member_id::text FROM issue WHERE id = ANY($1::uuid[]) AND owner_member_id IS NOT NULL`,
		ids)
	if err != nil {
		return
	}
	defer rows.Close()
	for rows.Next() {
		var id, owner string
		if rows.Scan(&id, &owner) != nil || owner == "" {
			continue
		}
		for _, i := range index[id] {
			o := owner
			resps[i].OwnerMemberID = &o
		}
	}
}

// ensureIssueOwnerMemberID sets owner on create: explicit value, else creating member.
func (h *Handler) ensureIssueOwnerMemberID(ctx context.Context, workspaceID, issueID pgtype.UUID, explicit *string, creatorType string, creatorID pgtype.UUID) error {
	var owner pgtype.UUID
	if explicit != nil && *explicit != "" {
		parsed, err := parseUUIDStrict(*explicit)
		if err != nil {
			return errBadOwner
		}
		if err := h.ensureUserInWorkspace(ctx, workspaceID, parsed); err != nil {
			return errBadOwner
		}
		owner = parsed
	} else if creatorType == "member" {
		owner = creatorID
	} else {
		return nil
	}
	_, err := h.DB.Exec(ctx,
		`UPDATE issue SET owner_member_id=$2 WHERE id=$1 AND (owner_member_id IS NULL OR owner_member_id IS DISTINCT FROM $2)`,
		issueID, owner)
	return err
}

// setIssueOwnerMemberID updates owner during issue PATCH when the field is present.
func (h *Handler) setIssueOwnerMemberID(ctx context.Context, workspaceID, issueID pgtype.UUID, ownerMemberID string, actor pgtype.UUID) error {
	owner, err := parseUUIDStrict(ownerMemberID)
	if err != nil {
		return errBadOwner
	}
	if err := h.ensureUserInWorkspace(ctx, workspaceID, owner); err != nil {
		return errBadOwner
	}
	_, err = h.DB.Exec(ctx,
		`WITH old AS (SELECT owner_member_id, title FROM issue WHERE id=$1 AND workspace_id=$3 FOR UPDATE),
		changed AS (
			UPDATE issue SET owner_member_id=$2,updated_at=now()
			FROM old WHERE id=$1 AND workspace_id=$3 AND old.owner_member_id IS DISTINCT FROM $2
			RETURNING old.owner_member_id AS previous,old.title
		), audit AS (
			INSERT INTO comment(workspace_id,issue_id,author_type,author_id,type,content)
			SELECT $3,$1,'member',$4,'system','任务负责人改派给 ' || coalesce(u.name,'成员')
			FROM changed JOIN "user" u ON u.id=$2
		)
		INSERT INTO inbox_item(workspace_id,recipient_type,recipient_id,type,issue_id,title,body)
		SELECT $3,'member',previous,'issue_owner_changed',$1,'任务负责人已改派',title
		FROM changed WHERE previous IS NOT NULL`,
		issueID, owner, workspaceID, actor)
	return err
}

var errBadOwner = errOwnerInvalid{}

type errOwnerInvalid struct{}

func (errOwnerInvalid) Error() string { return "负责人必须是当前空间的成员" }

func (h *Handler) canReassignIssueOwner(w http.ResponseWriter, r *http.Request, workspaceID, issueID pgtype.UUID) bool {
	userID := requestUserID(r)
	actor, _ := h.resolveActor(r, userID, uuidToString(workspaceID))
	var allowed bool
	err := h.DB.QueryRow(r.Context(), `SELECT EXISTS(
		SELECT 1 FROM member m JOIN issue i ON i.id=$2 AND i.workspace_id=m.workspace_id
		LEFT JOIN project p ON p.workspace_id=m.workspace_id AND p.id=i.project_id
		WHERE m.workspace_id=$1 AND m.user_id=$3 AND
		(m.role IN ('owner','admin') OR (p.lead_type='member' AND p.lead_id=m.user_id))
	)`, workspaceID, issueID, parseUUID(userID)).Scan(&allowed)
	if err != nil {
		roomError(w, err)
		return false
	}
	if actor != "member" || !allowed {
		writeError(w, http.StatusForbidden, "只有项目负责人、团队所有者或管理员可改派任务负责人")
		return false
	}
	return true
}
