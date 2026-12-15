package handler

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

var errIssueSupplementConflict = errors.New("issue supplement conflict")

// Only uploads belonging to the requesting human and still unbound are eligible.
const supplementUploadScope = `a.workspace_id=$1 AND a.uploader_id=$3 AND a.uploader_type='member'
	AND a.issue_id IS NULL AND a.comment_id IS NULL AND a.source_context_id IS NULL
	AND a.chat_session_id IS NULL AND a.chat_message_id IS NULL AND a.task_id IS NULL
	AND a.size_bytes>0 AND btrim(a.url)<>''
	AND (a.url NOT LIKE 'db-content:%' OR EXISTS (
		SELECT 1 FROM attachment_content bytes WHERE bytes.attachment_id=a.id AND octet_length(bytes.content)>0
	))`

func requestIssueSupplement(ctx context.Context, tx pgx.Tx, issue db.Issue, actor, owner, request pgtype.UUID, files []pgtype.UUID, title string) error {
	var retry bool
	err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM issue_delivery_supplement
		WHERE id=$1 AND issue_id=$2 AND submitted_by=$3 AND attachment_ids=$4)`, request, issue.ID, actor, files).Scan(&retry)
	if err != nil || retry {
		return err
	}
	inserted, err := tx.Exec(ctx, `INSERT INTO issue_delivery_supplement(id,issue_id,submitted_by,attachment_ids,attachments)
		SELECT $5,$2,$3,$4,jsonb_agg(jsonb_build_object('id',a.id,'name',a.filename) ORDER BY a.created_at,a.id)
		FROM attachment a WHERE `+supplementUploadScope+` AND a.id=ANY($4)
		HAVING count(*)=cardinality($4::uuid[])
		ON CONFLICT DO NOTHING`, issue.WorkspaceID, issue.ID, actor, files, request)
	if err != nil {
		return err
	}
	if inserted.RowsAffected() != 1 {
		return errIssueSupplementConflict
	}
	_, err = tx.Exec(ctx, `INSERT INTO inbox_item(workspace_id,recipient_type,recipient_id,type,severity,issue_id,title,body,details)
		VALUES($1,'member',$2,'delivery_supplement','action_required',$3,'交付补件待确认',$4,jsonb_build_object('request_id',$5::uuid))`,
		issue.WorkspaceID, owner, issue.ID, title, request)
	return err
}

func confirmIssueSupplement(ctx context.Context, tx pgx.Tx, issue db.Issue, owner, request pgtype.UUID) error {
	var actor pgtype.UUID
	var files []pgtype.UUID
	var confirmed, withdrawn bool
	err := tx.QueryRow(ctx, `SELECT submitted_by,attachment_ids,confirmed_at IS NOT NULL,withdrawn_at IS NOT NULL
		FROM issue_delivery_supplement WHERE id=$1 AND issue_id=$2`, request, issue.ID).Scan(&actor, &files, &confirmed, &withdrawn)
	if err != nil || confirmed {
		return err
	}
	if withdrawn {
		return errIssueSupplementConflict
	}
	_, err = tx.Exec(ctx, `SELECT set_config('mobilework.delivery_supplement',$1,true)`, uuidToString(issue.ID))
	if err != nil {
		return err
	}
	linked, err := tx.Exec(ctx, `UPDATE attachment a SET issue_id=$2 WHERE `+supplementUploadScope+` AND a.id=ANY($4)`,
		issue.WorkspaceID, issue.ID, actor, files)
	if err != nil {
		return err
	}
	if linked.RowsAffected() != int64(len(files)) {
		return errIssueSupplementConflict
	}
	_, err = tx.Exec(ctx, `WITH latest AS (
			SELECT version,decision,attachments FROM issue_delivery_review WHERE issue_id=$1 ORDER BY version DESC LIMIT 1
		), covered AS (
			SELECT jsonb_array_elements(latest.attachments)->>'id' AS id FROM latest WHERE decision IN ('approved','completed')
		)
		INSERT INTO issue_delivery_review(issue_id,version,executor_type,executor_id,attachments,submitted_at,submitted_by,
			decision,decision_note,decided_at,decided_by,owner_member_id,review_configured_by)
		SELECT $1,coalesce((SELECT version FROM latest),0)+1,'member',$2,(
			SELECT coalesce(jsonb_agg(file ORDER BY position),'[]') FROM jsonb_array_elements(issue_delivery_files($1)) WITH ORDINALITY files(file,position)
			WHERE (file->>'id')::uuid=ANY($3) OR file->>'id' IN (SELECT id FROM covered)
		),s.submitted_at,$2,'approved','确认事后补件',now(),$4,i.owner_member_id,i.review_configured_by
		FROM issue_delivery_supplement s JOIN issue i ON i.id=s.issue_id WHERE s.id=$5`, issue.ID, actor, files, owner, request)
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `UPDATE issue_delivery_supplement SET confirmed_at=now(),confirmed_by=$2 WHERE id=$1`, request, owner)
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `UPDATE issue SET revision=revision+1,updated_at=now() WHERE id=$1`, issue.ID)
	return err
}
